import type { CarDesign } from '../../render/car/designs';
import type { Part } from '../contract';
import {
  carbon, dark, grid, lerp, loftRows, matte, paint, pair, seam, section, sheet, smooth, topAt,
  type Corner, type Detail, type Point, type Station,
} from './geometry';
import { diffuserRoof } from './floor';
import type { Paints } from './livery';

// Knots from the tail of the sidepod to its mouth.
const Z = [-1.66, -1.35, -1.0, -0.6, -0.2, 0.15, 0.4, 0.62];
const MOUTH = {
  oval: { height: 0.165, half: 0.158, rake: 0.05, round: 0.95 },
  letterbox: { height: 0.108, half: 0.172, rake: 0.06, round: 0.62 },
  tall: { height: 0.205, half: 0.128, rake: 0.02, round: 0.85 },
  overbite: { height: 0.148, half: 0.165, rake: 0.42, round: 0.7 },
};

/**
 * Left sidepod. The top runs level to the hips (in-wash) or falls as a ramp to the floor (downwash), a gully may be cut
 * into it, and the lower side is tucked in under the mouth.
 */
function pod({ pod: s }: CarDesign): Station[] {
  const mouth = MOUTH[s.inlet], T = s.inletTop;
  const col = (...v: number[]) => v;
  const level = col(0.3, 0.405, 0.525, T - 0.045, T - 0.01, T + 0.004, T + 0.005, T - 0.004);
  const ramp = col(0.115, 0.165, 0.29, 0.455, T - 0.078, T - 0.022, T + 0.002, T - 0.004);
  const outer = col(0.27, 0.435, 0.62, 0.722, 0.742, 0.728, 0.694, 0.44 + mouth.half + 0.026);
  const tail = col(0.25, 0.37, 0.52, 0.722, 0.742, 0.728, 0.694, 0.44 + mouth.half + 0.026);
  const low = col(0.095, 0.098, 0.105, 0.125, 0.178, 0.272, 0.36, T - mouth.height - 0.012);
  const tuck = col(0.01, 0.03, 0.075, 0.12, 0.205, 0.265, 0.235, 0.05);
  const inner = col(0.12, 0.17, 0.215, 0.235, 0.238, 0.24, 0.245, 0.44 - mouth.half - 0.004);
  return Z.map((z, i) => {
    const near = i / 7, front = i === 7;
    const top = lerp(level[i], ramp[i], s.downwash);
    const wide = (v: number) => 0.24 + (v - 0.24) * (front ? 1 + (s.width - 1) * 0.6 : s.width);
    const xo = wide(lerp(tail[i], outer[i], s.downwash)), xi = inner[i];
    const bottom = Math.min(low[i], top - 0.03), depth = top - bottom;
    const cutBack = tuck[i] * s.undercut;
    const gully = s.gully * smooth(near / 0.25) * smooth((0.92 - near) / 0.3);
    const xs = xo - Math.min(0.075, depth * 0.3);
    const round = front ? mouth.round : 1;
    return {
      z: z + s.inletShift * smooth((z + 0.2) / 0.7),
      poly: [
        [xi, top + (front ? 0 : 0.012 * (1 - s.gully / 0.08)), front ? round : 0.5],
        [lerp(xi, xs, 0.5), top - gully, 1],
        [xs, top + (front ? 0 : 0.004), round],
        [xo, top - depth * (front ? 0.3 : lerp(0.36, 0.5, s.downwash)), 1],
        [xo - cutBack, bottom, front ? round : 0.8],
        [xi, Math.min(bottom, front ? bottom : lerp(0.085, bottom, smooth((z - 0.1) / 0.5))), front ? round : 0.6],
      ] as Corner[],
    };
  });
}

export function sidepods(design: CarDesign, p: Paints, q: Detail): Part[] {
  const { pod: s } = design, mouth = MOUTH[s.inlet];
  const stations = pod(design), shape = { along: q.n(6, 2, 1), around: q.n(6, 2, 1) };
  const front = stations[7].z, yc = s.inletTop - mouth.height / 2;
  const rake = ([x, y, z]: Point): Point => [x, y, z + mouth.rake * (y - yc) * smooth((z - 0.2) / 0.4) + 0.05 * (0.44 - x) * smooth((z - 0.3) / 0.3)];
  const rows = loftRows(stations, shape);
  const rim = rows[rows.length - 1];
  const cx = rim.reduce((v, r) => v + r[0], 0) / rim.length, cy = rim.reduce((v, r) => v + r[1], 0) / rim.length;
  const inset = (z: number, d: number) => rim.map(([x, y]): Point => {
    const l = Math.hypot(x - cx, y - cy) || 1;
    return [x + (cx - x) * d / l, y + (cy - y) * d / l, z];
  });
  const lip = q.far ? [inset(front - 0.004, 0.012)] : [inset(front + 0.008, 0.004), inset(front + 0.009, 0.011), inset(front + 0.001, 0.016)];
  const skin = grid([...rows, ...lip].map(row => row.map(rake)), { ring: true, facing: ([x, y, z]) => {
    const f = Math.max(0, z - front + 0.004);
    return [x - 0.45, y - 0.35, f * 90];
  } });
  const throat = grid([lip[lip.length - 1], inset(front - 0.1, 0.026), inset(front - 0.3, 0.05)].map(row => row.map(rake)),
    { ring: true, facing: ([x, y]) => [cx - x, cy - y, 0] });
  const at = section(stations, { along: 1, around: 6 });
  const shut = (z: number) => lerp(0.17, 0.115, smooth((0.3 - z) / 0.7));
  const parts = [
    ...paint('sidepod', skin, p.sidepods, [
      ...p.blocks('pod'),
      ...(p.lower ? [{ within: [(_x: number, y: number, z: number) => shut(z) + 0.06 - y], finish: p.lower }] : []),
      { within: [(_x, y, z) => shut(z) - y], finish: carbon },
      { within: [(_x, _y, z) => -1.3 - z, (_x, y, z) => diffuserRoof(z) + 0.004 - y], finish: null },
      ...(q.full ? [seam(-0.34, p.sidepods, [(_x, y) => y - 0.2]), seam(0.36, p.sidepods, [(_x, y) => y - 0.3])] : []),
    ]).flatMap(({ name, geometry, ...finish }) => pair(name, geometry, finish)),
    ...pair('radiator-throat', throat, matte),
    ...pair('radiator-core', grid([inset(front - 0.3, 0.05), rim.map((): Point => [cx, cy, front - 0.3])].map(row => row.map(rake)), { ring: true, facing: [0, 0, 1] }), dark),
  ];
  if (!q.full) return parts;
  parts.push(...pair('intake-splitter', sheet([0, 0.5, 1].map(k => [0, 0.09].map((d): Point =>
    rake([cx + 0.012 * k, lerp(s.inletTop - mouth.height + 0.006, s.inletTop - 0.008, k), front - 0.012 - d]))), 0.005), carbon));
  // cooling louvres follow the top of the pod
  for (let i = 0; i < design.louvres * 4; i++) {
    const z = 0.02 - i * 0.052, ring = at(z), x0 = 0.36, x1 = 0.6 * s.width + 0.02;
    const row = (k: number, up: number, back: number): Point[] => [0, 0.25, 0.5, 0.75, 1].map((t): Point => {
      const x = lerp(x0, x1, t);
      return [x, topAt(at(z - back), x) + up, z - back + (t - 0.5) * 0.03 * k];
    });
    if (topAt(ring, x1) < 0.2) break;
    parts.push(...pair(`extractor-gill-${i + 1}`, sheet([row(1, 0.001, 0), row(1, 0.012, 0.022), row(1, 0.013, 0.036)], 0.0035), carbon));
    parts.push(...pair(`extractor-slot-${i + 1}`, grid([row(1, 0.0012, 0.03), row(1, 0.0012, 0.05)], { facing: [0, 1, 0] }), dark));
  }
  return parts;
}
