/**
 * Drapes the overalls (cloth.ts) and draws their folds: for each pose of LAYERS a picture of the normals and of how dark the folds are, with the seams, the zip and the ribs in it.
 *   bun run tools/people/weave.ts <folder with the assets> [number of a pose]
 * Writes fold-<pose>.rgb for sheets.py and shift-<pose>.bin into that folder, and overalls.bin for build.ts once all poses are there. A pose takes minutes: they may run side by side.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { deserialize, serialize } from 'node:v8';
import { LAYERS } from '../../src/supernova/people/folds';
import { cross, dot, smooth, unit } from './body';
import { armholeOf, bend, downwards, drape, flatten, normalsOf, openness, overalls, seamOf, type Garment } from './cloth';
import type { V3 } from './makehuman';
import { person } from './pieces';

export const MALE: [string, number][] = [['caucasian-male-young', .5], ['asian-male-young', .25], ['african-male-young', .25], ['universal-male-young-maxmuscle-averageweight', .25]];
export const HEAVY: [string, number][] = [['universal-male-young-averagemuscle-maxweight', .85]];
const SIZE = 1024, FINE = 2 * SIZE;

/** How high the seams, flaps and ribs lie on the cloth (m), by the place in the rest pose. `u`: metres across. */
function relief(p: V3, chart: number, u: number) {
  const line = (d: number, at: number, wide = .0016) => Math.exp(-(((Math.abs(d) - at) / wide) ** 2)), flap = (d: number, edge = .002) => smooth(-edge, edge, d);
  const seam = (d: number) => .0011 * smooth(.0062, .0042, Math.abs(d)) - .0007 * line(d, .0068) - .0005 * line(d, .0022);
  const ribs = (wave: number, deep: number) => deep * Math.cos(2 * Math.PI * u / wave);
  const [x, y, z] = p, side = Math.abs(x);
  let h = 0;
  if (chart > 1 && chart < 4) h += seam(armholeOf(p)); else if (y > 1.1) h += seam(armholeOf(p));
  if (chart < 2) {
    h += seam(seamOf(p)) * smooth(1.02, 1.03, y);
    if (!chart) {
      // the flap over the zip, stitched along its edge
      const d = Math.min(x + .014, .024 - x);
      h += .0016 * flap(d) - .0007 * line(d - .006, 0);
      const pocket = Math.max(Math.abs(x - .088) / .046, Math.abs(y - 1.3 + .12 * (x - .088)) / .006);
      h += .0012 * smooth(1.15, .95, pocket) - .0012 * smooth(.3, .1, Math.abs(y - 1.3 + .12 * (x - .088)) / .006) * +(Math.abs(x - .088) < .044);
    } else {
      const small = Math.min(.135 - side, y - 1.032, 1.112 - y);
      h += flap(small) * ribs(.0085, .0011) + .0006 * line(small, 0);
      // a yoke across the shoulders
      h += seam(y - 1.36 - .02 * smooth(0, .15, side));
    }
    const under = Math.min(.034 - Math.abs(seamOf(p)), y - 1.13, 1.285 - y);
    h += flap(under) * ribs(.0085, .001) + .0006 * line(under, 0);
    // the strap on the shoulder by which a man is pulled out of a car
    if (y > 1.38) { const strap = Math.min(.021 - Math.abs(z + .03), side - .088, .178 - side); h += .0028 * flap(strap, .003) - .0008 * line(strap - .005, 0); }
    h += .0022 * flap(.021 - Math.abs(y - 1), .003) - .0008 * line(Math.abs(y - 1) - .016, 0);
  }
  if (chart > 3) {
    const knee = z < 0 ? -1 : 1 - Math.hypot((side - .098) / .066, (y - .495) / .094);
    h += .0022 * smooth(0, .07, knee) + (knee > 0 ? -.0011 * line(((y - .495 + 1.0125) % .027) - .0135, 0, .002) * smooth(.02, .1, knee) : 0) - .0006 * line(knee - .1, 0, .03);
    h += seam(z < 0 ? 1 : 1) + ribs(.006, .0007) * smooth(.13, .122, y);
  }
  if (chart > 1 && chart < 4) h += ribs(.006, .0007) * smooth(.512, .52, downOf(p));
  return h;
}
const downOf = (p: V3) => (Math.abs(p[0]) - .185) * Math.SQRT1_2 + (1.425 - p[1]) * Math.SQRT1_2;

/** Draws the draped cloth into the flat pieces. */
function picture(g: Garment, flat: ReturnType<typeof flatten>, normals: Float64Array, open: Float32Array) {
  const { corner, vertex, uv, charts, size: [W, H] } = flat, n = FINE * FINE, N = new Float32Array(3 * n), P = new Float32Array(3 * n), O = new Float32Array(n), chart = new Int8Array(n).fill(-1);
  for (let i = 0; i < corner.length; i += 3) {
    const c = [corner[i], corner[i + 1], corner[i + 2]], v = c.map(k => vertex[k]), x = c.map(k => uv[2 * k] * FINE - .5), y = c.map(k => uv[2 * k + 1] * FINE - .5), area = (x[1] - x[0]) * (y[2] - y[0]) - (y[1] - y[0]) * (x[2] - x[0]);
    if (Math.abs(area) < 1e-9) continue;
    const down = downwards(charts[c[0]]);
    for (let py = Math.max(0, Math.floor(Math.min(...y)) - 1); py <= Math.min(FINE - 1, Math.max(...y) + 1); py++) for (let px = Math.max(0, Math.floor(Math.min(...x)) - 1); px <= Math.min(FINE - 1, Math.max(...x) + 1); px++) {
      const a = ((x[1] - px) * (y[2] - py) - (y[1] - py) * (x[2] - px)) / area, b = ((x[2] - px) * (y[0] - py) - (y[2] - py) * (x[0] - px)) / area, s = [a, b, 1 - a - b], o = py * FINE + px;
      // A little beyond the edge too, where nothing better is.
      const inside = Math.min(...s) >= -1e-6;
      if (!inside && (Math.min(...s) < -.35 || chart[o] >= 0)) continue;
      if (chart[o] >= 0 && O[o] >= 0 && !inside) continue;
      const mix = (from: ArrayLike<number>, k: number) => s[0] * from[3 * v[0] + k] + s[1] * from[3 * v[1] + k] + s[2] * from[3 * v[2] + k];
      const base = unit([mix(g.normals, 0), mix(g.normals, 1), mix(g.normals, 2)]), t = unit(cross(base, down)), d = cross(t, base), now: V3 = [mix(normals, 0), mix(normals, 1), mix(normals, 2)];
      N[3 * o] = dot(now, t); N[3 * o + 1] = dot(now, d); N[3 * o + 2] = dot(now, base);
      for (let k = 0; k < 3; k++) P[3 * o + k] = s[0] * g.p[v[0]][k] + s[1] * g.p[v[1]][k] + s[2] * g.p[v[2]][k];
      O[o] = s[0] * open[v[0]] + s[1] * open[v[1]] + s[2] * open[v[2]]; chart[o] = charts[c[0]];
    }
  }
  const high = new Float32Array(n);
  for (let o = 0; o < n; o++) if (chart[o] >= 0) high[o] = relief([P[3 * o], P[3 * o + 1], P[3 * o + 2]], chart[o], (o % FINE) / FINE * W);
  const sum = new Float32Array(4 * SIZE * SIZE), weight = new Float32Array(SIZE * SIZE);
  for (let o = 0; o < n; o++) {
    if (chart[o] < 0) continue;
    const x = o % FINE, y = (o - x) / FINE, at = (i: number, j: number) => { const q = Math.min(FINE - 1, Math.max(0, y + j)) * FINE + Math.min(FINE - 1, Math.max(0, x + i)); return chart[q] === chart[o] ? high[q] : high[o]; };
    const du = (at(1, 0) - at(-1, 0)) / (2 * W / FINE), dv = (at(0, 1) - at(0, -1)) / (2 * H / FINE), hollow = (at(2, 0) + at(-2, 0) + at(0, 2) + at(0, -2) - 4 * high[o]) / .002;
    let q = unit([N[3 * o], N[3 * o + 1], N[3 * o + 2]]);
    const z = Math.max(.08, q[2]); q = unit([q[0] - du * z, q[1] - dv * z, z]);
    const to = (y >> 1) * SIZE + (x >> 1);
    sum[4 * to] += q[0]; sum[4 * to + 1] += q[1]; sum[4 * to + 2] += q[2]; sum[4 * to + 3] += O[o] * Math.min(1, Math.max(.5, 1 - hollow)); weight[to]++;
  }
  const out = new Uint8Array(3 * SIZE * SIZE);
  let filled = Uint8Array.from(weight, w => +(w > 0));
  const value = new Float32Array(3 * SIZE * SIZE);
  for (let o = 0; o < SIZE * SIZE; o++) if (weight[o]) { const q = unit([sum[4 * o], sum[4 * o + 1], sum[4 * o + 2]]); value[3 * o] = q[0]; value[3 * o + 1] = q[1]; value[3 * o + 2] = sum[4 * o + 3] / weight[o]; }
  // Outwards from the edges, for the smaller pictures of it.
  for (let r = 0; r < 24; r++) {
    const next = filled.slice();
    for (let o = 0; o < SIZE * SIZE; o++) if (!filled[o]) {
      const x = o % SIZE; let k = 0; const s = [0, 0, 0];
      for (const q of [x > 0 ? o - 1 : -1, x < SIZE - 1 ? o + 1 : -1, o - SIZE, o + SIZE]) if (q >= 0 && q < SIZE * SIZE && filled[q]) { k++; for (let c = 0; c < 3; c++) s[c] += value[3 * q + c]; }
      if (k) { for (let c = 0; c < 3; c++) value[3 * o + c] = s[c] / k; next[o] = 1; }
    }
    filled = next;
  }
  for (let o = 0; o < SIZE * SIZE; o++) for (let c = 0; c < 3; c++) out[3 * o + c] = filled[o] ? Math.round(c < 2 ? 128 + 127 * Math.max(-1, Math.min(1, value[3 * o + c])) : 255 * Math.min(1, value[3 * o + 2])) : c < 2 ? 128 : 230;
  return out;
}

if (import.meta.main) {
  const [root, only] = process.argv.slice(2), male = person(root, MALE, HEAVY), [coarse, fine] = overalls(male), flat = flatten(fine);
  console.log(`${fine.count} vertices, picture ${flat.size.map(x => x.toFixed(2)).join(' x ')} m, sleeves from u = ${flat.sleeves.toFixed(4)}, largest error of an edge ${(100 * flat.worst).toFixed(0)} %`);
  for (const [k, layer] of LAYERS.entries()) {
    if (only && +only !== k) continue;
    const { shift, palette, x } = drape(fine, layer, { steps: 240, start: drape(coarse, layer).shift, log: true }), turns = new Float64Array(4 * fine.count), now = normalsOf(x, fine.tri), open = openness(x, now, fine.tri), back = new Float64Array(now.length);
    bend(fine.cloth, fine.bones, fine.shares, palette, undefined, turns);
    for (let i = 0; i < fine.count; i++) { const q: V3 = [-turns[4 * i], -turns[4 * i + 1], -turns[4 * i + 2]], w = turns[4 * i + 3], v: V3 = [now[3 * i], now[3 * i + 1], now[3 * i + 2]], u = cross(q, v), s = cross(q, [u[0] + w * v[0], u[1] + w * v[1], u[2] + w * v[2]]); for (let c = 0; c < 3; c++) back[3 * i + c] = v[c] + 2 * s[c]; }
    writeFileSync(`${root}/fold-${layer.name}.rgb`, picture(fine, flat, back, open));
    writeFileSync(`${root}/shift-${layer.name}.bin`, serialize(shift));
  }
  const files = LAYERS.map(({ name }) => `${root}/shift-${name}.bin`);
  if (!files.every(file => existsSync(file))) process.exit();
  const { count, tri, cloth, normals, heavy, weights } = fine, shifts = files.map(file => deserialize(readFileSync(file)) as Float64Array);
  if (shifts.some(shift => shift.length !== 3 * count)) throw Error('Shifts of another cloth');
  writeFileSync(`${root}/overalls.bin`, serialize({ count, tri, cloth, normals, heavy, weights, shifts, ...flat }));
}
