# /// script
# requires-python = ">=3.12,<3.14"
# dependencies = ["mapbox-vector-tile>=2.2", "shapely>=2.1", "numpy>=2", "requests"]
# ///
"""uv run tools/supernova/registration.py [--projections FILE] [--earth FILE] [id...]

Distance (m) from every centre line to the mapped roads of OpenFreeMap: raceway lines where the map has them, and roads of any class. "fit" is the rigid shift that would bring the lap closest to those lines,
which tells an anchor error from a real difference in route. Exits 1 when the anchor of any circuit is off.
"""
import argparse
import gzip
import json
import math
import subprocess
import sys
import tempfile
from pathlib import Path

import mapbox_vector_tile
import numpy as np
import requests
import shapely
from shapely.affinity import affine_transform
from shapely.geometry import shape

parser = argparse.ArgumentParser()
parser.add_argument('--projections', default='tools/supernova/projections.json')
parser.add_argument('--earth', default='src/supernova/circuit/earth.json')
parser.add_argument('ids', nargs='*')
args = parser.parse_args()
projections = json.loads(Path(args.projections).read_text())
origins = json.loads(Path(args.earth).read_text())
cache = Path.home() / '.cache' / 'formula-supernova' / 'vector'
cache.mkdir(exist_ok=True, parents=True)
client = requests.Session()
client.headers.update({'User-Agent': 'circuit-scenery-import/1.0'})
template = client.get('https://tiles.openfreemap.org/planet', timeout=20).json()['tiles'][0]
world = math.pi * 6378137
width = world * 2 / 2**14
with tempfile.TemporaryDirectory() as temporary:
    subprocess.run(['bun', 'tools/supernova/lines.ts', f'{temporary}/lines.json'], check=True)
    lines = json.loads(Path(f'{temporary}/lines.json').read_text())


def download(x, y):
    path = cache / f'{x}-{y}.pbf'
    if not path.exists():
        response = client.get(template.format(z=14, x=x, y=y), timeout=25)
        response.raise_for_status()
        path.write_bytes(response.content)
    data = path.read_bytes()
    return mapbox_vector_tile.decode(gzip.decompress(data) if data.startswith(b'\x1f\x8b') else data,
                                     default_options={'y_coord_down': True})


def roads(key):
    p, o, line = projections[key], origins[key], lines[key]
    left, top = world + p['east'] - o['x'] * p['scale'], world - p['north'] - o['z'] * p['scale']
    raceway, every = [], []
    for tx in range(int((left + min(line['x']) * p['scale']) / width), int((left + max(line['x']) * p['scale']) / width) + 1):
        for ty in range(int((top + min(line['z']) * p['scale']) / width), int((top + max(line['z']) * p['scale']) / width) + 1):
            tile = download(tx, ty)
            layer = tile.get('transportation', {'extent': 4096, 'features': []})
            k = width / layer['extent'] / p['scale']
            for f in layer['features']:
                kind = f['properties'].get('class')
                if kind in ('rail', 'transit', 'path', 'track', 'ferry', 'aerialway', 'pier') or 'LineString' not in f['geometry']['type']:
                    continue
                way = affine_transform(shape(f['geometry']), [k, 0, 0, k, (tx * width - left) / p['scale'], (ty * width - top) / p['scale']])
                every.append(way)
                if kind == 'raceway':
                    raceway.append(way)
    return raceway, every


def measure(points, ways):
    if not ways:
        return None
    parts = [np.array(line.coords) for way in ways for line in shapely.get_parts(way)]
    segments = shapely.linestrings(np.concatenate([np.stack([p[:-1], p[1:]], 1) for p in parts]))
    tree = shapely.STRtree(segments)

    def at(dx, dz):
        moved = shapely.points(points + [dx, dz])
        return shapely.distance(moved, segments[tree.nearest(moved)])
    cost = lambda d: np.minimum(d, 12).sum()
    best = (cost(at(0, 0)), 0., 0.)
    for step in (6, 2, .5):
        x, z = best[1:]
        for i in range(-4, 5):
            for j in range(-4, 5):
                best = min(best, (cost(at(x + i * step, z + j * step)), x + i * step, z + j * step))
    d, fitted = at(0, 0), at(*best[1:])
    return np.median(d), np.percentile(d, 95), best[1], best[2], np.median(fitted)


failed = []
print(f'{"":14}{"raceway: median    p95   fit x, z -> median":>46}{"any road: median    p95   fit x, z -> median":>50}')
for key in args.ids or projections:
    points = np.c_[lines[key]['x'], lines[key]['z']][::3]
    row = [measure(points, ways) for ways in roads(key)]
    print(f'{key:14}' + ''.join(f'{"none":>46}    ' if r is None else f'{r[0]:20.2f}{r[1]:7.1f}{r[2]:7.1f},{r[3]:5.1f} ->{r[4]:5.2f}   ' for r in row), flush=True)
    # Judge by the lines that describe the lap: a raceway the lap follows, otherwise the streets it uses.
    r = row[0] if row[0] is not None and row[0][4] < 3 else row[1]
    if r[4] < 1.5 and math.hypot(r[2], r[3]) > 4:
        failed.append(key)
if failed:
    sys.exit('Anchor off: ' + ', '.join(failed))
