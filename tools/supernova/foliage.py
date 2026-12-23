"""Bakes public/supernova/foliage.webp and foliage-relief.webp: what the cards and trunks of src/supernova/flora are made of.

uv run --with pillow --with numpy --with scipy python -I tools/supernova/foliage.py

Single leaves and twigs, photographed on white (CC0), are put together to sprays the size of a small branch, 512 x 512 each,
from top to bottom in the order of LAYERS. src/supernova/flora/species.ts repeats the order. A spray grows from the middle of
its lower edge upwards.
foliage.webp holds the colour, relative to a green leaf (LEAF below) with a mean of linear .2140, and the outline in alpha.
foliage-relief.webp, at half the size, holds the lean of each leaf to the right and up in red and green, 128 for flat, and in
blue how much of a pixel is leaf and not wood.
"""
import io
import sys
import urllib.request
import zipfile
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

SIZE = 512
FINE = 1024  # drawn at, before it is reduced
MEAN = .214
LEAF = np.array([.056, .1, .03])  # what the species tints of the game are a tint of
CACHE = Path.home() / '.cache' / 'f1-foliage'
OUT = Path(__file__).resolve().parents[2] / 'public' / 'supernova'
random = np.random.default_rng(11)


def fetch(url, path):
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        request = urllib.request.Request(url, headers={'User-Agent': 'asset-fetch/1.0'})
        path.write_bytes(urllib.request.urlopen(request, timeout=120).read())
    return path.read_bytes()


def linear(c):
    return np.where(c <= .04045, c / 12.92, ((c + .055) / 1.055) ** 2.4)


def encoded(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= .0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - .055)


def ambientcg(name, *parts):
    file = zipfile.ZipFile(io.BytesIO(fetch(f'https://ambientcg.com/get?file={name}_1K-JPG.zip', CACHE / name / 'maps.zip')))
    return [Image.open(io.BytesIO(file.read(f'{name}_1K-JPG_{part}.jpg'))) for part in parts]


def polyhaven(name, *parts):
    base = f'https://dl.polyhaven.org/file/ph-assets/Models/jpg/1k/{name}/{name}'
    return [Image.open(io.BytesIO(fetch(f'{base}_{part}_1k.jpg', CACHE / name / f'{part}.jpg'))) for part in parts]


def sprite(colour, alpha, turn=0):
    """RGB, alpha and the way across the leaf, -1 to 1, of one leaf that grows upwards. `turn`: quarter turns to get there."""
    colour, alpha = np.rot90(colour, turn), np.rot90(alpha, turn)
    rows, columns = np.nonzero(alpha > .5)
    box = slice(rows.min(), rows.max() + 1), slice(columns.min(), columns.max() + 1)
    colour, alpha = colour[box], alpha[box]
    across = np.broadcast_to(np.linspace(-1, 1, alpha.shape[1])[None], alpha.shape)
    # The background is no colour for the rim of a leaf.
    near = ndimage.distance_transform_edt(alpha < .9, return_distances=False, return_indices=True)
    return np.dstack([colour[near[0], near[1]], alpha, across]).astype(np.float32)


def largest(alpha):
    """Without the crumbs of the neighbours that reach into a box."""
    labels, count = ndimage.label(alpha > .25)
    return alpha * (labels == 1 + np.argmax(ndimage.sum_labels(alpha, labels, np.arange(1, count + 1))))


def leaves(picture, mask, turn=0, boxes=None, least=2000):
    """All leaves of a photograph, each scaled to the brightness of LEAF, keeping its own shades."""
    colour, alpha = linear(np.asarray(picture.convert('RGB')) / 255.), np.asarray(mask.convert('L')) / 255.
    if boxes:
        found = [(slice(b, d), slice(a, c)) for a, b, c, d in boxes]
        parts = [(colour[f], largest(alpha[f])) for f in found]
    else:
        labels, _ = ndimage.label(alpha > .5)
        parts = [(colour[f], alpha[f] * (labels[f] == i + 1)) for i, f in enumerate(ndimage.find_objects(labels)) if (labels[f] == i + 1).sum() > least]
    out = [sprite(c, a, turn) for c, a in parts]
    for s in out:
        solid = s[..., 3] > .9
        # A species has its colour from the game: take the photograph's mean out, and leave a third of its hue.
        mean = s[solid][:, :3].mean(0)
        light = mean @ [.2126, .7152, .0722] / (LEAF @ [.2126, .7152, .0722])
        s[..., :3] = s[..., :3] / (mean / LEAF) ** .7 / light ** .3
    return out


class Spray:
    """A picture that leaves are laid on, the lowest first."""

    def __init__(self):
        self.colour, self.lean = np.zeros((FINE, FINE, 3), np.float32), np.zeros((FINE, FINE, 2), np.float32)
        self.alpha, self.leaf = np.zeros((FINE, FINE), np.float32), np.zeros((FINE, FINE), np.float32)

    def lay(self, s, at, angle, length, light=1., width=1., tilt=None, fold=.35, leaf=1.):
        """`at`: where it is attached, in shares of the picture from the lower left. `angle`: 0 is up, positive to the right."""
        h, w = s.shape[:2]
        k = length * FINE / h
        c, d = np.cos(angle), np.sin(angle)
        x, y = at[0] * FINE, (1 - at[1]) * FINE
        reach = int(np.hypot(length, width * length * w / h) * FINE) + 3
        x0, x1, y0, y1 = max(0, int(x) - reach), min(FINE, int(x) + reach), max(0, int(y) - reach), min(FINE, int(y) + reach)
        if x0 >= x1 or y0 >= y1:
            return
        v, u = np.mgrid[y0:y1, x0:x1].astype(np.float32)
        u, v = u - x, v - y
        along, across = u * d - v * c, u * c + v * d
        rows, columns = h - 1 - along / k, w / 2 + across / (k * width)
        level = max(0, int(np.log2(1 / max(k, 1e-3))))
        if level:
            f = 2 ** level
            s = ndimage.uniform_filter(s, (f, f, 1))
        got = np.stack([ndimage.map_coordinates(s[..., n], [rows, columns], order=1, cval=0.) for n in range(5)], -1)
        a = got[..., 3:4]
        window = slice(y0, y1), slice(x0, x1)
        tilt = random.normal(0, .28, 2) if tilt is None else tilt
        lean = np.stack([tilt[0] + fold * got[..., 4] * c, tilt[1] - fold * got[..., 4] * d], -1)
        # What lies below is in the shade of what is laid on it.
        shade = 1 - .3 * ndimage.gaussian_filter(got[..., 3], FINE / 170)[..., None]
        self.colour[window] = self.colour[window] * shade * (1 - a) + got[..., :3] * light * a
        self.lean[window] = self.lean[window] * (1 - a) + lean * a
        self.leaf[window] = self.leaf[window] * (1 - a[..., 0]) + leaf * a[..., 0]
        self.alpha[window] = 1 - (1 - self.alpha[window]) * (1 - a[..., 0])

    def twig(self, a, b, width, light=1.):
        """A piece of wood from a to b."""
        bark = np.zeros((40, 12, 5), np.float32)
        x = np.linspace(-1, 1, 12)
        bark[..., :3] = np.array([.085, .062, .044]) * (1.1 - .5 * np.abs(x))[None, :, None]
        bark[..., 3] = 1
        bark[..., 4] = x
        dx, dy = b[0] - a[0], b[1] - a[1]
        length = float(np.hypot(dx, dy))
        self.lay(bark, a, np.arctan2(dx, dy), length, light, width / length * 40 / 12, (0, 0), .7, 0.)

    def finish(self):
        # Colour goes on beyond the outline, so that smaller mip levels have no dark rim.
        solid = self.alpha > .6
        near = ndimage.distance_transform_edt(~solid, return_distances=False, return_indices=True)
        colour, lean, leaf = (np.where(solid[..., None], v, v[near[0], near[1]]) for v in (self.colour, self.lean, self.leaf[..., None]))
        half = lambda v: v.reshape(SIZE, 2, SIZE, 2, -1).mean((1, 3))
        colour, lean, leaf, alpha = half(colour), half(lean), half(leaf), half(self.alpha[..., None])
        colour = colour / LEAF * MEAN
        shown = alpha * leaf
        light = (colour * shown).sum((0, 1)) / shown.sum()
        length = np.sqrt(1 + (lean ** 2).sum(-1, keepdims=True))
        return np.dstack([encoded(colour * MEAN / light), alpha]), np.dstack([.5 + .5 * lean / length, leaf])


def branching(sprites, count, size, spread=1.05, ragged=.3, twigs=11, gap=.42, width=1., droop=0.):
    """Leaves on a twig with side twigs and twiglets on those, denser towards the ends."""
    spray = Spray()
    anchors = []
    bend = lambda t: (.5 + .05 * np.sin(2.6 * t + 1), .02 + .74 * t)
    for i in range(14):
        spray.twig(bend(i / 14), bend((i + 1) / 14), .013 * (1.15 - i / 14))
    for n in range(twigs):
        t = .12 + .82 * n / twigs
        side = 1 if n % 2 else -1
        a, angle = bend(t), side * random.uniform(.75, 1.15) * (1 - .45 * t)
        reach = gap * (.5 + .5 * np.sin(np.pi * min(1, t + .22))) * random.uniform(.8, 1.1)
        last = a
        for k in range(1, 7):
            q = k / 6
            p = (a[0] + reach * q * np.sin(angle * (1 - .25 * q)), a[1] + reach * q * np.cos(angle * (1 - .25 * q)) * .75 - droop * q * q * reach)
            spray.twig(last, p, .0065 * (1.1 - .7 * q))
            anchors += [(p, angle, q)] * 2
            for turn in (-1, 1) if k > 1 else ():
                # The tips reach out unevenly: that is the outline of a tree against the sky.
                b, far = angle * (1 - .25 * q) + turn * random.uniform(.45, 1.05), gap * random.uniform(.12, .36) * (1.1 - .5 * q)
                end = (p[0] + far * np.sin(b), p[1] + far * np.cos(b) * .85 - droop * far)
                spray.twig(p, end, .0035)
                anchors += [((p[0] + (end[0] - p[0]) * h, p[1] + (end[1] - p[1]) * h), b, q) for h in (.35, .6, .8, 1.)]
            last = p
    anchors += [(bend(t), 0, t) for t in np.linspace(.35, 1, 12)]
    order = random.permutation(count)
    for i, n in enumerate(order):
        (x, y), angle, q = anchors[n % len(anchors) if count > len(anchors) else n * len(anchors) // count]
        deep = i / count
        turn = angle + random.choice([-1, 1]) * random.uniform(.2, spread) + random.normal(0, .15)
        spray.lay(sprites[random.integers(len(sprites))], (x + random.normal(0, .012), y + random.normal(0, .012)), turn + droop * 1.7 * np.sign(turn),
                  size * random.uniform(1 - ragged, 1 + ragged), (.3 + .85 * deep) * random.uniform(.75, 1.25), width)
    return spray


def needles(count, spread, length, tilt=0.):
    """A tuft of the long needles of a pine, from the middle of the picture outwards."""
    needle = np.zeros((120, 9, 5), np.float32)
    x = np.linspace(-1, 1, 9)
    needle[..., :3] = LEAF * np.array([1.0, 1.0, 1.25]) * (1.15 - .5 * np.abs(x))[None, :, None]
    needle[..., 3] = np.clip(1.35 - np.abs(x)[None] - np.linspace(1, 0, 120)[:, None] ** 6, 0, 1) > .3
    needle[..., 4] = x
    spray = Spray()
    for n in range(14):
        a = (.5 + .05 * np.sin(2 * n / 14), .02 + .72 * n / 14)
        spray.twig(a, (.5 + .05 * np.sin(2 * (n + 1) / 14), .02 + .72 * (n + 1) / 14), .02 * (1.2 - .8 * n / 14))
    tufts = [(.55, .76), (.5, .88)]
    for n in range(9):
        t, side = .16 + .06 * n, 1 if n % 2 else -1
        reach = side * (.36 - .3 * abs(t - .42)) * random.uniform(.55, 1.1)
        ends = [(.52 + reach * q, t + .24 * abs(reach) * q * (1 + q) + random.normal(0, .015)) for q in (.35, .7, 1.)]
        for a, b in zip([(.52, t - .03)] + ends, ends):
            spray.twig(a, b, .008)
        tufts += ends + [(ends[2][0] - .08 * side, ends[2][1] + .08), (.52 + random.normal(0, .06), t + .2)]
    for i in range(count):
        x, y = tufts[random.integers(len(tufts))]
        angle = random.uniform(-spread, spread) + (x - .5) * 1.6
        spray.lay(needle, (x + random.normal(0, .008), y + random.normal(0, .02)), angle, length * random.uniform(.65, 1.1), .35 + .8 * i / count, .5, fold=.2)
    return spray


def bough(sprites):
    """A flat branch of a spruce: twigs to both sides of an axis, shorter towards the tip."""
    spray = Spray()
    for n in range(16):
        spray.twig((.5, .01 + .055 * n), (.5, .01 + .055 * (n + 1)), .018 * (1.1 - n / 16))
    places = [(t, side) for t in np.linspace(.03, .86, 17) for side in (-1, 1)]
    for layer, light in ((0, .55), (1, .95)):
        for t, side in places:
            t += random.uniform(-.02, .02) + .02 * layer
            size = (.5 - .3 * t) * random.uniform(.85, 1.1) * (1 if layer else 1.06)
            spray.lay(sprites[random.integers(len(sprites))], (.5, t), side * random.uniform(.85, 1.1) * (1 - .3 * t), size * .93, light * random.uniform(.85, 1.15), .95, fold=.25)
    for turn in (-.3, .28, 0):
        spray.lay(sprites[1], (.5, .72), turn, .25, 1.05, fold=.25)
    return spray


def scales(sprites):
    """The fans of cypress and juniper: dense, all growing upwards."""
    spray = Spray()
    for n in range(12):
        spray.twig((.5, .02 + .06 * n), (.5, .02 + .06 * (n + 1)), .014 * (1.1 - n / 12))
    for i in range(46):
        t = random.uniform(.02, .66) * (1 - .1 * i / 46)
        x = random.normal(0, .16)
        spray.lay(sprites[random.integers(len(sprites))], (.5 + x * (.4 + t), t), x * 2.4 + random.normal(0, .3), random.uniform(.24, .42), .45 + .65 * i / 46, 1.1)
    return spray


def fronds(sprites):
    spray = Spray()
    for i, (x, y, turn, size, light) in enumerate([(.47, .04, -.95, .62, .5), (.53, .04, .95, .62, .5), (.5, .2, -.55, .66, .62), (.5, .2, .6, .66, .66), (.5, .08, -.62, .7, .8),
                                                 (.5, .08, .6, .72, .84), (.5, .3, -.25, .62, .95), (.5, .3, .3, .62, 1.), (.5, .16, 0, .8, 1.08)]):
        spray.lay(sprites[i % len(sprites)], (x, y), turn, size, light, 1.05, fold=.2)
    return spray


def feather(sprites):
    """A palm frond, leaflets on both sides of the rib over the whole length."""
    spray = Spray()
    for side in (-1, 1):
        for i, t in enumerate(np.linspace(.05, .985, 96)):
            reach = .5 * (.35 + .65 * np.sin(np.pi * min(1, .12 + t * .92)) ** .6)
            spray.lay(sprites[i % len(sprites)], (.5, t - .02), side * (1.25 - .62 * t + random.normal(0, .05)), reach * random.uniform(.88, 1.03) , random.uniform(.65, 1.15), .34,
                      (side * -.35, random.normal(0, .15)), .3)
    for n in range(24):
        spray.twig((.5, .0 + n / 24), (.5, .006 + (n + 1) / 24), .02 * (1.15 - n / 24))
    return spray


def fan(sprites):
    """A leaf of a fan palm: a stalk, and blades from its end in all directions but one."""
    spray = Spray()
    for n in range(10):
        spray.twig((.5, .042 * n), (.5, .042 * (n + 1)), .016)
    for i, angle in enumerate(random.permutation(np.linspace(-2.35, 2.35, 52))):
        spray.lay(sprites[i % len(sprites)], (.5, .41), angle, random.uniform(.46, .55) * (1 - .12 * abs(angle) / 2.35), random.uniform(.6, 1.15), .55, (.35 * np.sin(angle), .2), .3)
    return spray


def clump(spray, turn=.9):
    """Several sprays at half to two thirds of their size, with the ragged outline of a part of a crown: for the simpler version of a tree."""
    one = np.dstack([spray.colour, spray.alpha, np.zeros((FINE, FINE), np.float32)])
    out = Spray()
    for i, (x, y) in enumerate([(.3, .27), (.7, .24), (.24, .56), (.76, .56), (.36, .76), (.62, .8), (.5, .46)]):
        angle = turn * (x - .5) * 2 + random.normal(0, .35)
        size = random.uniform(.42, .56)
        out.lay(one, (x - .5 * size * np.sin(angle), y - .4 * size * np.cos(angle)), angle, size, random.uniform(.62, 1) + .3 * i / 7, tilt=(.5 * (x - .5), .3 * (y - .3)), fold=0)
    return out


def foliage(sprites):
    """Leaves without an end in any direction, with gaps between them: what a picture of a tree is too coarse for."""
    spray = Spray()
    for i, n in enumerate(random.permutation(1600)):
        x, y = (n % 40 + random.uniform(0, 1)) / 40, (n // 40 + random.uniform(0, 1)) / 40
        angle, size, light = random.uniform(-np.pi, np.pi), random.uniform(.03, .052), random.uniform(.35, .75) + .75 * i / 1600
        s, tilt = sprites[random.integers(len(sprites))], random.normal(0, .28, 2)
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                if -.15 < x + dx < 1.15 and -.15 < y + dy < 1.15:
                    spray.lay(s, (x + dx, y + dy), angle, size, light, tilt=tilt)
    return spray


def bark(picture, turn=0, contrast=1.):
    """Trunks are wood all over: the same mean, no outline, the lean from how dark the cracks are."""
    picture = picture.convert('RGB')
    c = linear(np.asarray(picture.resize((SIZE, SIZE), Image.Resampling.LANCZOS)) / 255.)
    c = np.rot90(c, turn)
    c = c / ndimage.gaussian_filter(c, (SIZE / 5, SIZE / 5, 0), mode='wrap')
    height = ndimage.gaussian_filter(c.mean(2), 1.2, mode='wrap') * contrast
    lean = np.stack([np.roll(height, 1, 1) - np.roll(height, -1, 1), np.roll(height, -1, 0) - np.roll(height, 1, 0)], -1) * 2.2
    length = np.sqrt(1 + (lean ** 2).sum(-1, keepdims=True))
    return np.dstack([encoded(c * (MEAN / c.mean((0, 1)))), np.ones((SIZE, SIZE))]), np.dstack([.5 + .5 * lean / length, np.zeros((SIZE, SIZE))])


def main():
    beech = leaves(*ambientcg('LeafSet024', 'Color', 'Opacity'))[:6] + leaves(*ambientcg('LeafSet014', 'Color', 'Opacity'))
    oak = leaves(*ambientcg('LeafSet016', 'Color', 'Opacity'))
    maple = leaves(*ambientcg('LeafSet010', 'Color', 'Opacity'))
    glossy = leaves(*ambientcg('LeafSet022', 'Color', 'Opacity'))[1:3] + leaves(*polyhaven('island_tree_01', 'leaves_diff', 'leaves_alpha'), least=9000)
    sickle = leaves(*ambientcg('LeafSet013', 'Color', 'Opacity'))[1:5]
    box = leaves(*ambientcg('LeafSet002', 'Color', 'Opacity'))
    thuja = leaves(*ambientcg('LeafSet019', 'Color', 'Opacity'), turn=3)
    scale = 1024 / 480
    boxes = lambda *b: [tuple(int(v * scale) for v in one) for one in b]
    fir = leaves(*polyhaven('fir_tree_01', 'twig_diff', 'twig_alpha'), boxes=boxes((88, 18, 208, 152), (312, 12, 452, 180), (144, 192, 310, 376), (304, 214, 460, 402)))
    fern = leaves(*polyhaven('fern_02', 'diff', 'alpha'), least=6000)
    photos = polyhaven('jacaranda_tree', 'leaves_diff', 'leaves_alpha')
    pinnate = leaves(*photos, turn=1, boxes=boxes((78, 8, 478, 226))) + leaves(*photos, turn=3, boxes=boxes((112, 282, 480, 478)))
    sprays = {
        # Leaves of 7 cm on a beech, 9 on an oak, 10 on a maple, 15 on the evergreens of the tropics: a card is 1.2 to 1.4 m high.
        'beech': branching(beech, 640, .055),
        'oak': branching(oak, 470, .07, ragged=.35),
        'maple': branching(maple, 420, .078, spread=1.3),
        'glossy': branching(glossy, 300, .11, spread=.9),
        'sickle': branching(sickle, 430, .14, spread=.55, twigs=10, gap=.4, width=.42, droop=.35),
        'pinnate': branching(pinnate, 110, .21, spread=.8, gap=.36),
        'spruce': bough(fir),
        'pine': needles(5200, 1.5, .115),
        'cypress': scales(thuja),
        'feather': feather(sickle),
        'fan': fan(sickle),
        'box': branching(box, 330, .09, spread=.7),
        'fern': fronds(fern),
    }
    layers = [
        *((name, spray.finish()) for name, spray in sprays.items()),
        ('rough bark', bark(ambientcg('Bark012', 'Color')[0])),
        ('plated bark', bark(ambientcg('Bark014', 'Color')[0])),
        ('smooth bark', bark(ambientcg('Bark009', 'Color')[0], contrast=.6)),
        ('ringed bark', bark(ambientcg('Bark006', 'Color')[0], turn=1)),
        *((f'{name} clump', clump(sprays[name]).finish()) for name in ('beech', 'oak', 'maple', 'glossy', 'sickle', 'pinnate', 'pine', 'cypress', 'box')),
        ('leaves', foliage(beech).finish()),
    ]
    for name, (colour, _) in layers:
        print(f'{name:12} covers {colour[..., 3].mean():.2f}')
    for name, pictures in (('foliage', [c for _, (c, _) in layers]), ('foliage-relief', [r.reshape(SIZE // 2, 2, SIZE // 2, 2, 3).mean((1, 3)) for _, (_, r) in layers])):
        path = OUT / f'{name}.webp'
        Image.fromarray((np.clip(np.concatenate(pictures), 0, 1) * 255 + .5).astype(np.uint8)).save(path, quality=78, alpha_quality=80, method=6, exact=True)
        print(path.name, path.stat().st_size, 'bytes', file=sys.stderr)


main()
