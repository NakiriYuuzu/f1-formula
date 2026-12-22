# /// script
# requires-python = ">=3.12,<3.14"
# dependencies = ["numpy>=2", "scipy>=1.14", "rasterio>=1.4", "shapely>=2.1", "pillow>=11", "requests", "pyarrow", "overturemaps"]
# ///
"""uv run tools/supernova/bake-geo.py <id>... after import-satellite.ts. Writes public/geo/<id>/ and src/geo/meta.json.

Everything is in the centre line's survey metres (x east, z south), heights in metres above the national datum.
Formats: src/geo/codec.ts. Downloads stay in ~/.cache/f1-geo.
"""
import gzip
import json
import math
import struct
import subprocess
import sys
import tempfile
from itertools import pairwise
from pathlib import Path

import numpy as np
import shapely
from geo_sources import (
    FAR,
    NEAR,
    OVERTURE,
    SIZE,
    Frame,
    canopy,
    finest,
    ign,
    overture,
    sample,
    worldcover,
)
from PIL import Image
from rasterio.features import rasterize
from scipy import ndimage
from scipy.spatial import cKDTree
from shapely.ops import substring

HALF = SIZE // 2 * NEAR
# National terrain models that are not cleared for redistribution here: use GLO-30 instead.
SURFACE_MODEL = {'suzuka'}
LIDAR_BUILDINGS = {'monaco', 'paul-ricard', 'magny-cours'}
SEA_LEVEL = {'baku': -27}
# Who measured the bare ground near each lap. A circuit cannot be baked from a national survey without its credit.
SURVEY = {'spa': 'Service public de Wallonie, MNT 2021-2022', 'monaco': 'IGN, LiDAR HD'}
FOREST, GRASS, CROP, BUILT, BARE, WATER, WETLAND, SNOW = range(1, 9)
COVER = {10: FOREST, 20: GRASS, 30: GRASS, 40: CROP, 50: BUILT, 60: BARE, 70: SNOW, 80: WATER, 90: WETLAND, 95: FOREST, 100: GRASS}
KINDS = ['other', 'house', 'apartments', 'commercial', 'industrial', 'civic', 'religious', 'stand', 'roof', 'outbuilding']
ROOFS = ['unknown', 'flat', 'gabled', 'hipped', 'pyramidal', 'dome', 'skillion']
# Width in metres where the map gives none.
ROADS = {'motorway': 14, 'trunk': 12, 'primary': 10, 'secondary': 9, 'tertiary': 8, 'unclassified': 6, 'residential': 6,
         'living_street': 5, 'pedestrian': 5, 'service': 4}


def heights(frame, step, zoom):
    """Mean of the terrain in each cell. The far ring lifts summits and ridges back towards their true height."""
    x, z = frame.nodes(step)
    offsets = [(i - 1) * step / 3 for i in range(3)]
    stack = np.stack([sample(frame, 'terrain', zoom, x + dx, z + dz) for dx in offsets for dz in offsets])
    # No tile at any zoom is open sea.
    stack = np.nan_to_num(stack, nan=0.)
    mean = stack.mean(0)
    if step == NEAR:
        return mean
    rise = stack.max(0) - mean
    ridge = np.clip((mean - ndimage.median_filter(mean, 5)) / (rise + 1), 0, 1)
    return mean + ridge * rise


def disk(metres, step):
    r = max(1, round(metres / step))
    y, x = np.ogrid[-r:r + 1, -r:r + 1]
    return x * x + y * y <= r * r


def bare_earth(surface, step, trees, built):
    """
    Ground under a 30 m surface model. In the open that is the model less half of the canopy, the share measured against
    lidar at Spa. Within 25 m of a building it is only the lowest level around, which counts for little against open
    ground nearby. The rules were chosen on Singapore's hills around the lap and Mount Faber, and hold on those further out.
    """
    level = surface - .5 * ndimage.gaussian_filter(trees, 15 / step)
    # Ships, viaducts and unmapped buildings: narrower than 200 m and steeper than 40% on every side. Wooded, it is a hill.
    proud, opened = np.zeros(level.shape, bool), level
    for reach in np.arange(step, max(step, 100) + 1, step):
        following = ndimage.grey_opening(opened, footprint=disk(reach, step))
        proud |= opened - following > .4 * step
        opened = following
    wooded = ndimage.gaussian_filter(trees, 10 / step) >= 5
    open_ground = (ndimage.distance_transform_edt(~built) * step > 25) & (wooded | ~proud)
    low = ndimage.grey_opening(ndimage.gaussian_filter(level, 10 / step), footprint=disk(60, step))
    values, weights = np.where(open_ground, level, low), np.where(open_ground, 1, .03)
    out, filled = np.zeros_like(level), np.zeros_like(level)
    for sigma in (1.5, 3, 6, 12, 24):
        share = ndimage.gaussian_filter(weights, sigma)
        take = np.clip(share / .12, 0, 1) * (1 - filled)
        out += take * ndimage.gaussian_filter(values * weights, sigma) / share
        filled += take
    return ndimage.gaussian_filter(np.where(open_ground, level, out / filled), 10 / step)


def inside(shapes, step, frame):
    """Grid nodes covered by the shapes."""
    shapes = [s for s in shapes if not s.is_empty]
    if not shapes:
        return np.zeros((SIZE, SIZE), bool)
    left, top = frame.x - SIZE / 2 * step, frame.z - SIZE / 2 * step
    return rasterize(shapes, (SIZE, SIZE), transform=(step, 0, left, 0, step, top), dtype=np.uint8).astype(bool)


def polygons(geometry):
    return [p for p in shapely.get_parts(geometry) if p.geom_type == 'Polygon'] if geometry.geom_type != 'Polygon' else [geometry]


def lines(geometry):
    if geometry.geom_type == 'LineString':
        return [geometry]
    return [l for l in shapely.get_parts(geometry) if l.geom_type == 'LineString']


def flat(points):
    return [round(float(v), 1) for point in points for v in point[:2]]


def on_grid(grid, frame, points, step=NEAR):
    points = np.asarray(points, float)
    return ndimage.map_coordinates(grid, [(points[:, 1] - frame.z) / step + SIZE // 2, (points[:, 0] - frame.x) / step + SIZE // 2], order=1, mode='nearest')


def bake_water(frame, ground, sea, lap, rough):
    """Level water bodies cut into the ground grid, and the vector layer. Ground is changed in place."""
    # Past the outermost nodes, so that they fall inside.
    reach = HALF + 2 * NEAR
    square = shapely.box(frame.x - reach, frame.z - reach, frame.x + reach, frame.z + reach)
    ocean, still, pools, streams = [], [], [], []
    for geometry, tags in overture(frame, 'water', HALF):
        source = dict(tags.get('source_tags') or [])
        kind, clipped = tags['class'], geometry.intersection(square)
        if tags['subtype'] == 'physical' or clipped.is_empty or tags.get('is_intermittent'):
            continue
        if kind == 'swimming_pool':
            pools += polygons(clipped)
        elif tags['subtype'] == 'ocean':
            ocean += polygons(clipped)
        elif 'Polygon' in clipped.geom_type or clipped.geom_type == 'GeometryCollection':
            still += [(p, 'river' if tags['subtype'] in ('river', 'stream', 'canal') else 'lake') for p in polygons(clipped)]
        elif 'LineString' in clipped.geom_type and not source.get('tunnel') and (tags.get('level') or 0) >= 0:
            streams.append((clipped, kind, source.get('width')))
    ocean = shapely.union_all(ocean)
    bodies = [[p, 'sea', sea] for p in polygons(ocean) if not p.is_empty]
    taken = ocean
    for polygon, kind in sorted(still, key=lambda s: -s[0].area):
        for part in polygons(polygon.difference(taken)):
            if part.area < 60:
                continue
            nodes = inside([part], NEAR, frame)
            values = ground[nodes] if nodes.sum() > 4 else on_grid(ground, frame, part.exterior.coords)
            level = float(np.percentile(values, 20))
            bodies.append([part, kind, round(max(sea, level) if rough else level, 1)])
        taken = taken.union(polygon)
    # Connected waters share a level. A surface model shows the banks of a narrow one, lidar shows real weirs.
    index = shapely.STRtree([b[0] for b in bodies])
    waiting = list(range(len(bodies)))
    while waiting:
        i = waiting.pop(0)
        for j in index.query(bodies[i][0], 'dwithin', 1):
            step = bodies[j][2] - bodies[i][2]
            if step > 0 and (rough or step < .5):
                bodies[j][2] = bodies[i][2]
                waiting.append(int(j))
    # Excavations beside the sea, and pits that the ground filter leaves in a surface model, are dry land on the map.
    dry = np.full((SIZE, SIZE), rough)
    if not ocean.is_empty:
        dry |= ndimage.distance_transform_edt(~inside([ocean], NEAR, frame)) * NEAR < 500
    ground[dry] = np.maximum(ground[dry], sea + .3)
    wet = np.zeros((SIZE, SIZE), bool)
    for polygon, _, level in bodies:
        nodes = inside([polygon], NEAR, frame)
        shore = ndimage.binary_dilation(nodes, iterations=2) & ~nodes & ~wet
        ground[shore] = np.maximum(ground[shore], level + .3)
        ground[nodes] = level
        wet |= nodes
    detail = shapely.LineString(lap).buffer(1500)
    simple = lambda g: shapely.simplify(g, .5 if g.intersects(detail) else 2)
    out = {'polygons': [], 'rivers': [], 'coastline': []}
    for polygon, kind, level in bodies:
        p = simple(polygon)
        out['polygons'].append({'kind': kind, 'level': level, 'ring': flat(p.exterior.coords[:-1]), 'holes': [flat(h.coords[:-1]) for h in p.interiors]})
    near = shapely.LineString(lap).buffer(700)
    for pool in pools:
        if pool.area > 40 and pool.intersects(near):
            level = round(float(np.median(on_grid(ground, frame, pool.exterior.coords))), 1)
            out['polygons'].append({'kind': 'pool', 'level': level, 'ring': flat(shapely.simplify(pool, .4).exterior.coords[:-1]), 'holes': []})
    widths = {'river': 10, 'canal': 8, 'stream': 2.5, 'drain': 1.5, 'ditch': 1.2}
    for geometry, kind, width in streams:
        for line in lines(geometry.difference(taken)):
            if line.length < 25:
                continue
            line = shapely.segmentize(shapely.simplify(line, 1), 40)
            # Water only runs down the line, whatever bridges and banks do to the terrain beside it.
            level = np.minimum.accumulate(on_grid(ground, frame, line.coords))
            try:
                metres = float(str(width).split()[0])
            except ValueError:
                metres = widths.get(kind, 2)
            out['rivers'].append({'kind': kind, 'width': metres, 'line': flat(line.coords), 'level': [round(float(v), 1) for v in level]})
    for polygon in polygons(ocean):
        for line in lines(shapely.line_merge(polygon.boundary.difference(square.exterior.buffer(1)))):
            out['coastline'].append(flat(simple(line).coords))
    return out, wet


def number(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def bake_buildings(frame):
    """Footprints with a height each, and where that height came from."""
    parts = [(g, t) for g, t in overture(frame, 'building_part', HALF) if not t.get('is_underground')]
    whole = {t.get('building_id') for _, t in parts}
    rows = []
    for geometry, tags in overture(frame, 'building', HALF) + parts:
        if tags.get('is_underground') or tags.get('id') in whole:
            continue
        kind, group = tags.get('class') or '', tags.get('subtype') or ''
        name = ('roof' if kind in ('roof', 'carport') else 'stand' if kind in ('grandstand', 'stadium', 'bleachers')
                else 'apartments' if kind in ('apartments', 'dormitory') else 'house' if group == 'residential'
                else 'outbuilding' if group in ('outbuilding', 'agricultural') else 'industrial' if group == 'industrial'
                else 'religious' if group == 'religious' else 'commercial' if group in ('commercial', 'entertainment') or kind == 'hotel'
                else 'civic' if group in ('civic', 'education', 'medical', 'transportation', 'service', 'military') else 'other')
        floors = number(tags.get('num_floors'))
        mapped = number(tags.get('height'))
        origin = next((s['dataset'] for s in tags['sources'] if s.get('property') == '/properties/height'), tags['sources'][0]['dataset'])
        # Microsoft's image model reads low: lidar gives 1.45 times its heights at Spa and 1.58 times at Monaco.
        height, source = ((max(2.5, mapped * 1.5), 3) if 'Microsoft' in origin else (mapped, 1)) if mapped else (floors * 3.2 + 1, 2) if floors else (None, 4)
        low = number(tags.get('min_height')) or (number(tags.get('min_floor')) or 0) * 3.2
        roof = tags.get('roof_shape') or ''
        roof = ROOFS.index({'half_hipped': 'hipped', 'onion': 'dome', 'round': 'dome', 'gambrel': 'gabled', 'mansard': 'hipped'}.get(roof, roof if roof in ROOFS else 'unknown'))
        for p in polygons(geometry):
            p = shapely.simplify(p, .4)
            if p.area >= 20 and p.geom_type == 'Polygon':
                rows.append([p, height, low, source, KINDS.index(name), roof])
    if frame.key in LIDAR_BUILDINGS:
        for row in rows:
            west, north, east, south = row[0].bounds
            x, z = np.meshgrid(np.arange(west + .75, east, 1.5), np.arange(north + .75, south, 1.5))
            hit = shapely.contains_xy(shapely.buffer(row[0], -1), x, z)
            values = ign(frame, 'MNH', x[hit], z[hit]) if hit.any() else np.array([np.nan])
            values = values[~np.isnan(values)]
            if len(values) < 5:
                continue
            measured = float(np.percentile(values, 80))
            # A mapped tower far above the survey was finished after it was flown.
            if measured > 2 and not (row[1] or 0) > measured * 1.5 + 15:
                row[1], row[3] = max(measured, row[2] + 1), 0
    centres = np.array([[r[0].centroid.x, r[0].centroid.y] for r in rows])
    area = np.array([r[0].area for r in rows])
    known = np.array([r[1] is not None for r in rows])
    if known.sum() > 5:
        tree = cKDTree(np.column_stack([centres[known], 60 * np.log2(area[known])]))
        values = np.array([r[1] for r in rows if r[1] is not None])
    for i, row in enumerate(rows):
        if row[1] is None:
            # Alike neighbours first, then what a footprint this size usually is.
            rule = 3 if area[i] < 45 else 7 if area[i] < 260 else 9 if area[i] < 900 else 10
            if KINDS[row[4]] in ('roof', 'outbuilding'):
                rule = 4.5
            elif known.sum() > 5:
                distance, near = tree.query([*centres[i], 60 * math.log2(area[i])], 5, distance_upper_bound=300)
                near = near[distance < 300]
                rule = float(np.median(values[near])) if len(near) > 2 else rule
            row[1] = max(rule, row[2] + 1)
        if KINDS[row[4]] == 'roof' and not row[2]:
            row[2] = max(0, row[1] - 1)
        row[2] = max(0, min(row[2], row[1] - 1))
    # Beyond 2.56 km only what shows on the skyline.
    far = np.maximum(abs(centres[:, 0] - frame.x), abs(centres[:, 1] - frame.z)) > 2560
    keep = [i for i in range(len(rows)) if rows[i][1] >= 1 and (not far[i] or rows[i][1] > 15 or area[i] > 400)]
    # Neighbours together: smaller deltas, and a renderer can cut the list into tiles.
    cell = ((centres - [frame.x - HALF, frame.z - HALF]) / 64).astype(int).clip(0, 255)
    spread = lambda v: sum((v >> b & 1) << 2 * b for b in range(8))
    keep.sort(key=lambda i: spread(cell[i, 0]) + 2 * spread(cell[i, 1]))
    return [rows[i] for i in keep]


def pack_buildings(frame, rows):
    rings = [ring for r in rows for ring in [r[0].exterior, *r[0].interiors]]
    points = [np.round((np.array(ring.coords)[:-1, :2] - [frame.x, frame.z]) / .2).astype(int) for ring in rings]
    joined = np.concatenate(points)
    starts = np.cumsum([0] + [len(p) for p in points[:-1]])
    # Differences wrap at 16 bits, positions do not reach that far. Each ring starts from the start of the one before it.
    delta = np.diff(joined, axis=0, prepend=[[0, 0]])
    delta[starts] = np.diff(joined[starts], axis=0, prepend=[[0, 0]])
    words = lambda values: np.asarray(values).astype('<u2').tobytes()
    tenths = lambda column: words([min(65535, round(r[column] * 10)) for r in rows])
    octets = lambda values: bytes(values)
    return b''.join([b'GB01', struct.pack('<3I', len(rows), len(rings), len(joined)),
                     octets([1 + len(r[0].interiors) for r in rows]), octets([r[3] for r in rows]), octets([r[4] for r in rows]), octets([r[5] for r in rows]),
                     words([len(p) for p in points]), tenths(1), tenths(2), planes(zigzag(delta[:, 0])), planes(zigzag(delta[:, 1]))])


def bake_roads(frame, lap):
    square = shapely.box(frame.x - HALF, frame.z - HALF, frame.x + HALF, frame.z + HALF)
    groups = {}
    for geometry, tags in overture(frame, 'segment', HALF):
        kind = tags.get('class')
        if tags.get('subtype') != 'road' or kind not in ROADS:
            continue
        cuts = {0., 1.}
        flags = [(f['between'] or [0, 1], v) for f in tags.get('road_flags') or [] for v in f['values']]
        widths = [(w['between'] or [0, 1], w['value']) for w in tags.get('width_rules') or []]
        for span, _ in flags + widths:
            cuts.update(span)
        cuts = sorted(cuts)
        at = lambda rules, middle: [v for (s, e), v in rules if s <= middle <= e]
        for a, b in pairwise(cuts):
            here = at(flags, (a + b) / 2)
            width = (at(widths, (a + b) / 2) or [ROADS[kind] * (.6 if 'is_link' in here and kind in ('motorway', 'trunk', 'primary') else 1)])[0]
            key = (kind, round(width, 1), ('is_bridge' in here) + 2 * ('is_tunnel' in here))
            piece = substring(geometry, a, b, normalized=True) if len(cuts) > 2 else geometry
            piece = piece.intersection(square)
            groups.setdefault(key, []).extend(lines(piece) if not piece.is_empty else [])
    near = shapely.LineString(lap).buffer(1800)
    out = []
    for (kind, width, flag), pieces in groups.items():
        for line in lines(shapely.line_merge(shapely.MultiLineString(pieces))) if pieces else []:
            close = line.intersects(near)
            if line.length < 8 or kind == 'service' and not close:
                continue
            out.append([list(ROADS).index(kind), width, flag, *flat(shapely.simplify(line, .4 if close else 2).coords)])
    return {'classes': list(ROADS), 'roads': out}


def zigzag(values):
    """Signed 16-bit words, wrapping, with the sign in the lowest bit."""
    values = np.asarray(values).astype(np.int16).astype(np.int32)
    return ((values << 1) ^ (values >> 15)).astype(np.uint16)


def planes(words):
    return (words >> 8).astype(np.uint8).tobytes() + (words & 255).astype(np.uint8).tobytes()


def pack_grid(grid, base, step):
    """uint16 steps above base. Each value is stored as its difference from left + up - up-left."""
    a = np.round((grid - base) / step).astype(np.int32)
    assert a.min() >= 0 and a.max() < 65536
    padded = np.pad(a, ((1, 0), (1, 0)))
    predicted = padded[1:, :-1] + padded[:-1, 1:] - padded[:-1, :-1]
    return planes(zigzag(a - predicted))


def curvature(frame):
    """How far the ground drops below the near ring's plane, with standard refraction."""
    x, z = frame.nodes(FAR)
    d2 = (x - frame.x)**2 + (z - frame.z)**2
    return np.maximum(0, d2 - HALF**2) * .87 / (2 * 6371000)


def bake(key, track):
    frame, out = Frame(key), Path('public/geo') / key
    out.mkdir(parents=True, exist_ok=True)
    lap = np.column_stack([track['x'], track['z']])
    zoom = 12 if key in SURFACE_MODEL else finest(frame, 14)
    if zoom > 12 and key not in SURVEY:
        sys.exit(f'{key}: name the survey behind its terrain in SURVEY (https://mapterhorn.com/attribution)')
    sea = SEA_LEVEL.get(key, 0)
    ground, distant = heights(frame, NEAR, zoom), heights(frame, FAR, 12)
    cover = np.vectorize(lambda c: COVER.get(c, 0), otypes=[np.uint8])(worldcover(frame, NEAR))
    far_codes = worldcover(frame, FAR)
    far_cover = np.vectorize(lambda c: COVER.get(c, WATER if c == 0 else 0), otypes=[np.uint8])(far_codes)
    trees = canopy(frame)
    trees[(trees == 255) | (trees < 2)] = 0
    buildings = bake_buildings(frame)
    built = inside([r[0] for r in buildings], NEAR, frame)
    trees[built] = 0
    if zoom == 12:
        ground = bare_earth(ground, NEAR, trees.astype(float), built)
        distant = bare_earth(distant, FAR, np.where(far_cover == FOREST, 12., 0), far_cover == BUILT)
    water, wet = bake_water(frame, ground, sea, lap, zoom == 12)
    distant = np.where((far_cover == WATER) & (abs(distant - sea) < 4), sea, distant) - curvature(frame)
    # The map decides what is water. Take the class of the nearest dry cell where the image disagrees.
    nearest = ndimage.distance_transform_edt((cover == WATER) | (cover == 0), return_distances=False, return_indices=True)
    cover = np.where((cover == WATER) | (cover == 0), cover[tuple(nearest)], cover)
    cover[built] = BUILT
    cover[wet], trees[wet] = WATER, 0
    base, far_base = math.floor(ground.min()), math.floor(distant.min())
    files = {
        'near.bin.gz': pack_grid(ground, base, .1),
        'far.bin.gz': pack_grid(distant, far_base, 1),
        'cover.bin.gz': cover.astype(np.uint8).tobytes() + far_cover.astype(np.uint8).tobytes(),
        'canopy.bin.gz': trees.astype(np.uint8).tobytes(),
        'buildings.bin.gz': pack_buildings(frame, buildings),
    }
    for name, data in files.items():
        (out / name).write_bytes(gzip.compress(data, 9, mtime=0))
    for name, data in (('water.json', water), ('roads.json', bake_roads(frame, lap))):
        (out / name).write_text(json.dumps(data, separators=(',', ':')) + '\n')
    edge = np.arange(-HALF + NEAR / 2, HALF, NEAR)
    image = sample(frame, 'imagery', 13, *np.meshgrid(frame.x + edge, frame.z + edge))
    Image.fromarray(np.nan_to_num(image).clip(0, 255).astype(np.uint8)).save(out / 'ground.webp', quality=80, method=6)
    # The lap's own profile stays as it is; the median difference puts the land around it at the same height.
    difference = on_grid(ground, frame, lap) - np.array(track['y'])
    offset = float(np.median(difference))
    entry = {
        'centre': [frame.x, frame.z], 'seaLevel': sea, 'offset': round(offset, 2),
        'near': {'base': base}, 'far': {'base': far_base},
        'terrain': 'GLO-30' if zoom == 12 else 'DTM',
        'sources': [SURVEY.get(key) if zoom > 12 else 'Copernicus GLO-30', 'ESA WorldCover 2021', 'Meta / WRI CHMv2',
                    f'Overture {OVERTURE}', *(['IGN, LiDAR HD building heights'] if key in LIDAR_BUILDINGS else [])],
        'bytes': sum(p.stat().st_size for p in out.iterdir()),
    }
    print(key, f'terrain z{zoom}', f'offset {offset:.1f} m, lap within {np.percentile(abs(difference - offset), 95):.1f} m (95%)',
          f'{len(buildings)} buildings', f"{entry['bytes'] / 1024:.0f} KB", flush=True)
    return entry


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as temporary:
        subprocess.run(['bun', 'tools/supernova/lines.ts', f'{temporary}/lines.json'], check=True)
        tracks = json.loads(Path(f'{temporary}/lines.json').read_text())
    path = Path('src/geo/meta.json')
    for key in sys.argv[1:]:
        entry = bake(key, tracks[key])
        # Read again each time, so that two bakes can run side by side.
        meta = json.loads(path.read_text()) if path.exists() else {}
        meta[key] = entry
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(meta, indent=2) + '\n')
