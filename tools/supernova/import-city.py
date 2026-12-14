# /// script
# dependencies = ["mapbox-vector-tile>=2.2", "shapely>=2.1", "pillow>=11", "requests"]
# ///
"""uv run tools/supernova/import-city.py. Coordinates are local metres, east and south positive."""
import gzip
import json
import math
from pathlib import Path

import mapbox_vector_tile
import requests
from PIL import Image, ImageDraw
from shapely import box, get_parts, union_all
from shapely.geometry import shape
from shapely.affinity import affine_transform

cache = Path.home() / '.cache' / 'formula-supernova' / 'vector'
cache.mkdir(exist_ok=True, parents=True)
out = Path('public/supernova/city')
out.mkdir(exist_ok=True)
projections = json.loads(Path('tools/supernova/projections.json').read_text())
maps = json.loads(Path('src/supernova/circuit/earth.json').read_text())
client = requests.Session()
client.headers.update({'User-Agent': 'FormulaSupernova/2025.1 (offline circuit scenery importer)'})
template = client.get('https://tiles.openfreemap.org/planet', timeout=20).json()['tiles'][0]
world = math.pi * 6378137
width = world * 2 / 2**14


def download(x, y):
    path = cache / f'{x}-{y}.pbf'
    if not path.exists():
        response = client.get(template.format(z=14, x=x, y=y), stream=True, timeout=25)
        response.raise_for_status()
        data = response.raw.read()
        if sum(p.stat().st_size for p in cache.glob('*.pbf')) + len(data) > 50_000_000:
            raise RuntimeError('Offline tile limit reached')
        path.write_bytes(data)
    data = path.read_bytes()
    return mapbox_vector_tile.decode(gzip.decompress(data) if data.startswith(b'\x1f\x8b') else data,
                                     default_options={'y_coord_down': True})


def generate(key, projection):
    origin = maps[key]
    scale = projection['scale']
    left = world + projection['east'] - origin['x'] * scale
    top = world - projection['north'] - origin['z'] * scale
    b = projection['bounds']
    area = box(b['minX'] - 330, b['minZ'] - 330, b['maxX'] + 330, b['maxZ'] + 330)
    xmin, zmin, xmax, zmax = area.bounds
    polygons = {}
    surface = Image.new('L', (2048, 2048))
    draw = ImageDraw.Draw(surface)

    def uv(points):
        return [(1024 + (x - origin['x']) / 2, 1024 + (z - origin['z']) / 2) for x, z in points]

    for tx in range(math.floor((left + xmin * scale) / width), math.floor((left + xmax * scale) / width) + 1):
        for ty in range(math.floor((top + zmin * scale) / width), math.floor((top + zmax * scale) / width) + 1):
            tile = download(tx, ty)
            for layer in ['water', 'transportation', 'building']:
                if layer not in tile:
                    continue
                step = width / tile[layer]['extent']
                for feature in tile[layer]['features']:
                    props = feature['properties']
                    if props.get('hide_3d') or props.get('brunnel') == 'tunnel':
                        continue
                    geom = affine_transform(shape(feature['geometry']), [step / scale, 0, 0, step / scale,
                        (tx * width - left) / scale, (ty * width - top) / scale])
                    if not area.intersects(geom):
                        continue
                    if layer == 'building':
                        # The tile encoder groups unrelated buildings by height. A single touching
                        # ring can invalidate the collection without invalidating its members.
                        for part in get_parts(geom):
                            if part.area > 35 and area.intersects(part):
                                polygons.setdefault(props.get('render_height') or 6, []).append(part if part.is_valid else part.buffer(0))
                    elif layer == 'water':
                        for part in get_parts(geom):
                            if part.geom_type == 'Polygon':
                                draw.polygon(uv(part.exterior.coords), 255)
                                for hole in part.interiors:
                                    draw.polygon(uv(hole.coords), 0)
                    else:
                        road = props.get('class')
                        if road not in ('motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service'):
                            continue
                        for line in get_parts(geom):
                            if line.geom_type == 'LineString':
                                draw.line(uv(line.coords), 128, width={'service': 2, 'minor': 3, 'motorway': 7}.get(road, 5))
    buildings = []
    for height, pieces in polygons.items():
        for part in get_parts(union_all(pieces)):
            if part.geom_type != 'Polygon' or part.area < 90 or not area.contains(part.centroid):
                continue
            ring = part.simplify(.8).exterior.coords[:-1]
            buildings.append([round(height, 1), *[round(n, 1) for pair in ring for n in pair]])
    (out / f'{key}.json').write_text(json.dumps(buildings, separators=(',', ':')) + '\n')
    surface.save(out / f'{key}.png', optimize=True)
    print(key, len(buildings), flush=True)


for key, projection in projections.items():
    generate(key, projection)
