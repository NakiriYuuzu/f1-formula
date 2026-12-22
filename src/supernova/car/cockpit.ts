import { Matrix4, Vector3, type BufferGeometry } from 'three';
import type { Livery } from '../../core/types';
import { STEERING, type Part } from '../contract';
import {
  arm, box, carbon, foil, glass, grid, loft, matte, mirrorGlass, oval, paint, pair, part, rod, tube, track, visor,
  type Block, type Detail, type Finish, type Point,
} from './geometry';
import { enamel, type Paints } from './livery';

const HEAD: Point = [0, 0.712, 0.095];
// height from the centre, half width, reach forward, reach back
const SHELL = [
  [-0.132, 0.08, 0.078, 0.07], [-0.112, 0.103, 0.123, 0.095], [-0.062, 0.118, 0.152, 0.126], [-0.01, 0.127, 0.15, 0.146],
  [0.04, 0.128, 0.142, 0.151], [0.085, 0.114, 0.118, 0.138], [0.115, 0.085, 0.086, 0.106], [0.132, 0.046, 0.046, 0.057], [0.137, 0.003, 0.003, 0.003],
];
const shell = track(SHELL.map(s => s[0]), SHELL.map(s => s.slice(1)));

/** Point on the helmet: angle from the front, height from the centre, lift off the shell. */
function onHelmet(a: number, y: number, lift = 0): Point {
  const [w, front, back] = shell(y), c = Math.cos(a), s = Math.sin(a);
  return [HEAD[0] + (w + lift) * Math.sign(s) * Math.abs(s) ** 0.94, HEAD[1] + y, HEAD[2] + (c > 0 ? front + lift : back + lift) * Math.sign(c) * Math.abs(c) ** 0.94];
}

function helmetShell(q: Detail): BufferGeometry {
  const rows = q.n(16, 8, 4), around = q.n(32, 14, 8);
  return grid(Array.from({ length: rows + 1 }, (_, i) => {
    const t = i / rows, y = -0.132 + 0.269 * (1 - Math.cos(Math.PI * t)) / 2;
    return Array.from({ length: around }, (_, j) => onHelmet(2 * Math.PI * j / around, y));
  }), { ring: true, caps: true });
}

/** One driver's shell. 'stripe' is a centre stripe with dots beside it; anything else a crown, a flash and a chin. */
export function buildHelmet(art: Livery, q: Detail): Part[] {
  const [primary, secondary, accent] = [art.primary, art.secondary, art.accent].map(c => enamel(c, 0.2));
  const local = (f: (x: number, y: number, z: number) => number) => (x: number, y: number, z: number) => f(Math.abs(x), y - HEAD[1], z - HEAD[2]);
  const stripe = art.pattern === 'stripe';
  const blocks: Block[] = stripe ? [
    { within: [local(x => 0.026 - x)], finish: secondary },
    { within: [local((_x, y) => -0.092 - y)], finish: secondary },
  ] : [
    { within: [local((_x, y, z) => y - 0.088 - 0.12 * z)], finish: accent },
    { within: [local((_x, y, z) => 0.03 - 0.5 * z - y), local((_x, y, z) => y + 0.05 + 0.32 * z), local((_x, _y, z) => 0.07 - z)], finish: secondary },
    { within: [local((_x, y) => -0.085 - y)], finish: secondary },
  ];
  const parts = paint('helmet', helmetShell(q), primary, blocks);
  if (!q.full || !stripe) return parts;
  // three rows of dots shrinking towards the back
  for (const row of [0, 1, 2]) for (let i = 0; i < 7; i++) {
    const a = 1.72 + i * 0.19, y = -0.045 + row * 0.036, r = 0.0088 - i * 0.0008;
    const disc = (k: number): Point[] => Array.from({ length: 8 }, (_, j) =>
      onHelmet(a + k * r * Math.cos(j * Math.PI / 4) / 0.135, y + k * r * Math.sin(j * Math.PI / 4), 0.0012));
    parts.push(...pair(`helmet-dot-${row}-${i}`, grid([disc(1), disc(0.01)], { ring: true, facing: ([x, , z]) => [x, 0, z - HEAD[2]] }), accent));
  }
  return parts;
}

function driver(p: Paints, q: Detail): Part[] {
  const visorShell = (lift: number) => {
    const rows = q.n(7, 4, 2), around = q.n(20, 10, 5);
    return grid(Array.from({ length: rows + 1 }, (_, i) => Array.from({ length: around + 1 }, (_, j) =>
      onHelmet((j / around - 0.5) * 2 * 1.36, -0.042 + 0.092 * i / rows, lift))), { facing: ([x, , z]) => [x, 0, z - HEAD[2]] });
  };
  const parts = [
    part('visor', visorShell(0.0035), visor),
    part('driver-suit', loft([
      { z: -0.1, poly: [[0, 0.6], [0.12, 0.59], [0.185, 0.5], [0.16, 0.42], [0, 0.42]] },
      { z: 0.08, poly: [[0, 0.585], [0.13, 0.575], [0.2, 0.5], [0.17, 0.4], [0, 0.4]] },
      { z: 0.24, poly: [[0, 0.5], [0.12, 0.5], [0.17, 0.44], [0.15, 0.36], [0, 0.36]] },
    ], { along: q.n(3, 1, 1), around: q.n(4, 2, 1), symmetric: true }), p.suit),
  ];
  if (q.far) return parts;
  parts.push(
    ...pair('driver-arm', tube([[0.165, 0.545, 0.06], [0.187, 0.515, 0.23], [0.168, 0.548, 0.39], [0.142, 0.587, 0.46]], 0.036, { steps: q.n(4, 1, 1), sides: q.n(10, 5, 4) }), p.suit),
    ...pair('neck-brace', arm([0.045, 0.6, -0.02], [0.11, 0.592, 0.03], 0.09, 0.03, q.n(4, 3, 2)), matte),
  );
  if (q.full) parts.push(part('visor-strip', grid([0.034, 0.047].map(y => Array.from({ length: 17 }, (_, j) => onHelmet((j / 16 - 0.5) * 2.5, y, 0.0048))),
    { facing: ([x, , z]) => [x, 0, z - HEAD[2]] }), p.accent));
  return parts;
}

/** Built facing the driver, then tilted onto its column. The shader turns it with the front wheels. */
function steeringWheel(p: Paints, q: Detail): Part[] {
  const place = new Matrix4().makeRotationX(-STEERING.tilt).setPosition(new Vector3(0, STEERING.y, STEERING.z));
  const on = (name: string, g: BufferGeometry, finish: Finish): Part => part(`steering-${name}`, g.applyMatrix4(place), { ...finish, finish: 'steering' });
  const parts = [
    on('body', loft([
      { z: -0.012, poly: [[0, 0.058], [0.085, 0.06], [0.112, 0.01], [0.075, -0.075], [0, -0.078]] },
      { z: 0.014, poly: [[0, 0.054], [0.08, 0.056], [0.106, 0.01], [0.07, -0.07], [0, -0.073]] },
    ], { along: 1, around: q.n(5, 2, 1), symmetric: true }), carbon),
    ...pair('grip', tube([[0.082, 0.05, 0], [0.114, 0.058, -0.004], [0.134, 0.034, -0.012], [0.134, -0.022, -0.012], [0.11, -0.058, -0.004], [0.072, -0.058, 0]], [0.0145, 0.018], { steps: q.n(4, 1, 1), sides: q.n(9, 5, 4) }), matte)
      .map(({ name, geometry, ...f }) => on(name, geometry, f)),
    ...pair('glove', oval([0.137, 0.004, 0.004], [0.027, 0.04, 0.03], q.n(14, 8, 6)), p.suit).map(({ name, geometry, ...f }) => on(name, geometry, f)),
  ];
  if (!q.full) return parts;
  parts.push(on('screen', box([0, 0.018, -0.0135], [0.088, 0.05, 0.004]), { ...glass, finish: undefined }), on('hub', rod([0, -0.012, 0.01], [0, -0.012, 0.06], 0.022, 0.018, 12), matte));
  const colors = [0xd8d8d8, 0x2f9e44, 0xe03131, 0xf2c230, 0x1c7ed6, 0xd8d8d8];
  for (let i = 0; i < 6; i++) {
    const side = i % 2 ? -1 : 1, y = [0.036, 0.008, -0.024][i >> 1], x = side * [0.066, 0.074, 0.062][i >> 1];
    parts.push(on(`button-${i}`, rod([x, y, -0.011], [x, y, -0.02], 0.0068, 0.0058, 8), { color: colors[i], roughness: 0.45 }));
  }
  for (let i = 0; i < 3; i++) parts.push(on(`rotary-${i}`, rod([(i - 1) * 0.034, -0.046, -0.011], [(i - 1) * 0.034, -0.046, -0.022], 0.0105, 0.009, 10), { color: [0xe03131, 0xd8d8d8, 0x1c7ed6][i], roughness: 0.5 }));
  return parts;
}

export function cockpit(p: Paints, q: Detail): Part[] {
  const hoop: Point[] = [[0.262, 0.625, -0.33], [0.268, 0.715, -0.262], [0.282, 0.818, -0.142], [0.289, 0.874, 0.03], [0.27, 0.894, 0.23],
    [0.212, 0.899, 0.415], [0.112, 0.897, 0.535], [0, 0.896, 0.572]];
  const parts = [
    ...driver(p, q), ...(q.far ? [] : steeringWheel(p, q)),
    part('halo', tube([...hoop, ...hoop.slice(0, -1).reverse().map(([x, y, z]): Point => [-x, y, z])], [0.03, 0.0235], { steps: q.n(5, 2, 1), sides: q.n(12, 6, 4) }), p.halo),
    part('halo-pillar', foil([
      { le: [0, 0.9, 0.6], te: [0, 0.888, 0.545], t: 0.03 }, { le: [0, 0.85, 0.642], te: [0, 0.838, 0.572], t: 0.026 },
      { le: [0, 0.76, 0.7], te: [0, 0.745, 0.618], t: 0.026 }, { le: [0, 0.68, 0.752], te: [0, 0.67, 0.65], t: 0.03 }, { le: [0, 0.618, 0.8], te: [0, 0.615, 0.675], t: 0.04 },
    ], { steps: q.n(3, 1, 1), chord: q.n(7, 4, 2), up: [1, 0, 0] }), p.halo),
    ...pair('mirror-housing', loft([
      { z: 0.5, poly: [[0.462, 0.767, 0.6], [0.63, 0.763, 0.6], [0.634, 0.712, 0.6], [0.466, 0.708, 0.6]] },
      { z: 0.545, poly: [[0.46, 0.77, 0.7], [0.63, 0.766, 0.7], [0.634, 0.71, 0.7], [0.464, 0.706, 0.7]] },
      { z: 0.585, poly: [[0.48, 0.758, 1], [0.61, 0.754, 1], [0.614, 0.72, 1], [0.482, 0.716, 1]] },
      { z: 0.6, poly: [[0.51, 0.744, 1], [0.58, 0.742, 1], [0.582, 0.73, 1], [0.512, 0.728, 1]] },
    ], { along: q.n(3, 1, 1), around: q.n(4, 2, 1) }), p.mirrors),
  ];
  if (q.far) return parts;
  parts.push(
    ...pair('mirror-glass', box([0.548, 0.7375, 0.499], [0.148, 0.043, 0.003]), mirrorGlass),
    ...pair('mirror-stalk', arm([0.3, 0.616, 0.52], [0.476, 0.73, 0.55], 0.05, 0.008, q.n(4, 2, 2), 0.04), carbon),
    ...pair('mirror-brace', arm([0.575, 0.63, 0.5], [0.585, 0.715, 0.545], 0.045, 0.007, q.n(4, 2, 2), 0.036), carbon),
  );
  if (!q.full) return parts;
  parts.push(
    ...pair('halo-vane', foil([
      { le: [0.02, 0.921, 0.6], te: [0.02, 0.93, 0.55], t: 0.004 }, { le: [0.12, 0.918, 0.565], te: [0.12, 0.928, 0.505], t: 0.004 }, { le: [0.2, 0.92, 0.48], te: [0.195, 0.929, 0.43], t: 0.004 },
    ], { steps: 2, chord: 4 }), carbon),
    part('fire-switch', rod([0.13, 0.63, 0.68], [0.13, 0.649, 0.68], 0.008, 0.008, 8), { color: 0xd8261c, roughness: 0.5 }),
  );
  return parts;
}
