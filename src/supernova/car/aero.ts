import type { CarDesign } from '../../render/car/designs';
import { FLAP_HINGE, type Part } from '../contract';
import {
  add, alloy, carbon, foil, lamp, lerp, loft, mix, paint, pair, part, plate, raceNumber, rod, sheet, sub, track, unit,
  type Blade, type Detail, type Point,
} from './geometry';
import { ink, type Paints } from './livery';

/** Both halves of a span given from the centre outwards. */
const span = (half: Blade[]): Blade[] => {
  const flip = ([x, y, z]: Point): Point => [-x, y, z];
  return [...half.slice().reverse().filter(s => s.le[0] > 0).map(s => ({ ...s, le: flip(s.le), te: flip(s.te) })), ...half];
};

// Front wing: x, then leading and trailing edge (z, y) of the whole cascade. From above a swept V that covers what the rules
// want covered (3.9 and appendix 2023: z 3.12 in the middle, 2.79 to 2.325 at x 0.9), low outside where its elements curl down.
const CASCADE: [number, number, number, number, number][] = [
  [0, 3.12, 0.212, 2.6, 0.3], [0.11, 3.082, 0.208, 2.52, 0.32], [0.26, 3.03, 0.199, 2.4, 0.335], [0.45, 2.96, 0.188, 2.34, 0.336],
  [0.64, 2.89, 0.18, 2.316, 0.318], [0.79, 2.835, 0.176, 2.306, 0.276], [0.89, 2.798, 0.176, 2.3, 0.232], [0.952, 2.772, 0.184, 2.296, 0.205],
];
/** Chord shares of the four elements; each nose sits just over the element ahead. */
const SPLIT = [[0, 0.34], [0.33, 0.575], [0.565, 0.795], [0.785, 1]];
const THICK = [0.026, 0.014, 0.012, 0.011];

/** On the line of element `k` at a share of the whole chord. */
function onElement([x, z0, y0, z1, y1]: number[], k: number, t: number): Point {
  const [a, b] = SPLIT[k], s = 1 - t, step = 0.0125 * k + (k ? 0.006 * (b - t) / (b - a) : 0);
  return [x, s * s * y0 + 2 * s * t * (y0 + 0.035) + t * t * y1 + step, s * s * z0 + 2 * s * t * lerp(z0, z1, 0.6) + t * t * z1];
}

function element(k: number, from: number): Blade[] {
  return CASCADE.filter(([x]) => x >= from).map(row => {
    const [a, b] = SPLIT[k], le = onElement(row, k, a), te = onElement(row, k, b);
    return { le, te, t: THICK[k], bow: Math.hypot(...sub(mix(le, te, 0.5), onElement(row, k, (a + b) / 2))) + 0.004 };
  });
}

function frontWing({ frontEndplate: end, nose }: CarDesign, p: Paints, q: Detail): Part[] {
  const steps = q.n(4, 1, 1), chord = q.n(7, 4, 2);
  const parts = [
    ...paint('front-mainplane', foil(span(element(0, 0)), { steps, chord }), carbon, p.blocks('mainplane')),
    ...pair('front-slot', foil(element(1, 0.1), { steps, chord }), p.wingLower),
    ...pair('front-slot-upper', foil(element(2, 0.1), { steps, chord }), p.frontWing),
    ...paint('front-cascade', foil(element(3, 0.1), { steps, chord }), p.frontWing, p.blocks('flap'))
      .flatMap(({ name, geometry, ...finish }) => pair(name, geometry, finish)),
  ];
  // endplate: one tall vane with a curved front edge that leans back and an upright rear edge, turned out towards it
  const squared = end === 'squared', cols = q.n(5, 3, 1), rows = q.n(6, 3, 2);
  parts.push(...pair('front-fence', sheet(Array.from({ length: rows + 1 }, (_, i) => {
    const k = i / rows, front = lerp(2.8, squared ? 2.6 : 2.575, squared ? k ** 1.9 : k ** 1.45);
    return Array.from({ length: cols + 1 }, (_, j): Point => {
      const t = j / cols, top = lerp(squared ? 0.512 : 0.486, 0.534, t);
      return [0.957 + 0.022 * t * t + 0.012 * k * t, lerp(0.152, top, k), lerp(front, 2.3 + 0.006 * k, t)];
    });
  }), 0.011), p.frontWing));
  parts.push(...pair('front-footplate', sheet(Array.from({ length: q.n(7, 4, 2) }, (_, i) => {
    const t = i / (q.n(7, 4, 2) - 1), z = lerp(2.765, 2.31, t);
    return [0, 0.5, 1].map((k): Point => [lerp(0.925, 0.995, k), 0.151 + 0.022 * Math.sin(Math.PI * k) * t, z - 0.02 * k]);
  }), 0.006), carbon));
  if (q.far) return parts;
  if (end === 'winglet') {
    parts.push(...pair('front-tip-winglet', foil([
      { le: [0.885, 0.31, 2.47], te: [0.885, 0.335, 2.33], t: 0.008, bow: 0.006 }, { le: [0.945, 0.318, 2.49], te: [0.945, 0.346, 2.32], t: 0.008, bow: 0.006 },
      { le: [0.968, 0.33, 2.5], te: [0.972, 0.36, 2.31], t: 0.008 },
    ], { steps: q.n(3, 1, 1), chord: q.n(5, 3, 2) }), p.accent));
  } else if (end !== 'plain') {
    parts.push(...pair('front-diveplane', foil([
      { le: [0.962, 0.235, 2.66], te: [0.98, 0.33, 2.35], t: 0.008, bow: 0.018 }, { le: [0.99, 0.24, 2.63], te: [0.999, 0.325, 2.37], t: 0.007, bow: 0.014 },
    ], { chord: q.n(6, 3, 2) }), carbon));
  }
  // short pylons under the nose, or the second element carrying it
  const up = nose.lift * 0.6;
  parts.push(...pair('front-nose-stay', plate(0.062 * Math.min(1.1, nose.width), 0.012, nose.tip === 'middle'
    ? [[3, 0.226], [2.93, 0.3 + up], [2.7, 0.29 + up], [2.93, 0.236]] : [[3.05, 0.22], [3.02, 0.262 + up], [2.84, 0.252 + up], [2.95, 0.236]]), carbon));
  if (!q.full) return parts;
  // Bright metal hoops with bolted feet hold the elements apart.
  const row = track(CASCADE.map(c => c[0]), CASCADE.map(c => c.slice(1)));
  for (let i = 0; i < 9; i++) {
    const k = Math.floor(i / 3), x = [0.24, 0.5, 0.755][i % 3] + 0.03 * k, at = [x, ...row(x)];
    const from = onElement(at, k, SPLIT[k][1] - 0.035), to = onElement(at, k + 1, SPLIT[k + 1][0] + 0.06);
    const long = Math.hypot(to[1] - from[1], to[2] - from[2]), [y, z] = [(to[1] - from[1]) / long, (to[2] - from[2]) / long];
    const hoop = [[-0.013, 0.002], [-0.003, 0.014], [long * 0.3, 0.022], [long * 0.7, 0.022], [long + 0.003, 0.014], [long + 0.013, 0.002], [long - 0.004, 0.003], [long / 2, 0.013], [0.004, 0.003]];
    parts.push(...pair(`front-slot-stay-${i + 1}`, plate(x, 0.0055, hoop.map(([d, h]): [number, number] => [from[2] + z * d + y * h, from[1] + y * d - z * h + 0.004])), alloy));
  }
  return parts;
}

// ── rear wing ──
// Its profiles fill z -1.94 to -2.355 and y 0.73 to 0.97 (3.10.1); with the DRS closed 12 mm stand between them.
const FLAP = { le: [0.834, -2.2] as const, te: FLAP_HINGE, half: 0.455, t: 0.0135, bow: 0.017 };
/** Half the distance between the endplates by height: a narrow foot, a wide shoulder, the tip rolled in (3.10.3, seen from behind). */
const LEAN = track([0.385, 0.5, 0.6, 0.72, 0.79, 0.835, 0.9], [0.437, 0.45, 0.47, 0.517, 0.56, 0.586, 0.594].map(x => [x]));

/** Rear face of the flap, seen by the car behind: u runs left to right as read, v from the leading edge up. */
function rearGraphic(u: number, v: number): Point {
  const x = (0.5 - u) * 0.2, le: Point = [x, FLAP.le[0], FLAP.le[1]], te: Point = [x, FLAP.te[0], FLAP.te[1]];
  const s = 0.16 + 0.66 * v, d = unit(sub(te, le));
  const n: Point = [0, d[2], -d[1]];
  const depth = 4 * FLAP.bow * s * (1 - s) + FLAP.t * 1.19 * Math.sqrt(s) * (1 - s) ** 0.8 + 0.0032;
  return add(mix(le, te, s), n[2] < 0 ? n : [0, -n[1], -n[2]], depth);
}

export function rearNumber(number: number, p: Paints): Part {
  return part(`rear-flight-number-${number}`, raceNumber(number, rearGraphic), p.rearNumber ?? ink(p.rearFlap));
}

function rearWing({ rearEndplate }: CarDesign, p: Paints, q: Detail): Part[] {
  const swage = rearEndplate === 'swage';
  const steps = q.n(4, 1, 1), chord = q.n(9, 4, 2);
  const main = span([[0, 0.75, 0.82], [0.17, 0.751, 0.82], [0.31, 0.764, 0.82], [0.42, 0.786, 0.821], [0.49, 0.798, 0.83], [0.572, 0.804, 0.836]]
    .map(([x, y0, y1]) => ({ le: [x, y0, -1.946 - 0.02 * (x / 0.5) ** 2], te: [x, y1, -2.215], t: 0.032, bow: 0.024 })));
  const flap = [-1, -0.5, 0, 0.5, 1].map((s): Blade => ({ le: [s * FLAP.half, ...FLAP.le], te: [s * FLAP.half, ...FLAP.te], t: FLAP.t, bow: FLAP.bow }));
  const edge = (y: number, front: number, back: number, rise = 0): Blade => ({ le: [LEAN(y)[0], y, front], te: [LEAN(y + rise)[0], y + rise, back], t: 0.01 });
  // flap tip rolling over into the endplate, which runs down past the beam wing
  const side: Blade[] = [
    { le: [0.459, ...FLAP.le], te: [0.459, ...FLAP.te], t: 0.0135, bow: 0.017 },
    { le: [0.515, 0.832, -2.17], te: [0.512, 0.964, -2.385], t: 0.013, bow: 0.012 },
    { le: [0.558, 0.828, -2.08], te: [0.56, 0.946, -2.435], t: 0.012, bow: 0.005 },
    edge(0.822, -1.99, -2.464, 0.082), edge(0.79, -1.946, -2.47, 0.046), edge(0.715, -1.962, -2.462, 0.018),
    edge(0.6, -2.005, swage ? -2.442 : -2.455), edge(0.5, -2.05, swage ? -2.43 : -2.45), edge(0.385, -2.1, swage ? -2.415 : -2.435),
  ];
  const parts = [
    part('rear-cranked-mainplane', foil(main, { steps, chord }), p.rearMain),
    ...paint('rear-swept-flap', foil(flap, { steps: q.n(3, 1, 1), chord }), p.rearFlap, p.blocks('rearFlap')),
    ...paint('rear-scroll', foil(side, { steps: q.n(3, 1, 1), chord: q.n(9, 4, 2) }), p.rearWing, p.blocks('endplate'))
      .flatMap(({ name, geometry, ...finish }) => pair(name, geometry, finish)),
    // the beam wing dips under the tailpipe
    part('rear-beam-lower', foil(span([[0, 0.398, 0.416], [0.12, 0.398, 0.418], [0.26, 0.401, 0.438], [0.442, 0.403, 0.446]]
      .map(([x, y0, y1]) => ({ le: [x, y0, -2.085], te: [x, y1, -2.225], t: 0.014, bow: 0.012 }))), { steps: q.n(2, 1, 1), chord: q.n(6, 3, 2) }), carbon),
    part('rear-beam-upper', foil(span([[0, 0.406, 0.424], [0.12, 0.408, 0.428], [0.26, 0.444, 0.506], [0.45, 0.456, 0.528]]
      .map(([x, y0, y1]) => ({ le: [x, y0, -2.215], te: [x, y1, -2.338], t: 0.011, bow: 0.01 }))), { steps: q.n(2, 1, 1), chord: q.n(6, 3, 2) }), p.beam),
    ...pair('rear-swan-neck', plate(0.052, 0.011, [
      [-1.9, 0.5], [-1.845, 0.62], [-1.828, 0.73], [-1.845, 0.806], [-1.905, 0.85], [-2, 0.853], [-2.08, 0.832],
      [-2.07, 0.814], [-1.99, 0.818], [-1.93, 0.81], [-1.892, 0.768], [-1.888, 0.7], [-1.915, 0.6], [-1.98, 0.48],
    ]), carbon),
  ];
  if (q.far) return parts;
  parts.push(part('flap-actuator', loft([
    { z: -2.2, poly: [[0, 0.881], [0.012, 0.881], [0.016, 0.868], [0.012, 0.854], [0, 0.854]] },
    { z: -2.09, poly: [[0, 0.89], [0.019, 0.89], [0.025, 0.862], [0.019, 0.834], [0, 0.834]] },
    { z: -1.98, poly: [[0, 0.88], [0.016, 0.88], [0.022, 0.856], [0.016, 0.83], [0, 0.83]] },
    { z: -1.93, poly: [[0, 0.862], [0.006, 0.862], [0.008, 0.854], [0.006, 0.846], [0, 0.846]] },
  ], { along: q.n(3, 1, 1), around: q.n(3, 1, 1), symmetric: true }), carbon));
  if (!q.full) return parts;
  parts.push(
    part('flap-linkage', rod([0, 0.87, -2.185], [0, 0.912, -2.262], 0.006, 0.005), alloy),
    // a strip of lamps down the back of each endplate, between Z 500 and 870 (14.3)
    ...pair('rear-marker', sheet([0.665, 0.715, 0.765, 0.815, 0.865].map(y => [-0.0125, 0.0125].map((d): Point => [LEAN(y)[0] + d, y, -2.47])), 0.008), lamp),
  );
  for (let i = 0; i < 3; i++) {
    const y = 0.575 + i * 0.03, x = LEAN(y + 0.02)[0] + 0.004;
    parts.push(...pair(`rear-scroll-strake-${i + 1}`, foil([
      { le: [x, y, -2.1], te: [x + 0.008, y + 0.04, -2.4], t: 0.004 }, { le: [x + 0.012, y, -2.12], te: [x + 0.02, y + 0.037, -2.39], t: 0.003 },
    ], { chord: 3 }), carbon));
  }
  return parts;
}

export function aero(design: CarDesign, p: Paints, q: Detail): Part[] {
  return [...frontWing(design, p, q), ...rearWing(design, p, q)];
}
