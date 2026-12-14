import type { BufferGeometry } from 'three';
import { CORNERS, WHEEL_RADIUS, type Part } from '../contract';
import {
  alloy, carbon, dark, gold, gunmetal, ivory, mirror, pair, part, plate, rod, skin, type Finish, type Point,
} from './geometry';

type Profile = [x: number, radius: number][];
const circle = 2 * Math.PI;

function turn(profile: Profile, steps = 48, start = 0, arc = circle): BufferGeometry {
  const loop = arc === circle;
  return skin(Array.from({ length: steps + (loop ? 0 : 1) }, (_, i) => {
    const a = start + arc * i / steps;
    return profile.map(([x, r]): Point => [x, r * Math.cos(a), r * Math.sin(a)]);
  }), { loop });
}

function spoke(x: number): BufferGeometry {
  const stations = [
    [0.045, 0, 0.017, 0], [0.127, -0.017, 0.011, 0.09], [0.202, -0.012, 0.018, 0.27],
  ];
  return skin(stations.map(([r, depth, width, lean]) => Array.from({ length: 8 }, (_, i): Point => {
    const a = i * Math.PI / 4;
    const z = -width * Math.sin(a);
    return [x + depth + Math.cos(a) * 0.009, r * Math.cos(lean) - z * Math.sin(lean),
      r * Math.sin(lean) + z * Math.cos(lean)];
  })), { caps: true });
}

export function corners(spokes: number): Part[] {
  const parts: Part[] = [];
  for (const left of [0, 2] as const) {
    const front = left === 0;
    const axle = front ? 'front' : 'rear';
    const h = front ? .161 : .202;
    function moving(group: 'wheel' | 'hub', name: string, geometry: BufferGeometry,
      finish: Finish, symmetric = false): void {
      parts.push(
        { ...part(`${axle}-left-${name}`, geometry, finish), group, corner: left },
        { ...part(`${axle}-right-${name}`, symmetric ? geometry : mirror(geometry), finish),
          group, corner: front ? 1 : 3 },
      );
    }

    const shoulder: Profile = [
      [h - 0.025, 0.214], [h - 0.01, 0.233], [h - 0.003, 0.25], [h, 0.266], [h, 0.305],
      [h - .004, .331], [h - .013, .349], [h - .025, .358], [h - .041, WHEEL_RADIUS],
    ];
    const slick = turn([...shoulder, ...shoulder.slice().reverse().map(([x, r]): [number, number] => [-x, r])]);
    moving('wheel', 'slick', slick, { color: 0x24252b, roughness: 0.81, finish: 'rubber' }, true);
    for (const sign of [-1, 1]) {
      const side = sign > 0 ? 'outer' : 'inner';
      const band = (low: number, high: number, start = 0, arc = circle) => {
        const stripe = turn([[h + 0.001, low], [h + 0.001, high]], Math.ceil(48 * arc / circle), start, arc);
        return sign > 0 ? stripe : mirror(stripe);
      };
      moving('wheel', `${side}-bead-line`, band(0.268, 0.274), ivory);
      for (let i = 0; i < 2; i++) {
        const angle = i * Math.PI;
        moving('wheel', `${side}-compound-${i}`, band(0.282, 0.301, angle, 1.43), gold);
        moving('wheel', `${side}-index-${i}`, band(0.282, 0.301, angle + 1.49, 0.12), ivory);
      }
    }
    moving('wheel', 'rim-barrel', turn([
      [h - 0.061, 0.193], [h - 0.024, 0.193], [h - 0.01, 0.204], [h - 0.009, 0.217],
      [h - 0.02, 0.224], [-h + 0.02, 0.224], [-h + 0.013, 0.211], [-h + 0.024, 0.194],
      [h - 0.061, 0.193],
    ]), gunmetal);
    moving('wheel', 'polished-lip', turn([[h - 0.008, 0.207], [h - 0.008, 0.216]]), alloy);
    const blade = spoke(h - 0.011);
    for (let i = 0; i < spokes; i++) {
      moving('wheel', `turbine-${i}`, blade.clone().rotateX(i * circle / spokes), carbon);
    }
    moving('wheel', 'bell', rod([h - 0.082, 0, 0], [h - 0.005, 0, 0], 0.099, 0.059, 24), gunmetal);
    moving('wheel', 'lock-nut', rod([h - 0.01, 0, 0], [h + 0.006, 0, 0], 0.042, 0.038, 12), gold);
    moving('wheel', 'axle-recess', rod([h + 0.005, 0, 0], [h + 0.007, 0, 0], 0.023, 0.025, 12), dark);
    moving('wheel', 'brake-rotor', turn([
      [h - 0.065, 0.079], [h - 0.065, 0.174], [h - 0.068, 0.181], [h - 0.091, 0.181], [h - 0.091, 0.079],
    ], 36), { color: 0x837c77, roughness: 0.48, metalness: 0.46, finish: 'brake' });
    moving('hub', 'caliper', plate(h - 0.074, 0.042, [
      [-0.19, -0.035], [-0.171, -0.089], [-0.134, -0.099], [-0.111, -0.059], [-0.129, 0],
      [-0.111, 0.059], [-0.134, 0.099], [-0.171, 0.089], [-0.19, 0.035],
    ]), gold);
    moving('hub', 'caliper-bridge', rod([h - 0.053, -0.057, -0.151], [h - 0.053, 0.057, -0.151], 0.009), alloy);
    moving('hub', 'stub', rod([-h - 0.023, 0, 0], [h - 0.072, 0, 0], 0.055, 0.067, 12), carbon);
    moving('hub', 'upright', rod([-h - 0.008, -0.121, 0], [-h - 0.023, 0.128, 0], 0.036, 0.027), gunmetal);
    moving('hub', 'cooling-scoop', plate(-h - 0.022, 0.05, [
      [-0.031, 0.106], [0.035, 0.147], [0.16, 0.093], [0.185, -0.024], [0.07, -0.066], [-0.028, -0.05],
    ]), carbon);
    moving('hub', 'duct-throat', skin([
      [[-h - 0.042, -0.015, 0.185], [-h - 0.003, -0.015, 0.185]],
      [[-h - 0.042, 0.084, 0.164], [-h - 0.003, 0.084, 0.164]],
    ]), dark);

    const { x, z } = CORNERS[left];
    const joint = x - h - 0.016;
    const root = front ? .14 : .11;
    if (front) {
      const arch = Array.from({ length: 13 }, (_, i): Point[] => {
        const a = -.74 + i * .085;
        const y = WHEEL_RADIUS + .395 * Math.cos(a), u = z + .395 * Math.sin(a);
        return [[joint, y - .034, u], [joint + .018, y, u], [joint + .126, y + .008, u]];
      });
      parts.push(
        ...pair('front-tyre-wake-vane', skin(arch), carbon),
        ...pair('front-vane-support', rod([joint - .024, .407, z], arch[3][0], .012, .007), gunmetal),
      );
    }
    const rocker: Point = [root, 0.5, z + (front ? -0.19 : 0.28)];
    const lower: Point = [joint, 0.247, z];
    const upper: Point = [joint, 0.47, z];
    for (const dir of [-1, 1]) {
      const arm = `${axle}-${dir > 0 ? 'leading' : 'trailing'}`;
      parts.push(
        ...pair(`${arm}-lower-arm`, rod([root, 0.228, z + dir * 0.317], lower, 0.022, 0.014), carbon),
        ...pair(`${arm}-upper-arm`, rod([root, front && dir > 0 ? .455 : .384, z + dir * .29], upper, .022, .013), carbon),
      );
    }
    parts.push(
      ...pair(`${axle}-pushrod`, rod(lower, rocker, .014, .018), carbon),
      ...pair(`${axle}-ball-joint`, rod([joint - .026, .47, z], [joint + .009, .47, z], .025, .018), alloy),
      ...pair(`${axle}-rocker`, rod(rocker, [root + 0.066, 0.476, rocker[2]], 0.036, 0.024), gunmetal),
      ...pair(`${axle}-rocker-pin`, rod([root + 0.051, 0.476, rocker[2]], [root + 0.074, 0.476, rocker[2]], 0.012), gold),
      ...pair(`${axle}-track-link`, rod([root, 0.336, z - 0.13], [joint, 0.337, z - 0.05], 0.013, 0.009), gunmetal),
    );
  }
  return parts;
}
