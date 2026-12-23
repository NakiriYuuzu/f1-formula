import type { CarDesign } from '../../render/car/designs';
import type { Part } from '../contract';
import {
  alloy, box, carbon, dark, foil, lamp, lerp, loft, matte, pair, part, plate, sheet, smooth, track, type Detail, type Point, type Station,
} from './geometry';
import type { Paints } from './livery';

/** Plan of the floor edge, tail to front: full width along the pods, cut in ahead of the rear tyres. */
const edge = track([-2.3, -1.52, -1.4, -1.28, -1.16, -1.02, -0.8, 0.5, 0.72, 0.86, 0.98],
  [0.525, 0.53, 0.545, 0.625, 0.735, 0.785, 0.8, 0.8, 0.785, 0.76, 0.72].map(v => [v]));
/** Roof of the diffuser and of the tunnel mouths. */
const roof = track([-2.32, -2.05, -1.75, -1.45, -1.1, 0.35, 0.62, 0.85, 1.05],
  [0.345, 0.27, 0.175, 0.108, 0.088, 0.088, 0.128, 0.198, 0.235].map(v => [v]));

/** Gearbox and rear impact structure, behind and below the engine cover. */
export const CONE: Station[] = [
  { z: -2.44, poly: [[0, 0.405], [0.048, 0.405], [0.056, 0.36], [0.048, 0.318], [0, 0.318]] },
  { z: -2.25, poly: [[0, 0.425], [0.062, 0.425], [0.078, 0.35], [0.062, 0.27], [0, 0.27]] },
  { z: -1.95, poly: [[0, 0.45], [0.09, 0.45], [0.12, 0.33], [0.09, 0.2], [0, 0.2]] },
  { z: -1.6, poly: [[0, 0.46], [0.13, 0.46], [0.18, 0.3], [0.14, 0.1], [0, 0.1]] },
];

export function floor(design: CarDesign, p: Paints, q: Detail): Part[] {
  const rows = q.n(30, 14, 7), across = q.n(12, 7, 4);
  const plan = Array.from({ length: rows + 1 }, (_, i) => Array.from({ length: across + 1 }, (_, j): Point => {
    const v = j / across, s = i / rows;
    const lead = 1.05 - 0.1 * v ** 3;
    const z = lerp(lead, -2.31, s);
    const x = edge(z)[0] * v;
    const r = roof(z)[0];
    // the tunnels open between the nose keel and the outer fence; the rim turns down to seal
    const mouth = smooth((z - 0.35) / 0.3), body = lerp(1, smooth((x - 0.13) / 0.14), mouth);
    const rim = z > -1.35 ? smooth((v - 0.86) / 0.14) : 0;
    return [x, lerp(lerp(0.09, r, body), 0.062, rim * lerp(0.72, 0.4, mouth)), z];
  }));
  const parts = [
    ...pair('venturi-floor', sheet(plan, 0.011), carbon),
    // 250 mm wide from XF 430 to XR -600, 150 mm at its front (3.5.9), 10 mm thick under the reference plane
    part('floor-plank', sheet([[1.37, 0.075], [1.2, 0.09], [0.85, 0.125], [-1.2, 0.125]].map(([z, w]) => [-w, w].map((x): Point => [x, 0.055, z])), 0.01), matte),
    part('floor-bib', sheet([[1.4, 0.07], [1.32, 0.1], [0.95, 0.15]].map(([z, w]) => [-w, w].map((x): Point => [x, 0.0665, z])), 0.013), carbon),
    ...pair('diffuser-wall', sheet([0, 0.35, 0.6, 0.75, 0.88, 1].map(t => {
      const z = lerp(-1.5, -2.32, t), r = roof(z)[0];
      return [r + 0.012, (r + 0.05) / 2, 0.052 + 0.075 * smooth((t - 0.55) / 0.45)].map((y): Point => [0.532, y, z - 0.03 * (r + 0.012 - y)]);
    }), 0.01), carbon),
    part('rear-impact-cone', loft(CONE, { along: q.n(3, 1, 1), around: q.n(4, 2, 1), symmetric: true }), carbon),
  ];
  // One panel, 105 by 140 mm: mesh.wgsl draws its fifteen lenses (14.3).
  parts.push(part('rain-light', box([0, 0.36, -2.447], [0.105, 0.14, 0.018]), lamp));
  if (q.far) return parts;
  // tunnel fences, curving outwards from the keel
  const fence = (x: number, sweep: number, back: number, low = 0.05): Point[][] => Array.from({ length: q.n(7, 4, 2) }, (_, i) => {
    const t = i / (q.n(7, 4, 2) - 1), z = lerp(1.04 - 0.1 * (x / 0.75) ** 3, back, t);
    const at = x + sweep * smooth(1 - t) ** 1.4;
    return [0, 0.5, 1].map((k): Point => [at, lerp(low, Math.max(0.09, roof(z)[0] - 0.004), k), z - 0.018 * (1 - k)]);
  });
  for (const [i, [x, sweep, back]] of ([[0.31, 0.02, 0.5], [0.44, 0.045, 0.45], [0.57, 0.07, 0.42]] as const).entries()) {
    parts.push(...pair(`tunnel-fence-${i + 1}`, sheet(fence(x, sweep, back), 0.007), carbon));
  }
  parts.push(
    // outer fence and the scrolled leading edge above it
    ...pair('floor-bargeboard', sheet(Array.from({ length: q.n(9, 5, 2) }, (_, i) => {
      const t = i / (q.n(9, 5, 2) - 1), z = lerp(0.98, 0.42, t);
      const h = lerp(0.262, 0.112, smooth(t * 1.1));
      return [0, 0.4, 0.8, 1].map((k): Point => [edge(z)[0] - 0.02 + 0.045 * k * k * (1 - t) - 0.02 * t, lerp(0.045, h, k), z - 0.05 * k]);
    }), 0.008), carbon),
    // edge wing: a slotted strip along the side, kicked up ahead of the rear tyre
    ...pair('floor-edge-wing', sheet(Array.from({ length: q.n(15, 6, 3) }, (_, i) => {
      const t = i / (q.n(15, 6, 3) - 1), z = lerp(0.2, -1.12, t);
      const kick = smooth((t - 0.72) / 0.28), x = Math.min(0.8, edge(z)[0] + 0.012);
      return [0, 0.5, 1].map((k): Point => [x - 0.075 * (1 - k), 0.098 + 0.014 * k + kick * 0.085 * k * k, z]);
    }), 0.006), carbon),
  );
  if (!q.full) return parts;
  for (let i = 0; i < 6; i++) {
    const z = 0.12 - i * 0.2, x = Math.min(0.8, edge(z)[0] + 0.012) - 0.04;
    parts.push(...pair(`floor-edge-stay-${i + 1}`, box([x, 0.084, z], [0.058, 0.034, 0.005]), alloy));
  }
  parts.push(
    ...pair('floor-rear-vane', foil([
      { le: [0.6, 0.1, -1.18], te: [0.59, 0.1, -1.34], t: 0.006 }, { le: [0.655, 0.16, -1.16], te: [0.64, 0.175, -1.31], t: 0.006 },
    ]), carbon),
    ...pair('diffuser-gurney', sheet([[[0.12, 0.352, -2.316], [0.12, 0.368, -2.32]], [[0.522, 0.352, -2.316], [0.522, 0.368, -2.32]]], 0.004), carbon),
    part('rain-light-bezel', box([0, 0.36, -2.442], [0.117, 0.152, 0.016]), dark),
    // the keel that carries the front of the floor
    part('floor-keel', plate(0, 0.02, [[1.37, 0.07], [1.3, 0.22], [0.95, 0.22], [0.95, 0.07]]), carbon),
  );
  return parts;
}

export const diffuserRoof = (z: number): number => roof(z)[0];