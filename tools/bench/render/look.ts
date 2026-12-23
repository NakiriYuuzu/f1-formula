/**
 * Do our pictures have the tones of photographs? Prints, for every picture of `run.ts race <dir> ... --linear`, what was measured on
 * photographs of cars of 2022 to 2025 in the same light, and marks what lies outside. Of a PNG alone only the tones of the frame.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { PNG } from 'pngjs';

type Range = [low: number, high: number];
type Light = 'sun' | 'low sun' | 'overcast' | 'rain' | 'night' | 'wet night';
/** Finished sRGB values and ratios of linear luminance on photographs, never of light in the scene. No photograph was found for the low sun or a wet night. */
const PHOTOGRAPHS: Record<string, Partial<Record<Light, Range>>> = {
  '1 %': { sun: [4, 12], overcast: [2, 10], rain: [10, 71], night: [2, 7] },
  median: { sun: [72, 104], overcast: [88, 114], rain: [82, 136], night: [68, 100] },
  '99 %': { sun: [230, 255], overcast: [202, 232], rain: [164, 238], night: [230, 253] },
  'clipped %': { sun: [0, 2.3], 'low sun': [0, 2.3], overcast: [0, .1], rain: [0, .1], night: [0, .7], 'wet night': [0, .7] },
  'road Y': { sun: [.056, .147], overcast: [.1, .2], night: [.066, .18] },
  'road R/B': { sun: [.96, 1.06], rain: [.93, 1.07] },
  'road : shadow': { sun: [7, 30], overcast: [4, 9], night: [1, 1.8] },
  'shadow R/B': { sun: [.42, .8] },
  'road : sky': { overcast: [.34, .5], rain: [.25, .31] },
};
const COLUMNS = Object.keys(PHOTOGRAPHS);

const linear = Float64Array.from({ length: 256 }, (_, i) => i / 255 <= .04045 ? i / 255 / 12.92 : ((i / 255 + .055) / 1.055) ** 2.4);
const coded = (v: number) => 255 * (v <= .0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - .055);
const luma = ([r, g, b]: ArrayLike<number>) => .2126 * r + .7152 * g + .0722 * b;
const at = (sorted: ArrayLike<number>, share: number) => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];
const middle = (values: number[]) => at(values.toSorted((a, b) => a - b), .5);

interface Dump {
  parts: { width: number; height: number; file: string }[];
  frame: Record<string, number[]>;
  car: { x: number; y: number; z: number; yaw: number };
  weather: string;
}

/** Tones of the whole frame, at the 1920 pixels the photographs were scaled to. */
function tones({ width, height, data }: PNG) {
  const w = Math.min(1920, width), h = Math.round(height * w / width), values = new Float64Array(w * h);
  let clipped = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.floor(x * width / w), x1 = Math.max(x0 + 1, Math.floor((x + 1) * width / w)), y0 = Math.floor(y * height / h), y1 = Math.max(y0 + 1, Math.floor((y + 1) * height / h));
    const sum = [0, 0, 0], n = (x1 - x0) * (y1 - y0);
    for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) for (let c = 0; c < 3; c++) sum[c] += linear[data[4 * (j * width + i) + c]] / n;
    values[y * w + x] = coded(luma(sum));
    if (Math.min(...sum) >= linear[254]) clipped++;
  }
  values.sort();
  return { '1 %': at(values, .01), median: at(values, .5), '99 %': at(values, .99), 'clipped %': 100 * clipped / values.length };
}

/** Finds the road, the shadow of the car on it and the sky by the depth of every second pixel. */
function places({ width, height, data }: PNG, { parts, frame: f, car, weather }: Dump) {
  const depth = parts[2], raw = readFileSync(depth.file), near = new Float32Array(raw.buffer, raw.byteOffset, depth.width * depth.height);
  const [nx, ny, nz, nw] = f.roadPlane, m = f.unproject, sin = Math.sin(car.yaw), cos = Math.cos(car.yaw), sun = f.sun;
  const pixel = (x: number, y: number) => [0, 1, 2].map(c => linear[data[4 * (Math.min(height - 1, 2 * y) * width + Math.min(width - 1, 2 * x)) + c]]);
  const road: number[][] = [], shadow: number[][] = [], sky: number[][] = [];
  // The sun in the frame of the car: left, up, ahead.
  const light = [sun[0] * cos - sun[2] * sin, sun[1], sun[0] * sin + sun[2] * cos], cast = weather === 'clear' && sun[1] > .06;
  /** Metres that light on its way to this place goes through the body between the wheels. */
  const behind = (left: number, ahead: number) => {
    let from = 0, to = 9;
    for (const [p, d, lo, hi] of [[left, light[0], -.7, .7], [0, light[1], .1, .5], [ahead, light[2], -1.7, .9]]) {
      const a = (lo - p) / (d || 1e-9), b = (hi - p) / (d || 1e-9);
      from = Math.max(from, Math.min(a, b)); to = Math.min(to, Math.max(a, b));
    }
    return to - from;
  };
  for (let y = 0; y < depth.height; y++) for (let x = 0; x < depth.width; x++) {
    const u = (2 * x + .5) / width * 2 - 1, v = 1 - (2 * y + .5) / height * 2, d = near[y * depth.width + x];
    const [dx, dy, dz] = [0, 1, 2].map(i => m[i] * u + m[4 + i] * v + m[8 + i] + m[12 + i]);
    // The sky low over the land, 3 to 9 degrees up: the photographs that show road and sky were taken with 280 mm. A closed deck is three times as bright overhead.
    if (d <= 0) { const up = dy / Math.hypot(dx, dy, dz); if (up > .05 && up < .16) sky.push(pixel(x, y)); continue; }
    const s = f.near[0] / d, px = f.eye[0] + dx * s, py = f.eye[1] + dy * s, pz = f.eye[2] + dz * s;
    if (Math.abs(nx * px + ny * py + nz * pz + nw) > .04) continue;
    const ox = px - car.x, oz = pz - car.z, left = ox * cos - oz * sin, ahead = ox * sin + oz * cos, far = Math.hypot(left, ahead);
    const under = Math.abs(left) < 1.02 && Math.abs(ahead) < 2.9;
    // In the sun what the body casts beside the car, else what lies under the edge of its floor.
    if (cast ? !under && behind(left, ahead) > .45 : Math.abs(left) > .5 && Math.abs(left) < 1 && Math.abs(ahead) < 1.3) shadow.push(pixel(x, y));
    else if (!under && far > 4 && far < 22 && Math.abs(left) < 5 && behind(left, ahead) < 0) road.push(pixel(x, y));
  }
  const Y = (list: number[][]) => list.length < 60 ? NaN : middle(list.map(luma)), tint = (list: number[][]) => list.length < 60 ? NaN : middle(list.map(p => p[0])) / middle(list.map(p => p[2]));
  const lit = Y(road);
  return { 'road Y': lit, 'road R/B': tint(road), 'road : shadow': lit / Y(shadow), 'shadow R/B': tint(shadow), 'road : sky': lit / Y(sky) };
}

function lightOf(name: string, dump?: Dump): Light {
  const wet = dump ? dump.frame.wet[0] > .3 : /rain/i.test(name), night = dump ? dump.frame.night[0] > .5 : /night/.test(name);
  if (night) return wet ? 'wet night' : 'night';
  if (wet) return 'rain';
  if (/overcast/.test(name)) return 'overcast';
  return dump && dump.frame.sun[1] < Math.sin(20 * Math.PI / 180) ? 'low sun' : 'sun';
}

let outside = 0, checked = 0;
const cell = (text: string) => text.padStart(14);
for (const dir of process.argv.slice(2)) {
  console.log(`\n${dir}\n${'picture'.padEnd(44)}${COLUMNS.map(cell).join('')}`);
  let light: Light | undefined;
  const list = readdirSync(dir).filter(name => name.endsWith('.png') && !/\.(run)?\d+\.png$/.test(name)).map(file => {
    const name = basename(file, '.png'), json = join(dir, `${name}.json`), dump = existsSync(json) ? JSON.parse(readFileSync(json, 'utf8')) as Dump : undefined;
    return { file, name, dump: dump?.car && existsSync(dump.parts[2].file) ? dump : undefined, light: lightOf(name, dump) };
  });
  for (const { file, name, dump, light: now } of list.toSorted((a, b) => a.light.localeCompare(b.light))) {
    if (now !== light) {
      const range = (c: string) => PHOTOGRAPHS[c][now]?.join(' to ') ?? '-';
      console.log(`photographs: ${now}`.padEnd(44) + COLUMNS.map(c => cell(range(c))).join(''));
      light = now;
    }
    const png = PNG.sync.read(readFileSync(join(dir, file))), found: Record<string, number> = { ...tones(png), ...dump && places(png, dump) };
    console.log(name.padEnd(44) + COLUMNS.map(c => {
      const value = found[c], range = PHOTOGRAPHS[c][now];
      if (value === undefined || !Number.isFinite(value)) return cell('');
      const off = range && (value < range[0] || value > range[1]);
      if (range) checked++;
      if (off) outside++;
      return cell(`${off ? '! ' : ''}${value < 10 ? value.toFixed(value < 1 ? 3 : 2) : value.toFixed(0)}`);
    }).join(''));
  }
}
console.log(`\n${outside} of ${checked} values lie outside what photographs show (marked !)`);
