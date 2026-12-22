# /// script
# requires-python = ">=3.12,<3.14"
# dependencies = ["numpy>=2", "scipy>=1.14", "rasterio>=1.4", "shapely>=2.1", "pillow>=11", "requests", "pyarrow", "pyogrio", "overturemaps"]
# ///
"""uv run tools/supernova/check-geo.py <id>...: the baked files against samples the bake did not use.

Height: Copernicus GLO-30 on open ground, map summits, and for Monaco the French height service. Shore: ESA WorldCover.
Forest: WorldCover class against canopy height. Prints the errors and a table, writes pictures with the lap on top to
~/.cache/f1-geo/check/ and one sheet of them all, and exits 1 when a limit is broken.
"""
import gzip
import json
import math
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
import shapely
from geo_sources import CACHE, FAR, NEAR, SIZE, Frame, glo30, ign, overture, worldcover
from PIL import Image, ImageDraw
from scipy import ndimage

out = CACHE / 'check'
out.mkdir(parents=True, exist_ok=True)
meta = json.loads(Path('src/geo/meta.json').read_text())
SOURCES = ['survey', 'map', 'floors', 'model', 'estimate']
# Height of the national datum's zero against EGM2008, metres. Belgium counts from low water at Ostend.
DATUM = {'spa': 2.33}
broken = []


def limit(key, name, value, most):
    if value > most:
        broken.append(f'{key}: {name} {value:.2f} > {most}')


def unzigzag(words):
    words = words.astype(np.int32)
    return (words >> 1) ^ -(words & 1)


def grid(data, base, step):
    count = SIZE * SIZE
    words = (np.frombuffer(data, np.uint8, count).astype(np.uint16) << 8) | np.frombuffer(data, np.uint8, count, count)
    # Undoing left + up - up-left is a running sum along each axis.
    return base + step * (np.cumsum(np.cumsum(unzigzag(words).reshape(SIZE, SIZE), 0), 1) & 65535)


def footprints(data, frame):
    count, rings, vertices = struct.unpack_from('<3I', data, 4)
    octets = np.frombuffer(data, np.uint8, 4 * count, 16).reshape(4, count)
    at = 16 + 4 * count
    sizes, heights, bases = np.frombuffer(data, '<u2', rings, at).astype(int), np.frombuffer(data, '<u2', count, at + 2 * rings) / 10, np.frombuffer(data, '<u2', count, at + 2 * rings + 2 * count) / 10
    at += 2 * rings + 4 * count
    delta = np.stack([unzigzag((np.frombuffer(data, np.uint8, vertices, at + k * 2 * vertices).astype(np.uint16) << 8)
                               | np.frombuffer(data, np.uint8, vertices, at + (2 * k + 1) * vertices)) for k in range(2)], 1)
    result, ring, vertex, start = [], 0, 0, np.zeros(2, int)
    for i in range(count):
        outlines = []
        for _ in range(octets[0, i]):
            n = sizes[ring]
            points = (start + np.cumsum(delta[vertex:vertex + n], 0)).astype(np.int16)
            start, vertex, ring = points[0], vertex + n, ring + 1
            outlines.append(points * .2 + [frame.x, frame.z])
        result.append((outlines, heights[i], bases[i], octets[1, i], octets[2, i]))
    return result


def at(values, frame, x, z, step=NEAR, order=1):
    return ndimage.map_coordinates(values.astype(float), [(np.asarray(z) - frame.z) / step + SIZE // 2, (np.asarray(x) - frame.x) / step + SIZE // 2], order=order, mode='nearest')


def errors(d):
    d = d[np.isfinite(d)]
    return f'n {len(d)}, median {np.median(d):+.2f}, median |error - median| {np.median(abs(d - np.median(d))):.2f}, p95 {np.percentile(abs(d - np.median(d)), 95):.2f} m'


def shade(heights, step, light=(-.5, -.5, .7)):
    gz, gx = np.gradient(heights, step)
    normal = np.dstack([-gx, -gz, np.ones_like(heights)]) / np.sqrt(gx**2 + gz**2 + 1)[..., None]
    return np.clip(normal @ (np.array(light) / np.linalg.norm(light)), 0, 1)


def draw(key, frame, lap, near, far, cover, far_cover, trees, water, roads, buildings):
    tint = np.array([[150, 150, 150], [52, 92, 46], [142, 160, 98], [186, 172, 112], [168, 160, 156], [176, 166, 148], [60, 110, 160], [98, 140, 120], [240, 240, 240]])
    for name, heights, classes, step in (('near', near, cover, NEAR), ('far', far, far_cover, FAR)):
        image = Image.fromarray((tint[classes] * (.35 + .75 * shade(heights, step))[..., None]).clip(0, 255).astype(np.uint8))
        pen = ImageDraw.Draw(image)
        pen.line([((x - frame.x) / step + SIZE // 2, (z - frame.z) / step + SIZE // 2) for x, z in lap], (255, 40, 40), 1)
        image.resize((1538, 1538), Image.Resampling.LANCZOS).save(out / f'{key}-{name}.png')
    # Close view: 1.25 m a pixel over the middle, everything the vector files hold.
    half, scale = 1000, .8
    size = int(2 * half * scale)
    axis = np.arange(size) / scale - half
    x, z = np.meshgrid(frame.x + axis, frame.z + axis)
    heights = at(near, frame, x, z)
    classes = at(cover, frame, x, z, order=0).astype(int)
    canopy = np.clip(at(trees, frame, x, z) / 25, 0, 1)[..., None]
    base = tint[classes] * (1 - .5 * canopy) + np.array([30, 70, 28]) * .5 * canopy
    image = Image.fromarray((base * (.35 + .75 * shade(heights, 1 / scale))[..., None]).clip(0, 255).astype(np.uint8))
    pen = ImageDraw.Draw(image)
    to = lambda points: [((points[i] - frame.x + half) * scale, (points[i + 1] - frame.z + half) * scale) for i in range(0, len(points), 2)]
    for body in water['polygons']:
        pen.line(to(body['ring'] + body['ring'][:2]), (20, 60, 200), 2)
    for stream in water['rivers']:
        pen.line(to(stream['line']), (40, 120, 220), 1)
    for road in roads['roads']:
        pen.line(to(road[3:]), (245, 245, 235) if not road[2] else (250, 200, 80), max(1, round(road[1] * scale)))
    for outlines, height, *_ in buildings:
        pen.polygon(to(outlines[0].ravel().tolist()), (min(255, 90 + int(height * 2.5)), 80, 110))
    pen.line([((a - frame.x + half) * scale, (b - frame.z + half) * scale) for a, b in lap], (255, 30, 30), 3)
    image.save(out / f'{key}-close.png')


def check(key, track):
    frame, folder, entry = Frame(key), Path('public/geo') / key, meta[key]
    read = lambda name: gzip.decompress((folder / f'{name}.bin.gz').read_bytes())
    near, far = grid(read('near'), entry['near']['base'], .1), grid(read('far'), entry['far']['base'], 1)
    classes = np.frombuffer(read('cover'), np.uint8).reshape(2, SIZE, SIZE)
    cover, far_cover = classes
    trees = np.frombuffer(read('canopy'), np.uint8).reshape(SIZE, SIZE)
    water, roads = (json.loads((folder / f'{name}.json').read_text()) for name in ('water', 'roads'))
    buildings = footprints(read('buildings'), frame)
    lap = np.column_stack([track['x'], track['z']])
    print(f'\n== {key} ({entry["terrain"]})')
    for file in sorted(folder.iterdir()):
        print(f'   {file.name:18}{file.stat().st_size / 1024:8.0f} KB')
    print(f'   {"total":18}{sum(f.stat().st_size for f in folder.iterdir()) / 1024:8.0f} KB')

    x, z = frame.nodes(NEAR)
    reference = glo30(frame, x, z)
    built = ndimage.binary_dilation(cover == 4, iterations=4)
    gz, gx = np.gradient(near, NEAR)
    clear = (ndimage.maximum_filter(trees, 9) < 3) & ~built & ~ndimage.binary_dilation(cover == 6, iterations=4)
    opened = clear & (np.hypot(gx, gz) < .2) & np.isfinite(reference)
    # Its archive leaves out Azerbaijan.
    print('height, GLO-30 on open ground:', errors((near - reference)[opened]) if opened.any() else 'no tile')
    if opened.sum() > 500:
        limit(key, 'open ground median error', abs(np.median((near - reference)[opened]) - DATUM.get(key, 0)), 1.5)
    if key == 'monaco':
        direct = ign(frame, 'MNT', x, z)
        dry = np.isfinite(direct) & (cover != 6)
        print('height, IGN LiDAR HD point by point from its own service:', errors((near - direct)[dry]))
        limit(key, 'median error against IGN', abs(np.median((near - direct)[dry])), .5)
    wooded = (trees > 8) & ~built & np.isfinite(reference)
    if wooded.sum() > 500:
        excess = (reference - near)[wooded]
        print(f'height, GLO-30 above our ground in woods: median {np.median(excess):.1f} m under canopy of {np.median(trees[wooded]):.0f} m, ratio {np.median(excess / trees[wooded]):.2f}')
    for geometry, tags in overture(frame, 'land', 3840):
        if tags.get('elevation') is not None and geometry.geom_type == 'Point' and max(abs(geometry.x - frame.x), abs(geometry.y - frame.z)) < 3700:
            name = (tags.get('names') or {}).get('primary')
            around = np.meshgrid(geometry.x + np.arange(-30, 31, 10), geometry.y + np.arange(-30, 31, 10))
            print(f'height, {name}: map {tags["elevation"]} m, highest within 30 m: ours {at(near, frame, *around).max():.1f}, GLO-30 {at(reference, frame, *around).max():.1f}')

    # The far ring, against summits that no bake rule was chosen on except for half of Singapore's.
    drop = np.maximum(0, np.hypot(*(a - c for a, c in zip(frame.nodes(FAR), (frame.x, frame.z))))**2 - 3840**2) * .87 / (2 * 6371000)
    misses = []
    for geometry, tags in overture(frame, 'land', 30000):
        if tags.get('elevation') is None or geometry.geom_type != 'Point' or tags.get('class') not in ('peak', 'hill'):
            continue
        if 4000 < max(abs(geometry.x - frame.x), abs(geometry.y - frame.z)) < 30500:
            around = np.meshgrid(geometry.x + np.arange(-80, 81, 80), geometry.y + np.arange(-80, 81, 80))
            misses.append(at(far + drop, frame, *around, FAR).max() - tags['elevation'])
    if misses:
        print(f'height, far ring at {len(misses)} mapped summits: median {np.median(misses):+.1f}, mean distance {np.mean(np.abs(misses)):.1f}, p10 {np.percentile(misses, 10):+.1f}, p90 {np.percentile(misses, 90):+.1f} m')
        limit(key, 'far summits', abs(np.median(misses)), 5)

    wet = cover == 6
    sea = [b for b in water['polygons'] if b['kind'] == 'sea']
    if any(b['level'] != entry['seaLevel'] for b in sea):
        broken.append(f'{key}: a sea at another level')
    level, worst, count = np.full(near.shape, np.nan), 0, 0
    for body in water['polygons']:
        if body['kind'] == 'pool':
            continue
        ring = np.array(body['ring']).reshape(-1, 2)
        polygon = shapely.Polygon(ring, [np.array(h).reshape(-1, 2) for h in body['holes']]).buffer(-3)
        if polygon.is_empty:
            continue
        west, north, east, south = polygon.bounds
        rows, columns = slice(max(0, int((north - z[0, 0]) / NEAR)), int((south - z[0, 0]) / NEAR) + 2), slice(max(0, int((west - x[0, 0]) / NEAR)), int((east - x[0, 0]) / NEAR) + 2)
        hit = shapely.contains_xy(polygon, x[rows, columns], z[rows, columns])
        if hit.any():
            count += 1
            worst = max(worst, float(abs(near[rows, columns][hit] - body['level']).max()))
            level[rows, columns] = np.where(hit, body['level'], level[rows, columns])
    limit(key, 'water not flat', worst, .051)
    shore = ndimage.binary_dilation(wet, iterations=1) & ~wet
    nearest = ndimage.distance_transform_edt(np.isnan(level), return_distances=False, return_indices=True)
    under = (level[tuple(nearest)] - near)[shore] if count else np.zeros(1)
    print(f'water: {count} bodies on the grid, worst departure from level {worst:.2f} m, {100 * wet.mean():.1f}% of the ring, bank below water at {100 * (under > .05).mean():.1f}% of shore nodes, levels',
          sorted({b['level'] for b in water['polygons'] if b['kind'] != 'pool'})[:12])
    image_water = worldcover(frame, NEAR)
    image_water = (image_water == 80) | (image_water == 0)
    large = ndimage.binary_opening(wet, iterations=4)
    if large.any():
        # Signed distance to our water at every place where the image changes between water and land.
        edge = ndimage.binary_dilation(ndimage.binary_opening(image_water, iterations=4)) ^ ndimage.binary_opening(image_water, iterations=4)
        ours = shapely.union_all([shapely.make_valid(shapely.Polygon(np.array(b['ring']).reshape(-1, 2), [np.array(h).reshape(-1, 2) for h in b['holes']])) for b in water['polygons'] if b['kind'] != 'pool'])
        inner = np.maximum(abs(x - frame.x), abs(z - frame.z)) < 3700
        points = shapely.points(x[edge & inner], z[edge & inner])
        away = shapely.distance(points, shapely.boundary(ours))
        if len(away):
            print(f'shoreline against WorldCover: n {len(away)}, median {np.median(away):.1f} m, p90 {np.percentile(away, 90):.1f} m; water in both {100 * (wet & image_water).sum() / (wet | image_water).sum():.1f}% of either')
            limit(key, 'shoreline', float(np.median(away)), 12)
    forest = cover == 1
    print(f'forest: class covers {100 * forest.mean():.1f}%, canopy over 3 m on {100 * (trees[forest] > 3).mean():.1f}% of it and on {100 * (trees[~forest & ~wet] > 3).mean():.1f}% of other land; canopy median {np.median(trees[forest & (trees > 0)]) if forest.any() else 0:.0f} m, p95 {np.percentile(trees[forest], 95) if forest.any() else 0:.0f} m')
    kinds = np.array([b[3] for b in buildings])
    tall = np.array([b[1] for b in buildings])
    print(f'buildings: {len(buildings)}, height from', ', '.join(f'{name} {100 * (kinds == i).mean():.0f}%' for i, name in enumerate(SOURCES)), f'; median {np.median(tall):.1f}, p95 {np.percentile(tall, 95):.1f}, tallest {tall.max():.0f} m')
    route = shapely.LineString([*lap, lap[0]])
    close = [b for b in buildings if route.distance(shapely.Polygon(b[0][0])) < 250]
    over = [b for b in buildings if b[2] < 5 and route.intersects(shapely.Polygon(b[0][0]))]
    print(f'   within 250 m of the lap: {len(close)}, with a sourced height {100 * np.mean([b[3] < 4 for b in close]):.0f}%; footprints the centre line crosses at ground level: {len(over)}')
    difference = at(near, frame, *lap.T) - entry['offset'] - np.array(track['y'])
    print(f'lap profile: offset {entry["offset"]}, ground minus profile p5 {np.percentile(difference, 5):+.1f}, p95 {np.percentile(difference, 95):+.1f}, worst {difference[np.argmax(abs(difference))]:+.1f} m')
    seam = np.concatenate([near[0], near[-1], near[:, 0], near[:, -1]]) - np.concatenate([at(far, frame, x[e], z[e], FAR) for e in ((0,), (-1,), (slice(None), 0), (slice(None), -1))]).ravel()
    print(f'rings: near minus far on their shared edge, median {np.median(seam):+.2f}, p95 {np.percentile(abs(seam), 95):.1f} m')
    print(f'roads: {len(roads["roads"])} lines, {sum(math.dist(r[i:i + 2], r[i + 2:i + 4]) for r in roads["roads"] for i in range(3, len(r) - 2, 2)) / 1000:.0f} km; streams {len(water["rivers"])}; coastline {len(water["coastline"])} lines')
    bytes_ = sum(f.stat().st_size for f in folder.iterdir())
    limit(key, 'MB', bytes_ / 1e6, 2)
    limit(key, 'ground minus lap profile, p95', float(np.percentile(abs(difference), 95)), 13)
    # The buildings over Monaco's tunnel.
    limit(key, 'footprints on the lap', len(over), 4)
    # Dry land far below the sea is a hole in the source, or a sea level that is wrong.
    limit(key, 'below the sea', entry['seaLevel'] - float(near.min()), 10.5)
    draw(key, frame, lap, near, far, cover, far_cover, trees, water, roads, buildings)
    return {'circuit': key, 'terrain': entry['terrain'], 'near m': f'{near.min():.0f}..{near.max():.0f}', 'far m': f'{far.min():.0f}..{far.max():.0f}',
            'NaN': int(np.isnan(near).sum() + np.isnan(far).sum()), 'sea': entry['seaLevel'] if sea else '-', 'offset': entry['offset'],
            'lap p95': f'{np.percentile(abs(difference), 95):.1f}', 'lap max': f'{abs(difference).max():.1f}', 'waters': count, 'uneven': f'{worst:.2f}',
            'buildings': len(buildings), 'height known': f'{100 * (kinds < 4).mean():.0f}%', 'near lap': f'{100 * np.mean([b[3] < 4 for b in close]) if close else 0:.0f}%',
            'tallest': f'{tall.max():.0f}', 'on lap': len(over), 'KB': round(bytes_ / 1024)}


def sheet(keys, name, columns=8, size=480):
    image = Image.new('RGB', (columns * size, math.ceil(len(keys) / columns) * size))
    for i, key in enumerate(keys):
        cell = (i % columns * size, i // columns * size)
        image.paste(Image.open(out / f'{key}-{name}.png').resize((size, size), Image.Resampling.LANCZOS), cell)
        ImageDraw.Draw(image).text((cell[0] + 6, cell[1] + 4), key, 'white', font_size=26, stroke_width=3, stroke_fill='black')
    image.save(out / f'sheet-{name}.png')


with tempfile.TemporaryDirectory() as temporary:
    subprocess.run(['bun', 'tools/supernova/lines.ts', f'{temporary}/lines.json'], check=True)
    tracks = json.loads(Path(f'{temporary}/lines.json').read_text())
rows = [check(key, tracks[key]) for key in sys.argv[1:] or meta]
widths = {name: max(len(name), *(len(str(row[name])) for row in rows)) for name in rows[0]}
print('\n' + '\n'.join('  '.join(str(row[name]).rjust(width) for name, width in widths.items()) for row in [{name: name for name in widths}, *rows]))
print(f"total {sum(row['KB'] for row in rows) / 1000 * 1.024:.1f} MB")
for name in ('near', 'far', 'close'):
    sheet([row['circuit'] for row in rows], name)
if broken:
    sys.exit('\n'.join(broken))
