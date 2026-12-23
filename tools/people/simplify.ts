/** Fewer triangles by collapsing edges onto one of their ends (Garland and Heckbert 1997). No vertex is made or moved: the finer mesh can slide into the coarser one. */
import type { Piece } from './pieces';

const NONE = 0xffffffff;
const enum Kind { free, border, seam, fixed }

/** `weld`: vertices of one place and one number of these count as one. Gives the triangles, and where every vertex has gone. */
export function simplify({ p, n, w }: Pick<Piece, 'p' | 'n' | 'w'>, indices: ArrayLike<number>, weld: ArrayLike<number>, target: number) {
  const count = p.length / 3, place = new Uint32Array(count), rep = new Uint32Array(count);
  const places = new Map<string, number>(), reps = new Map<string, number>();
  for (let v = 0; v < count; v++) {
    const key = [0, 1, 2].map(k => Math.round(p[3 * v + k] * 2e5)).join();
    if (!places.has(key)) places.set(key, v);
    place[v] = places.get(key)!;
    const own = `${key}/${weld[v]}`;
    if (!reps.has(own)) reps.set(own, v);
    rep[v] = reps.get(own)!;
  }
  let idx = Uint32Array.from(indices, v => rep[v]);
  const gone = Uint32Array.from({ length: count }, (_, v) => rep[v]);
  const drop = (list: Uint32Array) => {
    const out: number[] = [];
    for (let i = 0; i < list.length; i += 3) { const [a, b, c] = [list[i], list[i + 1], list[i + 2]]; if (place[a] !== place[b] && place[b] !== place[c] && place[a] !== place[c]) out.push(a, b, c); }
    return Uint32Array.from(out);
  };
  idx = drop(idx);

  // the other vertices of a place, in a ring
  const used = new Set(idx), ring = new Uint32Array(count).fill(NONE), last = new Map<number, number>();
  for (const v of used) { const other = last.get(place[v]); if (other === undefined) ring[v] = v; else { ring[v] = ring[other]; ring[other] = v; } last.set(place[v], v); }
  const loop = new Uint32Array(count).fill(NONE), back = new Uint32Array(count).fill(NONE), torn = new Uint8Array(count);
  const edges = new Set<number>();
  for (let i = 0; i < idx.length; i += 3) for (let k = 0; k < 3; k++) edges.add(idx[i + k] * count + idx[i + (k + 1) % 3]);
  for (const e of edges) {
    const a = Math.floor(e / count), b = e % count;
    if (edges.has(b * count + a)) continue;
    if (loop[a] !== NONE) torn[a] = 1; if (back[b] !== NONE) torn[b] = 1;
    loop[a] = b; back[b] = a;
  }
  const kind = new Uint8Array(count).fill(Kind.fixed);
  for (const v of used) {
    const other = ring[v];
    if (torn[v] || torn[other]) continue;
    if (other === v) kind[v] = loop[v] === NONE && back[v] === NONE ? Kind.free : loop[v] !== NONE && back[v] !== NONE ? Kind.border : Kind.fixed;
    else if (ring[other] === v && [loop[v], back[v], loop[other], back[other]].every(x => x !== NONE) && place[loop[v]] === place[back[other]] && place[back[v]] === place[loop[other]]) kind[v] = Kind.seam;
  }

  // one quadric for each place: xx yy zz xy xz yz, x y z, constant, weight
  const Q = new Float64Array(count * 11);
  const plane = (v: number, a: number, b: number, c: number, d: number, s: number) => {
    const o = place[v] * 11;
    [a * a, b * b, c * c, a * b, a * c, b * c, a * d, b * d, c * d, d * d, 1].forEach((x, k) => { Q[o + k] += x * s; });
  };
  const at = (v: number) => [p[3 * v], p[3 * v + 1], p[3 * v + 2]];
  const crossed = (a: number[], b: number[], c: number[]) => {
    const [x, y, z] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], [u, s, t] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    return [y * t - z * s, z * u - x * t, x * s - y * u];
  };
  for (let i = 0; i < idx.length; i += 3) {
    const t = [idx[i], idx[i + 1], idx[i + 2]], [a, b, c] = t.map(at), f = crossed(a, b, c), l = Math.hypot(...f) || 1e-12, m = f.map(x => x / l);
    for (const v of t) plane(v, m[0], m[1], m[2], -(m[0] * a[0] + m[1] * a[1] + m[2] * a[2]), l);
    for (let k = 0; k < 3; k++) {
      const s = t[k], e = t[(k + 1) % 3];
      if (loop[s] !== e) continue;
      const A = at(s), B = at(e), d = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], g = [d[1] * m[2] - d[2] * m[1], d[2] * m[0] - d[0] * m[2], d[0] * m[1] - d[1] * m[0]], h = Math.hypot(...g) || 1e-12;
      const [x, y, z] = g.map(q => q / h), share = h * h * (kind[s] === Kind.border ? 8 : 1);
      for (const v of [s, e]) plane(v, x, y, z, -(x * A[0] + y * A[1] + z * A[2]), share);
    }
  }
  const cost = (from: number, to: number) => {
    const [x, y, z] = at(to);
    let sum = 0, weight = 0;
    for (const v of [from]) {
      const o = place[v] * 11;
      sum += Q[o] * x * x + Q[o + 1] * y * y + Q[o + 2] * z * z + 2 * (Q[o + 3] * x * y + Q[o + 4] * x * z + Q[o + 5] * y * z + Q[o + 6] * x + Q[o + 7] * y + Q[o + 8] * z) + Q[o + 9];
      weight += Q[o + 10];
    }
    const a = at(from), len = (a[0] - x) ** 2 + (a[1] - y) ** 2 + (a[2] - z) ** 2;
    const turn = 1 - (n[3 * from] * n[3 * to] + n[3 * from + 1] * n[3 * to + 1] + n[3 * from + 2] * n[3 * to + 2]);
    let other = 0;
    for (const [b, s] of w[from]) other += Math.max(0, s - (w[to].find(([c]) => c === b)?.[1] ?? 0));
    return Math.abs(sum) / Math.max(weight, 1e-12) + len * (.02 * turn + .06 * other);
  };

  while (idx.length / 3 > target) {
    const wishes: [number, number, number][] = [];
    const seen = new Set<number>();
    const may = (a: number, b: number) => kind[a] === Kind.free || (kind[a] !== Kind.fixed && (loop[a] === b || back[a] === b) && (kind[b] === kind[a] || kind[b] === Kind.fixed));
    for (let i = 0; i < idx.length; i += 3) for (let k = 0; k < 3; k++) {
      const a = idx[i + k], b = idx[i + (k + 1) % 3], key = Math.min(place[a], place[b]) * count + Math.max(place[a], place[b]);
      if (seen.has(key)) continue;
      const ab = may(a, b) ? cost(a, b) : Infinity, ba = may(b, a) ? cost(b, a) : Infinity;
      if (ab === Infinity && ba === Infinity) continue;
      seen.add(key);
      wishes.push(ab <= ba ? [ab, a, b] : [ba, b, a]);
    }
    if (!wishes.length) break;
    wishes.sort((a, b) => a[0] - b[0]);
    const fans = new Map<number, number[]>();
    for (let i = 0; i < idx.length; i += 3) for (let k = 0; k < 3; k++) { const v = place[idx[i + k]], list = fans.get(v); if (list) list.push(i); else fans.set(v, [i]); }
    const flips = (from: number, to: number) => {
      const P = at(to);
      for (const i of fans.get(place[from]) ?? []) {
        const t = [idx[i], idx[i + 1], idx[i + 2]];
        if (t.some(v => place[v] === place[to])) continue;
        const before = crossed(at(t[0]), at(t[1]), at(t[2])), q = t.map(v => place[v] === place[from] ? P : at(v)), after = crossed(q[0], q[1], q[2]);
        if (before[0] * after[0] + before[1] * after[1] + before[2] * after[2] <= .2 * Math.hypot(...before) * Math.hypot(...after)) return true;
      }
      return false;
    };
    const touched = new Uint8Array(count), step = new Map<number, number>();
    // at most a part of the edges in one round, so that the cheap ones go first
    let budget = Math.max(1, Math.min(Math.ceil((idx.length / 3 - target) / 2), Math.ceil(wishes.length / 6))), done = 0;
    const limit = wishes[Math.min(wishes.length - 1, Math.floor(budget * 1.6))][0] * 1.5 + 1e-14;
    for (const [c, a, b] of wishes) {
      if (budget <= 0 || (c > limit && done)) break;
      if (touched[place[a]] || touched[place[b]] || flips(a, b)) continue;
      const other = ring[a];
      if (kind[a] === Kind.seam) { const partner = loop[a] === b ? back[other] : loop[other]; step.set(other, partner); }
      step.set(a, b);
      for (let k = 0; k < 11; k++) Q[place[b] * 11 + k] += Q[place[a] * 11 + k];
      // whoever shares a triangle with it waits for the next round
      for (const i of fans.get(place[a]) ?? []) for (let k = 0; k < 3; k++) touched[place[idx[i + k]]] = 1;
      touched[place[a]] = touched[place[b]] = 1;
      budget -= kind[a] === Kind.border ? 1 : 2; done++;
    }
    if (!done) break;
    const go = (v: number) => step.get(v) ?? v;
    idx = drop(idx.map(go));
    for (let v = 0; v < count; v++) gone[v] = go(gone[v]);
    for (const list of [loop, back]) for (let v = 0; v < count; v++) {
      if (list[v] === NONE) continue;
      const old = list[v], to = go(old);
      list[v] = to === v ? list[old] : to; // the edge itself has collapsed
    }
  }
  return { idx, gone };
}

/** The same triangles in an order in which the next one mostly has corners the GPU has just moved (Tom Forsyth, "Linear-speed vertex cache optimisation", 2006): half the work for every vertex drawn. */
export function ordered(list: ArrayLike<number>, held = 24) {
  const fans = new Map<number, number[]>(), out: number[] = [], done = new Uint8Array(list.length / 3);
  for (let i = 0; i < list.length; i++) { const fan = fans.get(list[i]); if (fan) fan.push(Math.floor(i / 3)); else fans.set(list[i], [Math.floor(i / 3)]); }
  let recent: number[] = [], next = 0;
  const worth = (v: number) => { const left = fans.get(v)!.length, at = recent.indexOf(v); return left ? (at < 0 ? 0 : at < 3 ? .75 : (1 - (at - 3) / (held - 3)) ** 1.5) + 2 / Math.sqrt(left) : 0; };
  for (let n = 0; n < done.length; n++) {
    let best = -1, most = -1;
    const worths = new Map(recent.map(v => [v, worth(v)])), of = (v: number) => { let x = worths.get(v); if (x === undefined) worths.set(v, x = worth(v)); return x; };
    for (const v of recent) for (const t of fans.get(v)!) { const sum = of(list[3 * t]) + of(list[3 * t + 1]) + of(list[3 * t + 2]); if (sum > most) { most = sum; best = t; } }
    if (best < 0) { while (done[next]) next++; best = next; }
    const corners = [list[3 * best], list[3 * best + 1], list[3 * best + 2]];
    done[best] = 1; out.push(...corners);
    for (const v of corners) fans.set(v, fans.get(v)!.filter(t => t !== best));
    recent = [...corners, ...recent.filter(v => !corners.includes(v))].slice(0, held);
  }
  return out;
}
