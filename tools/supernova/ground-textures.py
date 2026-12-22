"""Bakes public/supernova/ground.webp and ground-relief.webp from CC0 photographs of ground.

uv run --with pillow --with numpy python -I tools/supernova/ground-textures.py

One tile per kind of ground, from top to bottom in the order of LAYERS, and the canopy of a wood, which is computed.
src/supernova/circuit/landMaps.ts repeats the order.
The colours of every tile are scaled to the same mean, linear .2140: the map of the land gives the colour, the tile only how it
varies. The relief holds the slope to the right and up in red and green, 128 for level, and the height in blue.
"""
import io
import sys
import urllib.request
import zipfile
from pathlib import Path

import numpy as np
from PIL import Image

SIZE = 512
MEAN = .214
CACHE = Path.home() / '.cache' / 'f1-ground'
OUT = Path(__file__).resolve().parents[2] / 'public' / 'supernova'
# Kind, source, id. The licence of both sites is CC0 1.0.
LAYERS = [
    ('turf', 'ambientcg', 'Grass004'),
    ('meadow', 'polyhaven', 'leafy_grass'),
    ('forest floor', 'polyhaven', 'forest_leaves_04'),
    ('soil', 'polyhaven', 'farm_soil'),
    ('dirt', 'polyhaven', 'gravel_ground_01'),
    ('sand', 'polyhaven', 'sand_03'),
    ('rock', 'polyhaven', 'rock_face_03'),
    ('paved', 'polyhaven', 'asphalt_04'),
    ('gravel', 'polyhaven', 'gravel_floor_03'),
]


def fetch(url, path):
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        request = urllib.request.Request(url, headers={'User-Agent': 'asset-fetch/1.0'})
        path.write_bytes(urllib.request.urlopen(request, timeout=120).read())
    return path.read_bytes()


def photographs(source, name):
    """Colour, slope and height."""
    if source == 'ambientcg':
        file = zipfile.ZipFile(io.BytesIO(fetch(f'https://ambientcg.com/get?file={name}_1K-JPG.zip', CACHE / name / 'maps.zip')))
        data = [file.read(f'{name}_1K-JPG_{part}.jpg') for part in ('Color', 'NormalGL', 'Displacement')]
    else:
        base = f'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/{name}/{name}'
        data = [fetch(f'{base}_{part}_1k.jpg', CACHE / name / f'{part}.jpg') for part in ('diff', 'nor_gl', 'disp')]
    modes = ['RGB', 'RGB', 'L']
    return [Image.open(io.BytesIO(d)).convert(m).resize((SIZE, SIZE), Image.Resampling.LANCZOS) for d, m in zip(data, modes)]


def linear(c):
    return np.where(c <= .04045, c / 12.92, ((c + .055) / 1.055) ** 2.4)


def encoded(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= .0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - .055)


def blurred(c, radius):
    """Mean around each pixel of a tiling picture."""
    spectrum = np.fft.rfft2(c, axes=(0, 1))
    y, x = np.fft.fftfreq(c.shape[0])[:, None], np.fft.rfftfreq(c.shape[1])[None]
    weight = np.exp(-2 * (np.pi * radius) ** 2 * (x * x + y * y))
    return np.fft.irfft2(spectrum * (weight[..., None] if c.ndim == 3 else weight), s=c.shape[:2], axes=(0, 1))


def canopy():
    """A wood from above, 64 m across: every crown a dome with its own green, dark where none reaches."""
    random = np.random.default_rng(7)
    y, x = (np.mgrid[:SIZE, :SIZE] + .5) * 64 / SIZE
    height, tint = np.zeros((SIZE, SIZE)), np.full((SIZE, SIZE, 3), .25)
    for _ in range(330):
        a, b, r = random.uniform(0, 64), random.uniform(0, 64), random.uniform(1.9, 4.3)
        dx, dy = (x - a + 32) % 64 - 32, (y - b + 32) % 64 - 32
        angle = np.arctan2(dy, dx)
        d = np.hypot(dx, dy) / (r * (1 + .1 * np.sin(5 * angle + a) + .07 * np.sin(9 * angle + b)))
        dome = r * .9 * np.sqrt(np.clip(1 - d * d, 0, 1)) + random.uniform(0, 1.6)
        inside = (d < 1) & (dome > height)
        height[inside] = dome[inside]
        green = random.uniform(.72, 1.35) * np.array([random.uniform(.85, 1.25), 1, random.uniform(.75, 1.1)])
        tint[inside] = green * (1 - .45 * d[inside, None] ** 3)
    # Twigs and leaves: noise that tiles.
    leaves = np.zeros((SIZE, SIZE))
    for size, share in ((1.2, 1.), (.55, .8), (.3, .6)):
        grain = blurred(random.normal(size=(SIZE, SIZE)), size * SIZE / 128)
        leaves += share * grain / grain.std()
    height += .16 * leaves
    tint = np.maximum(tint * (1 + .16 * leaves[..., None]), .02)
    step = 2 * 64 / SIZE
    right = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) / step
    up = (np.roll(height, 1, 0) - np.roll(height, -1, 0)) / step
    length = np.sqrt(1 + right ** 2 + up ** 2)
    return tint, np.dstack([.5 - .5 * right / length, .5 - .5 * up / length, height / height.max()])


colours, reliefs = [], []
for kind, source, name in LAYERS:
    colour, normal, height = photographs(source, name)
    c = linear(np.asarray(colour) / 255.)
    # Large patches would show how the tile repeats: keep a third of them.
    patches = np.maximum(blurred(c, SIZE / 9), .001)
    c *= (c.mean((0, 1)) / patches) ** .67
    colours.append(encoded(c * (MEAN / c.mean((0, 1)))))
    n = np.asarray(normal) / 255.
    h = np.asarray(height) / 255.
    h -= blurred(h, SIZE / 9)
    low, high = np.percentile(h, [1, 99])
    reliefs.append(np.dstack([n[..., 0], n[..., 1], np.clip((h - low) / (high - low), 0, 1)]))
    print(kind, name, 'spread of light', round(float((c.mean(2) / c.mean()).std()), 3))
tint, relief = canopy()
colours.append(encoded(tint * (MEAN / tint.mean((0, 1)))))
reliefs.append(np.clip(relief, 0, 1))
for name, tiles in (('ground', colours), ('ground-relief', reliefs)):
    path = OUT / f'{name}.webp'
    Image.fromarray((np.concatenate(tiles) * 255 + .5).astype(np.uint8)).save(path, quality=86, method=6)
    print(path.name, path.stat().st_size, 'bytes', file=sys.stderr)
