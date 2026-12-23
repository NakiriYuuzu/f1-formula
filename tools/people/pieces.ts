/** Pieces of a dressed person in the rest pose: garments of MakeHuman, skin, and what is built here by sections. */
import { add, bone, buildBody, cross, dot, len, mul, poser, settle, smooth, sub, unit, type Body, type Weights } from './body';
import { readClothes, readObj, wear, type V3 } from './makehuman';
import { MATERIALS, NO_SHEET, SHEETS, type Material, type Sheet } from '../../src/supernova/people/materials';
import type { Bone } from '../../src/supernova/people/bones';

export interface Piece {
  p: number[];
  /** where the vertex is on a heavy body, less p */
  d: number[];
  n: number[];
  uv: number[];
  mat: number[];
  sheet: number[];
  w: [number, number][][];
  idx: number[];
  /** how far it moves (rest pose) in each of the four poses in which cloth is draped, 12 numbers a vertex; only for that cloth */
  f?: number[];
}
export const empty = (): Piece => ({ p: [], d: [], n: [], uv: [], mat: [], sheet: [], w: [], idx: [] });
export function join(...pieces: Piece[]): Piece {
  const out = empty();
  for (const piece of pieces) {
    const first = out.p.length / 3;
    for (const key of ['p', 'd', 'n', 'uv', 'mat', 'sheet'] as const) for (const x of piece[key]) out[key].push(x);
    if (piece.f || out.f) { out.f ??= Array(12 * first).fill(0); for (let i = 0; i < 4 * piece.p.length; i++) out.f.push(piece.f?.[i] ?? 0); }
    for (const w of piece.w) out.w.push(w);
    for (const i of piece.idx) out.idx.push(first + i);
  }
  return out;
}

/** Normals of the smooth surface, by place: seams of the picture do not show. */
export function normals(piece: Piece) {
  const { p, idx } = piece, sums = new Map<string, V3>(), key = (v: number) => [0, 1, 2].map(k => Math.round(p[3 * v + k] * 1e5)).join();
  const keys = Array.from({ length: p.length / 3 }, (_, v) => key(v)), at = (v: number): V3 => [p[3 * v], p[3 * v + 1], p[3 * v + 2]];
  for (let i = 0; i < idx.length; i += 3) {
    const [a, b, c] = [idx[i], idx[i + 1], idx[i + 2]].map(at) as [V3, V3, V3], f = cross(sub(b, a), sub(c, a)), l = len(f);
    if (l < 1e-14) continue;
    [[a, b, c], [b, c, a], [c, a, b]].forEach(([x, y, z], k) => {
      const angle = Math.acos(Math.min(1, Math.max(-1, dot(unit(sub(y, x)), unit(sub(z, x)))))), own = keys[idx[i + k]], sum = sums.get(own) ?? [0, 0, 0];
      sums.set(own, add(sum, f, angle / l));
    });
  }
  piece.n = keys.flatMap(k => unit(sums.get(k) ?? [0, 1, 0]));
  return piece;
}

/** Spreads the weights over the cloth, so that where a limb leaves the trunk the stretch is shared by a hand's breadth of it. `share`: how much a vertex takes of its neighbours in each round. */
export function relax(piece: Piece, share: (p: V3) => number, rounds = 14): Piece {
  const { p, idx } = piece, places = new Map<string, number>(), own = Array.from({ length: p.length / 3 }, (_, v) => { const key = [0, 1, 2].map(k => Math.round(p[3 * v + k] * 1e5)).join(); if (!places.has(key)) places.set(key, places.size); return places.get(key)!; });
  const near = Array.from({ length: places.size }, () => new Set<number>()), at: V3[] = [], weights: Map<number, number>[] = [];
  own.forEach((place, v) => { at[place] = [p[3 * v], p[3 * v + 1], p[3 * v + 2]]; weights[place] = new Map(piece.w[v]); });
  for (let i = 0; i < idx.length; i += 3) for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) { const [x, y] = [own[idx[i + a]], own[idx[i + b]]]; if (x !== y) { near[x].add(y); near[y].add(x); } }
  const some = at.flatMap((q, i) => { const s = share(q); return s > .01 && near[i].size ? [[i, s] as const] : []; });
  for (let round = 0; round < rounds; round++) {
    const next = some.map(([i, s]) => {
      const out = new Map<number, number>(), give = (from: Map<number, number>, k: number) => { for (const [b, w] of from) out.set(b, (out.get(b) ?? 0) + w * k); };
      give(weights[i], 1 - s);
      for (const j of near[i]) give(weights[j], s / near[i].size);
      return out;
    });
    some.forEach(([i], k) => { weights[i] = next[k]; });
  }
  const settled = new Map(some.map(([i]) => { const list = [...weights[i]].filter(([, w]) => w > .01).sort((a, b) => b[1] - a[1]).slice(0, 4), sum = list.reduce((s, [, w]) => s + w, 0); return [i, list.map(([b, w]) => [b, w / sum] as [number, number])]; }));
  piece.w = piece.w.map((w, v) => settled.get(own[v]) ?? w);
  return piece;
}

/** Puts what a garment covers so far below it (m) that it does not come through when the body moves. Near the rim of the cloth it stays where it is. */
export function tuck(piece: Piece, cloth: Piece, depth: number): Piece {
  const places = new Map<string, number>(), at: V3[] = [], out: V3[] = [], sides = new Map<string, number>(), rim = new Set<number>();
  const own = Array.from({ length: cloth.p.length / 3 }, (_, v) => { const p = three(cloth.p, v), key = p.map(x => Math.round(x * 1e5)).join(); let place = places.get(key); if (place === undefined) { places.set(key, place = at.length); at.push(p); out.push(three(cloth.n, v)); } return place; });
  for (let i = 0; i < cloth.idx.length; i += 3) for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) { const key = [own[cloth.idx[i + a]], own[cloth.idx[i + b]]].sort((x, y) => x - y).join(); sides.set(key, (sides.get(key) ?? 0) + 1); }
  for (const [key, n] of sides) if (n === 1) for (const place of key.split(',')) rim.add(+place);
  for (let v = 0; v < piece.p.length / 3; v++) {
    const p = three(piece.p, v);
    let near = -1, far = .03;
    at.forEach((q, i) => { const l = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); if (l < far) { far = l; near = i; } });
    if (near < 0 || rim.has(near)) continue;
    const over = dot(sub(p, at[near]), out[near]) + depth;
    // not under the inner side of a collar
    if (over > 0 && dot(three(piece.n, v), out[near]) > .5) for (let k = 0; k < 3; k++) piece.p[3 * v + k] -= out[near][k] * over;
  }
  return normals(piece);
}

/** Four triangles for one, bent to the normals of its corners (Boubekeur and Alexa 2008): a rounder surface through the same points. */
export function round(piece: Piece, bend = .7): Piece {
  const { p, n, idx } = piece, out: Piece = { ...piece, p: [...p], d: [...piece.d], n: [...n], uv: [...piece.uv], mat: [...piece.mat], sheet: [...piece.sheet], w: [...piece.w], idx: [] }, made = new Map<string, number>();
  const half = (a: number, b: number) => {
    const key = a < b ? `${a}/${b}` : `${b}/${a}`; let v = made.get(key);
    if (v !== undefined) return v;
    made.set(key, v = out.p.length / 3);
    const A = three(p, a), B = three(p, b), m = mul(add(A, B), .5), flat = (at: V3, i: number): V3 => { const N = three(n, i); return add(m, N, -dot(sub(m, at), N)); }, round = mul(add(flat(A, a), flat(B, b)), .5), w = new Map<number, number>();
    out.p.push(...add(m, sub(round, m), bend)); out.n.push(...unit(add(three(n, a), three(n, b)))); out.mat.push(piece.mat[a]); out.sheet.push(piece.sheet[a]);
    for (let k = 0; k < 3; k++) out.d.push((piece.d[3 * a + k] + piece.d[3 * b + k]) / 2);
    for (let k = 0; k < 2; k++) out.uv.push((piece.uv[2 * a + k] + piece.uv[2 * b + k]) / 2);
    for (const i of [a, b]) for (const [bone, s] of piece.w[i]) w.set(bone, (w.get(bone) ?? 0) + s / 2);
    const four = [...w].sort((x, y) => y[1] - x[1]).slice(0, 4), sum = four.reduce((s, [, x]) => s + x, 0);
    out.w.push(four.map(([bone, s]) => [bone, s / sum]));
    return v;
  };
  for (let i = 0; i < idx.length; i += 3) { const [a, b, c] = [idx[i], idx[i + 1], idx[i + 2]], x = half(a, b), y = half(b, c), z = half(c, a); out.idx.push(a, x, z, x, b, y, z, y, c, x, y, z); }
  return normals(out);
}

/** An average body and a heavy one, both in the rest pose. */
export function person(root: string, average: [string, number][], heavy: [string, number][], options?: { stature?: number }) {
  const bodies = [buildBody(root, average, options), buildBody(root, [...average, ...heavy], options)] as [Body, Body];
  const poses = bodies.map(b => poser(b).pose) as [ReturnType<typeof poser>['pose'], ReturnType<typeof poser>['pose']];
  const skin = poses.map((pose, k) => {
    const { raw, weights } = bodies[k], out = new Float64Array(raw.length);
    for (let v = 0; v < raw.length / 3; v++) if (weights[v].size) out.set(pose([raw[3 * v], raw[3 * v + 1], raw[3 * v + 2]], weights[v]), 3 * v);
    return out;
  }) as [Float64Array, Float64Array];
  const { base, weights, body } = bodies[0];
  const list = [...body];
  // a grid over the skin, for the question who is nearest
  const cells = new Map<string, number[]>(), cell = (x: number) => Math.floor(x / .04);
  for (const v of list) { const key = [0, 1, 2].map(k => cell(skin[0][3 * v + k])).join(); const c = cells.get(key); if (c) c.push(v); else cells.set(key, [v]); }
  function nearest(q: V3, allowed: (v: number) => boolean = () => true) {
    let best = -1, far = Infinity;
    for (let r = 0; r < 14 && (best < 0 || (r - 1) * .04 < far); r++) for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) for (let k = -r; k <= r; k++) {
      if (Math.max(Math.abs(i), Math.abs(j), Math.abs(k)) !== r) continue;
      for (const v of cells.get([cell(q[0]) + i, cell(q[1]) + j, cell(q[2]) + k].join()) ?? []) {
        if (!allowed(v)) continue;
        const l = Math.hypot(skin[0][3 * v] - q[0], skin[0][3 * v + 1] - q[1], skin[0][3 * v + 2] - q[2]);
        if (l < far) { far = l; best = v; }
      }
    }
    return best;
  }
  return { bodies, poses, skin, base, weights, nearest };
}
export type Model = ReturnType<typeof person>;

const three = (a: ArrayLike<number>, v: number): V3 => [a[3 * v], a[3 * v + 1], a[3 * v + 2]];
type Choose = (middle: V3, uv: [number, number], group: string) => Material | undefined;

/** Triangles with their corners made unique by vertex, picture coordinate and material. */
function gather(tri: { v: ArrayLike<number>; t: ArrayLike<number> }, uv: ArrayLike<number>, group: (i: number) => string, choose: Choose, sheet: Sheet | undefined,
  vertex: (v: number, mat: Material) => { p: V3; d: V3; w: [number, number][] }): Piece {
  const out = empty(), known = new Map<string, number>(), layer = sheet ? SHEETS.indexOf(sheet) : NO_SHEET, made = new Map<string, ReturnType<typeof vertex>>();
  for (let i = 0; i < tri.v.length; i += 3) {
    const vs = [tri.v[i], tri.v[i + 1], tri.v[i + 2]], ts = [tri.t[i], tri.t[i + 1], tri.t[i + 2]];
    const probe = vs.map(v => { const k = `${v}`; let m = made.get(k); if (!m) made.set(k, m = vertex(v, 'suit')); return m; });
    const middle = mul(add(add(probe[0].p, probe[1].p), probe[2].p), 1 / 3), centre: [number, number] = [0, 1].map(k => (uv[2 * ts[0] + k] + uv[2 * ts[1] + k] + uv[2 * ts[2] + k]) / 3) as [number, number];
    const mat = choose(middle, centre, group(i / 3));
    if (!mat) continue;
    vs.forEach((v, k) => {
      const key = `${v}/${layer === NO_SHEET ? 0 : ts[k]}/${mat}`;
      let own = known.get(key);
      if (own === undefined) {
        known.set(key, own = out.p.length / 3);
        const m = vertex(v, mat);
        out.p.push(...m.p); out.d.push(...m.d); out.w.push(m.w); out.uv.push(uv[2 * ts[k]] ?? 0, 1 - (uv[2 * ts[k] + 1] ?? 0)); out.mat.push(MATERIALS.indexOf(mat)); out.sheet.push(layer);
      }
      out.idx.push(own);
    });
  }
  return normals(out);
}

/** A garment of MakeHuman. `choose` says what each triangle is made of, or drops it; `bend` may move a vertex of the rest pose. */
export function garment(model: Model, root: string, name: string, sheet: Sheet | undefined, choose: Choose, bend: (p: V3, w: Weights) => V3 = p => p): Piece {
  const path = `${root}/sys/${name.startsWith('short') || /^(bob|pony|long)/.test(name) ? 'hair' : 'clothes'}/${name}/${name}`, shape = readObj(`${path}.obj`), fit = readClothes(`${path}.mhclo`);
  const worn = model.bodies.map(b => wear(fit, b.raw));
  const weights: Weights[] = Array.from({ length: fit.refs.length / 3 }, (_, v) => {
    const w: Weights = new Map();
    for (let j = 0; j < 3; j++) for (const [b, s] of model.weights[fit.refs[3 * v + j]]) w.set(b, (w.get(b) ?? 0) + s * Math.max(0, fit.shares[3 * v + j]));
    let sum = 0; for (const s of w.values()) sum += s;
    for (const [b, s] of w) w.set(b, s / sum);
    return w;
  });
  return gather(shape.tri, shape.uv, i => shape.groups[shape.group[i]], choose, sheet, v => {
    const p = bend(model.poses[0](three(worn[0], v), weights[v]), weights[v]), q = bend(model.poses[1](three(worn[1], v), weights[v]), weights[v]);
    return { p, d: sub(q, p), w: settle(weights[v], p) };
  });
}

/** Skin of the body where `choose` wants it, moved out by `lift` along its normal. */
export function skin(model: Model, sheet: Sheet | undefined, choose: Choose, lift: (p: V3, mat: Material) => number = () => 0, groups: string[] = ['body']): Piece {
  const { base, skin: [p, heavy], weights } = model, tri = { v: [] as number[], t: [] as number[] }, names: string[] = [];
  const smoothed = normals({ ...empty(), p: Array.from(p), idx: Array.from(base.tri.v).filter((_, i) => base.groups[base.group[Math.floor(i / 3)]] === 'body') }).n;
  base.group.forEach((g, i) => { if (groups.includes(base.groups[g])) { for (let k = 0; k < 3; k++) { tri.v.push(base.tri.v[3 * i + k]); tri.t.push(base.tri.t[3 * i + k]); } names.push(base.groups[g]); } });
  return gather(tri, base.uv, i => names[i], choose, sheet, (v, mat) => {
    const at = three(p, v), out = add(at, three(smoothed, v), lift(at, mat));
    return { p: out, d: sub(three(heavy, v), at), w: settle(weights[v], at) };
  });
}

type Hold = Bone | 'body' | ((p: V3) => [Bone, number][]);
/** Sections one after the other, each a closed ring of points unless `open`. Caps close the ends. Without a material there is a hole. */
export function loft(model: Model, rings: V3[][], mat: Material | ((row: number, column: number) => Material | undefined), hold: Hold, { open = false, caps = false, flip = false, girth = 1, uv = false }: { open?: boolean; caps?: boolean | [boolean, boolean]; flip?: boolean; girth?: number; uv?: boolean } = {}): Piece {
  const out = empty(), n = rings[0].length, known = new Map<string, number>();
  const follow = (p: V3): { d: V3; w: [number, number][] } => {
    if (typeof hold === 'function') return { d: [0, 0, 0], w: hold(p).map(([b, s]) => [bone(b), s]) };
    if (hold !== 'body') return { d: [0, 0, 0], w: [[bone(hold), 1]] };
    const v = model.nearest(p);
    return { d: mul(sub(three(model.skin[1], v), three(model.skin[0], v)), girth), w: settle(model.weights[v], three(model.skin[0], v)) };
  };
  const vertex = (r: number, c: number, m: Material, at?: V3) => {
    const key = at ? `${at}/${m}` : `${r}/${c}/${m}`;
    let own = known.get(key);
    if (own === undefined) {
      known.set(key, own = out.p.length / 3);
      const p = at ?? rings[r][c], { d, w } = follow(p);
      out.p.push(...p); out.d.push(...d); out.w.push(w); out.uv.push(uv ? c / n : 0, uv ? r / (rings.length - 1) : 0); out.mat.push(MATERIALS.indexOf(m)); out.sheet.push(NO_SHEET);
    }
    return own;
  };
  const face = (a: number, b: number, c: number) => { if (flip) out.idx.push(a, c, b); else out.idx.push(a, b, c); };
  for (let r = 0; r + 1 < rings.length; r++) for (let c = 0; c < (open ? n - 1 : n); c++) {
    const e = (c + 1) % n, m = typeof mat === 'function' ? mat(r, c) : mat;
    if (!m) continue;
    const [a, b, x, y] = [vertex(r, c, m), vertex(r, e, m), vertex(r + 1, e, m), vertex(r + 1, c, m)];
    face(a, b, x); face(a, x, y);
  }
  const [first, second] = Array.isArray(caps) ? caps : [caps, caps];
  const cap = (r: number, up: boolean) => {
    const middle = mul(rings[r].reduce((s, q) => add(s, q)), 1 / n), m = (typeof mat === 'function' ? mat(Math.min(r, rings.length - 2), 0) : mat)!, o = vertex(0, 0, m, middle);
    for (let c = 0; c < n; c++) { const a = vertex(r, c, m), b = vertex(r, (c + 1) % n, m); if (up) face(o, a, b); else face(o, b, a); }
  };
  if (first) cap(0, false); if (second) cap(rings.length - 1, true);
  return normals(out);
}
/** A round lead through these points. */
export function lead(model: Model, points: V3[], radius: number, mat: Material, hold: Hold, sides = 6, steps = 5): Piece {
  const path: V3[] = [];
  for (let i = 0; i + 1 < points.length; i++) for (let k = 0; k < steps; k++) {
    const t = k / steps, a = points[Math.max(0, i - 1)], b = points[i], c = points[i + 1], d = points[Math.min(points.length - 1, i + 2)];
    path.push([0, 1, 2].map(j => .5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t ** 3)) as V3);
  }
  path.push(points[points.length - 1]);
  let side: V3 = [0, 0, 0];
  return loft(model, path.map((q, i) => {
    const ahead = unit(sub(path[Math.min(i + 1, path.length - 1)], path[Math.max(0, i - 1)]));
    if (!i) side = unit(cross(ahead, Math.abs(ahead[1]) > .9 ? [1, 0, 0] : [0, 1, 0])); else side = unit(add(side, ahead, -dot(side, ahead)));
    const up = cross(ahead, side);
    return Array.from({ length: sides }, (_, k) => { const a = 2 * Math.PI * k / sides; return add(add(q, side, radius * Math.cos(a)), up, radius * Math.sin(a)); });
  }), mat, hold, { caps: true, flip: false });
}
/** Turns every triangle outwards from a middle, for shells built by hand. */
export function outwards(piece: Piece, from: (p: V3) => V3): Piece {
  const { p, idx } = piece;
  let sum = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const [a, b, c] = [idx[i], idx[i + 1], idx[i + 2]].map(v => three(p, v)) as [V3, V3, V3], middle = mul(add(add(a, b), c), 1 / 3);
    sum += dot(cross(sub(b, a), sub(c, a)), sub(middle, from(middle)));
  }
  if (sum < 0) for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2], idx[i + 1]];
  return normals(piece);
}
export { smooth };
