"""uv run --with numpy --with pillow --with scipy python tools/supernova/road-scans.py <folder of the scans>

Cuts seamless tiles of the road out of CC0 surface scans (public/supernova/CREDITS.txt) and writes them to public/supernova/road.
One grey JPEG per tile, 1024 x 2048: above how bright each place is, as the root of a quarter of its share of the mean; below how high
it lies, from -REACH to +REACH mm. The renderer makes slopes and mip levels of it (src/supernova/render/roadInputs.ts).

Brightness is relative because the scans are not calibrated: the published albedo is in wgsl/road.wgsl. What is wider than a hand is
taken out of both, or the tile would show from afar as a grid. The heights come from the normal map, since the height map has only a
dozen steps between the stones.
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

SIZE, OVER = 1024, 128
OUT = Path('public/supernova/road')

# name: folder, metres the scan is wide, first column and row of the cut, its edge (texels), repeats in the tile, REACH (mm)
TILES = {
    'worn': ('asphalt_pit_lane', 2, 600, 500, 1024, 1, 1.6),
    'laid': ('asphalt_track', 2, 300, 300, 1024, 1, 1.0),
    'gravel': ('gravel_floor_02', 2, 300, 300, 1024, 1, 8.0),
    # Between the joints and the anchors of the wall.
    'concrete': ('concrete_wall_009', 1.8, 1040, 706, 400, 2, 0.6),
}


def picture(folder, kind, mode):
    return np.asarray(Image.open(next(Path(sys.argv[1], folder).glob(f'*_{kind}_2k.jpg'))).convert(mode), np.float32) / 255


def seam(cost):
    """The cheapest way down through the overlap, as the column of every row."""
    total = cost.copy()
    for y in range(1, len(total)):
        total[y] += ndimage.minimum_filter1d(total[y - 1], 3, mode='nearest')
    x = [int(total[-1].argmin())]
    for y in range(len(total) - 2, -1, -1):
        low = max(0, x[-1] - 1)
        x.append(low + int(total[y, low:x[-1] + 2].argmin()))
    return np.array(x[::-1])


def closed(maps, size, over):
    """Lays the right end of the cut over its left end along the best seam, for every map alike, then the same downwards."""
    for _ in range(2):
        left, right = maps[:, :, :over], maps[:, :, size:size + over]
        way = ndimage.gaussian_filter1d(seam((((left - right) / maps.std((1, 2), keepdims=True)) ** 2).sum(0)).astype(np.float32), 2)
        share = np.clip((np.arange(over)[None] - way[:, None]) / 3 + .5, 0, 1)
        maps = np.concatenate([right * (1 - share) + left * share, maps[:, :, over:size]], 2)
        maps = maps.transpose(0, 2, 1)
    return maps


def integrated(across, down, wide):
    """Heights whose slopes these are, without anything wider than `wide` texels."""
    n = len(across)
    k, j = np.meshgrid(np.fft.fftfreq(n), np.fft.fftfreq(n))
    square = k ** 2 + j ** 2
    square[0, 0] = 1
    waves = -1j * (k * np.fft.fft2(across) + j * np.fft.fft2(down)) / (2 * np.pi * square)
    keep = (square * wide ** 2) ** 2
    waves *= keep / (1 + keep)
    waves[0, 0] = 0
    return np.fft.ifft2(evened(waves, np.sqrt(square) * n)).real


def evened(waves, ring):
    """The normal maps have lost most of the short waves along one diagonal, all four of them the same one, and what is left
    lies in strokes. Every direction gets the mean power of its wavelength."""
    ring = ring.round().astype(int)
    power = ndimage.gaussian_filter(np.abs(waves) ** 2, 8, mode='wrap')
    mean = np.bincount(ring.ravel(), power.ravel()) / np.maximum(1, np.bincount(ring.ravel()))
    return waves * np.clip(np.sqrt(mean[ring] / np.maximum(power, 1e-20)), .4, 3)


OUT.mkdir(exist_ok=True)
for name, (folder, metres, x, y, size, repeats, reach) in TILES.items():
    over = OVER * size // SIZE
    cut = np.s_[y:y + size + over, x:x + size + over]
    color = picture(folder, 'diff', 'RGB')[cut]
    light = np.where(color <= .04045, color / 12.92, ((color + .055) / 1.055) ** 2.4) @ np.float32([.2126, .7152, .0722])
    normal = picture(folder, 'nor_gl', 'RGB')[cut] * 2 - 1
    up = np.maximum(normal[..., 2], .1)
    open_sky = picture(folder, 'ao', 'L')[cut]
    light, across, down, open_sky = closed(np.stack([light, -normal[..., 0] / up, normal[..., 1] / up, open_sky]), size, over)
    texel = metres * 1000 / 2048
    height = integrated(across, down, 100 / texel) * texel
    shade = light * open_sky / ndimage.gaussian_filter(open_sky, 70 / texel, mode='wrap')
    shade /= ndimage.gaussian_filter(shade, 70 / texel, mode='wrap')
    planes = np.concatenate([np.sqrt(np.clip(shade / shade.mean(), 0, 4) / 4), np.clip(height / reach * .5 + .5, 0, 1)])
    if repeats > 1:
        side = SIZE // repeats
        planes = np.concatenate([np.tile(np.asarray(Image.fromarray(p).resize((side, side), Image.BICUBIC)), (repeats, repeats))
                                 for p in np.split(planes, 2)])
    path = OUT / f'{name}.jpg'
    Image.fromarray(np.uint8(np.clip(planes, 0, 1) * 255 + .5)).save(path, quality=90)
    done = np.asarray(Image.open(path), np.float32) / 255
    shade, height = done[:SIZE] ** 2 * 4, (done[SIZE:] - .5) * 2 * reach
    step = texel * size * repeats / SIZE
    slopes = [(np.roll(height, -1, a) - np.roll(height, 1, a)) / 2 / step for a in (0, 1)]
    print(f'{name}: {path.stat().st_size / 1e6:.2f} MB, {step * SIZE / 1000:.3f} m wide, shade {shade.mean():.2f} +- {shade.std():.2f}, '
          f'height +- {height.std():.2f} mm, slope variance {np.mean([s.var() for s in slopes]):.4f}, clipped {np.mean(abs(done[SIZE:] - .5) > .497):.4f}')
