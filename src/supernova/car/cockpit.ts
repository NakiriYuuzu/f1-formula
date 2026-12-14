import type { Part } from '../contract';
import { carbon, dark, glass, gold, gunmetal, ivory, loft, oval, pair, part, rod, skin, tube, type Point } from './geometry';
import type { Paints } from './livery';

function helmet(p: Paints): Part[] {
  const band = (bottom: number, top: number, angle: number, depth: number) => {
    const rows = Array.from({ length: 5 }, (_, j) => {
      const t = bottom + (top - bottom) * j / 4;
      return Array.from({ length: 33 }, (_, i): Point => {
        const a = angle * (i / 16 - 1);
        return [(0.141 + depth) * Math.sin(a) * Math.cos(t), 0.7 + (0.159 + depth) * Math.sin(t),
          0.104 + (0.153 + depth) * Math.cos(a) * Math.cos(t)];
      });
    });
    return skin(rows);
  };
  return [
    part('helmet', oval([0, 0.7, 0.104], [0.141, 0.159, 0.153], 24), ivory),
    part('helmet-chin', oval([0, 0.632, 0.182], [0.113, 0.058, 0.089]), p.secondary),
    part('helmet-crown', band(0.52, 1.18, Math.PI, 0.003), p.primary),
    part('helmet-trim', band(0.39, 0.52, Math.PI, 0.004), p.accent),
    part('visor-seal', band(-0.118, 0.386, 1.46, 0.005), dark),
    part('visor', band(-0.068, 0.314, 1.37, 0.008), glass),
    part('visor-brow', band(0.231, 0.271, 1.29, 0.01), { ...glass, color: 0x7eccea }),
    ...pair('visor-hinge', rod([0.14, 0.716, 0.133], [0.15, 0.716, 0.133], 0.017, 0.014), gold),
  ];
}

export function cockpit(p: Paints): Part[] {
  return [
    ...pair('cockpit-shoulder', loft([
      [-0.36, 0.208, 0.093, 0.315, 0.68], [-0.188, 0.231, 0.101, 0.285, 0.675],
      [0.02, 0.25, 0.087, 0.273, 0.609], [0.258, 0.26, 0.073, 0.248, 0.592],
      [0.471, 0.226, 0.094, 0.204, 0.6], [0.654, 0.194, 0.112, 0.199, 0.618],
      [0.849, 0.182, 0.083, 0.232, 0.562],
    ], 0.65), p.primary),
    part('cockpit-lining', oval([0, 0.498, 0.202], [0.246, 0.068, 0.427], 24), dark),
    part('cockpit-bolster', tube([
      [0, 0.586, 0.584], [0.147, 0.587, 0.471], [0.196, 0.576, 0.281], [0.186, 0.586, 0.063],
      [0.15, 0.619, -0.111], [0, 0.651, -0.178], [-0.15, 0.619, -0.111], [-0.186, 0.586, 0.063],
      [-0.196, 0.576, 0.281], [-0.147, 0.587, 0.471],
    ], 0.03, 36, true), carbon),
    ...helmet(p),
    part('halo', tube([
      [.227, .623, -.168], [.255, .771, -.056], [.269, .876, .127],
      [.26, .886, .345], [.198, .876, .516], [0, .87, .58],
      [-.198, .876, .516], [-.26, .886, .345], [-.269, .876, .127],
      [-.255, .771, -.056], [-.227, .623, -.168],
    ], .025, 48), p.halo),
    part('halo-pillar', loft([
      [.556, 0, .014, .805, .867], [.58, 0, .018, .682, .881],
      [.608, 0, .016, .605, .864], [.676, 0, .021, .584, .649],
    ], .7), p.halo),
    part('halo-keystone', oval([0, .866, .58], [.034, .028, .031], 12), carbon),
    ...pair('halo-heel', oval([0.228, 0.656, -0.16], [0.044, 0.049, 0.059], 12), gunmetal),
    ...pair('mirror-stalk', rod([.278, .606, .47], [.47, .713, .514], .013, .009), carbon),
    ...pair('mirror-brace', rod([.544, .61, .486], [.558, .709, .494], .008), carbon),
    ...pair('mirror-vane', rod([.398, .688, .517], [.6, .688, .504], .008, .006), p.sun?.yellow ?? p.accent),
    ...pair('mirror-housing', loft([
      [0.442, 0.498, 0.104, 0.695, 0.765], [0.486, 0.496, 0.11, 0.691, 0.77],
      [0.529, 0.48, 0.097, 0.704, 0.76], [0.571, 0.46, 0.036, 0.727, 0.743],
    ], 0.72), p.primary),
    ...pair('mirror-glass', oval([0.498, 0.73, 0.441], [0.095, 0.028, 0.006]), glass),
  ];
}
