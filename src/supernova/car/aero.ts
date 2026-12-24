import type { BufferGeometry } from 'three';
import type { CarDesign } from '../../render/car/designs';
import { FLAP_HINGE, type Part } from '../contract';
import {
  add, alloy, carbon, cut, dark, foil, join, lamp, lerp, loft, mix, paint, pair, part, plate, raceNumber, rod, sheet, smooth, sub, track, unit,
  type Blade, type Block, type Detail, type Finish, type Point,
} from './geometry';
import { ink, type Paints } from './livery';

/** Both halves of a span given from the centre outwards. */
const span = (half: Blade[]): Blade[] => {
  const flip = ([x, y, z]: Point): Point => [-x, y, z];
  return [...half.slice().reverse().filter(s => s.le[0] > 0).map(s => ({ ...s, le: flip(s.le), te: flip(s.te) })), ...half];
};

// ── front wing ──
type Load = CarDesign['frontFlaps'];
/** Where its half span is told: metres from the middle. */
const SPAN = [0, 0.04, 0.11, 0.26, 0.45, 0.64, 0.79, 0.89, 0.952];
/** Leading edge (z, y) and trailing edge (z) of the whole cascade there. From above a swept V that covers what the rules want covered
 * (3.9 and appendix 2023: z 3.12 in the middle, 2.79 to 2.325 at x 0.9); it hangs from the nose and is lowest at its ends. */
const PLAN = track(SPAN, [[3.12, 0.224, 2.6], [3.114, 0.224, 2.58], [3.085, 0.221, 2.52], [3.03, 0.205, 2.4], [2.96, 0.192, 2.34], [2.89, 0.186, 2.316], [2.835, 0.182, 2.306], [2.798, 0.18, 2.3], [2.772, 0.18, 2.296]]);
/** Height of the last trailing edge: near the nose, all along or before the tyre, wherever a team loads its flaps. After photographs. */
const CREST: Record<Load, (x: number) => number[]> = {
  inboard: track([0.1, 0.2, 0.34, 0.5, 0.65, 0.8, 0.9, 0.952], [[0.336], [0.354], [0.368], [0.352], [0.312], [0.264], [0.234], [0.224]]),
  level: track([0.1, 0.2, 0.35, 0.5, 0.65, 0.8, 0.9, 0.952], [[0.326], [0.342], [0.353], [0.354], [0.342], [0.296], [0.245], [0.224]]),
  outboard: track([0.1, 0.2, 0.35, 0.5, 0.62, 0.75, 0.86, 0.952], [[0.306], [0.312], [0.332], [0.361], [0.369], [0.336], [0.262], [0.224]]),
};
/** Shares of the curve that the four elements follow. The nose of each stands 24 mm over the end of the one ahead, so that the road shows through only from
 * less than 30 degrees up, raised so far that a slot of some 9 mm opens. */
const SPLIT = [[0, 0.326], [0.284, 0.552], [0.51, 0.786], [0.744, 1]];
const THICK = [0.026, 0.0145, 0.013, 0.012], BOW = [0.01, 0.0125, 0.0135, 0.0125], RISE = 0.0235;
/** Half of a trailing edge 3.2 mm thick. */
const EDGE = 0.0016;
/** The last two elements are fixed inside of this and move outside of it. */
const JOINT = 0.255, ROOT = 0.076;
/** Where each element ends in the endplate, which leans in at its foot. */
const TIPS = [0, 0.925, 0.936, 0.942];

/** A place on the curve that all elements follow, nearly flat in front and at 40 degrees at its end, and the way up from it. */
function onCurve(load: Load, x: number, t: number): { at: Point; n: Point } {
  const [z0, y0, z1] = PLAN(x), [y1] = CREST[load](x), zc = lerp(z0, z1, 0.64), yc = y0 - 0.002, s = 1 - t;
  const at: Point = [x, s * s * y0 + 2 * s * t * yc + t * t * y1, s * s * z0 + 2 * s * t * zc + t * t * z1];
  const [, dy, dz] = unit([0, s * (yc - y0) + t * (y1 - yc), s * (zc - z0) + t * (z1 - zc)]);
  return { at, n: [0, -dz, dy] };
}

/** Section of element `k` at x. The ends of the flaps roll up into the endplate. */
function section(load: Load, k: number, x: number): Blade {
  const [a, b] = SPLIT[k], from = onCurve(load, x, a), to = onCurve(load, x, b);
  const out = smooth((x - 0.55) / 0.35), t = THICK[k] * (1 - (k ? 0.25 : 0.4) * out);
  const roll = k ? 0.022 * smooth((x - 0.885) / 0.07) ** 2 : 0, inner = k > 1 && x < JOINT ? 0.006 : 0;
  return {
    le: add(add(from.at, from.n, k ? RISE + 0.35 * t : 0), [0, roll, 0]), te: add(to.at, [0, roll - inner, 0]),
    t, bow: BOW[k] * (1 - 0.35 * out),
  };
}

/** A place on the upper side of a section, `up` metres off it: as foil() builds it. */
function onTop({ le, te, t, bow = 0 }: Blade, u: number, up: number): Point {
  const [, dy, dz] = unit(sub(te, le));
  return add(mix(le, te, u), [0, -dz, dy], t * 1.19 * Math.sqrt(u) * (1 - u) ** 0.8 - 4 * bow * u * (1 - u) + up);
}

/** Paint ends short of the edges, the root and the tip of an element, and there is none on its lower side. */
const fieldOn = (load: Load, k: number): Part['painted'] => (x, y, z) => {
  const { le, te, bow = 0 } = section(load, k, Math.abs(x)), chord = Math.hypot(te[1] - le[1], te[2] - le[2]);
  const ey = (te[1] - le[1]) / chord, ez = (te[2] - le[2]) / chord, u = ((y - le[1]) * ey + (z - le[2]) * ez) / chord;
  const over = -(y - le[1]) * ez + (z - le[2]) * ey + 4 * bow * u * (1 - u);
  return over < 0 ? -0.05 : inside(u * chord - 0.036, (1 - u) * chord - 0.011, Math.abs(x) - 0.125, 0.885 - Math.abs(x));
};
/** Distance to the nearest of some edges, with round corners between them. */
const inside = (...edges: number[]) => -0.007 * Math.log(edges.reduce((sum, d) => sum + Math.exp(-d / 0.007), 0));

/** Front edge (y, z) of the endplate above its bend. */
const FENCE: Record<CarDesign['frontEndplate'], [number, number][]> = {
  diveplane: [[0.18, 2.803], [0.26, 2.768], [0.36, 2.703], [0.44, 2.64], [0.487, 2.594], [0.515, 2.55], [0.529, 2.495], [0.534, 2.43]],
  winglet: [[0.18, 2.803], [0.26, 2.764], [0.36, 2.692], [0.44, 2.622], [0.487, 2.577], [0.515, 2.52], [0.529, 2.45], [0.534, 2.38]],
  squared: [[0.18, 2.803], [0.26, 2.772], [0.36, 2.72], [0.44, 2.675], [0.487, 2.643], [0.515, 2.61], [0.529, 2.57], [0.534, 2.52]],
  plain: [[0.18, 2.803], [0.26, 2.76], [0.36, 2.69], [0.44, 2.628], [0.48, 2.588], [0.505, 2.54], [0.521, 2.47], [0.529, 2.39]],
};

/** The main plane bends up into the endplate, which turns out towards its rear edge. */
function fence(end: CarDesign['frontEndplate'], load: Load, q: Detail): Blade[] {
  const root = section(load, 0, 0.862), front = track(FENCE[end].map(p => p[0]), FENCE[end].map(p => [p[1]]));
  const bend = q.n(5, 2, 1), rows: Blade[] = [];
  for (let i = 0; i <= bend; i++) {
    const k = i / bend, a = 82 * Math.PI / 180 * k, y = root.le[1] + 0.082 * (1 - Math.cos(a)), back = smooth(k * 1.25);
    rows.push({
      le: [0.862 + 0.082 * Math.sin(a), y, lerp(root.le[2], front(y)[0], back)],
      te: [lerp(0.862, 0.956, smooth(k * 1.6)), lerp(root.te[1], 0.166 + 0.1 * Math.max(0, k - 0.5), back), lerp(root.te[2], 2.306, back)],
      t: lerp(root.t, 0.0125, k), bow: lerp(root.bow!, -0.004, back),
    });
  }
  const last = rows[bend], heights = q.full ? [0.3, 0.35, 0.4, 0.44, 0.475, 0.5, 0.517, 0.528, FENCE[end][7][0]] : q.far ? [0.45, 0.53] : [0.36, 0.45, 0.505, FENCE[end][7][0]];
  for (const y of heights) {
    const k = (y - last.le[1]) / (0.53 - last.le[1]);
    rows.push({ le: [lerp(last.le[0], 0.958, k), y, front(y)[0]], te: [lerp(last.te[0], 0.982, k), Math.max(y, lerp(last.te[1], y, smooth(k * 2))), 2.306 - 0.006 * k], t: 0.0125, bow: -0.004 - 0.004 * k });
  }
  return rows;
}

function frontWing({ frontEndplate: end, frontFlaps: load, nose }: CarDesign, p: Paints, q: Detail): Part[] {
  const chord = q.n(8, 4, 2), over = { chord, edge: EDGE, nose: q.full };
  const inner = q.full ? [ROOT, 0.112, 0.138, 0.17, 0.21, JOINT - 0.0015] : [], outer = q.full ? [JOINT + 0.0015, 0.3, 0.35, 0.4, 0.46, 0.52, 0.58, 0.64, 0.7, 0.76, 0.81, 0.85, 0.88, 0.9, 0.914, 1]
    : q.far ? [ROOT, 0.45, 0.79, 1] : [ROOT, 0.26, 0.45, 0.67, 0.86, 1];
  const along = (k: number, stations: number[]) => stations.map(x => section(load, k, x < 1 ? x : TIPS[k]));
  const flap = (name: string, k: number, finish: Finish, blocks: Block[] = []) => {
    const pieces = k === 1 || !q.full ? [[...inner.slice(0, -1), ...outer]] : [outer, inner];
    return pieces.flatMap((stations, i) => paint(i ? `${name}-root` : name, foil(along(k, stations), over), finish, blocks))
      .flatMap(({ name: part, geometry, ...rest }) => pair(part, geometry, { ...rest, painted: fieldOn(load, k) }));
  };
  // One skin from endplate to endplate.
  const bend = fence(end, load, q), stations = q.full ? [0, 0.03, 0.06, 0.1, 0.15, 0.2, 0.26, 0.32, 0.4, 0.48, 0.56, 0.64, 0.71, 0.77, 0.82] : q.far ? [0, 0.4] : [0, 0.15, 0.4, 0.65];
  const skin = foil(span([...along(0, stations), ...bend]), { chord: q.n(9, 4, 2), edge: EDGE, nose: q.full, up: [1, 0, 0] });
  const [ends, main] = cut(skin, x => Math.abs(x) - 0.862), rim = track(FENCE[end].map(at => at[0]), FENCE[end].map(at => [at[1]]));
  const plates: Finish = { ...p.frontWing, painted: (_x, y, z) => inside(rim(y)[0] - z - 0.012, z - 2.315, FENCE[end][7][0] - 0.012 - y, y - 0.235) };
  const parts = [
    ...paint('front-mainplane', main!, carbon, p.blocks('mainplane')), ...cut(ends!, x => x).map((half, i) => part(`front-fence-${i ? 'right' : 'left'}`, half!, plates)),
    ...flap('front-slot', 1, p.wingLower), ...flap('front-slot-upper', 2, p.frontWing), ...flap('front-cascade', 3, p.frontWing, p.blocks('flap')),
  ];
  // a small shelf along the foot of the endplate
  parts.push(...pair('front-footplate', foil((q.full ? [0, 0.3, 0.55, 0.8, 1] : [0, 1]).map((k): Blade => {
    const x = lerp(0.936, 0.988, k), y = 0.194 - 0.022 * k ** 0.7;
    return { le: [x, y, 2.63 - 0.17 * k ** 1.6], te: [x, y - 0.006, 2.307], t: 0.0065, bow: -0.006 };
  }), { chord: q.n(5, 2, 1), edge: EDGE }), carbon));
  if (q.far) return parts;
  if (end === 'winglet') {
    parts.push(...pair('front-tip-winglet', foil([
      { le: [0.885, 0.33, 2.47], te: [0.885, 0.362, 2.34], t: 0.007, bow: 0.012 }, { le: [0.925, 0.336, 2.48], te: [0.925, 0.37, 2.335], t: 0.007, bow: 0.012 },
      { le: [0.947, 0.35, 2.49], te: [0.952, 0.385, 2.33], t: 0.006, bow: 0.006 },
    ], { steps: q.n(3, 1, 1), chord: q.n(6, 3, 2), edge: EDGE }), p.accent));
  } else if (end !== 'plain') {
    parts.push(...pair('front-diveplane', foil([
      { le: [0.95, 0.292, 2.62], te: [0.968, 0.392, 2.37], t: 0.008, bow: 0.022 }, { le: [0.976, 0.296, 2.6], te: [0.985, 0.388, 2.375], t: 0.007, bow: 0.02 }, { le: [0.983, 0.306, 2.585], te: [0.991, 0.394, 2.38], t: 0.006, bow: 0.016 },
    ], { chord: q.n(8, 3, 2), edge: EDGE }), carbon));
  }
  // short pylons under the nose, or the second element carrying it
  const up = nose.lift * 0.6;
  parts.push(...pair('front-nose-stay', plate(0.062 * Math.min(1.1, nose.width), 0.012, nose.tip === 'middle'
    ? [[2.93, 0.226], [2.82, 0.3 + up], [2.6, 0.29 + up], [2.84, 0.236]] : [[2.97, 0.222], [2.94, 0.25 + up], [2.76, 0.25 + up], [2.87, 0.236]]), carbon));
  if (!q.full) return parts;
  // Thin metal hoops hold the elements apart: each stands on a plate with two screws ahead of the slot and on another behind it.
  const feet: BufferGeometry[] = [], screws: BufferGeometry[] = [];
  for (const [i, [k, x]] of ([[0, 0.34], [0, 0.7], [1, 0.52], [2, 0.45]] as const).entries()) {
    const [ahead, behind] = [section(load, k, x), section(load, k + 1, x)], long = (s: Blade) => Math.hypot(s.te[1] - s.le[1], s.te[2] - s.le[2]);
    const slot = (ahead.le[2] - behind.le[2] - 0.004) / (ahead.le[2] - ahead.te[2]), ends = [[k, slot - 0.03 / long(ahead), slot], [k + 1, 0.05, 0.05 + 0.026 / long(behind)]] as const;
    for (const [element, from, to] of ends) {
      const at = (u: number, side: number, up: number) => onTop(section(load, element, x + side), u, up);
      feet.push(sheet([from, (from + to) / 2, to].map(u => [-0.009, 0.009].map(side => at(u, side, 0.0008))), 0.0016));
      for (const side of [-0.005, 0.005]) screws.push(rod(at((from + to) / 2, side, 0.001), at((from + to) / 2, side, 0.0032), 0.0028, 0.0024, 6));
    }
    const a = onTop(ahead, ends[0][2] - 0.004 / long(ahead), 0), b = onTop(behind, ends[1][1] + 0.01 / long(behind), 0), span = Math.hypot(b[1] - a[1], b[2] - a[2]), [y, z] = [(b[1] - a[1]) / span, (b[2] - a[2]) / span];
    const hoop = [[-0.006, 0], [-0.003, 0.011], [span * 0.3, 0.021], [span * 0.72, 0.0195], [span + 0.004, 0.009], [span + 0.012, 0], [span + 0.002, 0], [span * 0.68, 0.0135], [span * 0.32, 0.0145], [0.004, 0.0035]];
    parts.push(...pair(`front-slot-stay-${i + 1}`, plate(x, 0.0035, hoop.map(([d, h]): [number, number] => [a[2] + z * d + y * h, a[1] + y * d - z * h])), alloy));
  }
  parts.push(...pair('front-slot-foot', join(feet), alloy), ...pair('front-slot-bolt', join(screws), dark));
  // the screw that sets the flaps stands on the joint
  const seat = section(load, 2, JOINT), lug = section(load, 3, JOINT), foot = mix(seat.le, seat.te, 0.8), head = add(mix(lug.le, lug.te, 0.2), [0, 0.022, 0.006]);
  parts.push(...pair('front-slot-screw', join([rod(foot, head, 0.0045, 0.0045), rod(add(head, [0, -0.012, 0.003]), add(head, [0, 0.006, -0.002]), 0.0075, 0.007)]), carbon));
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
  return part(`rear-flight-number-${number}`, raceNumber(number, rearGraphic, p.straight), p.number ?? ink(p.rearFlap));
}

function rearWing({ rearEndplate }: CarDesign, p: Paints, q: Detail): Part[] {
  const swage = rearEndplate === 'swage';
  const steps = q.n(4, 1, 1), chord = q.n(9, 4, 2);
  const main = span([[0, 0.75, 0.82], [0.17, 0.751, 0.82], [0.31, 0.764, 0.82], [0.42, 0.786, 0.821], [0.49, 0.798, 0.83], [0.558, 0.804, 0.836]]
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
    part('rear-cranked-mainplane', foil(main, { steps, chord, edge: 0.0014 }), p.rearMain),
    ...paint('rear-swept-flap', foil(flap, { steps: q.n(3, 1, 1), chord, edge: 0.0014 }), p.rearFlap, p.blocks('rearFlap'))
      .map((flap): Part => ({ ...flap, painted: (x, _y, z) => Math.min(FLAP.le[1] - z, z - FLAP.te[1], 0.46 - Math.abs(x)) - 0.018 })),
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
