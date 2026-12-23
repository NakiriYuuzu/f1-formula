import type { BufferGeometry } from 'three';
import { BASE_DESIGN, type CarDesign } from '../../render/car/designs';
import { CORNERS, TYRES, WHEEL_RADIUS, type Part } from '../contract';
import { tailSide, tubSide, tubTop } from './body';
import {
  add, alloy, carbon, dark, DETAILS, foil, gold, grid, gunmetal, join, lerp, loft, matte, mirror, mix, pair, part, rod, sheet, smooth, sub, turn, unit,
  type Corner, type Detail, type Finish, type Point,
} from './geometry';
import type { Paints } from './livery';

type Profile = [x: number, radius: number][];
const RUBBER: Finish = { color: 0x1b1c1f, roughness: 0.83, finish: 'rubber' };
const RIM: Finish = { color: 0x565b62, roughness: 0.42, metalness: 0.8 };
/** Inside of the rim, dull with brake dust. */
const BARREL: Finish = { color: 0x24262a, roughness: 0.55, metalness: 0.5 };
/** The disc, where the scoop lets one see it: it glows, wgsl/car.wgsl. */
const DISC: Finish = { color: 0x15130f, roughness: 0.7, finish: 'brake' };
/** Side of a tyre from bead to crown: metres in from its face, and radius. Front and rear tyres have the same shoulders. */
const WALL: Record<Detail['lod'], Profile> = {
  // with the raised rim that keeps the lip of the wheel off the kerbs
  full: [[0.018, 0.243], [0.009, 0.2465], [0.002, 0.2515], [0.0015, 0.2575], [0.006, 0.2625], [0.0045, 0.27], [0, 0.285], [0.001, 0.302], [0.008, 0.322], [0.02, 0.338], [0.035, 0.35], [0.055, 0.357], [0.08, WHEEL_RADIUS]],
  mid: [[0.018, 0.24], [0, 0.285], [0.008, 0.322], [0.035, 0.35], [0.08, WHEEL_RADIUS]],
  far: [[0.018, 0.24], [0.004, 0.32], [0.06, WHEEL_RADIUS]],
};

export function corners(design: CarDesign = BASE_DESIGN, p?: Paints, q: Detail = DETAILS.mid): Part[] {
  const parts: Part[] = [];
  const cover = p?.wheels ?? carbon, around = q.n(56, 24, 12), round = q.n(40, 24, 12);
  for (const left of [0, 2] as const) {
    const front = left === 0, axle = front ? 'front' : 'rear';
    const { outer, inner } = TYRES[axle];
    function moving(group: 'wheel' | 'hub', name: string, geometry: BufferGeometry, finish: Finish): void {
      parts.push(
        { ...part(`${axle}-left-${name}`, geometry, finish), group, corner: left },
        { ...part(`${axle}-right-${name}`, mirror(geometry), finish), group, corner: front ? 1 : 3 },
      );
    }

    const wall = WALL[q.lod], side = wall.map(([deep, r]): [number, number] => [outer - deep, r]);
    moving('wheel', 'slick', turn([...side, ...wall.map(([deep, r]): [number, number] => [deep - inner, r]).reverse()], around), RUBBER);
    // The face of the wheel: [metres in from the outermost of the tyre, radius], from the axis outwards. One closed cover, no
    // vents (3.13.7), in a well behind the lip of the rim; the nut lies deep in a funnel in its middle.
    const face = (profile: Profile, steps = round) => turn(profile.map(([deep, r]) => [outer - deep, r]), steps);
    if (q.far) moving('wheel', 'cover', face([[0.05, 0.001], [0.018, 0.1], [0.004, 0.2453]]), cover);
    else {
      moving('wheel', 'rim-lip', face(q.full ? [[0.028, 0.2225], [0.012, 0.2275], [0.005, 0.236], [0.004, 0.2453]] : [[0.028, 0.2225], [0.004, 0.2453]]), RIM);
      moving('wheel', 'rim-well', face(q.full ? [[0.042, 0.1985], [0.042, 0.21], [0.028, 0.2225]] : [[0.042, 0.1985], [0.028, 0.2225]]), dark);
      moving('wheel', 'cover', face(q.full ? [[0.0168, 0.116], [0.0135, 0.126], [0.0125, 0.145], [0.0145, 0.168], [0.0205, 0.187], [0.03, 0.1965], [0.042, 0.1985]] : [[0.0168, 0.116], [0.029, 0.197], [0.042, 0.1985]]), cover);
      moving('wheel', 'cover-ring', face(q.full ? [[0.028, 0.086], [0.0175, 0.1], [0.0168, 0.116]] : [[0.028, 0.086], [0.0168, 0.116]]), p?.wheelRing ?? cover);
      moving('wheel', 'cover-throat', face(q.full ? [[0.08, 0.017], [0.08, 0.067], [0.045, 0.074], [0.028, 0.086]] : [[0.066, 0.04], [0.028, 0.086]], q.n(32, 12, 6)), dark);
      const nut: Finish = { ...gold, color: front ? 0xa82a20 : 0x24539f };
      moving('wheel', 'lock-nut', face(q.full ? [[0.066, 0.028], [0.066, 0.044], [0.08, 0.0455]] : [[0.05, 0.001], [0.066, 0.044]], q.n(24, 10, 6)), nut);
      if (q.full) moving('wheel', 'spindle', face([[0.017, 0.001], [0.017, 0.008], [0.022, 0.017], [0.08, 0.018]], 24), alloy);
      const band = (low: number, high: number, start: number, arc: number) => {
        const at = (r: number): [number, number] => {
          const i = Math.max(1, side.findIndex(w => w[1] >= r)), [a, b] = [side[i - 1], side[i]];
          return [lerp(a[0], b[0], (r - a[1]) / (b[1] - a[1])) + 0.0014, r];
        };
        return turn(q.full ? [at(low), at((low + high) / 2), at(high)] : [at(low), at(high)], Math.max(3, Math.ceil(around * arc / 6.3)), start, arc);
      };
      for (let i = 0; i < 2; i++) moving('wheel', `compound-${i}`, band(0.29, 0.313, i * Math.PI + 0.35, 1.43), gold);
    }
    // The rim behind the cover, seen past the brake drum from inside. Its end lies behind the funnel of the nut: both sides are drawn.
    moving('wheel', 'rim-barrel', turn(q.full ? [[0.004 - inner, 0.2453], [0.02 - inner, 0.232], [0.045 - inner, 0.222], [outer - 0.05, 0.214], [outer - 0.085, 0.13], [outer - 0.085, 0.001]]
      : [[0.004 - inner, 0.2453], [0.045 - inner, 0.222], [outer - 0.05, 0.214], [outer - 0.085, 0.001]], round), BARREL);
    if (!q.far) wheelBodywork(moving, front, -inner, q, p);
    suspension(parts, design, left, q);
  }
  return parts;
}

/** What stands still with the upright, in the frame of the wheel: closed brake drum, air scoop and the sheets that lead the air around the tyre. `face`: x of the tyre's inner side. */
function wheelBodywork(moving: (group: 'hub', name: string, geometry: BufferGeometry, finish: Finish) => void, front: boolean, face: number, q: Detail, p?: Paints) {
  moving('hub', 'drum', turn([[face + 0.07, 0.2], [face - 0.008, 0.2], [face - 0.018, 0.186], [face - 0.02, 0.06], [face - 0.016, 0.001]], q.n(32, 14, 8)), carbon);
  // Scoop against the drum, open to the front (3.13.3): through the inlet, and through an outlet behind, one sees the hot disc.
  const mouth = front ? { z: 0.165, low: -0.055, high: 0.135 } : { z: 0.15, low: 0.01, high: 0.17 };
  const lip = (k: number, z: number): Point[] => {
    const [x0, x1] = [face - 0.058 - k, face - 0.014 + k], [y0, y1] = [mouth.low - k, mouth.high + k];
    return [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]];
  };
  const scoop = [
    { z: -0.1, poly: [[face - 0.028, mouth.high - 0.035], [face - 0.012, mouth.high - 0.035], [face - 0.012, mouth.low - 0.005], [face - 0.028, mouth.low - 0.005]] as Corner[] },
    { z: 0.04, poly: [[face - 0.06, mouth.high + 0.02], [face - 0.01, mouth.high + 0.02], [face - 0.01, mouth.low - 0.03], [face - 0.05, mouth.low - 0.03]] as Corner[] },
    { z: mouth.z, poly: [[face - 0.066, mouth.high + 0.015], [face - 0.008, mouth.high + 0.015], [face - 0.008, mouth.low - 0.015], [face - 0.06, mouth.low - 0.015]] as Corner[] },
  ];
  const inlet = lip(0, mouth.z), deep = lip(-0.006, mouth.z - 0.05);
  moving('hub', 'cooling-scoop', loft(scoop, { along: q.n(3, 1, 1), around: q.n(3, 1, 1), caps: q.full ? [null, inlet] : true }), carbon);
  if (q.full) moving('hub', 'duct-throat', grid([inlet, deep], { ring: true, facing: ([x, y]) => [face - 0.036 - x, (mouth.low + mouth.high) / 2 - y, 0] }), dark);
  const window = (z: number, x0: number, x1: number, y0: number, y1: number, way: number) =>
    grid([[[x0, y0, z], [x1, y0, z]], [[x0, y1, z], [x1, y1, z]]], { facing: [0, 0, way] });
  const inside = q.full ? grid([[deep[0], deep[1]], [deep[3], deep[2]]], { facing: [0, 0, 1] }) : window(mouth.z + 0.001, face - 0.058, face - 0.014, mouth.low, mouth.high, 1);
  moving('hub', 'disc', join([inside, window(-0.101, face - 0.026, face - 0.014, mouth.low + 0.02, mouth.high - 0.06, -1)]), DISC);
  moving('hub', 'stub', rod([face + 0.02, 0, 0], [0.02, 0, 0], 0.04, 0.03, q.n(10, 6, 4)), gunmetal);
  if (q.full) {
    // where the arms go in
    for (const [name, y, z] of [['upper', front ? 0.14 : 0.125, front ? -0.01 : 0.01], ['lower', -0.04, 0]] as const) {
      moving('hub', `${name}-joint`, rod([face - 0.006, y, z], [face - 0.055, y, z], 0.05, 0.03), carbon);
    }
  }
  // Angle from the top of the wheel towards the front, in degrees.
  const place = (x: number, r: number, angle: number): Point => [x, r * Math.cos(angle * Math.PI / 180), r * Math.sin(angle * Math.PI / 180)];
  if (front) {
    // One sheet grows out of the drum, follows the inner wall of the tyre from low in front to the top and curls over the inner third of the tread.
    const rows = q.n(16, 7, 4), across = q.n(4, 2, 2);
    const section = (angle: number): Point[] => {
      const over = smooth((78 - angle) / 46) * smooth((angle + 34) / 22), root = lerp(0.2, 0.275, smooth((angle - 50) / 45));
      const line: Point[] = [
        place(face - 0.014, root, angle), place(face - 0.02, lerp(root, 0.38, 0.55), angle), place(face - 0.016 + 0.01 * over, 0.376 + 0.006 * over, angle),
        place(face - 0.014 + 0.056 * over, 0.382 + 0.022 * over, angle), place(face - 0.013 + 0.121 * over, 0.388 + 0.026 * over, angle),
      ];
      return across === 4 ? line : [line[0], line[2], line[4]];
    };
    const turns = Array.from({ length: rows + 1 }, (_, i) => lerp(-30, 114, i / rows));
    moving('hub', 'tyre-winglet', sheet(turns.map(section), 0.006), carbon);
    if (!q.full) return;
    // a painted line along its free edge
    moving('hub', 'tyre-winglet-line', grid(turns.map(angle => {
      const line = section(angle), edge = line[4], n = place(0, 0.0042, angle);
      return [mix(line[3], edge, 0.72), edge].map((point): Point => add(point, n));
    }), { facing: ([, y, z]) => [0, y, z] }), p?.wheelLine ?? carbon);
    // a small deflector stands low in front of the tyre
    moving('hub', 'drum-deflector', sheet([[0.13, -0.012], [0.21, -0.02], [0.29, -0.036], [0.36, -0.06]].map(([z, x], i) =>
      [-0.15 - 0.02 * i, -0.215 - 0.012 * i, -0.28].map((y, k): Point => [face + x - 0.012 * k, y, z - 0.02 * k])), 0.005), carbon);
    return;
  }
  // The rear drum has a lip on its front half and winglets behind (3.13.6).
  moving('hub', 'drum-lip', sheet(Array.from({ length: q.n(8, 4, 2) + 1 }, (_, i) => {
    const angle = lerp(52, 92, i / q.n(8, 4, 2));
    return [place(face - 0.008, 0.2, angle), place(face - 0.018, 0.27, angle), place(face - 0.05, 0.322, angle)];
  }), 0.005), carbon);
  if (!q.full) return;
  for (let i = 0; i < 4; i++) {
    const y = -0.15 + i * 0.065, reach = 0.075 - 0.006 * i;
    moving('hub', `drum-winglet-${i + 1}`, foil([
      { le: [face - 0.01, y, -0.1], te: [face - 0.01, y + 0.03, -0.205], t: 0.005, bow: 0.008 }, { le: [face - reach, y + 0.004, -0.12], te: [face - reach, y + 0.03, -0.2], t: 0.005, bow: 0.006 },
    ], { chord: 3 }), carbon);
  }
}

/** Thickness of an arm by its chord: 3.14 allows no more than 3.5 to 1. */
const SLENDER = 0.29;

function suspension(parts: Part[], design: CarDesign, left: 0 | 2, q: Detail): void {
  const { x, z } = CORNERS[left], front = left === 0, axle = front ? 'front' : 'rear';
  const { suspension: type } = design, { inner, camber } = TYRES[axle], sides = q.n(5, 3, 2);
  // Into the drum, which leans with the wheel about the place where it stands.
  const hub = (y: number, dz: number): Point => [x - inner - 0.01 - y * Math.sin(camber), y, z + dz];
  const at = (dx: number, y: number, dz: number): Point => [dx, y, z + dz];
  const low = hub(0.325, 0), high = hub(front ? 0.5 : 0.485, front ? -0.01 : 0.01);
  const arms: [string, Point, Point, number][] = front ? [
    ['leading-lower-arm', at(0.115, 0.29, 0.25), low, 0.075], ['trailing-lower-arm', at(0.16, 0.255, -0.36), low, 0.075],
    ['leading-upper-arm', at(0.13, 0.458, 0.2), high, 0.085], ['trailing-upper-arm', at(0.176, 0.482, -0.4), high, 0.085],
    ['track-link', at(0.14, 0.4, 0.13), hub(0.42, 0.13), 0.05],
    ['pushrod', ...(type.front === 'push' ? [at(0.13, 0.515, -0.1), hub(0.335, -0.02)] : [at(0.12, 0.24, -0.08), hub(0.485, -0.02)]) as [Point, Point], 0.055],
  ] : [
    ['leading-lower-arm', at(0.15, 0.25, 0.4), low, 0.07], ['trailing-lower-arm', at(0.1, 0.25, -0.2), low, 0.07],
    ['leading-upper-arm', at(0.12, 0.45, 0.36), high, 0.075], ['trailing-upper-arm', at(0.09, 0.44, -0.18), high, 0.075],
    ['track-link', at(0.1, 0.33, -0.26), hub(0.345, -0.15), 0.05],
    ['pushrod', ...(type.rear === 'push' ? [at(0.12, 0.5, 0.17), hub(0.335, 0.05)] : [at(0.13, 0.2, 0.24), hub(0.46, 0.05)]) as [Point, Point], 0.05],
  ];
  if (!front) arms.push(['driveshaft', at(0.08, 0.345, 0), hub(0.36, 0), 0.08]);
  const skin = front ? tubSide(design) : tailSide(design), top = front ? tubTop(design) : () => 1;
  for (const [i, [name, [bx, by, bz], outside, chord]] of arms.entries()) {
    // from far away one lower and one upper arm hold the wheel
    if (q.far && i !== 1 && i !== 3) continue;
    // Below the edge of a nose that some teams build lower.
    const inside: Point = [bx, Math.min(by, top(0, bz) - 0.07), bz];
    const thick = chord * (name === 'driveshaft' ? 0.6 : SLENDER);
    // Where it meets the bodywork; it goes on for 45 mm behind that.
    const way = unit(sub(inside, outside));
    let reach = 0;
    while (reach < 0.8) {
      const [px, y, pz] = add(outside, way, reach);
      if (px <= skin(y, pz)) break;
      reach += 0.002;
    }
    const root = add(outside, way, reach), end = add(root, way, 0.045);
    // A few degrees nose down.
    const blade = (at: Point) => ({ le: add(at, [0, -0.04 * chord, chord / 2]), te: add(at, [0, 0.04 * chord, -chord / 2]), t: thick });
    parts.push(...pair(`${axle}-${name}`, foil([blade(end), blade(outside)], { chord: sides, up: [0.01, 1, 0.01] }), carbon));
    if (!q.full) continue;
    const collar = (k: number, along: number) => Array.from({ length: 8 }, (_, j): Point => {
      const a = Math.PI * j / 4;
      return add(add(root, way, along), [0, k * (thick / 2) * Math.sin(a), k * (chord / 2) * Math.cos(a)]);
    });
    parts.push(...pair(`${axle}-${name}-seal`, grid([collar(1.75, 0.012), collar(1.04, -0.02)], { ring: true, facing: ([, y, z]) => [0, y - root[1], z - root[2]] }), matte));
  }
}
