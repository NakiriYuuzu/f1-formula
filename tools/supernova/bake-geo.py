# /// script
# requires-python = ">=3.12,<3.14"
# dependencies = ["numpy>=2", "scipy>=1.14", "rasterio>=1.4", "shapely>=2.1", "pillow>=11", "requests", "pyarrow", "pyogrio", "overturemaps"]
# ///
"""uv run tools/supernova/bake-geo.py <id>... after import-satellite.ts. Writes public/geo/<id>/ and src/geo/meta.json.

Everything is in the centre line's survey metres (x east, z south), heights in metres above the national datum.
Formats: src/geo/codec.ts. Downloads stay in ~/.cache/f1-geo.
"""
import gzip
import heapq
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
    GLOBFP,
    NEAR,
    OPEN_BUILDINGS,
    OVERTURE,
    SIZE,
    Frame,
    canopy,
    finest,
    glo30,
    globfp,
    ign,
    open_buildings,
    overture,
    sample,
    worldcover,
)
from PIL import Image
from rasterio.features import rasterize, shapes
from scipy import ndimage
from scipy.sparse import coo_array
from scipy.sparse.csgraph import connected_components, dijkstra
from scipy.spatial import cKDTree
from shapely.ops import substring

HALF = SIZE // 2 * NEAR
# Read from GLO-30's own archive, because the tiles hold a survey at every zoom. Japan's needs its approval for this use.
# Italy's TINITALY is wrong around Imola: a seventh of its bare ground lies over 4 m above the surface model, its Santerno
# runs uphill, and it leaves the lap by 12 m (95%) where GLO-30 leaves it by 3 m.
ARCHIVE = {'suzuka', 'imola'}
LIDAR_BUILDINGS = {'monaco', 'paul-ricard', 'magny-cours'}
SEA_LEVEL = {'baku': -27}
# The national surveys in both rings of each circuit. A circuit cannot be baked from one without its credit.
SURVEYS = json.loads(Path('src/geo/surveys.json').read_text())
# Real towers and halls that the map leaves without a height, or gives one that was never built.
LANDMARKS = json.loads(Path('tools/supernova/landmarks.json').read_text())
FOREST, GRASS, CROP, BUILT, BARE, WATER, WETLAND, SNOW = range(1, 9)
COVER = {10: FOREST, 20: GRASS, 30: GRASS, 40: CROP, 50: BUILT, 60: BARE, 70: SNOW, 80: WATER, 90: WETLAND, 95: FOREST, 100: GRASS}
KINDS = ['other', 'house', 'apartments', 'commercial', 'industrial', 'civic', 'religious', 'stand', 'roof', 'outbuilding']
# Rio's circuit made way for the Olympic Park, which the map has in its place.
RAZED = {'jacarepagua'}
ROOFS = ['unknown', 'flat', 'gabled', 'hipped', 'pyramidal', 'dome', 'skillion']
# Width in metres where the map gives none.
ROADS = {'motorway': 14, 'trunk': 12, 'primary': 10, 'secondary': 9, 'tertiary': 8, 'unclassified': 6, 'residential': 6,
         'living_street': 5, 'pedestrian': 5, 'service': 4}


def heights(frame, step, zoom, sea):
    """Mean of the terrain in each cell. The far ring lifts summits and ridges back towards their true height."""
    x, z = frame.nodes(step)
    offsets = [(i - 1) * step / 3 for i in range(3)]
    read = (lambda x, z: glo30(frame, x, z)) if frame.key in ARCHIVE else (lambda x, z: sample(frame, 'terrain', zoom, x, z))
    stack = np.stack([read(x + dx, z + dz) for dx in offsets for dz in offsets])
    # No tile at any zoom is open sea.
    stack = np.nan_to_num(stack, nan=sea)
    mean = stack.mean(0)
    if step == NEAR:
        # Melbourne's survey has a shaft 73 m deep among the towers. Fill what lies too far under the sea from its rim.
        hole = ndimage.binary_dilation(mean < sea - 10, iterations=3)
        return mean[tuple(ndimage.distance_transform_edt(hole, return_distances=False, return_indices=True))]
    rise = stack.max(0) - mean
    ridge = np.clip((mean - ndimage.median_filter(mean, 5)) / (rise + 1), 0, 1)
    return mean + ridge * rise


def disk(metres, step):
    r = max(1, round(metres / step))
    y, x = np.ogrid[-r:r + 1, -r:r + 1]
    return x * x + y * y <= r * r


def bare_earth(surface, step, trees, built):
    """
    Ground under a 30 m surface model. In the open that is the model less a share of the canopy, larger in deep forest,
    fitted to lidar at 20 circuits. Within 25 m of a building it is only the lowest level around, which counts for little
    against open ground nearby. The rules were chosen on Singapore's hills around the lap and Mount Faber.
    """
    share = np.minimum(1, .23 + .028 * ndimage.gaussian_filter(trees, 60 / step))
    # The far ring keeps its woods: no trees are drawn that far away, and its skyline is their tops.
    level = surface if step == FAR else surface - share * ndimage.gaussian_filter(trees, 15 / step)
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


def level_venue(ground, lap, frame):
    """
    Beside a flat lap, what is left of the surface model's roofs and trees is most of the relief. Smoothing it brought the
    ground closer to lidar at Melbourne, Miami and Las Vegas, and took it further away wherever the lap itself climbs.
    """
    off = np.ones((SIZE, SIZE), bool)
    row, column = ((np.round((lap[:, i] - c) / NEAR) + SIZE // 2).astype(int) for i, c in ((1, frame.z), (0, frame.x)))
    off[row, column] = False
    fade = np.clip((300 - ndimage.distance_transform_edt(off) * NEAR) / 150, 0, 1)
    return ground + fade * fade * (3 - 2 * fade) * (ndimage.gaussian_filter(ground, 80 / NEAR) - ground)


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


def reaches(polygon, terrain, frame):
    """A river cut across its course every 50 m, as (piece, terrain level), the level read over 150 m."""
    step, length = 5, 50
    west, north, east, south = polygon.bounds
    corner = (step, 0, west - 4 * step, 0, step, north - 4 * step)
    shape = int((south - north) / step) + 9, int((east - west) / step) + 9
    cells = np.full(shape, -1)
    row, column = np.nonzero(rasterize([polygon], shape, transform=corner, all_touched=True, dtype=np.uint8))
    cells[row, column] = np.arange(len(row))
    pairs = []
    for down, right in ((0, 1), (1, 0), (1, 1), (1, -1)):
        beside = cells[row + down, column + right]
        pairs.append(np.stack([np.arange(len(row)), beside, np.full(len(row), math.hypot(down, right) * step)])[:, beside >= 0])
    a, b, metres = np.concatenate(pairs, 1)
    a, b = a.astype(int), b.astype(int)
    web = coo_array((metres, (a, b)), (len(row), len(row))).tocsr()
    # The distance along the course from one of its ends.
    along = dijkstra(web, False, int(np.argmax(dijkstra(web, False, 0))))
    turn = (along / length).astype(int)
    same = turn[a] == turn[b]
    # An island or a confluence gives several pieces at one distance.
    count, piece = connected_components(coo_array((metres[same], (a[same], b[same])), (len(row), len(row))), False)
    heights = on_grid(terrain, frame, np.column_stack([corner[2] + (column + .5) * step, corner[5] + (row + .5) * step]))
    values = [heights[piece == i] for i in range(count)]
    beside = [{i} for i in range(count)]
    for i, j in {*zip(piece[a[~same]].tolist(), piece[b[~same]].tolist())}:
        beside[i].add(j)
        beside[j].add(i)
    levels = [float(np.percentile(np.concatenate([values[j] for j in near]), 20)) for near in beside]
    # Every cell of the box belongs to the nearest piece, so the edges between them run straight across the water.
    cells[row, column] = piece
    nearest = ndimage.distance_transform_edt(cells < 0, return_distances=False, return_indices=True)
    fields = [[] for _ in range(count)]
    for field, i in shapes(cells[tuple(nearest)].astype(np.int32), transform=corner):
        fields[int(i)].append(shapely.geometry.shape(field))
    fields = shapely.coverage_simplify([shapely.MultiPolygon(f) for f in fields], 15)
    return [(cut, level) for cut, level in zip(shapely.intersection(fields, polygon), levels) if cut.area > 0]


def settle(shapes, levels, flows, wholes, seas, sea, square, near):
    """
    Water levels that never rise downstream. The way down is found by flooding from the sea and from the edge of the map.
    Where the terrain is lower upstream in the same river, a bridge, a bank or a roof is in the way: the river cuts through.
    Lakes keep their own level, and connected waters share one only when they are close to it already.
    """
    first, second = shapely.STRtree(shapes).query(shapes, 'dwithin', 1)
    beside = [[] for _ in shapes]
    for i, j in zip(first.tolist(), second.tolist()):
        if i != j:
            beside[i].append(j)
    outlets = shapely.distance(np.array(shapes), square.exterior) < 1
    below, order = {i: None for i in range(len(shapes)) if wholes[i] in seas or outlets[i]}, []
    queue = [(levels[i], i) for i in below]
    heapq.heapify(queue)
    # Water without an outlet drains to its own lowest point.
    for lowest in [None, *sorted(range(len(shapes)), key=lambda i: levels[i])]:
        if lowest is not None and lowest not in below:
            below[lowest] = None
            queue.append((levels[lowest], lowest))
        while queue:
            level, i = heapq.heappop(queue)
            order.append(i)
            for j in beside[i]:
                if j not in below:
                    below[j] = i
                    heapq.heappush(queue, (max(level, levels[j]), j))
    out = list(levels)
    for i in reversed(order):
        down = below[i]
        if down is not None and flows[down] and (wholes[i] == wholes[down] or out[down] - out[i] < near):
            out[down] = min(out[down], max(sea, out[i]))
    for i in order:
        if below[i] is not None and wholes[i] not in seas:
            step = out[i] - out[below[i]]
            if -1 <= step < .5 if flows[i] else 0 <= step < near:
                out[i] = out[below[i]]
    return out


def bake_water(frame, ground, terrain, sea, lap, road, rough):
    """
    Level water bodies cut into the ground grid, and the vector layer. Ground is changed in place. Terrain is the ground
    before any filter, which would smear the banks over a river. Road is the height of the lap in the same frame.
    """
    # Past the outermost nodes, so that they fall inside.
    reach = HALF + 2 * NEAR
    square = shapely.box(frame.x - reach, frame.z - reach, frame.x + reach, frame.z + reach)
    ocean, still, pools, streams = [], [], [], []
    points = shapely.STRtree(shapely.points(lap))

    def beside_road(shape, level):
        """Land within 150 m of the lap is drawn blended towards the road, whose height is not that of the map. So is water."""
        near = points.query(shape, 'dwithin', 150)
        far = np.clip((shapely.distance(shape, points.geometries[near]) - 10) / 140, 0, 1)
        lowered = min([level, *(road[near] - .5 + far * far * (3 - 2 * far) * (level - road[near] + .5))])
        return max(lowered, min(level, sea))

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
            still += [(p, tags['subtype'] in ('river', 'stream', 'canal'), kind) for p in polygons(clipped)]
        elif 'LineString' in clipped.geom_type and not source.get('tunnel') and (tags.get('level') or 0) >= 0:
            streams.append((clipped, kind, source.get('width')))
    ocean = shapely.union_all(ocean)
    courses = shapely.union_all([line for line, *_ in streams])
    parts = [(p, 'sea', sea, i) for i, p in enumerate(polygons(ocean)) if not p.is_empty]
    seas = range(len(parts))
    taken = ocean
    for polygon, flows, kind in sorted(still, key=lambda s: -s[0].area):
        # Some rivers are only 'water' on the map. A line runs down their length.
        flows = flows or kind == 'water' and courses.intersection(polygon).length > .3 * polygon.length
        for part in polygons(polygon.difference(taken)):
            if part.area < 60:
                continue
            if flows:
                parts += [(cut, 'river', level, len(parts)) for cut, level in reaches(part, terrain, frame)]
                continue
            nodes = inside([part], NEAR, frame)
            # GLO-30 itself holds water of a hectare. The filter would take off the trees around it.
            under = terrain if rough and part.area > 1e4 else ground
            values = under[nodes] if nodes.sum() > 4 else on_grid(under, frame, part.exterior.coords)
            parts.append((part, 'lake', float(np.percentile(values, 20)), len(parts)))
        taken = taken.union(polygon)
    lowered = lambda i, level: level if i in seas else beside_road(parts[i][0], level)
    levels = [lowered(i, max(sea, p[2]) if rough else p[2]) for i, p in enumerate(parts)]
    levels = settle([p[0] for p in parts], levels, [p[1] == 'river' for p in parts], [p[3] for p in parts], seas, sea, square, 3 if rough else .5)
    reach = {}
    for i, (shape, kind, _, whole) in enumerate(parts):
        reach.setdefault((whole, kind, round(lowered(i, levels[i]), 1)), []).append(shape)
    bodies = [(p, kind, level) for (_, kind, level), pieces in reach.items() for p in polygons(shapely.union_all(pieces))]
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
    if rough:
        # Trees taken off a valley by the filter must not leave its water on a dyke. The surface model is as high as land gets.
        away, nearest = ndimage.distance_transform_edt(~wet, return_indices=True)
        bank = ground[tuple(nearest)] + .3 - .03 * away * NEAR
        ground[:] = np.where(wet, ground, np.maximum(ground, np.minimum(terrain, bank)))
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
            level = np.minimum.accumulate([beside_road(shapely.Point(p), v) for p, v in zip(line.coords, on_grid(ground, frame, line.coords))])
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


def modelled(frame, shapes):
    """Roof height of each footprint from a satellite model, NaN where it has none."""
    if frame.key in GLOBFP:
        others, heights = globfp(frame)
        a, b = shapely.STRtree(others).query(shapes, 'intersects')
        shared = shapely.area(shapely.intersection(np.array(shapes)[a], others[b]))
        total = np.bincount(a, shared, len(shapes))
        return np.where(total > .3 * shapely.area(shapes), np.bincount(a, shared * heights[b], len(shapes)) / np.maximum(total, 1e-9), np.nan)
    out = np.full(len(shapes), np.nan)
    if frame.key in OPEN_BUILDINGS:
        roofs, step = open_buildings(frame), 2.5
        for i, shape in enumerate(shapes):
            west, north, east, south = shape.bounds
            x, z = np.meshgrid(np.arange(west + step / 2, east, step), np.arange(north + step / 2, south, step))
            hit = shapely.contains_xy(shape, x, z)
            row, column = (((v[hit] - c) / step + len(roofs) // 2).astype(int) for v, c in ((z, frame.z), (x, frame.x)))
            within = (np.minimum(row, column) >= 0) & (np.maximum(row, column) < len(roofs))
            if within.sum() > 2:
                out[i] = np.percentile(roofs[row[within], column[within]], 65)
    return np.where(out < 1.5, np.nan, out)


def calibrated(model, truth, usual):
    """
    The model's heights scaled to those known here. Models press heights together, so the factor goes by height. Tested on
    buildings held back in 600 m blocks, this cut Google's error by 5% to 45%.
    """
    both = ~np.isnan(model) & ~np.isnan(truth)
    at, factor = [], []
    for low, high in ((0, 5), (5, 10), (10, 20), (20, 40), (40, 1000)):
        group = both & (model >= low) & (model < high)
        if group.sum() >= 40:
            at.append(np.median(model[group]))
            factor.append(np.median(truth[group] / model[group]))
    return model * (np.interp(model, at, factor) if at else usual)


def top(tags):
    floors = number(tags.get('num_floors'))
    return number(tags.get('height')) or (floors * 3.2 + 1 if floors else 0)


def bake_buildings(frame, route, razed):
    """Footprints with a height each, and where that height came from. The route is the lap where it is not in a tunnel."""
    # A part without a height says no more than the outline of its building.
    parts = [(g, t) for g, t in overture(frame, 'building_part', HALF) if not t.get('is_underground') and top(t)]
    parted = {}
    for part in parts:
        parted.setdefault(part[1].get('building_id'), []).append(part)
    rows, images, lane = [], [], route.buffer(8)
    # One building may be several outlines, some of them far away.
    square = shapely.box(frame.x - HALF, frame.z - HALF, frame.x + HALF, frame.z + HALF)
    for geometry, tags in overture(frame, 'building', HALF) + parts:
        if tags.get('is_underground') or geometry.intersects(razed):
            continue
        if own := parted.get(tags.get('id')):
            standing = shapely.union_all([g for g, t in own if not (number(t.get('min_height')) or number(t.get('min_floor')))])
            if standing.area > .6 * geometry.area:
                continue
            # Often only the towers are parts. The rest is as high as the building is said to be when none of them is.
            geometry = geometry.difference(standing).buffer(-1, join_style='mitre').buffer(1, join_style='mitre')
            if max(top(t) for _, t in own) > .9 * top(tags):
                tags = {**tags, 'height': None, 'num_floors': None}
        kind, group = tags.get('class') or '', tags.get('subtype') or ''
        name = ('roof' if kind in ('roof', 'carport') else 'stand' if kind in ('grandstand', 'stadium', 'bleachers')
                else 'apartments' if kind in ('apartments', 'dormitory') else 'house' if group == 'residential'
                else 'outbuilding' if group in ('outbuilding', 'agricultural') else 'industrial' if group == 'industrial'
                else 'religious' if group == 'religious' else 'commercial' if group in ('commercial', 'entertainment') or kind == 'hotel'
                else 'civic' if group in ('civic', 'education', 'medical', 'transportation', 'service', 'military') else 'other')
        floors = number(tags.get('num_floors'))
        mapped = number(tags.get('height'))
        origin = next((s['dataset'] for s in tags['sources'] if s.get('property') == '/properties/height'), tags['sources'][0]['dataset'])
        image = mapped if mapped and 'Microsoft' in origin else math.nan
        height, source = (mapped, 1) if mapped and math.isnan(image) else (floors * 3.2 + 1, 2) if floors else (None, 4)
        low = number(tags.get('min_height')) or (number(tags.get('min_floor')) or 0) * 3.2
        if low < 5 and geometry.intersects(route):
            # A machine that saw a building here saw a stand, a lorry or the road itself. What people drew bridges the lap
            # when it is small.
            if tags['sources'][0]['dataset'].startswith(('Microsoft', 'Google', 'doi')):
                continue
            low = 5.5 if geometry.area < 3000 else low
        if low < 5:
            geometry = geometry.difference(lane)
        roof = tags.get('roof_shape') or ''
        roof = ROOFS.index({'half_hipped': 'hipped', 'onion': 'dome', 'round': 'dome', 'gambrel': 'gabled', 'mansard': 'hipped'}.get(roof, roof if roof in ROOFS else 'unknown'))
        for p in polygons(geometry):
            p = shapely.simplify(p, .4)
            if p.area >= 20 and p.geom_type == 'Polygon' and p.intersects(square):
                rows.append([p, height, low, source, KINDS.index(name), roof])
                images.append(image)
    # Lidar gives 1.45 times the heights of Microsoft's image model at Spa, 1.42 at Magny-Cours and 1.58 at Monaco.
    known = np.array([math.nan if r[1] is None else r[1] for r in rows])
    images = np.maximum(2.5, calibrated(np.array(images), known, 1.4))
    roofs = calibrated(modelled(frame, [r[0] for r in rows]), known, 1)
    for row, *models in zip(rows, images, roofs):
        guess = next((float(m) for m in models if not math.isnan(m)), None)
        if row[1] is None and guess and KINDS[row[4]] != 'roof':
            row[1], row[3] = max(2.5, guess, row[2] + 1), 3
    for name, lon, lat, height, *_ in LANDMARKS.get(frame.key, []):
        point = shapely.Point(*frame.local(lon, lat))
        found = min(rows, key=lambda r: (r[0].distance(point), -(r[1] or 0)))
        if found[0].distance(point) > 40 and frame.key in GLOBFP:
            # The map does not have this building at all.
            found = [min((p for s in globfp(frame)[0] for p in polygons(s)), key=point.distance), None, 0, 1, 0, 0]
            rows.append(found)
        if found[0].distance(point) > 40:
            sys.exit(f'{frame.key}: no footprint for {name}')
        found[1], found[3] = height, 1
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
                # A hall or a podium is not as high as the towers around it.
                rule = min(rule, 14) if area[i] > 4000 else rule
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


def bake_roads(frame, lap, razed):
    square = shapely.box(frame.x - HALF, frame.z - HALF, frame.x + HALF, frame.z + HALF).difference(razed)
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


def join(ground, distant, wet, frame):
    """
    The near ring runs into the far one over its last 320 m. Its water stays level to the edge, between its own banks, and
    the far nodes on it take its level. Both are changed in place.
    """
    middle, every = slice(SIZE // 2 - HALF // FAR, SIZE // 2 + HALF // FAR + 1), slice(None, None, FAR // NEAR)
    distant[middle, middle] = np.where(wet[every, every], ground[every, every], distant[middle, middle])
    x, z = frame.nodes(NEAR)
    inward = HALF - np.maximum(abs(x - frame.x), abs(z - frame.z))
    away = ndimage.distance_transform_edt(~wet)
    fade = np.clip(1 - inward / 320, 0, 1) * np.clip((away - 2) / 3, 0, 1)
    rim = on_grid(np.round(distant), frame, np.column_stack([x.ravel(), z.ravel()]), FAR).reshape(SIZE, SIZE)
    ground += fade * (rim - ground)


def curvature(frame):
    """How far the ground drops below the near ring's plane, with standard refraction."""
    x, z = frame.nodes(FAR)
    d2 = (x - frame.x)**2 + (z - frame.z)**2
    return np.maximum(0, d2 - HALF**2) * .87 / (2 * 6371000)


def bake(key, track):
    frame, out = Frame(key), Path('public/geo') / key
    out.mkdir(parents=True, exist_ok=True)
    lap = np.column_stack([track['x'], track['z']])
    zoom = 12 if key in ARCHIVE else finest(frame, 14)
    surveys = [name for name, survey in SURVEYS.items() if key in survey['near'] + survey['far']]
    if zoom > 12 and not any(key in SURVEYS[name]['near'] for name in surveys):
        sys.exit(f'{key}: credit the survey behind its terrain in src/geo/surveys.json (https://mapterhorn.com/attribution)')
    sea = SEA_LEVEL.get(key, 0)
    terrain, distant = heights(frame, NEAR, zoom, sea), heights(frame, FAR, 12, sea)
    ground = terrain.copy()
    cover = np.vectorize(lambda c: COVER.get(c, 0), otypes=[np.uint8])(worldcover(frame, NEAR))
    far_codes = worldcover(frame, FAR)
    far_cover = np.vectorize(lambda c: COVER.get(c, WATER if c == 0 else 0), otypes=[np.uint8])(far_codes)
    trees = canopy(frame)
    trees[(trees == 255) | (trees < 2)] = 0
    razed = shapely.MultiPoint(lap).convex_hull.buffer(20) if key in RAZED else shapely.Polygon()
    roads = bake_roads(frame, lap, razed)
    # Only Monaco's lap runs through a tunnel. One under any other lap is another road.
    tunnels = shapely.MultiLineString([np.reshape(r[3:], (-1, 2)) for r in roads['roads'] if r[2] & 2 and key == 'monaco']).buffer(12)
    buildings = bake_buildings(frame, shapely.LinearRing(lap).difference(tunnels), razed.buffer(80))
    built = inside([r[0] for r in buildings], NEAR, frame)
    trees[built] = 0
    if zoom == 12:
        ground = bare_earth(ground, NEAR, trees.astype(float), built)
        distant = bare_earth(distant, FAR, np.where(far_cover == FOREST, 12., 0), far_cover == BUILT)
        if np.ptp(track['y']) < 8:
            ground = level_venue(ground, lap, frame)
    profile = np.array(track['y'])
    road = profile + np.median(on_grid(ground, frame, lap) - profile)
    water, wet = bake_water(frame, ground, terrain, sea, lap, road, zoom == 12)
    distant = np.where((far_cover == WATER) & (abs(distant - sea) < 4), sea, distant) - curvature(frame)
    join(ground, distant, wet, frame)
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
    for name, data in (('water.json', water), ('roads.json', roads)):
        (out / name).write_text(json.dumps(data, separators=(',', ':')) + '\n')
    edge = np.arange(-HALF + NEAR / 2, HALF, NEAR)
    image = sample(frame, 'imagery', 13, *np.meshgrid(frame.x + edge, frame.z + edge))
    Image.fromarray(np.nan_to_num(image).clip(0, 255).astype(np.uint8)).save(out / 'ground.webp', quality=80, method=6)
    # The lap's own profile stays as it is; the median difference puts the land around it at the same height.
    difference = on_grid(ground, frame, lap) - profile
    offset = float(np.median(difference))
    entry = {
        'centre': [frame.x, frame.z], 'seaLevel': sea, 'offset': round(offset, 2),
        'near': {'base': base}, 'far': {'base': far_base},
        'terrain': 'GLO-30' if zoom == 12 else 'DTM',
        'sources': [*surveys, 'Copernicus GLO-30', 'ESA WorldCover 2021', 'Meta / WRI CHMv2', f'Overture {OVERTURE}',
                    *(['IGN LiDAR HD building heights'] if key in LIDAR_BUILDINGS else []),
                    *(['Google Open Buildings 2.5D Temporal'] if key in OPEN_BUILDINGS else []), *(['3D-GloBFP'] if key in GLOBFP else [])],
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
    subprocess.run(['bun', '-e', "await Bun.write('public/geo/CREDITS.txt', require('./src/geo/credits').geoCreditsText())"], check=True)
