import type { BufferGeometry } from 'three';
import type { CarDesign } from '../../render/car/designs';
import type { Part } from '../contract';
import {
  alloy, carbon, dark, gunmetal, lamp, loft, novaMark, oval, pair, part, plate, raceNumber, rod, skin, type Point,
} from './geometry';
import { ink, type Paints } from './livery';

type Foil = [x: number, z: number, y: number, chord: number, rise: number];

function span(half: Foil[]): Foil[] {
  return [...half.slice(1).reverse().map(([x, z, y, c, r]): Foil => [-x, z, y, c, r]), ...half];
}

function wing(stations: Foil[], thickness: number): BufferGeometry {
  const profile = [
    [0, 0], [0.045, 0.39], [0.14, 0.5], [0.86, 0.5], [0.98, 0.27], [1, 0],
    [0.978, -0.29], [0.94, -0.5], [0.14, -0.5], [0.04, -0.35],
  ];
  return skin(stations.map(([x, z, y, chord, rise]) => profile.map(([u, depth]): Point =>
    [x, y + rise * u + depth * thickness, z - chord * u])), { caps: true, reverse: true });
}

function stripe(stations: Foil[], offset: number, from: number, to: number): BufferGeometry {
  return skin(stations.map(([x, z, y, chord, rise]) => [from, to].map((u): Point =>
    [x, y + rise * u + offset, z - chord * u])), { reverse: offset > 0 });
}

function frontWing({ frontEndplate: end, nose }: CarDesign, p: Paints): Part[] {
  const squared = end === 'squared';
  const main = span([
    [0, 2.764, 0.104, 0.276, 0.028], [0.18, 2.759, 0.102, 0.276, 0.028],
    [0.35, 2.745, 0.082, 0.266, 0.029], [0.56, 2.719, 0.077, 0.252, 0.03],
    [0.77, 2.678, 0.083, 0.231, 0.035], [0.909, 2.638, 0.119, 0.213, 0.036],
    [0.977, 2.607, 0.151, 0.205, 0.037],
  ]);
  const mid = main.map(([x, z, y, chord, rise]): Foil => [x, z - chord + .044, y + rise + .021, .118, .043]);
  const upper = mid.map(([x, z, y, chord, rise]): Foil => [x, z - chord + .027, y + rise + (x ? .021 : -.044), .106, .048]);
  const flap = span([
    [0, 2.368, .185, .154, .058], [.19, 2.367, .262, .153, .067], [.25, 2.361, .274, .151, .067],
    [.43, 2.352, .259, .15, .071], [.61, 2.339, .241, .146, .062],
    [.754, 2.319, .234, .129, .056], [.875, 2.291, .258, .113, .041],
    [.977, 2.257, .299, .099, .028],
  ]);
  const parts = [
    part('front-mainplane', wing(main, .027), carbon),
    part('front-swept-leading-edge', stripe(main, .016, .14, .4), p.frontWing),
    part('front-slot', wing(mid, .018), p.sun ? carbon : p.secondary),
    part('front-slot-upper', wing(upper, .015), carbon),
    part('front-cascade', wing(flap, .018), p.frontWing),
    part('front-tracing', stripe(flap, .012, .72, .81), p.sun?.red ?? p.accent),
    ...pair('front-nose-stay', plate(0.087 * nose.width, 0.023, nose.tip === 'middle' ? [
      [2.248, 0.322], [2.352, 0.201], [2.483, 0.165], [2.369, 0.281],
    ] : [
      [2.388, 0.264], [2.477, 0.126], [2.613, 0.099], [2.552, 0.215 + nose.lift], [2.511, 0.272 + nose.lift],
    ]), carbon),
    ...pair('front-slot-stay', plate(0.704, 0.009, [
      [2.263, 0.239], [2.372, 0.164], [2.46, 0.102], [2.498, 0.103], [2.414, 0.192], [2.302, 0.239],
    ]), gunmetal),
    ...pair('front-fence', plate(0.979, 0.014, [
      [2.154, 0.089], [squared ? 2.152 : 2.205, 0.188], [2.179, 0.309], [2.337, 0.301],
      [2.462, squared ? 0.294 : 0.253], [2.602, squared ? 0.221 : 0.169],
      [2.646, 0.118], [2.612, 0.074], [2.374, 0.067],
    ]), p.frontWing),
    ...pair('front-fence-sabre', plate(0.989, 0.005, [
      [2.217, 0.272], [2.358, 0.209], [2.559, 0.125], [2.339, 0.16],
    ]), ink(p.frontWing)),
  ];
  if (p.sun) {
    for (const [i, foil] of [main, mid, upper, flap].entries()) {
      const slash = (section: number, edge: number): Point[] => [.1, .86].map(v => {
        const a = foil[section], b = foil[section + 1];
        const u = edge + v * .23;
        return [a[0] + (b[0] - a[0]) * u,
          (a[2] + a[4] * v) * (1 - u) + (b[2] + b[4] * v) * u + (i ? .013 : .02),
          (a[1] - a[3] * v) * (1 - u) + (b[1] - b[3] * v) * u];
      });
      for (const j of [foil.length - 4, foil.length - 3]) {
        parts.push(...pair(`front-swept-slash-${i}-${j}`, skin([slash(j, .08), slash(j, .57)], { reverse: true }), p.sun.red));
      }
    }
  }
  if (end === 'winglet') {
    parts.push(...pair('front-tip-winglet', wing([
      [0.889, 2.38, 0.315, 0.156, 0.04], [0.944, 2.435, 0.291, 0.224, 0.061], [0.981, 2.448, 0.241, 0.234, 0.053],
    ], 0.012), p.accent));
  } else if (end === 'diveplane') {
    parts.push(...pair('front-diveplane', wing([
      [0.833, 2.501, 0.174, 0.079, 0.047], [0.979, 2.558, 0.159, 0.188, 0.087],
    ], 0.012), carbon));
  } else if (squared) {
    parts.push(...pair('front-footplate', wing([
      [0.886, 2.544, 0.073, 0.255, 0.01], [0.989, 2.628, 0.071, 0.459, 0.009],
    ], 0.016), carbon));
  }
  return parts;
}

// The rising flap shows its underside to the chase camera. Screen right is -X.
function rearGraphic(u: number, v: number): Point {
  const t = 0.155 + 0.691 * v;
  return [(0.5 - u) * 0.211, 0.8005 + 0.172 * t, -2.294 - 0.166 * t];
}

export function rearNumber(number: number, p: Paints): Part {
  return part(`rear-flight-number-${number}`, raceNumber(number, rearGraphic), ink(p.rearFlap));
}

function rearWing({ rearEndplate }: CarDesign, p: Paints): Part[] {
  const swage = rearEndplate === 'swage';
  const main = span([
    [0, -2.023, 0.695, 0.305, 0.103], [0.26, -2.023, 0.695, 0.305, 0.103],
    [0.415, -2.026, 0.705, 0.299, 0.103], [0.505, -2.04, 0.699, 0.291, 0.105],
    [0.55, -2.056, swage ? 0.616 : 0.664, 0.283, 0.104], [0.58, -2.07, swage ? 0.55 : 0.606, 0.27, 0.107],
  ]);
  const flap = span([
    [0, -2.293, 0.815, 0.166, 0.172], [0.388, -2.293, 0.815, 0.166, 0.172],
    [0.482, -2.301, 0.822, 0.159, 0.17], [0.532, -2.305, 0.807, 0.15, 0.162],
    [0.56, -2.306, swage ? 0.744 : 0.776, 0.145, 0.159], [0.58, -2.307, swage ? 0.684 : 0.733, 0.142, 0.154],
  ]);
  const flash = (x: number, width: number) => skin([
    [rearGraphic(0.5 - x, 0), rearGraphic(0.5 - x - width, 0)],
    [rearGraphic(0.14 - x, 1), rearGraphic(0.14 - x - width, 1)],
  ], { reverse: true });
  return [
    part('rear-cranked-mainplane', wing(main, 0.045), p.rearWing),
    part('rear-leading-trace', stripe(main, .026, .15, .22), p.sun ? carbon : ink(p.rearWing)),
    part('rear-centre-pylon', rod([0, .57, -1.98], [0, .727, -2.138], .024, .017), carbon),
    ...pair('rear-flap-adjuster', rod([.36, .79, -2.274], [.36, .861, -2.34], .009), gunmetal),
    part('rear-swept-flap', wing(flap, 0.025), p.rearFlap),
    part('rear-flap-stencil', novaMark((u, v) => {
      const t = .18 + v * .65;
      return [(u - .5) * .706, .831 + .172 * t, -2.293 - .166 * t];
    }), ink(p.rearFlap)),
    ...pair('rear-flap-rivet', rod([.38, .912, -2.378], [.38, .922, -2.368], .007), alloy),
    part('rear-crown', stripe(flap, -0.0145, 0.86, 0.94), p.accent),
    ...pair('rear-split-flash', flash(0.78, 0.096), ink(p.rearFlap)),
    ...pair('rear-flash', flash(0.944, 0.49), p.rearFlap.color === p.primary.color ? p.secondary : p.primary),
    ...pair('rear-flap-tip', stripe(flap.slice(-4), -0.015, 0.142, 0.85), p.rearWing),
    ...pair('rear-swan-neck', plate(0.139, 0.026, [
      [-2.244, 0.346], [-2.184, 0.471], [-2.15, 0.65], [-2.232, 0.767], [-2.062, 0.718],
      [-2.003, 0.664], [-2.024, 0.521], [-2.008, 0.357],
    ]), gunmetal),
    part('flap-actuator', plate(0, 0.042, [
      [-2.062, 0.704], [-2.187, 0.831], [-2.299, 0.845], [-2.257, 0.794], [-2.209, 0.731],
    ]), carbon),
    part('flap-linkage', rod([0, 0.834, -2.251], [0, 0.868, -2.33], 0.012, 0.009), alloy),
    ...pair('rear-scroll', plate(0.579, 0.016, [
      [-2.415, 0.433], [-2.461, 0.895], [-2.285, 0.877], [-2.181, 0.827], [-2.09, 0.714],
      [swage ? -2.11 : -2.027, 0.563], [-2.069, 0.391], [-2.201, swage ? 0.537 : 0.458], [-2.282, 0.466],
    ]), p.rearWing),
    ...pair('rear-scroll-inlay', plate(0.589, 0.005, [
      [-2.442, 0.878], [-2.278, 0.854], [-2.177, 0.795], [-2.079, 0.599],
      [-2.201, 0.701], [-2.307, 0.734], [-2.423, 0.733],
    ]), p.accent),
    ...pair('rear-scroll-cut', plate(0.59, 0.004, [
      [-2.413, 0.683], [-2.248, 0.694], [-2.099, 0.552], [-2.278, 0.64],
    ]), ink(p.rearWing)),
    ...pair('rear-marker', rod([0.579, 0.529, -2.433], [0.579, 0.707, -2.451], 0.012, 0.012), lamp),
    ...pair('rear-beam', wing([
      [0.052, -2.139, 0.373, 0.161, 0.086], [0.29, -2.101, 0.353, 0.178, 0.1],
      [0.457, -2.094, 0.341, 0.185, 0.111], [0.58, -2.118, 0.384, 0.186, 0.109],
    ], 0.03), carbon),
  ];
}

export function aero(design: CarDesign, p: Paints): Part[] {
  const parts = [
    ...frontWing(design, p), ...rearWing(design, p),
    part('venturi-floor', loft([
      [-2.353, 0, 0.544, 0.192, 0.235], [-2.23, 0, 0.552, 0.144, 0.199],
      [-1.98, 0, 0.554, 0.087, 0.139], [-1.63, 0, 0.553, 0.045, 0.116],
      [-1.342, 0, 0.572, 0.045, 0.095], [-1.249, 0, 0.766, 0.046, 0.094],
      [-0.93, 0, 0.801, 0.046, 0.09], [0.43, 0, 0.805, 0.046, 0.087],
      [0.764, 0, 0.748, 0.047, 0.101], [0.963, 0, 0.552, 0.05, 0.147], [1.104, 0, 0.221, 0.065, 0.159],
    ], 0.39), carbon),
    ...pair('floor-scythe', loft([
      [-1.259, 0.704, 0.025, 0.077, 0.177], [-1.092, 0.775, 0.039, 0.072, 0.125],
      [-0.34, 0.81, 0.024, 0.064, 0.085], [0.495, 0.79, 0.035, 0.066, 0.123],
      [0.777, 0.708, 0.014, 0.076, 0.159],
    ], 0.72), gunmetal),
    ...pair('diffuser-shoulder', rod([0.063, 0.228, -2.351], [0.535, 0.218, -2.349], 0.009), gunmetal),
    part('rear-impact-cone', loft([
      [-2.347, 0, 0.063, 0.222, 0.446], [-2.057, 0, 0.167, 0.177, 0.47],
      [-1.755, 0, 0.197, 0.115, 0.5],
    ], 0.58), carbon),
    part('exhaust-throat', rod([0, 0.559, -2.305], [0, 0.532, -1.714], 0.074, 0.104, 24), dark),
    part('exhaust-lip', skin(Array.from({ length: 32 }, (_, i) => {
      const a = i * Math.PI / 16;
      return [[0.064, -2.282], [0.067, -2.332], [0.076, -2.337], [0.081, -2.326], [0.087, -2.024]]
        .map(([r, z]): Point => [r * Math.cos(a), 0.56 + r * Math.sin(a), z]);
    }), { loop: true, reverse: true }), alloy),
    part('rain-light-bezel', plate(0, 0.118, [
      [-2.385, 0.272], [-2.385, 0.45], [-2.316, 0.461], [-2.317, 0.252],
    ]), dark),
  ];
  for (const x of [0.08, 0.25, 0.405, 0.535]) {
    parts.push(...pair(`diffuser-vane-${x * 1000}`, plate(x, 0.012, [
      [-2.362, 0.219], [-2.353, 0.068 + x * 0.065], [-2.185, 0.052], [-1.6, 0.042],
      [-1.61, 0.071], [-1.975, 0.111], [-2.222, 0.178],
    ]), carbon));
  }
  for (let i = 0; i < 15; i++) {
    const center: Point = [(i % 3 - 1) * 0.034, 0.298 + Math.floor(i / 3) * 0.032, -2.389];
    parts.push(part(`rain-light-${i}`, oval(center, [0.014, 0.013, 0.007], 8), lamp));
  }
  return parts;
}
