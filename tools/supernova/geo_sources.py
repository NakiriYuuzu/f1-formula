"""Open geodata in a circuit's survey metres (x east, z south): the frame, cached downloads and samplers."""
import hashlib
import json
import math
import os
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from pathlib import Path

import numpy as np
import pyarrow.parquet as pq
import rasterio
import requests
import shapely
from PIL import Image
from rasterio.enums import Resampling
from rasterio.transform import from_origin
from rasterio.vrt import WarpedVRT
from scipy.ndimage import map_coordinates

AGENT = 'geodata-bake/1.0'
os.environ.update(AWS_NO_SIGN_REQUEST='YES', GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR', GDAL_HTTP_USERAGENT=AGENT)
CACHE = Path.home() / '.cache' / 'f1-geo'
MERCATOR = 6378137
WORLD = math.pi * MERCATOR
SIZE = 769
NEAR, FAR = 10, 80
OVERTURE = '2026-12-16.0'
client = requests.Session()
client.headers['User-Agent'] = AGENT
projections = json.loads(Path('tools/supernova/projections.json').read_text())
origins = json.loads(Path('src/supernova/circuit/earth.json').read_text())


class Frame:
    def __init__(self, key):
        p, o = projections[key], origins[key]
        self.key, self.x, self.z = key, o['x'], o['z']
        self.east, self.north, self.scale = p['east'], p['north'], p['scale']

    def mercator(self, x, z):
        return self.east + (x - self.x) * self.scale, self.north - (z - self.z) * self.scale

    def lonlat(self, x, z):
        east, north = self.mercator(x, z)
        return np.degrees(east / MERCATOR), np.degrees(np.arctan(np.sinh(north / MERCATOR)))

    def local(self, lon, lat):
        east, north = np.radians(lon) * MERCATOR, np.arcsinh(np.tan(np.radians(lat))) * MERCATOR
        return self.x + (east - self.east) / self.scale, self.z + (self.north - north) / self.scale

    def nodes(self, step):
        a = (np.arange(SIZE) - SIZE // 2) * step
        return np.meshgrid(self.x + a, self.z + a)

    def box(self, half):
        """West, south, east, north of the square that reaches half metres from the centre."""
        west, south = self.lonlat(self.x - half, self.z + half)
        east, north = self.lonlat(self.x + half, self.z - half)
        return tuple(round(float(v), 5) for v in (west, south, east, north))

    def transform(self, step):
        """Raster transform whose pixel centres are the grid nodes."""
        half = (SIZE / 2) * step
        east, north = self.mercator(self.x - half, self.z - half)
        return from_origin(east, north, step * self.scale, step * self.scale)

    def stamp(self):
        return hashlib.sha1(f'{self.east} {self.north} {self.scale}'.encode()).hexdigest()[:10]


def fetch(path, url):
    """The cached file, or None where the server has none."""
    absent = path.with_suffix('.none')
    if path.exists() or absent.exists():
        return path if path.exists() else None
    path.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(5):
        response = client.get(url, timeout=60)
        if response.ok or response.status_code == 404:
            break
    if response.status_code == 404:
        absent.touch()
        return None
    response.raise_for_status()
    path.write_bytes(response.content)
    return path


def mosaic(layer, zoom, x0, y0, x1, y1):
    """Mapterhorn tiles as one array, NaN where a tile does not exist. Heights in metres, or RGB."""
    def tile(at):
        x, y = at
        folder = '' if layer == 'terrain' else f'{layer}/'
        path = fetch(CACHE / 'mapterhorn' / layer / f'{zoom}-{x}-{y}.webp', f'https://tiles.mapterhorn.com/{folder}{zoom}/{x}/{y}.webp')
        return None if path is None else np.asarray(Image.open(BytesIO(path.read_bytes())).convert('RGB')).astype(np.float32)
    places = [(x, y) for y in range(y0, y1 + 1) for x in range(x0, x1 + 1)]
    out = np.full(((y1 - y0 + 1) * 512, (x1 - x0 + 1) * 512, 1 if layer == 'terrain' else 3), np.nan, np.float32)
    with ThreadPoolExecutor(4) as pool:
        for (x, y), rgb in zip(places, pool.map(tile, places)):
            if rgb is not None:
                part = out[(y - y0) * 512:(y - y0 + 1) * 512, (x - x0) * 512:(x - x0 + 1) * 512]
                part[:] = rgb if layer != 'terrain' else (rgb @ np.float32([256, 1, 1 / 256]) - 32768)[..., None]
    return out


def sample(frame, layer, zoom, x, z):
    """Bilinear samples, from coarser tiles where the zoom does not exist. NaN outside all of them."""
    east, north = frame.mercator(np.asarray(x, float), np.asarray(z, float))
    pixels = 512 * 2**zoom / (2 * WORLD)
    u, v = (east + WORLD) * pixels - .5, (WORLD - north) * pixels - .5
    x0, x1, y0, y1 = int(u.min() // 512), int((u.max() + 1) // 512), int(v.min() // 512), int((v.max() + 1) // 512)
    tiles = mosaic(layer, zoom, x0, y0, x1, y1)
    at = [v - y0 * 512, u - x0 * 512]
    out = np.stack([map_coordinates(tiles[..., c], at, order=1, mode='nearest') for c in range(tiles.shape[2])], -1)
    missing = np.isnan(out[..., 0])
    if zoom > 10 and missing.any():
        out[missing] = sample(frame, layer, zoom - 1, np.asarray(x)[missing], np.asarray(z)[missing]).reshape(-1, out.shape[-1])
    return out[..., 0] if layer == 'terrain' else out


def finest(frame, limit):
    """Highest terrain zoom at the centre, up to limit. Zoom 12 means GLO-30, a surface model."""
    east, north = frame.mercator(frame.x, frame.z)
    for zoom in range(limit, 12, -1):
        n = 2**zoom / (2 * WORLD)
        if not np.isnan(mosaic('terrain', zoom, *[int((east + WORLD) * n), int((WORLD - north) * n)] * 2)).any():
            return zoom
    return 12


def warp(frame, step, urls, resampling, fill):
    """Remote rasters resampled so that each pixel centre is a grid node."""
    name = hashlib.sha1(''.join(urls).encode()).hexdigest()[:10]
    path = CACHE / 'warped' / f'{frame.key}-{step}-{name}-{frame.stamp()}.npy'
    if path.exists():
        return np.load(path)
    out = np.full((SIZE, SIZE), fill, np.uint8)
    for url in urls:
        try:
            source = rasterio.open(f'/vsicurl/{url}')
        except rasterio.errors.RasterioIOError as error:
            if '404' not in str(error) and 'does not exist' not in str(error):
                raise
            continue
        with source, WarpedVRT(source, crs='EPSG:3857', transform=frame.transform(step), width=SIZE, height=SIZE,
                               resampling=resampling, src_nodata=fill, nodata=fill) as view:
            read = view.read(1)
            out = np.where(out == fill, read, out)
    path.parent.mkdir(parents=True, exist_ok=True)
    np.save(path, out)
    return out


def corners(frame, step):
    half = SIZE / 2 * step
    return [frame.lonlat(frame.x + dx * half, frame.z + dz * half) for dx in (-1, 0, 1) for dz in (-1, 0, 1)]


def worldcover(frame, step):
    """ESA WorldCover 2021 class codes, 0 where there is no tile (open sea)."""
    names = {f"{'N' if a >= 0 else 'S'}{abs(a):02d}{'E' if b >= 0 else 'W'}{abs(b):03d}"
             for a, b in ((math.floor(lat / 3) * 3, math.floor(lon / 3) * 3) for lon, lat in corners(frame, step))}
    root = 'https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_'
    return warp(frame, step, [f'{root}{name}_Map.tif' for name in sorted(names)], Resampling.nearest if step == NEAR else Resampling.mode, 0)


def canopy(frame):
    """Meta / WRI canopy height v2, 95th percentile in 10 m, metres. 255 where there is no estimate."""
    keys = set()
    for lon, lat in corners(frame, NEAR):
        x = int((lon + 180) / 360 * 128)
        y = int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * 128)
        keys.add(''.join(str((x >> i & 1) + 2 * (y >> i & 1)) for i in range(6, -1, -1)))
    root = 'https://dataforgood-fb-data.s3.amazonaws.com/forests/v2/global/dinov3_global_chm_v2_ml3_10m_p95/chm/'
    return warp(frame, NEAR, [f'{root}{key}.tif' for key in sorted(keys)], Resampling.bilinear, 255)


def ign(frame, model, x, z):
    """
    IGN LiDAR HD at about 1.5 m, for circuits in or beside France: MNH is height above the ground, MNT the ground.
    NaN outside the survey and beyond 2.56 km from the centre.
    """
    path = CACHE / 'ign' / f'{frame.key}-{model}-{frame.stamp()}.npy'
    half, pixels = 2560, 1700
    if not path.exists():
        out = np.empty((2 * pixels, 2 * pixels), np.float32)
        for row in range(2):
            for column in range(2):
                west, south = frame.lonlat(frame.x + (column - 1) * half, frame.z + row * half)
                east, north = frame.lonlat(frame.x + column * half, frame.z + (row - 1) * half)
                response = client.get('https://data.geopf.fr/wms-r/wms', timeout=120, params={
                    'SERVICE': 'WMS', 'VERSION': '1.3.0', 'REQUEST': 'GetMap', 'STYLES': '', 'CRS': 'EPSG:4326', 'WIDTH': pixels, 'HEIGHT': pixels,
                    'LAYERS': f'IGNF_LIDAR-HD_{model}_ELEVATION.ELEVATIONGRIDCOVERAGE.WGS84G', 'FORMAT': 'image/x-bil;bits=32', 'BBOX': f'{south},{west},{north},{east}'})
                response.raise_for_status()
                out[row * pixels:(row + 1) * pixels, column * pixels:(column + 1) * pixels] = np.frombuffer(response.content, '<f4').reshape(pixels, pixels)
        path.parent.mkdir(parents=True, exist_ok=True)
        np.save(path, np.where(out < -1000, np.nan, out))
    step = half / pixels
    # The request is regular in degrees, the frame in Mercator: under 2 m apart across one 2.56 km quarter.
    return map_coordinates(np.load(path), [(z - frame.z + half) / step - .5, (x - frame.x + half) / step - .5], order=0, cval=np.nan)


def overture(frame, kind, half):
    """Features of one Overture type that touch the square: (geometry in survey metres, properties)."""
    path = CACHE / 'overture' / OVERTURE / f'{frame.key}-{kind}-{half}-{frame.stamp()}.parquet'
    if not path.exists():
        import pyarrow as pa
        from overturemaps import core
        path.parent.mkdir(parents=True, exist_ok=True)
        reader = core.record_batch_reader(kind, frame.box(half), release=OVERTURE)
        pq.write_table(pa.Table.from_batches(list(reader), reader.schema), path)
    rows = pq.read_table(path).to_pylist()
    def move(points):
        return np.column_stack(frame.local(points[:, 0], points[:, 1]))
    return [(shapely.make_valid(shapely.transform(shapely.from_wkb(row.pop('geometry')), move)), row) for row in rows]
