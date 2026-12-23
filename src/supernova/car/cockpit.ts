import { Matrix4, Vector3, type BufferGeometry } from 'three';
import type { Livery } from '../../core/types';
import { STEERING, type Part } from '../contract';
import {
  arm, box, carbon, dark, foil, grid, loft, matte, mirrorGlass, paint, pair, part, rod, tube, track, visor,
  type Block, type Detail, type Finish, type Point,
} from './geometry';
import { enamel, type Paints } from './livery';
import { PIECE } from './pieces';

/** Dark glass until something is drawn on it. */
const DISPLAY: Finish = { color: 0x06080b, roughness: 0.12, finish: 'display' };
/** Middle of the helmet: its back 95 mm ahead of plane C-C (12.5.2: 50 to 125), as three photographs from the side have it to 3 cm. */
const HEAD: Point = [0, 0.737, 0.205];
// height from the centre, half width, reach forward, reach back
const SHELL = [
  [-0.15, 0.074, 0.098, 0.05], [-0.128, 0.094, 0.143, 0.084], [-0.07, 0.112, 0.16, 0.122], [-0.01, 0.121, 0.152, 0.146],
  [0.04, 0.122, 0.142, 0.151], [0.085, 0.109, 0.118, 0.138], [0.115, 0.082, 0.086, 0.106], [0.132, 0.045, 0.046, 0.057], [0.137, 0.003, 0.003, 0.003],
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
    const t = i / rows, y = -0.15 + 0.287 * (1 - Math.cos(Math.PI * t)) / 2;
    return Array.from({ length: around }, (_, j) => onHelmet(2 * Math.PI * j / around, y));
  }), { ring: true, caps: true });
}

const head = (part: Part): Part => ({ ...part, piece: PIECE.head });
/** One driver's shell. 'stripe' is a centre stripe with dots beside it; anything else a crown, a flash and a chin. */
export const buildHelmet = (art: Livery, q: Detail) => helmet(art, q).map(head);
function helmet(art: Livery, q: Detail): Part[] {
  const [primary, secondary, accent] = [art.primary, art.secondary, art.accent].map(c => enamel(c, 0.05));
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
  if (!q.full) return parts;
  const facing = ([x, , z]: Point): Point => [x, 0, z - HEAD[2]], patch = (name: string, a: [number, number], y: [number, number], lift: number, finish: Finish) =>
    pair(name, grid([0, 1].map(i => Array.from({ length: 5 }, (_, j) => onHelmet(a[0] + (a[1] - a[0]) * j / 4, y[i], lift))), { facing }), finish);
  const hinge = (k: number): Point[] => Array.from({ length: 12 }, (_, j) => onHelmet(1.44 + k * 0.017 * Math.cos(j * Math.PI / 6) / 0.135, 0.006 + k * 0.017 * Math.sin(j * Math.PI / 6), 0.0052));
  parts.push(
    // What the visor turns on, air for the mouth and the crown, a lip behind.
    ...pair('helmet-hinge', grid([hinge(1), hinge(0.01)], { ring: true, facing }), dark),
    ...patch('helmet-mouth', [0.1, 0.42], [-0.119, -0.104], 0.0012, dark), ...patch('helmet-vent', [0.3, 0.62], [0.092, 0.1], 0.0012, dark),
    part('helmet-lip', grid([[0.083, 0.0005], [0.074, 0.016], [0.064, 0.0005]].map(([y, lift]) => Array.from({ length: 13 }, (_, j) => { const k = j / 6 - 1; return onHelmet(Math.PI + 0.85 * k, y, 0.0005 + lift * (1 - k * k)); })), { facing: ([x, , z]) => [x, 0, z - HEAD[2]] }), accent),
  );
  if (!stripe) {
    // A thin line in the third colour runs around the flash.
    const run = (y: number) => Array.from({ length: 13 }, (_, j) => { const a = 1.5 + j * 0.135; return onHelmet(a, y + 0.034 - 0.5 * 0.14 * Math.cos(a), 0.0012); });
    parts.push(...pair('helmet-line', grid([run(0), run(0.006)], { facing }), accent));
    return parts;
  }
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
    head(part('visor', visorShell(0.0035), visor)),
  ];
  // Close up the driver is a body of its own, see people/poses.ts and render/layers/people.ts.
  if (q.far) return [...parts,
    part('driver-suit', loft([
      { z: 0.01, poly: [[0, 0.625], [0.12, 0.615], [0.185, 0.52], [0.16, 0.42], [0, 0.42]] },
      { z: 0.19, poly: [[0, 0.61], [0.13, 0.6], [0.2, 0.52], [0.17, 0.4], [0, 0.4]] },
      { z: 0.35, poly: [[0, 0.52], [0.12, 0.52], [0.17, 0.46], [0.15, 0.36], [0, 0.36]] },
    ], { along: q.n(3, 1, 1), around: q.n(4, 2, 1), symmetric: true }), p.suit),
  ];
  if (q.full) parts.push(head(part('visor-strip', grid([0.034, 0.047].map(y => Array.from({ length: 17 }, (_, j) => onHelmet((j / 16 - 0.5) * 2.5, y, 0.0048))),
    { facing: ([x, , z]) => [x, 0, z - HEAD[2]] }), p.accent)));
  return parts;
}

/** Built facing the driver, then tilted onto its column. The shader turns it with the front wheels. */
function steeringWheel(p: Paints, q: Detail): Part[] {
  const place = new Matrix4().makeRotationX(STEERING.tilt).setPosition(new Vector3(0, STEERING.y, STEERING.z));
  const on = (name: string, g: BufferGeometry, finish: Finish): Part => part(`steering-${name}`, g.applyMatrix4(place), { ...finish, finish: finish.finish === 'display' ? 'display' : 'steering' });
  const hands = (name: string, g: BufferGeometry, finish: Finish) => pair(name, g, finish).map(({ name, geometry, ...f }) => on(name, geometry, f));
  const parts = [
    // face plate 280 mm wide with the grips
    on('body', loft([
      { z: -0.012, poly: [[0, 0.07, 0.3], [0.108, 0.066, 0.4], [0.126, 0.03, 0.5], [0.094, -0.018, 0.6], [0.076, -0.078, 0.3], [0, -0.084, 0.3]] },
      { z: 0.016, poly: [[0, 0.067, 0.3], [0.104, 0.063, 0.4], [0.121, 0.03, 0.5], [0.09, -0.018, 0.6], [0.072, -0.074, 0.3], [0, -0.08, 0.3]] },
    ], { along: 1, around: q.n(3, 1, 1), symmetric: true }), carbon),
    ...hands('grip', tube([[0.098, 0.054, 0.002], [0.12, 0.052, 0], [0.13, 0.03, -0.006], [0.127, -0.024, -0.008], [0.118, -0.062, 0], [0.108, -0.082, 0.006]], [0.0135, 0.017], { steps: q.n(4, 1, 1), sides: q.n(10, 5, 4) }), matte),
  ];
  if (!q.full) return parts;
  // The display: 95 by 54 mm (4.3 inches) under a row of shift lights, in one frame. A finish of its own, for what it shows.
  const face = (name: string, [x, y]: [number, number], [w, h]: [number, number], z: number, finish: Finish) =>
    on(name, grid([[[x - w, y - h, z], [x + w, y - h, z]], [[x - w, y + h, z], [x + w, y + h, z]]], { facing: [0, 0, -1] }), finish);
  parts.push(
    on('screen-frame', box([0, 0.0165, -0.0135], [0.116, 0.084, 0.005]), dark),
    face('screen', [0, 0.01], [0.0475, 0.027], -0.0164, DISPLAY), face('shift-lights', [0, 0.0475], [0.05, 0.0045], -0.0164, DISPLAY),
    on('hub', rod([0, -0.012, 0.01], [0, -0.012, 0.06], 0.022, 0.018, 12), matte),
    ...hands('paddle', box([0.088, 0.018, 0.024], [0.07, 0.034, 0.003]), carbon),
  );
  // round caps in dark collars: ten buttons, then three rotaries with a wider printed ring
  const knob = (name: string, x: number, y: number, profile: [radius: number, height: number][], collar: Finish, cap: Finish) => {
    const ring = ([r, up]: [number, number]) => Array.from({ length: 18 }, (_, j): Point => [x + r * Math.cos(j * Math.PI / 9), y + r * Math.sin(j * Math.PI / 9), -0.012 - up]);
    const facing = ([a, b]: Point): Point => [a - x, b - y, -0.006];
    parts.push(on(`${name}-collar`, grid(profile.slice(0, 3).map(ring), { ring: true, facing }), collar), on(name, grid([...profile.slice(2).map(ring), ring([0, profile[4][1]])], { ring: true, facing }), cap));
  };
  const buttons: [x: number, y: number, color: number][] = [
    [0.104, 0.05, 0xd8d8d8], [0.078, 0.053, 0x1c7ed6], [0.075, 0.03, 0xf2c230], [0.074, 0.002, 0x2f9e44], [0.074, -0.026, 0xe03131],
    [-0.104, 0.05, 0xd8d8d8], [-0.078, 0.053, 0x202226], [-0.075, 0.03, 0xf2c230], [-0.074, 0.002, 0xd8d8d8], [-0.074, -0.026, 0x1c7ed6],
  ];
  for (const [i, [x, y, color]] of buttons.entries()) {
    knob(`button-${i}`, x, y, [[0.0092, 0], [0.0088, 0.004], [0.0066, 0.004], [0.0064, 0.0085], [0.005, 0.0095]], dark, { color, roughness: 0.45 });
  }
  for (const [i, color] of [0xe03131, 0xd8d8d8, 0x1c7ed6].entries()) {
    knob(`rotary-${i}`, (i - 1) * 0.042, -0.054, [[0.0172, 0], [0.0165, 0.002], [0.0105, 0.002], [0.0098, 0.012], [0.0085, 0.013]], matte, { color, roughness: 0.5 });
  }
  return parts;
}

export function cockpit(p: Paints, q: Detail): Part[] {
  // Highest at the pillar, whose foot stands on the front axis 0.975 m ahead of plane C-C, and falling to the sides of the cockpit (12.4.2).
  const hoop: Point[] = [[0.262, 0.655, -0.02], [0.27, 0.715, 0.06], [0.279, 0.762, 0.17], [0.28, 0.8, 0.31], [0.262, 0.832, 0.46],
    [0.205, 0.862, 0.585], [0.11, 0.88, 0.655], [0, 0.885, 0.68]];
  const parts = [
    ...driver(p, q), ...(q.far ? [] : steeringWheel(p, q)),
    part('halo', tube([...hoop, ...hoop.slice(0, -1).reverse().map(([x, y, z]): Point => [-x, y, z])], [0.03, 0.0235], { steps: q.n(5, 2, 1), sides: q.n(12, 6, 4) }), p.halo),
    part('halo-pillar', foil([
      { le: [0, 0.903, 0.7], te: [0, 0.876, 0.655], t: 0.03 }, { le: [0, 0.868, 0.8], te: [0, 0.842, 0.725], t: 0.026 },
      { le: [0, 0.79, 0.895], te: [0, 0.765, 0.79], t: 0.026 }, { le: [0, 0.715, 0.985], te: [0, 0.69, 0.835], t: 0.03 }, { le: [0, 0.63, 1.07], te: [0, 0.63, 0.86], t: 0.04 },
    ], { steps: q.n(3, 1, 1), chord: q.n(7, 4, 2), up: [1, 0, 0] }), p.halo),
    // a box out to x 0.68 and from y 0.70 to 0.78 (14.2), its glass 1.15 m behind the front axle
    ...pair('mirror-housing', loft([
      { z: 0.65, poly: [[0.466, 0.777, 0.28], [0.68, 0.774, 0.28], [0.68, 0.706, 0.28], [0.466, 0.703, 0.28]] },
      { z: 0.695, poly: [[0.466, 0.779, 0.32], [0.679, 0.776, 0.32], [0.679, 0.704, 0.32], [0.466, 0.701, 0.32]] },
      { z: 0.728, poly: [[0.474, 0.77, 0.5], [0.668, 0.767, 0.5], [0.668, 0.712, 0.5], [0.474, 0.71, 0.5]] },
      { z: 0.744, poly: [[0.492, 0.754, 0.8], [0.645, 0.752, 0.8], [0.645, 0.727, 0.8], [0.492, 0.725, 0.8]] },
    ], { along: q.n(2, 1, 1), around: q.n(3, 1, 1) }), p.mirrors),
  ];
  if (q.far) return parts;
  parts.push(
    ...pair('mirror-glass', box([0.573, 0.74, 0.649], [0.2, 0.05, 0.003]), mirrorGlass),
    ...pair('mirror-stalk', arm([0.27, 0.605, 0.66], [0.48, 0.708, 0.695], 0.05, 0.009, q.n(4, 2, 2), 0.046), carbon),
    ...pair('mirror-brace', arm([0.585, 0.62, 0.52], [0.63, 0.71, 0.68], 0.046, 0.008, q.n(4, 2, 2), 0.042), carbon),
  );
  if (!q.full) return parts;
  parts.push(
    ...pair('halo-vane', foil([
      // flat on the front of the halo, where the driver does not see them
      { le: [0.02, 0.905, 0.72], te: [0.02, 0.911, 0.676], t: 0.004 }, { le: [0.12, 0.897, 0.692], te: [0.12, 0.903, 0.645], t: 0.004 }, { le: [0.2, 0.882, 0.636], te: [0.195, 0.887, 0.59], t: 0.004 },
    ], { steps: 2, chord: 4 }), carbon),
    part('fire-switch', rod([0.13, 0.67, 0.8], [0.13, 0.694, 0.8], 0.008, 0.008, 8), { color: 0xd8261c, roughness: 0.5 }),
  );
  return parts;
}
