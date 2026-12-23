/** Reads the CC0 assets of MakeHuman: base mesh, targets, clothes, weights. Metres, +Y up, facing +Z, +X to the left. */
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

export type V3 = [number, number, number];
export interface Shape {
  /** x, y, z of every vertex (m) */
  p: Float64Array;
  uv: Float64Array;
  /** corners: vertex and texture coordinate, three to a triangle */
  tri: { v: Uint32Array; t: Uint32Array };
  /** the group each triangle belongs to */
  group: Uint16Array;
  groups: string[];
}

/** The scale of MakeHuman is decimetres. */
const UNIT = .1;

export function readObj(path: string, unit = UNIT): Shape {
  const p: number[] = [], uv: number[] = [], v: number[] = [], t: number[] = [], group: number[] = [], groups: string[] = [''];
  let now = 0;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const words = line.trim().split(/\s+/);
    if (words[0] === 'v') p.push(+words[1] * unit, +words[2] * unit, +words[3] * unit);
    else if (words[0] === 'vt') uv.push(+words[1], +words[2]);
    else if (words[0] === 'g') { now = groups.indexOf(words[1]); if (now < 0) now = groups.push(words[1]) - 1; }
    else if (words[0] === 'f') {
      const corners = words.slice(1).map(w => w.split('/').map(n => +n - 1));
      for (let i = 2; i < corners.length; i++) for (const c of [corners[0], corners[i - 1], corners[i]]) { v.push(c[0]); t.push(c[1] ?? 0); if (c === corners[0]) group.push(now); }
    }
  }
  return { p: Float64Array.from(p), uv: Float64Array.from(uv), tri: { v: Uint32Array.from(v), t: Uint32Array.from(t) }, group: Uint16Array.from(group), groups };
}

/** Adds a share of a target to the base mesh. */
export function applyTarget(p: Float64Array, path: string, share: number) {
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line || line[0] === '#') continue;
    const [i, x, y, z] = line.trim().split(/\s+/).map(Number);
    if (Number.isNaN(i)) continue;
    p[3 * i] += x * UNIT * share; p[3 * i + 1] += y * UNIT * share; p[3 * i + 2] += z * UNIT * share;
  }
}

/** Middle of each joint-* cube of the base mesh. */
export function jointsOf(base: Shape): Map<string, V3> {
  const members = new Map<number, Set<number>>();
  base.group.forEach((g, i) => {
    if (!base.groups[g].startsWith('joint-')) return;
    const set = members.get(g) ?? new Set<number>();
    members.set(g, set);
    for (let k = 0; k < 3; k++) set.add(base.tri.v[3 * i + k]);
  });
  return new Map([...members].map(([g, set]) => {
    const at: V3 = [0, 0, 0];
    for (const v of set) for (let k = 0; k < 3; k++) at[k] += base.p[3 * v + k] / set.size;
    return [base.groups[g].slice(6), at];
  }));
}

/** How a garment hangs on the base mesh: three vertices of it for each of its own, their shares, and an offset. */
export interface Fit { refs: Uint32Array; shares: Float64Array; offsets: Float64Array; scale: [number, number, number][] }
export function readClothes(path: string): Fit {
  const refs: number[] = [], shares: number[] = [], offsets: number[] = [], scale: Fit['scale'] = [[0, 0, 1], [0, 0, 1], [0, 0, 1]];
  let reading = false;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const words = line.trim().split(/\s+/);
    const axis = ['x_scale', 'y_scale', 'z_scale'].indexOf(words[0]);
    if (axis >= 0) { scale[axis] = [+words[1], +words[2], +words[3]]; continue; }
    if (words[0] === 'verts') { reading = true; continue; }
    if (!reading) continue;
    if (!/^\d/.test(words[0])) { if (refs.length) reading = false; continue; }
    const n = words.map(Number);
    if (n.length === 1) { refs.push(n[0], n[0], n[0]); shares.push(1, 0, 0); offsets.push(0, 0, 0); }
    else { refs.push(n[0], n[1], n[2]); shares.push(n[3], n[4], n[5]); offsets.push(n[6] ?? 0, n[7] ?? 0, n[8] ?? 0); }
  }
  return { refs: Uint32Array.from(refs), shares: Float64Array.from(shares), offsets: Float64Array.from(offsets), scale };
}

/** The garment on this body. */
export function wear({ refs, shares, offsets, scale }: Fit, body: Float64Array): Float64Array {
  const size = scale.map(([a, b, d], k) => a === b ? UNIT : Math.abs(body[3 * a + k] - body[3 * b + k]) / d);
  const out = new Float64Array(refs.length);
  for (let i = 0; i < refs.length; i += 3) for (let k = 0; k < 3; k++) {
    out[i + k] = offsets[i + k] * size[k];
    for (let j = 0; j < 3; j++) out[i + k] += shares[i + j] * body[3 * refs[i + j] + k];
  }
  return out;
}

/** Bones by name with [vertex, weight]. */
export const readWeights = (path: string): Record<string, [number, number][]> => JSON.parse(readFileSync(path, 'utf8')).weights;

/** How solid a picture is (0..1) at a place of it, from the fourth channel of a PNG of 8 bits. */
export function readAlpha(path: string) {
  const file = readFileSync(path), packed: Uint8Array[] = [];
  for (let at = 8; at < file.length; at += file.readUInt32BE(at) + 12) if (file.toString('latin1', at + 4, at + 8) === 'IDAT') packed.push(file.subarray(at + 8, at + 8 + file.readUInt32BE(at)));
  const wide = file.readUInt32BE(16), high = file.readUInt32BE(20), line = wide * 4, raw = inflateSync(Buffer.concat(packed)), out = new Uint8Array(line * high);
  if (file[24] !== 8 || file[25] !== 6 || file[28]) throw Error(`${path}: not a plain RGBA picture`);
  for (let y = 0; y < high; y++) for (let i = 0; i < line; i++) {
    const o = y * line + i, a = i < 4 ? 0 : out[o - 4], b = y ? out[o - line] : 0, c = i < 4 || !y ? 0 : out[o - line - 4], p = a + b - c, [x, z, w] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
    out[o] = raw[y * (line + 1) + 1 + i] + [0, a, b, a + b >> 1, x <= z && x <= w ? a : z <= w ? b : c][raw[y * (line + 1)]];
  }
  return (u: number, v: number) => out[(Math.min(high - 1, Math.max(0, Math.floor(v * high))) * wide + Math.min(wide - 1, Math.max(0, Math.floor(u * wide)))) * 4 + 3] / 255;
}
