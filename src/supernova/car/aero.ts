import type { CarDesign } from '../../render/car/designs';
import { FLAP_HINGE, type Part } from '../contract';
import {
  add, alloy, carbon, dark, foil, gunmetal, lamp, lerp, loft, mix, paint, pair, part, plate, raceNumber, rod, sheet, smooth, sub, unit,
  box, type Blade, type Detail, type Point,
} from './geometry';
import { ink, type Paints } from './livery';

/** Both halves of a span given from the centre outwards. */
const span = (half: Blade[]): Blade[] => {
  const flip = ([x, y, z]: Point): Point => [-x, y, z];
  return [...half.slice().reverse().filter(s => s.le[0] > 0).map(s => ({ ...s, le: flip(s.le), te: flip(s.te) })), ...half];
};

// Front wing envelope: x, then leading and trailing edge (z, y) of the whole cascade.
const CASCADE: [number, number, number, number, number][] = [
  [0, 2.885, 0.122, 2.37, 0.318], [0.11, 2.876, 0.119, 2.365, 0.32], [0.26, 2.852, 0.105, 2.352, 0.32],
  [0.45, 2.808, 0.086, 2.332, 0.303], [0.64, 2.752, 0.079, 2.307, 0.287], [0.81, 2.695, 0.09, 2.278, 0.285],
  [0.915, 2.655, 0.112, 2.255, 0.297], [0.962, 2.635, 0.142, 2.243, 0.312],
];
/** Chord shares of the four elements; each nose sits just over the element ahead. */
const SPLIT = [[0, 0.405], [0.39, 0.62], [0.605, 0.82], [0.805, 1]];

function element(k: number, from: number): Blade[] {
  return CASCADE.filter(([x]) => x >= from).map(([x, z0, y0, z1, y1]) => {
    const at = (t: number): Point => {
      const s = 1 - t, zc = lerp(z0, z1, 0.6), yc = y0 + 0.035;
      return [x, s * s * y0 + 2 * s * t * yc + t * t * y1, s * s * z0 + 2 * s * t * zc + t * t * z1];
    };
    const [a, b] = SPLIT[k], le = add(at(a), [0, 0.0125 * k + (k ? 0.006 : 0), 0]), te = add(at(b), [0, 0.0125 * k, 0]);
    const mid = add(at((a + b) / 2), [0, 0.0125 * k, 0]);
    return { le, te, t: [0.026, 0.014, 0.012, 0.011][k], bow: Math.hypot(...sub(mix(le, te, 0.5), mid)) + 0.004 };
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
  // endplate: one swept sheet, turned out towards its trailing edge
  const rows = q.n(10, 5, 2), squared = end === 'squared';
  const plateRows = Array.from({ length: rows + 1 }, (_, i) => {
    const t = i / rows;
    const top = lerp(0.1, squared ? 0.335 : 0.328, smooth(squared ? t * 1.7 : t * 1.36)), z = lerp(2.668, 2.205, t);
    return [0, 0.35, 0.7, 1].map((k): Point => [0.964 + 0.022 * t * t + 0.007 * (1 - k), lerp(0.05, top, k), z - 0.028 * k * t]);
  });
  parts.push(...pair('front-fence', sheet(plateRows, 0.009), p.frontWing));
  parts.push(...pair('front-footplate', sheet(Array.from({ length: q.n(7, 4, 2) }, (_, i) => {
    const t = i / (q.n(7, 4, 2) - 1), z = lerp(2.655, 2.2, t);
    return [0, 0.5, 1].map((k): Point => [lerp(0.925, 0.995, k), 0.049 + 0.022 * Math.sin(Math.PI * k) * t, z - 0.02 * k]);
  }), 0.006), carbon));
  if (q.far) return parts;
  if (end === 'winglet') {
    parts.push(...pair('front-tip-winglet', foil([
      { le: [0.9, 0.345, 2.39], te: [0.9, 0.366, 2.255], t: 0.008, bow: 0.006 }, { le: [0.955, 0.34, 2.41], te: [0.955, 0.362, 2.235], t: 0.008, bow: 0.006 },
      { le: [0.982, 0.3, 2.42], te: [0.988, 0.32, 2.225], t: 0.008 },
    ], { steps: q.n(3, 1, 1), chord: q.n(5, 3, 2) }), p.accent));
  } else if (end !== 'plain') {
    parts.push(...pair('front-diveplane', foil([
      { le: [0.968, 0.142, 2.575], te: [0.976, 0.222, 2.3], t: 0.007, bow: 0.016 }, { le: [0.996, 0.147, 2.55], te: [0.998, 0.217, 2.32], t: 0.006, bow: 0.012 },
    ], { chord: q.n(6, 3, 2) }), carbon));
  }
  // short pylons under the nose, or the second element carrying it
  const tip = nose.tip === 'middle' ? 2.68 : 2.84;
  parts.push(...pair('front-nose-stay', plate(0.062 * Math.min(1.1, nose.width), 0.012, [
    [tip, 0.13], [tip - 0.02, 0.185 + nose.lift * 0.6], [tip - 0.22, 0.205 + nose.lift * 0.5], [tip - 0.24, 0.128],
  ]), carbon));
  if (!q.full) return parts;
  for (const [i, x] of [0.3, 0.53, 0.76].entries()) {
    const at = CASCADE.findIndex(c => c[0] > x), [a, b] = [CASCADE[at - 1], CASCADE[at]], k = (x - a[0]) / (b[0] - a[0]);
    const [z0, y0, z1, y1] = [1, 2, 3, 4].map(j => lerp(a[j], b[j], k));
    const zy = (t: number, up: number): [number, number] => [lerp(z0, z1, 0.4 + 0.6 * t), y0 + 0.012 + (y1 - y0 + 0.035) * t ** 1.5 * 0.93 + up];
    parts.push(...pair(`front-slot-stay-${i + 1}`, plate(x, 0.004, [zy(0.05, 0), zy(0.4, 0.03), zy(0.72, 0.03), zy(0.86, 0.016), zy(0.6, -0.022), zy(0.3, -0.018)]), gunmetal));
  }
  return parts;
}

// ── rear wing ──
const FLAP = { le: [0.818, -2.347] as const, te: FLAP_HINGE, half: 0.4, t: 0.0135, bow: 0.017 };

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
  const main = span([[0, 0.698, 0.777], [0.17, 0.7, 0.779], [0.31, 0.722, 0.792], [0.42, 0.757, 0.808], [0.503, 0.776, 0.816]]
    .map(([x, y0, y1]) => ({ le: [x, y0, -2.082 - 0.03 * (x / 0.5) ** 2], te: [x, y1, -2.366], t: 0.032, bow: 0.024 })));
  const flap = [-1, -0.5, 0, 0.5, 1].map((s): Blade => ({ le: [s * FLAP.half, ...FLAP.le], te: [s * FLAP.half, ...FLAP.te], t: FLAP.t, bow: FLAP.bow }));
  // flap tip rolling over into the endplate, which runs down to the beam wing
  const side: Blade[] = [
    { le: [0.404, ...FLAP.le], te: [0.404, ...FLAP.te], t: 0.0135, bow: 0.017 },
    { le: [0.452, 0.817, -2.335], te: [0.452, 0.945, -2.508], t: 0.013, bow: 0.012 },
    { le: [0.49, 0.806, -2.27], te: [0.489, 0.914, -2.516], t: 0.012, bow: 0.005 },
    { le: [0.51, 0.785, -2.14], te: [0.51, 0.858, -2.524], t: 0.011 },
    { le: [0.515, 0.735, -2.088], te: [0.515, 0.77, -2.526], t: 0.01 },
    { le: [0.513, 0.63, -2.09], te: [0.512, 0.645, -2.518], t: 0.01 },
    { le: [0.509, 0.52, -2.115], te: [0.506, 0.53, swage ? -2.45 : -2.495], t: 0.01 },
    { le: [0.505, 0.42, -2.16], te: [0.501, 0.42, swage ? -2.41 : -2.455], t: 0.01 },
    { le: [0.503, 0.345, -2.19], te: [0.5, 0.345, -2.41], t: 0.01 },
  ];
  const parts = [
    part('rear-cranked-mainplane', foil(main, { steps, chord }), p.rearMain),
    ...paint('rear-swept-flap', foil(flap, { steps: q.n(3, 1, 1), chord }), p.rearFlap, p.blocks('rearFlap')),
    ...paint('rear-scroll', foil(side, { steps: q.n(3, 1, 1), chord: q.n(9, 4, 2) }), p.rearWing, p.blocks('endplate'))
      .flatMap(({ name, geometry, ...finish }) => pair(name, geometry, finish)),
    part('rear-beam-lower', foil(span([[0, 0.372], [0.3, 0.362], [0.498, 0.352]].map(([x, y]) => ({ le: [x, y, -2.185], te: [x, y + 0.046, -2.33], t: 0.014, bow: 0.012 }))),
      { steps: q.n(2, 1, 1), chord: q.n(6, 3, 2) }), carbon),
    part('rear-beam-upper', foil(span([[0, 0.43], [0.3, 0.424], [0.498, 0.416]].map(([x, y]) => ({ le: [x, y, -2.318], te: [x, y + 0.064, -2.408], t: 0.011, bow: 0.01 }))),
      { steps: q.n(2, 1, 1), chord: q.n(6, 3, 2) }), p.beam),
    ...pair('rear-swan-neck', plate(0.052, 0.011, [
      [-2.02, 0.43], [-1.975, 0.56], [-1.965, 0.68], [-1.985, 0.762], [-2.05, 0.812], [-2.15, 0.815], [-2.225, 0.79],
      [-2.215, 0.772], [-2.13, 0.778], [-2.07, 0.77], [-2.03, 0.725], [-2.025, 0.65], [-2.05, 0.55], [-2.115, 0.43],
    ]), carbon),
  ];
  if (q.far) return parts;
  parts.push(part('flap-actuator', loft([
    { z: -2.35, poly: [[0, 0.843], [0.012, 0.843], [0.016, 0.83], [0.012, 0.816], [0, 0.816]] },
    { z: -2.24, poly: [[0, 0.856], [0.02, 0.856], [0.027, 0.828], [0.02, 0.8], [0, 0.8]] },
    { z: -2.12, poly: [[0, 0.846], [0.017, 0.846], [0.023, 0.822], [0.017, 0.796], [0, 0.796]] },
    { z: -2.07, poly: [[0, 0.828], [0.006, 0.828], [0.008, 0.82], [0.006, 0.812], [0, 0.812]] },
  ], { along: q.n(3, 1, 1), around: q.n(3, 1, 1), symmetric: true }), carbon));
  if (!q.full) return parts;
  parts.push(
    part('flap-linkage', rod([0, 0.838, -2.335], [0, 0.9, -2.41], 0.006, 0.005), alloy),
    ...pair('rear-marker', box([0.514, 0.71, -2.527], [0.012, 0.13, 0.01]), lamp),
    ...pair('rear-tip-slot', sheet([[-2.36, 0.795], [-2.44, 0.8], [-2.5, 0.808]].map(([z, y]) => [0, 0.012].map((d): Point => [0.5195, y + d, z])), 0.002), dark),
  );
  for (let i = 0; i < 3; i++) {
    parts.push(...pair(`rear-scroll-strake-${i + 1}`, foil([
      { le: [0.516, 0.545 + i * 0.03, -2.2], te: [0.516, 0.585 + i * 0.03, -2.46], t: 0.004 },
      { le: [0.526, 0.545 + i * 0.03, -2.22], te: [0.526, 0.582 + i * 0.03, -2.45], t: 0.003 },
    ], { chord: 3 }), carbon));
  }
  return parts;
}

export function aero(design: CarDesign, p: Paints, q: Detail): Part[] {
  return [...frontWing(design, p, q), ...rearWing(design, p, q)];
}
