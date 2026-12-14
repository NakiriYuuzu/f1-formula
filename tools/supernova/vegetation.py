"""uv run --with pillow python tools/supernova/vegetation.py after import-satellite.ts."""
import json
from math import cos, sin
from pathlib import Path
from random import Random

from PIL import Image, ImageDraw

root = Path('public/supernova')
# One bit per 32 m cell. This estimates dark vegetation, not individual tree locations.
cover = {}
for path in sorted((root / 'earth').glob('*.jpg')):
    pixels = Image.open(path).resize((128, 128))
    bits = ''.join('1' if g > b * 1.1 and g > r * 1.06 and g < 115 else '0'
                   for r, g, b in pixels.get_flattened_data())
    cover[path.stem] = f'{int(bits, 2):04096x}'
Path('src/supernova/circuit/woodland.json').write_text(json.dumps(cover, indent=2) + '\n')

# A branching broadleaf silhouette with sunlit and shaded leaf clusters.
rng = Random(782)
image = Image.new('RGBA', (1024, 1024))
draw = ImageDraw.Draw(image)
crowns = []


def branch(x, y, angle, length, depth):
    u, v = x + cos(angle) * length, y - sin(angle) * length
    draw.line((x, y, u, v), (72, 59, 47), max(2, int(length * .14)))
    if depth:
        for turn in [-.59, .06, .59]:
            branch(u, v, angle + turn + rng.uniform(-.25, .25), length * rng.uniform(.59, .78), depth - 1)
    else:
        crowns.append((u, v))


for turn in [-.79, -.58, .03, .51, .79]:
    branch(512, 820, 1.57 + turn, 165, 5)
draw.polygon([(483, 1024), (500, 795), (524, 795), (543, 1024)], (75, 65, 52))
rng.shuffle(crowns)
for x, y in crowns:
    shade = rng.uniform(.48, 1.04) * (1.3 - y / 1200)
    for _ in range(105):
        u, v = rng.gauss(x, 16), rng.gauss(y, 13)
        k = shade * rng.uniform(.65, 1.3) * (1 + (y - v) / 58)
        draw.ellipse((u, v, u + rng.uniform(3, 10), v + rng.uniform(2, 8)), (int(90*k), int(123*k), int(49*k)))
image.crop((0, 100, 1024, 1024)).resize((512, 512), Image.Resampling.LANCZOS).save(root / 'oak.webp', quality=91)
