import type { CarDesign } from '../../render/car/designs';
import type { Part } from '../contract';
import {
  carbon, dark, glass, gunmetal, loft, novaMark, oval, pair, part, plate, raceNumber, rod, shell, skin, tube, type Point,
} from './geometry';
import { ink, type Paints } from './livery';

// Follow the same tessellation as the paint, including the shoulder creases.
function overlay(rows: Point[][], start: number, end: number, dx: number, dy: number) {
  return skin(rows.map(row => row.slice(start, end + 1).map(([x, y, z]): Point => [x + dx, y + dy, z])));
}

function sidepods({ pod: spec, louvres }: CarDesign, p: Paints): Part[] {
  const { inlet, inletTop: top, inletShift: shift, width, downwash, undercut } = spec;
  const height = { oval: 0.179, letterbox: 0.096, tall: 0.231, overbite: 0.154 }[inlet];
  const radius = { oval: 0.228, letterbox: 0.236, tall: 0.177, overbite: 0.214 }[inlet];
  const power = { oval: 0.85, letterbox: 0.46, tall: 0.65, overbite: 0.56 }[inlet];
  const center = top - height / 2;
  const fall = downwash * 0.226;
  const pod = shell([
    [-1.52, 0.143, 0.032, 0.143, 0.225], [-1.307, 0.292, 0.146, 0.11, 0.288],
    [-1.125, 0.373, 0.205, 0.095, 0.35 - fall * 0.32], [-0.881, 0.417, 0.259, 0.102, top - 0.17 - fall * 0.79],
    [-0.652, 0.443, 0.297, 0.113, top - 0.102 - fall * 0.61], [-0.387, 0.448, 0.311, 0.129, top - 0.043 - fall * 0.37],
    [-0.143, 0.468, 0.305, 0.154, top + 0.004 - fall * 0.17], [0.1, 0.476, 0.289, 0.204, top + 0.011],
    [0.308, 0.465, 0.272, 0.26 * undercut, top + 0.012], [0.475 + shift, 0.457, 0.247, top - height - 0.082, top + 0.009],
    [0.556 + shift, 0.449, radius + 0.017, top - height - 0.023, top + 0.004],
    [0.589 + shift, 0.445, radius, top - height, top],
  ], power, 0.213 * undercut);
  for (const row of pod) {
    for (const point of row) point[0] = 0.19 + (point[0] - 0.19) * width;
  }
  const cx = 0.19 + 0.255 * width;
  const rim = pod[pod.length - 1];
  const intake = (z: number, scale: number) => rim.map(([x, y]): Point =>
    [cx + (x - cx) * scale, center + (y - center) * scale, z + shift]);
  const lip = intake(0.597, 0.84);
  const vents = pod.slice(8, 9 + louvres);
  const parts = [
    ...pair('sidepod', skin([...pod, lip], { wrap: true }), p.sidepods),
    ...pair('radiator-throat', skin([lip, intake(0.54, 0.76), intake(0.486, 0.65)], { wrap: true }), carbon),
    ...pair('radiator-core', skin([intake(0.473, 0.7), intake(0.489, 0.68)], { caps: true }), dark),
    ...pair('intake-splitter', rod([cx - 0.037, top - height, 0.582 + shift], [cx + 0.028, top, 0.582 + shift], 0.007), gunmetal),
    ...pair('intake-brow', tube(rim.slice(2, 15), 0.006, 16), p.sun?.red ?? p.accent),
    ...pair('intake-shelf', skin([.24, .36, .53, .66].map(x => {
      const y = top + .008 - .034 * Math.abs(x - .44);
      return [[x, y, .46 + shift], [x, y + .006, .61 + shift], [x, y - .002, .65 + shift], [x, y - .018, .655 + shift]];
    })), p.sidepods),
    ...pair('sidepod-undercut', overlay(pod, 20, 27, 0, -0.002), carbon),
    ...pair('sidepod-lower', overlay(pod, 27, 31, 0.001, -0.002), p.lower),
    ...pair('sidepod-sash', overlay(pod, 1, p.pattern === 'sweep' ? 5 : 3, 0.002, 0.001), p.accent),
    ...pair('sidepod-piping', overlay(pod, 0, 1, 0.002, 0.001), p.secondary),
  ];
  if (louvres) parts.push(...pair('heat-extractor', overlay(vents, 5, 10, 0, 0.002), dark));
  for (let i = 1; i < vents.length; i++) {
    const lipEdge = vents[i - 1].slice(5, 11).map(([x, y, z]): Point => [x, y + 0.024, z]);
    const root = vents[i].slice(5, 11).map(([x, y, z]): Point => [x, y + 0.003, z]);
    parts.push(...pair(`extractor-gill-${i}`, skin([lipEdge, root]), carbon));
  }
  return parts;
}

function powerCover({ cover: { saddle, serrated }, airbox }: CarDesign, p: Paints): Part[] {
  const teeth: [number, number][] = [];
  if (serrated) {
    for (let i = 0; i < 7; i++) {
      const z = -1.43 + i * 0.074;
      const crest = 0.829 + i * 0.008 + i * i * 0.0005;
      teeth.push([z, crest], [z + 0.046, crest - 0.022]);
    }
  }
  const cover = shell([
    [-2.01, 0, 0.117, 0.393, 0.592], [-1.856, 0, 0.167, 0.312, 0.641],
    [-1.467, 0, 0.219, 0.225, 0.651], [-1.126, 0, 0.246 + saddle, 0.198, 0.688 + saddle],
    [-0.866, 0, 0.27 + saddle, 0.194, 0.764 + saddle], [-0.568, 0, 0.294, 0.285, 0.846],
    [-0.369, 0, 0.308, 0.342, 0.883], [-0.225, 0, 0.268, 0.443, 0.847],
    [-0.157, 0, 0.188, 0.538, 0.775],
  ], 0.94);
  const lip = Array.from({ length: 32 }, (_, i): Point => {
    const a = i * Math.PI / 16;
    const round = (v: number) => Math.sign(v) * Math.abs(v) ** .73;
    return [.102 * airbox * round(Math.cos(a)), .939 + .077 * round(Math.sin(a)), -.125];
  });
  return [
    part('power-cover', skin(cover, { caps: true }), p.engineCover),
    ...pair('engine-pinstripe', overlay(cover, 5, 6, 0.001, 0.002), p.accent),
    part('dorsal-sail', plate(0, 0.022, [
      [-1.878, 0.6], [-1.785, 0.758], [-1.44, 0.796], ...teeth, [-0.901, 0.879],
      [-0.442, 0.977], [-0.294, 0.982], [-0.431, 0.689], [-1.384, 0.58],
    ]), p.engineCover),
    ...pair('sail-comet', plate(0.014, 0.003, [
      [-1.825, 0.654], [-1.776, 0.739], [-1.363, 0.782], [-0.863, 0.865], [-1.396, 0.738],
    ]), ink(p.engineCover)),
    part('ram-scoop', loft([
      [-0.841, 0, 0.037, 0.71, 0.841], [-0.589, 0, 0.098, 0.73, 0.944],
      [-.37, 0, .123, .778, 1.015], [-.196, 0, .126, .81, 1.033],
      [-.156, 0, .111, .85, 1.022],
    ], .73).scale(airbox, 1, 1), p.sun?.yellow ?? p.engineCover),
    part('airbox', oval([0, .939, -.146], [.098 * airbox, .072, .009], 24), dark),
    part('airbox-throat', skin([lip.map(([x, y]) => [x * .85, .939 + (y - .939) * .86, -.154]), lip], { wrap: true }), dark),
    part('airbox-lip', tube(lip, .011, 32, true), p.sun?.yellow ?? p.engineCover),
    ...pair('airbox-web', rod([.054 * airbox, .872, -.131], [.015, .998, -.131], .004), carbon),
    part('camera-mast', rod([0, 1.006, -.289], [0, 1.085, -.289], .022, .014), carbon),
    part('camera-pod', rod([-.147, 1.085, -.289], [.147, 1.085, -.289], .024, .024, 16), carbon),
    part('camera-lens', oval([0, 1.085, -.265], [.018, .013, .008], 12), glass),
  ];
}

export function body(design: CarDesign, p: Paints): Part[] {
  const { width, tip, lift } = design.nose;
  const trim = tip === 'middle' ? 0.281 : 0;
  const up = lift + trim * 0.105;
  const nose = shell([
    [0.501, 0, 0.228, 0.127, 0.55], [0.641, 0, 0.291, 0.119, 0.619],
    [0.793, 0, 0.291, 0.123, 0.63], [1.031, 0, 0.252, 0.144, 0.6019],
    [1.26, 0, .208, .175, .579], [1.501, 0, .182, .198, .5549],
    [1.705, 0, .16, .215, .5345], [1.84, 0, .147, .226, .521],
    [2.095 - trim * 0.26, 0, .125 * Math.sqrt(width), .222, .455 + up * .4],
    [2.302 - trim * 0.52, 0, .116 * Math.sqrt(width), .196 + up * .5, .371 + up * .75],
    [2.503 - trim * .8, 0, .109 * Math.sqrt(width), .148 + up, .276 + up],
    [2.609 - trim * 0.91, 0, 0.107 * width, 0.144 + up, 0.229 + up],
    [2.669 - trim, 0, 0.076 * width, 0.158 + up, 0.203 + up], [2.681 - trim, 0, 0.043 * width, 0.169 + up, 0.188 + up],
  ], 0.53);
  return [
    part('monocoque', loft([
      [-2.064, 0, 0.129, 0.153, 0.444], [-1.723, 0, 0.219, 0.087, 0.491],
      [-1.12, 0, 0.253, 0.069, 0.484], [-0.611, 0, 0.31, 0.061, 0.475],
      [-0.098, 0, 0.328, 0.064, 0.465], [0.521, 0, 0.317, 0.073, 0.458],
      [0.862, 0, 0.257, 0.095, 0.447], [1.304, 0, 0.146, 0.184, 0.387],
    ], 0.56), carbon),
    part('nose', skin(nose, { caps: true }), p.nose),
    part('nose-belly', overlay(nose, 17, 31, 0, -0.002), carbon),
    ...pair('nose-shoulder', overlay(nose, 3, 4, .003, .002), p.accent),
    ...(p.sun ? [
      part('nose-sun', skin(nose.slice(16, 23).map((row, i) => row.slice(0, 17).map(([x, y, z], j): Point => {
        const [u, v, w] = nose[17][j];
        const taper = i === 0 ? .075 * Math.abs(j - 8) : 0;
        return [(x + (u - x) * taper) * 1.045, y + (v - y) * taper + .005, z + (w - z) * taper];
      }))), p.sun.yellow),
      ...pair('nose-chevron', overlay(nose.slice(14, 18), 1, 5, .009, .007), p.sun.red),
    ] : []),
    part('nose-stencil', novaMark((u, v) => [(u - .5) * .162, .53 + .014 * v, 1.8 - .14 * v]), ink(p.nose)),
    part('nose-duct', oval([0, .178 + up, 2.68 - trim], [.027, .008, .004], 12), dark),
    part('nose-aerial', rod([0, .608, .915], [0, .747, .934], .005, .002), carbon),
    ...sidepods(design, p), ...powerCover(design, p),
  ];
}

export function noseNumber(number: number, p: Paints): Part {
  return part(`nose-flight-number-${number}`, raceNumber(number, (u, v) => {
    const z = 1.575 - 0.303 * v;
    return [(u - 0.5) * 0.179, 0.708 - z * 0.1, z];
  }), p.sun?.red ?? ink(p.nose));
}
