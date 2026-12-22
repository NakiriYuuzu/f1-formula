import type { BufferGeometry } from 'three';
import { BASE_DESIGN, type CarDesign } from '../../render/car/designs';
import { CORNERS, WHEEL_RADIUS, type Part } from '../contract';
import {
  add, alloy, arm, carbon, dark, DETAILS, foil, gold, grid, gunmetal, lerp, loft, matte, mirror, pair, part, rod, turn,
  type Blade, type Detail, type Finish, type Point,
} from './geometry';
import type { Paints } from './livery';

type Profile = [x: number, radius: number][];
const RUBBER: Finish = { color: 0x1b1c1f, roughness: 0.83, finish: 'rubber' };
/** Half tyre widths: 305 mm in front, 405 mm behind. */
export const TYRE = { front: 0.1525, rear: 0.2025 };

export function corners(design: CarDesign = BASE_DESIGN, p?: Paints, q: Detail = DETAILS.mid): Part[] {
  const parts: Part[] = [];
  const cover = p?.wheels ?? carbon, around = q.n(56, 24, 12);
  for (const left of [0, 2] as const) {
    const front = left === 0, axle = front ? 'front' : 'rear';
    const h = TYRE[axle];
    function moving(group: 'wheel' | 'hub', name: string, geometry: BufferGeometry, finish: Finish, symmetric = false): void {
      parts.push(
        { ...part(`${axle}-left-${name}`, geometry, finish), group, corner: left },
        { ...part(`${axle}-right-${name}`, symmetric ? geometry : mirror(geometry), finish), group, corner: front ? 1 : 3 },
      );
    }

    const wall: Profile = q.far ? [[h - 0.01, 0.235], [h - 0.006, 0.338], [h - 0.05, WHEEL_RADIUS]] : !q.full ? [
      [h - 0.012, 0.23], [h, 0.27], [h - 0.004, 0.32], [h - 0.022, 0.349], [h - 0.065, WHEEL_RADIUS],
    ] : [
      [h - 0.026, 0.226], [h - 0.01, 0.234], [h - 0.002, 0.256], [h, 0.29], [h - 0.004, 0.32], [h - 0.014, 0.341],
      [h - 0.028, 0.3525], [h - 0.045, 0.358], [h - 0.07, WHEEL_RADIUS],
    ];
    moving('wheel', 'slick', turn([...wall, ...wall.slice().reverse().map(([x, r]): [number, number] => [-x, r])], around), RUBBER, true);
    const face = (profile: Profile, steps = around, start = 0, arc = 2 * Math.PI) => turn(profile, steps, start, arc);
    // the rim behind the cover, seen past the brake drum from inside
    const [bead, bore] = wall[0];
    moving('wheel', 'rim-barrel', face([[-bead, bore], [h - 0.036, bore - 0.006], [h - 0.036, 0.001]]), matte);
    // wheel cover: a shallow dish with the brake cooling slots around it
    moving('wheel', 'cover', face(!q.full ? [[h - 0.033, 0.001], [h - 0.026, 0.16], [h - 0.012, 0.234]]
      : [[h - 0.034, 0.044], [h - 0.034, 0.075], [h - 0.031, 0.12], [h - 0.024, 0.18], [h - 0.017, 0.214], [h - 0.012, 0.226]]), cover);
    if (!q.far) {
      const band = (low: number, high: number, start: number, arc: number, lift = 0.0014) => {
        const at = (r: number) => {
          const i = Math.max(1, wall.findIndex(w => w[1] >= r)), [a, b] = [wall[i - 1], wall[i]];
          return lerp(a[0], b[0], (r - a[1]) / (b[1] - a[1])) + lift;
        };
        return face(q.full ? [[at(low), low], [at((low + high) / 2), (low + high) / 2], [at(high), high]] : [[at(low), low], [at(high), high]], Math.max(3, Math.ceil(around * arc / 6.3)), start, arc);
      };
      for (let i = 0; i < 2; i++) moving('wheel', `compound-${i}`, band(0.284, 0.309, i * Math.PI + 0.35, 1.5), gold);
      moving('wheel', 'compound-ring', band(0.2535, 0.257, 0, 2 * Math.PI), gold);
      if (q.full) moving('wheel', 'rim-lip', face([[h - 0.0145, 0.221], [h - 0.0105, 0.2255], [h - 0.011, 0.2325]]), gunmetal);
      moving('wheel', 'lock-nut', face([[h - 0.03, 0.001], [h - 0.03, 0.017], [h - 0.006, 0.019], [h - 0.006, 0.036], [h - 0.012, 0.041], [h - 0.034, 0.046]], q.n(20, 10, 6)),
        front ? { ...gold, color: 0xc33b2e } : { ...gold, color: 0x2d63c0 });
      const slots = q.n(9, 5, 0);
      for (let i = 0; i < slots; i++) {
        moving('wheel', `brake-rotor-${i}`, face([[h - 0.0275, 0.146], [h - 0.0205, 0.192]], 2, 2 * Math.PI * i / slots, 0.2),
          { color: 0x15130f, roughness: 0.7, finish: 'brake' });
      }
    }
    // brake drum and its inlet stand still with the upright
    if (!q.far) {
      moving('hub', 'drum', turn([[-h + 0.07, 0.19], [-h - 0.012, 0.19], [-h - 0.022, 0.18], [-h - 0.024, 0.06], [-h - 0.02, 0.001]], q.n(32, 14, 8)), matte);
      moving('hub', 'cooling-scoop', loft([
        { z: -0.1, poly: [[-h - 0.03, 0.1], [-h - 0.012, 0.1], [-h - 0.012, -0.06], [-h - 0.03, -0.06]] },
        { z: 0.04, poly: [[-h - 0.06, 0.155], [-h - 0.01, 0.155], [-h - 0.01, -0.085], [-h - 0.05, -0.085]] },
        { z: 0.165, poly: [[-h - 0.066, 0.15], [-h - 0.012, 0.15], [-h - 0.012, -0.07], [-h - 0.056, -0.07]] },
      ], { along: q.n(3, 1, 1), around: q.n(3, 1, 1) }), carbon);
      moving('hub', 'duct-throat', grid([0, 1].map(k => [0, 1].map((j): Point => [-h - 0.058 + 0.04 * j, -0.055 + 0.19 * k, 0.1656])), { facing: [0, 0, 1] }), dark);
      moving('hub', 'upright', rod([-h - 0.03, -0.14, 0], [-h - 0.036, 0.135, -0.01], 0.022, 0.018, q.n(8, 5, 4)), gunmetal);
      moving('hub', 'stub', rod([-h - 0.05, 0, 0], [0.02, 0, 0], 0.04, 0.03, q.n(10, 6, 4)), gunmetal);
    }
    if (front) {
      // winglets of the wheel bodywork: a long arch over the inner shoulder and a small one behind it
      const arch = (r: number, a0: number, a1: number, x0: number, x1: number, n: number): Blade[] => Array.from({ length: n }, (_, i) => {
        const a = lerp(a0, a1, i / (n - 1)), w = Math.max(0, Math.sin(Math.PI * i / (n - 1))) ** 0.6;
        const at = (x: number, lift: number): Point => [x, (r + lift) * Math.cos(a), (r + lift) * Math.sin(a)];
        return { le: at(x0, 0), te: at(lerp(x0, x1, Math.max(0.12, w)), 0.014), t: 0.007 };
      });
      moving('hub', 'tyre-winglet', foil(arch(0.379, 0.62, -0.98, -h - 0.006, -h + 0.115, q.n(16, 7, 3)), { up: [0, 1, 0], chord: q.n(4, 3, 2) }), carbon);
      if (!q.far) moving('hub', 'winglet-stay', arm([-h - 0.03, 0.1, 0.02], [-h - 0.004, 0.384, 0.03], 0.1, 0.009, q.n(4, 2, 2), 0.16), carbon);
      if (q.full) moving('hub', 'tyre-winglet-small', foil(arch(0.375, -0.98, -1.5, -h - 0.012, -h + 0.055, 7), { up: [0, 0, -1], chord: 4 }), carbon);
    }

    suspension(parts, design, left, h, q);
  }
  return parts;
}

function suspension(parts: Part[], { suspension: type }: CarDesign, left: 0 | 2, h: number, q: Detail): void {
  const { x, z } = CORNERS[left], front = left === 0, axle = front ? 'front' : 'rear';
  const hub = x - h - 0.03, sides = q.n(5, 3, 2);
  const at = (dx: number, y: number, dz: number): Point => [dx, y, z + dz];
  const low = at(hub, 0.215, 0), top = at(hub, front ? 0.5 : 0.485, front ? -0.01 : 0.01);
  const arms: [string, Point, Point, number][] = front ? [
    ['leading-lower-arm', at(0.115, 0.262, 0.25), low, 0.062], ['trailing-lower-arm', at(0.16, 0.232, -0.36), low, 0.062],
    ['leading-upper-arm', at(0.13, 0.458, 0.2), top, 0.07], ['trailing-upper-arm', at(0.176, 0.482, -0.4), top, 0.07],
    ['track-link', at(0.14, 0.4, 0.13), at(hub, 0.42, 0.14), 0.045],
    ['pushrod', ...(type.front === 'push' ? [at(hub - 0.04, 0.24, -0.02), at(0.13, 0.515, -0.1)] : [at(hub - 0.04, 0.485, -0.02), at(0.12, 0.24, -0.08)]) as [Point, Point], 0.05],
  ] : [
    ['leading-lower-arm', at(0.15, 0.205, 0.4), low, 0.06], ['trailing-lower-arm', at(0.1, 0.225, -0.2), low, 0.06],
    ['leading-upper-arm', at(0.12, 0.45, 0.36), top, 0.062], ['trailing-upper-arm', at(0.09, 0.44, -0.18), top, 0.062],
    ['track-link', at(0.1, 0.3, -0.26), at(hub, 0.31, -0.15), 0.045],
    ['pushrod', ...(type.rear === 'push' ? [at(hub - 0.04, 0.24, 0.05), at(0.12, 0.5, 0.17)] : [at(hub - 0.04, 0.46, 0.05), at(0.13, 0.2, 0.24)]) as [Point, Point], 0.045],
  ];
  for (const [i, [name, a, b, chord]] of arms.entries()) {
    // from far away one lower and one upper arm hold the wheel
    if (q.far && i !== 1 && i !== 3) continue;
    parts.push(...pair(`${axle}-${name}`, arm(a, b, chord, chord * 0.24, sides), carbon));
  }
  if (!front) parts.push(...pair('rear-driveshaft', arm(at(0.08, 0.345, 0), at(hub, 0.36, 0), 0.066, 0.05, sides), carbon));
  if (q.full) {
    parts.push(
      ...pair(`${axle}-ball-joint`, rod(add(top, [-0.02, 0, 0]), add(top, [0.03, 0, 0]), 0.016, 0.013), alloy),
      ...pair(`${axle}-lower-joint`, rod(add(low, [-0.02, 0, 0]), add(low, [0.03, 0, 0]), 0.016, 0.013), alloy),
    );
  }
}
