"""Makes the pictures of the people's clothes, skin and hair from the CC0 textures of MakeHuman.
  uv run --no-project --with pillow --with numpy python -I tools/people/sheets.py <folder with the assets> <out>
Cloth, shoes and hair: red and green are the normal, blue is how light the place is (folds, seams, wear), 128 is its mean.
Skin: the colour itself over the mean colour of the cheek, 128 is 1. materials.ts names the order."""
import sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

root, out = Path(sys.argv[1]) / 'sys', Path(sys.argv[2])
SIZE = 1024
CLOTHES = {'tee': 'clothes/male_casualsuit06/male_casualsuit06',
           'jacket': 'clothes/male_casualsuit05/male_casualsuit05', 'lady': 'clothes/female_casualsuit01/female_casualsuit01',
           'shoe': 'clothes/shoes04/shoes04', 'hair': 'hair/short02/short02'}
SKINS = {'face': 'skins/young_caucasian_male/young_lightskinned_male_diffuse.png', 'lady face': 'skins/young_caucasian_female2/young_lightskinned_female_diffuse2.png'}
# A mark is printed on these: only their normals are used.
MARKED = {'tee', 'lady'}


def load(path, mode='RGB'):
    picture = Image.open(path)
    if picture.mode in ('RGBA', 'LA', 'P'):
        rgba = picture.convert('RGBA')
        flat = Image.new('RGBA', rgba.size, (128, 128, 128, 255))
        picture = Image.alpha_composite(flat, rgba)
    return picture.convert(mode).resize((SIZE, SIZE), Image.LANCZOS)


def covered(obj, wanted=None):
    """Where the mesh takes something from the picture. What lies beside it, such as the maker's name, goes."""
    places, group, mask = [], '', Image.new('L', (SIZE, SIZE))
    draw = ImageDraw.Draw(mask)
    for line in obj.read_text().splitlines():
        word = line.split()
        if not word:
            continue
        if word[0] == 'vt':
            places.append((float(word[1]) * SIZE, (1 - float(word[2])) * SIZE))
        elif word[0] == 'g':
            group = word[1]
        elif word[0] == 'f' and (wanted is None or group in wanted):
            draw.polygon([places[int(corner.split('/')[1]) - 1] for corner in word[1:]], fill=255)
    return np.asarray(mask.filter(ImageFilter.MaxFilter(13))) > 0


def blurred(a, radius):
    return np.asarray(Image.fromarray(np.uint8(np.clip(a, 0, 255))).filter(ImageFilter.GaussianBlur(radius)), dtype=np.float32)


for index, name in enumerate(['tee', 'jacket', 'lady', 'shoe', 'hair', 'face', 'lady face']):
    if name in SKINS:
        used = covered(root.parent / 'base.obj', {'body'})
        a = np.asarray(load(root / SKINS[name]), dtype=np.float32)
        linear = (a / 255) ** 2.2
        # the middle half of the picture's brightness is plain skin
        light = linear.mean(axis=2)
        low, high = np.percentile(light, [35, 90])
        tone = linear[used & (light > low) & (light < high)].mean(axis=0)
        sheet = np.clip(linear / tone * .5, 0, 1) ** (1 / 2.2) * 255
    else:
        base = root / CLOTHES[name]
        used = covered(Path(str(base) + '.obj'))
        normal = Path(str(base) + '_normal.png')
        n = np.asarray(load(normal), dtype=np.float32) if normal.exists() else np.full((SIZE, SIZE, 3), 128., np.float32)
        ao = Path(str(base) + '_ao.png')
        shade = np.asarray(load(ao, 'L'), dtype=np.float32) / 255 if ao.exists() else np.ones((SIZE, SIZE), np.float32)
        diffuse = Path(str(base) + '_diffuse.png')
        if diffuse.exists() and name not in MARKED:
            d = np.asarray(load(diffuse, 'L'), dtype=np.float32) + 4
            shade = shade * np.clip(d / (blurred(d, 24) + 4), .55, 1.45)
        light = np.clip(shade / max(.2, float(np.median(shade[used]))) * 128, 0, 255)
        sheet = np.dstack([n[..., 0], n[..., 1], light])
    sheet = np.where(used[..., None], sheet, 128 if name not in SKINS else 186)
    file = out / f"{name.replace(' ', '-')}.webp"
    Image.fromarray(np.uint8(np.clip(sheet, 0, 255))).save(file, quality=82, method=6)
    print(index, name, file.stat().st_size // 1024, 'KB')

# The folds of the overalls as weave.ts has drawn them: red and green the normal across and down the limb, blue how open the place is.
for index, name in enumerate(['standing', 'bent', 'folded', 'reaching'], 7):
    drawn = np.frombuffer((root.parent / f'fold-{name}.rgb').read_bytes(), dtype=np.uint8).reshape(SIZE, SIZE, 3)
    file = out / f'fold-{name}.webp'
    Image.fromarray(drawn).save(file, quality=90, method=6)
    print(index, 'fold', name, file.stat().st_size // 1024, 'KB')
