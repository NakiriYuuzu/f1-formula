import type { CarDesign } from '../../render/car/designs';
import type { Part } from '../contract';
import {
  alloy, carbon, dark, foil, glass, grid, gunmetal, loft, matte, paint, pair, part, plate, raceNumber, rod,
  seam, section, sheet, sideAt, smooth, topAt, tube, turn, type Corner, type Detail, type Finish, type Point, type Station,
} from './geometry';
import { CONE } from './floor';
import { ink, type Paints } from './livery';
import { PIECE } from './pieces';

/** Where the nose cone bolts to the survival cell. */
export const BULKHEAD = 1.42;

// z, top height, top half width, side half width and its height, bottom half width, bottom height
const TUB: [number, number, number, number, number, number, number][] = [
  [-0.45, 0.668, 0.25, 0.36, 0.5, 0.33, 0.08], [-0.08, 0.752, 0.246, 0.364, 0.5, 0.335, 0.08],
  [0.2, 0.752, 0.24, 0.357, 0.49, 0.322, 0.085], [0.38, 0.69, 0.234, 0.348, 0.478, 0.308, 0.094], [0.65, 0.684, 0.214, 0.32, 0.45, 0.275, 0.115],
  [0.95, 0.679, 0.184, 0.268, 0.425, 0.215, 0.15],  [1.65, 0.615, 0.126, 0.182, 0.39, 0.13, 0.202], [2, 0.557, 0.112, 0.156, 0.365, 0.112, 0.216],
  [2.3, 0.487, 0.103, 0.138, 0.336, 0.098, 0.224], [2.8, 0.334, 0.085, 0.107, 0.275, 0.077, 0.226],
  [2.94, 0.272, 0.064, 0.081, 0.249, 0.057, 0.225], [3, 0.239, 0.016, 0.022, 0.234, 0.014, 0.231],
];
/** Tip of the long nose, which comes down on the wing 0.12 m behind its leading edge. Tops of the whole table: the outlines of three cars seen from the side, to 3 cm. */
const NOSE_END = 3;

/** Survival cell and nose as one skin; the design changes how wide, high and long its front is. */
function tub({ nose }: CarDesign): Station[] {
  const reach = nose.tip === 'middle' ? 0.13 : 0;
  return TUB.map(([z, top, wt, ws, ym, wb, low]) => {
    const front = smooth((z - 1.1) / 1.2), k = 1 + (nose.width - 1) * front;
    const up = (nose.lift + reach * 0.32) * smooth((z - 1.2) / 1.8);
    return {
      z: z <= 1.65 ? z : 1.65 + (z - 1.65) * (NOSE_END - reach - 1.65) / (NOSE_END - 1.65),
      poly: [[0, top + up], [wt * k, top + up, 0.86], [ws * k, ym + up], [wb * k, low + up, 0.72], [0, low + up]],
    };
  });
}

const tubShape = (q: Detail) => ({ along: q.n(3, 1, 1), around: q.n(4, 2, 1), symmetric: true });

/** Height of the bodywork ahead of the driver. */
export function tubTop(design: CarDesign): (x: number, z: number) => number {
  const at = section(tub(design), { along: 1, around: 8, symmetric: true });
  return (x, z) => topAt(at(z), x);
}

/** Half width of the bodywork that the front suspension goes into. */
export function tubSide(design: CarDesign): (y: number, z: number) => number {
  const at = section(tub(design), { along: 1, around: 6, symmetric: true });
  return (y, z) => sideAt(at(z), y);
}

/** The same for the rear suspension: engine cover or gearbox, whichever is wider. */
export function tailSide(design: CarDesign): (y: number, z: number) => number {
  const shape = { along: 1, around: 4, symmetric: true }, over = section(cover(design), shape), box = section(CONE, shape);
  return (y, z) => Math.max(sideAt(over(z), y), z < CONE[CONE.length - 1].z ? sideAt(box(z), y) : -Infinity);
}

/** The far mesh needs every second station only. */
const sparse = (stations: Station[], q: Detail) => q.far ? stations.filter((_, i) => i % 2 === 0 || i === stations.length - 1) : stations;

const OPENING = { z: 0.275, length: 0.445, width: 0.212 };
const opening = (angle: number, k = 1): [number, number] => {
  const p = (v: number) => Math.sign(v) * Math.abs(v) ** 0.74;
  const s = Math.sin(angle);
  // narrower ahead of the steering wheel
  return [OPENING.width * k * p(Math.cos(angle)) * (1 - 0.13 * Math.max(0, s)), OPENING.z + OPENING.length * k * p(s)];
};

function survivalCell(design: CarDesign, p: Paints, q: Detail): Part[] {
  const skin = loft(sparse(tub(design), q), tubShape(q));
  const hole = (x: number, y: number, z: number) => y < 0.56 ? -1 : 0.2 * (1
    - (Math.abs(x) / (OPENING.width * (1 - 0.13 * Math.max(0, (z - OPENING.z) / OPENING.length)))) ** 2.7
    - (Math.abs(z - OPENING.z) / OPENING.length) ** 2.7);
  const belly = (x: number, y: number, z: number) => 0.232 - 0.05 * smooth((0.9 - z) / 0.8) - y;
  const top = tubTop(design);
  const steps = q.n(40, 18, 10);
  const rim = Array.from({ length: steps }, (_, i): Point => {
    const [x, z] = opening(2 * Math.PI * i / steps);
    return [x, top(x, z) - 0.004, z];
  });
  const cone = (_x: number, _y: number, z: number) => z - BULKHEAD;
  const [cell, nose] = [
    paint('monocoque', skin, p.primary, [
      { within: [cone], finish: null }, ...p.blocks('chassis'), { within: [belly], finish: carbon }, { within: [hole], finish: null },
      ...(q.full ? [seam(0.79, p.primary), seam(BULKHEAD, p.primary)] : []),
    ]),
    paint('nose', skin, p.nose, [
      { within: [(x, y, z) => -cone(x, y, z)], finish: null }, ...p.blocks('nose'),
      { within: [(_x, y, z) => 0.204 + 0.031 * (z - BULKHEAD) - y], finish: carbon },
      ...(q.full ? [seam(2.36, p.nose)] : []),
    ]),
  ];
  const parts = [...cell, ...nose];
  if (q.far) return [...parts, part('cockpit-lining', grid([rim, rim.map(([x, , z]): Point => [x * 0.6, 0.5, z * 0.7])], { ring: true, facing: [0, 1, 0], caps: false }), dark)];
  parts.push(
    part('cockpit-lining', grid([rim, rim.map(([x, , z]): Point => [x * 0.97, 0.54, z]), rim.map(([x, , z]): Point => [x * 0.8, 0.4, OPENING.z + (z - OPENING.z) * 0.9]),
      rim.map(([, , z]): Point => [0, 0.36, OPENING.z + (z - OPENING.z) * 0.8])], { ring: true, facing: [0, 1, 0] }), dark),
    part('cockpit-rim', tube(rim, [0.014, 0.011], { steps: 1, sides: q.n(8, 5, 4), closed: true }), matte),
    // padded head surround
    part('cockpit-bolster', tube([[0.176, 0.615, 0.53], [0.192, 0.67, 0.41], [0.2, 0.715, 0.25], [0.196, 0.747, 0.08], [0.156, 0.763, -0.03],
      [0.08, 0.77, -0.07], [0, 0.772, -0.08], [-0.08, 0.77, -0.07], [-0.156, 0.763, -0.03], [-0.196, 0.747, 0.08], [-0.2, 0.715, 0.25], [-0.192, 0.67, 0.41], [-0.176, 0.615, 0.53]],
    [0.034, 0.046], { steps: q.n(4, 2, 1), sides: q.n(10, 6, 4) }), matte),
  );
  if (!q.full) return parts;
  // windscreen lip, pitot, antenna and the nose cameras
  const lip = Array.from({ length: 9 }, (_, i): Point => {
    const [x, z] = opening(Math.PI * (0.18 + 0.64 * i / 8), 1.03);
    return [x, top(x, z), z];
  });
  parts.push(
    // A clear strip stands in front of the opening (3.12.1): its foot, and the upper edge that catches the light. One looks through the rest.
    part('cockpit-lip', sheet([lip, lip.map(([x, y, z]): Point => [x * 0.99, y + 0.013, z - 0.006])], 0.004), carbon),
    part('cockpit-screen-edge', sheet([0.0415, 0.044].map(up => lip.map(([x, y, z]): Point => [x * 0.98, y + up, z - 0.012])), 0.003), glass),
    part('nose-pitot', rod([0, top(0, 1.33) - 0.01, 1.33], [0, top(0, 1.33) + 0.052, 1.35], 0.005, 0.003), carbon),
    part('nose-pitot-head', rod([0, top(0, 1.33) + 0.05, 1.328], [0, top(0, 1.33) + 0.054, 1.38], 0.004, 0.003), gunmetal),
    part('nose-antenna', rod([0, top(0, 1.24) - 0.01, 1.24], [0, top(0, 1.24) + 0.15, 1.225], 0.002, 0.002), dark),
    ...pair('nose-camera', foil([0.1, 0.262].map(x => ({ le: [x, 0.48 + design.nose.lift, 2.165 - 0.1 * x], te: [x, 0.474 + design.nose.lift, 2.085 - 0.1 * x], t: 0.045 })), { chord: 5 }), carbon),
  );
  return parts;
}

// Engine cover: half outline from the spine to the skirt.
const COVER: [z: number, ...outline: Corner[]][] = [
  [-2.26, [0, 0.592], [0.036, 0.59], [0.066, 0.55], [0.08, 0.5], [0.088, 0.45], [0.09, 0.39], [0.07, 0.335], [0, 0.32]],
  [-2.12, [0, 0.628], [0.032, 0.625], [0.064, 0.573], [0.083, 0.515], [0.097, 0.455], [0.106, 0.39], [0.09, 0.32], [0, 0.29]],
  [-1.85, [0, 0.704], [0.028, 0.699], [0.062, 0.628], [0.09, 0.555], [0.118, 0.48], [0.142, 0.4], [0.135, 0.3], [0, 0.26]],
  [-1.5, [0, 0.82], [0.03, 0.814], [0.074, 0.725], [0.114, 0.625], [0.162, 0.525], [0.212, 0.42], [0.205, 0.29], [0, 0.24]],
  [-1.15, [0, 0.928], [0.038, 0.921], [0.088, 0.823], [0.138, 0.712], [0.214, 0.607], [0.29, 0.5], [0.285, 0.34], [0, 0.28]],
  [-0.8, [0, 0.993], [0.05, 0.988], [0.1, 0.88], [0.146, 0.77], [0.248, 0.684], [0.352, 0.587], [0.347, 0.4], [0, 0.34]],
  [-0.42, [0, 1.019], [0.066, 1.017], [0.11, 0.927], [0.128, 0.8], [0.24, 0.718], [0.364, 0.642], [0.372, 0.45], [0, 0.4]],
  [-0.22, [0, 1.015], [0.07, 1.014], [0.108, 0.929], [0.114, 0.8], [0.215, 0.716], [0.35, 0.652], [0.366, 0.455], [0, 0.41]],
  [-0.1, [0, 1.007], [0.07, 1.007], [0.104, 0.931], [0.102, 0.802], [0.14, 0.7], [0.235, 0.622], [0.29, 0.46], [0, 0.42]],
];

function cover({ cover: { saddle } }: CarDesign): Station[] {
  return COVER.map(([z, ...outline]) => {
    // a saddle cooler fills the hips over the power unit
    const bulge = saddle * Math.exp(-(((z + 0.95) / 0.42) ** 2));
    return { z, poly: outline.map(([x, y], i): Corner => [x + (i > 1 && i < 6 ? bulge * 0.9 : 0), y + (i > 1 && i < 5 ? bulge * 0.7 : 0)]) };
  });
}

/** Centre height of the intake, whose lip reaches y 1.02: 1.01 to 1.03 in five photographs from the side. And of the tailpipe. */
const INTAKE = 0.927, EXHAUST = 0.503;

function powerCover(design: CarDesign, p: Paints, q: Detail): Part[] {
  const { cover: { serrated }, airbox: size } = design;
  const stations = cover(design);
  // intake snorkel over the driver's head: outer skin, lip, then the dark duct
  const ring = (z: number, k: number, back = 0): Point[] => Array.from({ length: q.n(32, 14, 8) }, (_, i): Point => {
    const a = 2 * Math.PI * i / q.n(32, 14, 8), s = Math.sin(a), c = Math.cos(a);
    const round = (v: number) => Math.sign(v) * Math.abs(v) ** 0.82;
    const y = INTAKE + k * 0.088 * round(s);
    return [size * k * 0.108 * round(c) * (1 - 0.13 * s), y, z + back * (y - INTAKE)];
  });
  const outer = [ring(-0.29, 0.8), ring(-0.22, 0.97), ring(-0.15, 1.035), ring(-0.08, 1.035, 0.16), ring(-0.045, 1, 0.2), ring(-0.037, 0.95, 0.2), ring(-0.042, 0.9, 0.2)];
  const duct = [ring(-0.042, 0.9, 0.2), ring(-0.1, 0.76), ring(-0.27, 0.5), ring(-0.27, 0)];
  // the front face lets the duct in; at a distance the tailpipe is a stub on the closed tail
  const tail = q.full ? Array.from({ length: 24 }, (_, i): Point => [0.066 * Math.cos(Math.PI * i / 12), EXHAUST + 0.066 * Math.sin(Math.PI * i / 12), -2.26]) : null;
  const skin = loft(sparse(stations, q), { along: q.n(3, 2, 1), around: q.n(3, 2, 1), symmetric: true, caps: [tail, ring(-0.1, 0.78)] });
  const pipe = q.n(24, 12, 6);
  const parts = [
    ...paint('power-cover', skin, p.engineCover, [
      ...p.blocks('cover'), ...(q.full ? [seam(-0.62, p.engineCover), seam(-1.72, p.engineCover)] : []),
    ]),
    ...paint('ram-scoop', grid(outer, { ring: true, facing: ([x, y]) => [x, y - INTAKE, 0] }), p.airbox, []),
    part('airbox', grid(duct, { ring: true, facing: ([x, y]) => [-x, INTAKE - y, 0] }), dark),
    part('exhaust-throat', turnZ(q.full ? [[0.062, -2.33], [0.058, -2.14], [0, -2.12]] : [[0.062, -2.33], [0, -2.28]], pipe), dark),
    part('exhaust-lip', turnZ(q.full ? [[0.072, -2.2], [0.07, -2.33], [0.066, -2.336], [0.062, -2.33]] : [[0.072, -2.2], [0.062, -2.33]], pipe), alloy),
  ];
  // shark fin
  const crest = design.cover.fin;
  const edge: [number, number][] = [[-0.62, 1.011], [-0.9, 0.997], [-1.3, 0.965], [-1.6, 0.935], [-1.8, 0.912], [-1.87, 0.885], [-1.895, 0.84], [-1.905, 0.66]];
  const spine = (z: number) => topAt(section(stations, { along: 1, around: 2, symmetric: true })(z), 0);
  const line = edge.map(([z, y]): [number, number] => [z, Math.max(spine(z) - 0.004, spine(z) + (y - spine(z)) * crest)]);
  parts.push(...paint('dorsal-sail', plate(0, 0.009, [...line, [-1.8, 0.66], [-1.4, 0.78], [-0.62, 0.94]]), p.engineCover, p.blocks('fin')));
  if (q.far) return parts;
  if (!q.full) return parts;
  parts.push(
    ...pair('wastegate', turnZ([[0.027, -2.22], [0.026, -2.3], [0.022, -2.3], [0.02, -2.24]], pipe, 0.086, 0.44), gunmetal),
  );
  if (serrated) {
    for (let i = 0; i < 6; i++) {
      const z = -0.98 - i * 0.085, x = 0.082 - i * 0.006;
      const y = topAt(section(stations, { along: 1, around: 3, symmetric: true })(z), x);
      parts.push(...pair(`cooling-gill-${i + 1}`, sheet([
        [[x - 0.025, y + 0.02, z + 0.03], [x + 0.03, y - 0.05, z + 0.03]],
        [[x - 0.022, y + 0.042, z - 0.03], [x + 0.036, y - 0.028, z - 0.03]],
      ], 0.004), carbon));
    }
  }
  return parts;
}

function turnZ(profile: [r: number, z: number][], steps: number, x = 0, y = EXHAUST) {
  const g = turn(profile.map(([r, z]) => [z, r]), steps);
  // the turned axis becomes +z
  const pos = g.getAttribute('position'), nor = g.getAttribute('normal');
  for (const a of [pos, nor]) for (let i = 0; i < a.count; i++) a.setXYZ(i, a.getZ(i) + (a === pos ? x : 0), a.getY(i) + (a === pos ? y : 0), a.getX(i));
  const index = g.index!;
  for (let i = 0; i < index.count; i += 3) { const b = index.getX(i + 1); index.setX(i + 1, index.getX(i + 2)); index.setX(i + 2, b); }
  return g;
}

export function body(design: CarDesign, p: Paints, q: Detail): Part[] {
  return [...survivalCell(design, p, q), ...powerCover(design, p, q)];
}

/** The bar with the cameras on the roll hoop: black on a team's first car, yellow on its second. */
export function cameraBar(second: boolean): Part[] {
  const finish: Finish = { color: second ? 0xd8f20a : 0x0e0f11, roughness: 0.42 };
  return [
    part('camera-mast', plate(0, 0.036, [[-0.27, 0.97], [-0.225, 1.106], [-0.135, 1.106], [-0.1, 0.97]]), carbon),
    part('camera-bar', foil([-0.1125, 0.1125].map(x => ({ le: [x, 1.116, -0.1], te: [x, 1.11, -0.2], t: 0.035 })), { chord: 6 }), finish),
    ...pair('camera-fin', plate(0.111, 0.003, [[-0.105, 1.116], [-0.14, 1.152], [-0.21, 1.152], [-0.202, 1.106]]), finish),
    ...pair('camera-lens', rod([0.08, 1.115, -0.108], [0.08, 1.115, -0.096], 0.011, 0.01, 10), glass),
  ].map(p => ({ ...p, piece: PIECE.camera }));
}

export function noseNumber(number: number, p: Paints): Part {
  // Between the front arms, in whatever stands out from the paint there. One digit is 135 mm wide; two share the width of the nose.
  const front = 1.735, top = tubTop(p.design), side = Math.max(...section(tub(p.design), { along: 1, around: 6, symmetric: true })(front).map(([x]) => x));
  const width = number > 9 ? Math.min(0.25, 1.45 * side) : 0.3, z0 = front - 0.11, y0 = top(0, z0);
  const under = p.blocks('nose').reduce((paint, { within, finish }) => (finish && within.every(field => field(0, y0, z0) > 0) ? finish : paint), p.nose);
  return part(`nose-flight-number-${number}`, raceNumber(number, (u, v) => {
    const x = (u - 0.5) * width, z = front - 0.215 * v;
    return [x, top(x, z) + 0.003, z];
  }), p.number ?? ink(under));
}
