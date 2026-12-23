/**
 * The overalls: cloth laid over the body in the rest pose, then draped by a simulation in a few poses (LAYERS of people/folds.ts). What comes out is one mesh
 * with a shape for each pose, from which build.ts takes the levels of detail and weave.ts the pictures of the folds.
 */
import { LAYERS } from '../../src/supernova/people/folds';
import { BONE_FLOATS, PALETTE_FLOATS, writePalette } from '../../src/supernova/people/palette';
import { createFigure, JOINTS, REST, type Joint } from '../../src/supernova/people/skeleton';
import { add, cross, dot, len, mul, settle, smooth, sub, unit, type Weights } from './body';
import type { V3 } from './makehuman';
import { empty, type Model } from './pieces';
import { shade } from './shade';

const at = (name: Joint) => REST[JOINTS.indexOf(name)];
/** Metres down the arm from the shoulder joint. */
export const down = (p: V3) => (Math.abs(p[0]) - .185) * Math.SQRT1_2 + (1.425 - p[1]) * Math.SQRT1_2;
/** Where the sleeve is sewn on, and where the legs begin: below 0 on the side of the limb. */
export const armholeOf = (p: V3) => .176 + .05 * Math.max(0, p[1] - 1.42) - .012 * smooth(1.36, 1.28, p[1]) + .5 * Math.max(0, 1.27 - p[1]) - Math.abs(p[0]);
const waistline = (p: V3) => p[1] - (.835 + .03 * smooth(.02, .15, Math.abs(p[0])));
export const isSleeve = (p: V3) => armholeOf(p) < 0;
export const CUT = { wrist: .548, ankle: .098 };
/** Where the front meets the back. */
export const seamOf = (p: V3) => p[2] + .01 + .025 * smooth(1.3, 1.45, p[1]);
/** The middle of the left leg at this height, and of the arm. */
const limb = (names: Joint[], t: (q: V3) => number, now: number): V3 => { const q = names.map(at); let i = 0; while (i < q.length - 2 && t([...q[i + 1]]) < now) i++; const [a, b] = [q[i], q[i + 1]], k = (now - t([...a])) / (t([...b]) - t([...a])); return [0, 1, 2].map(c => a[c] + (b[c] - a[c]) * k) as V3; };
const legAt = (y: number) => limb(['thighL', 'shinL', 'footL'], q => -q[1], -y);
const armAt = (p: V3) => limb(['upperArmL', 'foreArmL', 'handL'], down, down(p));
const underArm = (p: V3) => p[1] < armAt(p)[1];
/** The pieces the suit is sewn from: 0 front, 1 back, 2 and 3 the left and right sleeve, 4 and 5 the legs. */
export const chartOf = (p: V3) => isSleeve(p) ? p[0] > 0 ? 2 : 3 : waistline(p) < 0 ? p[0] > 0 ? 4 : 5 : seamOf(p) > 0 ? 0 : 1;

/** A mesh whose vertices are points of the body. */
interface Patch { p: V3[]; heavy: V3[]; w: Weights[]; tri: number[]; /** the ends of the edge that was halved for each new vertex */ from?: [number, number][] }

const mixWeights = (a: Weights, b: Weights, k: number): Weights => { const out: Weights = new Map(); for (const [i, s] of a) out.set(i, s * (1 - k)); for (const [i, s] of b) out.set(i, (out.get(i) ?? 0) + s * k); return out; };
const between = (a: V3, b: V3, k: number): V3 => add(a, sub(b, a), k);

/** Cuts the triangles along f = 0, so that a line of edges runs there. */
function cut(patch: Patch, f: (p: V3) => number, only: (p: V3) => boolean = () => true): Patch {
  const { p, heavy, w, tri } = patch, value = p.map(f), out: number[] = [], made = new Map<string, number>();
  const split = (a: number, b: number) => {
    if (a > b) [a, b] = [b, a];
    const key = `${a}/${b}`, known = made.get(key);
    if (known !== undefined) return known;
    // Along the straight edge the zero is not quite where a straight line says.
    let k = value[a] / (value[a] - value[b]);
    for (let i = 0; i < 4; i++) { const v = f(between(p[a], p[b], k)), slope = value[b] - value[a]; k = Math.min(.98, Math.max(.02, k - v / slope)); }
    const n = p.length;
    p.push(between(p[a], p[b], k)); heavy.push(between(heavy[a], heavy[b], k)); w.push(mixWeights(w[a], w[b], k)); value.push(0);
    made.set(key, n);
    return n;
  };
  // Hardly beside the line is on it.
  for (let i = 0; i < p.length; i++) if (Math.abs(value[i]) < .0012) value[i] = 0;
  for (let i = 0; i < tri.length; i += 3) {
    const t = [tri[i], tri[i + 1], tri[i + 2]], sides = t.map(v => Math.sign(value[v]));
    if (!t.every(v => only(p[v])) || !(sides.includes(1) && sides.includes(-1))) { out.push(...t); continue; }
    const zero = sides.indexOf(0);
    if (zero >= 0) { const [a, b, c] = [t[zero], t[(zero + 1) % 3], t[(zero + 2) % 3]], m = split(b, c); out.push(a, b, m, a, m, c); continue; }
    const lone = sides.findIndex((s, k) => s !== sides[(k + 1) % 3] && s !== sides[(k + 2) % 3]), [a, b, c] = [t[lone], t[(lone + 1) % 3], t[(lone + 2) % 3]], m = split(a, b), n = split(c, a);
    out.push(a, m, n, m, b, c, m, c, n);
  }
  // The neighbours beyond `only` take the new corners too, or the cloth has a slit there.
  for (let i = 0; i < out.length; i += 3) for (let k = 0; k < 3; k++) {
    const [a, b, c] = [out[i + k], out[i + (k + 1) % 3], out[i + (k + 2) % 3]], m = made.get(a < b ? `${a}/${b}` : `${b}/${a}`);
    if (m === undefined) continue;
    out.splice(i, 3, a, m, c); out.push(m, b, c); k = -1;
  }
  return { p, heavy, w, tri: out };
}
/** Drops triangles, and vertices that nobody needs. */
function keep(patch: Patch, wanted: (middle: V3) => boolean): Patch {
  const tri: number[] = [], own = new Map<number, number>(), out: Patch = { p: [], heavy: [], w: [], tri };
  for (let i = 0; i < patch.tri.length; i += 3) {
    const t = patch.tri.slice(i, i + 3), middle = mul(t.reduce((s, v) => add(s, patch.p[v]), [0, 0, 0] as V3), 1 / 3);
    if (!wanted(middle)) continue;
    for (const v of t) { if (!own.has(v)) { own.set(v, out.p.length); out.p.push(patch.p[v]); out.heavy.push(patch.heavy[v]); out.w.push(patch.w[v]); } tri.push(own.get(v)!); }
  }
  return out;
}
/** Four triangles for each that is larger than `long`: an edge is halved where it is too long. */
function refine(patch: Patch, long: number): Patch {
  const { p, heavy, w } = { p: [...patch.p], heavy: [...patch.heavy], w: [...patch.w] }, { tri } = patch, out: number[] = [], made = new Map<string, number>(), from = p.map((_, i): [number, number] => [i, i]);
  const half = (a: number, b: number) => {
    if (len(sub(p[a], p[b])) < long) return -1;
    if (a > b) [a, b] = [b, a];
    const key = `${a}/${b}`; let n = made.get(key);
    if (n === undefined) { made.set(key, n = p.length); p.push(between(p[a], p[b], .5)); heavy.push(between(heavy[a], heavy[b], .5)); w.push(mixWeights(w[a], w[b], .5)); from.push([a, b]); }
    return n;
  };
  for (let i = 0; i < tri.length; i += 3) {
    const [a, b, c] = [tri[i], tri[i + 1], tri[i + 2]], ab = half(a, b), bc = half(b, c), ca = half(c, a), n = +(ab >= 0) + +(bc >= 0) + +(ca >= 0);
    if (n === 3) out.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
    else if (n === 0) out.push(a, b, c);
    else {
      // Turn it until the halved edges stand first.
      const [x, y, z, xy, yz, zx] = n === 1 ? (ab >= 0 ? [a, b, c, ab, bc, ca] : bc >= 0 ? [b, c, a, bc, ca, ab] : [c, a, b, ca, ab, bc]) : (ca < 0 ? [a, b, c, ab, bc, ca] : ab < 0 ? [b, c, a, bc, ca, ab] : [c, a, b, ca, ab, bc]);
      if (n === 1) out.push(x, xy, z, xy, y, z);
      else out.push(xy, y, yz, ...(len(sub(p[x], p[yz])) < len(sub(p[xy], p[z])) ? [x, xy, yz, x, yz, z] : [x, xy, z, xy, yz, z]));
      void zx;
    }
  }
  return { p, heavy, w, tri: out, from };
}

/** Unit normals of the corners, by the angle of each triangle there. */
export function normalsOf(p: ArrayLike<number>, tri: ArrayLike<number>, out = new Float64Array(p.length)) {
  out.fill(0);
  for (let i = 0; i < tri.length; i += 3) {
    const a = 3 * tri[i], b = 3 * tri[i + 1], c = 3 * tri[i + 2];
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    out[a] += x; out[a + 1] += y; out[a + 2] += z; out[b] += x; out[b + 1] += y; out[b + 2] += z; out[c] += x; out[c + 1] += y; out[c + 2] += z;
  }
  for (let i = 0; i < out.length; i += 3) { const l = Math.hypot(out[i], out[i + 1], out[i + 2]) || 1; out[i] /= l; out[i + 1] /= l; out[i + 2] /= l; }
  return out;
}

/** Bends vertices with their bones as wgsl/people.wgsl does, all at once. Also gives the turn of each. */
export function bend(p: ArrayLike<number>, bones: Uint8Array, weights: Float32Array, palette: Float32Array, out = new Float64Array(p.length), turns?: Float64Array) {
  for (let i = 0, n = p.length / 3; i < n; i++) {
    let x = 0, y = 0, z = 0, w = 0, dx = 0, dy = 0, dz = 0, dw = 0;
    const f = bones[4 * i] * BONE_FLOATS;
    for (let k = 0; k < 4; k++) {
      let s = weights[4 * i + k];
      if (!s) continue;
      const o = bones[4 * i + k] * BONE_FLOATS;
      if (palette[o] * palette[f] + palette[o + 1] * palette[f + 1] + palette[o + 2] * palette[f + 2] + palette[o + 3] * palette[f + 3] < 0) s = -s;
      x += s * palette[o]; y += s * palette[o + 1]; z += s * palette[o + 2]; w += s * palette[o + 3]; dx += s * palette[o + 4]; dy += s * palette[o + 5]; dz += s * palette[o + 6]; dw += s * palette[o + 7];
    }
    const l = 1 / Math.hypot(x, y, z, w); x *= l; y *= l; z *= l; w *= l; dx *= l; dy *= l; dz *= l; dw *= l;
    const vx = p[3 * i], vy = p[3 * i + 1], vz = p[3 * i + 2], ux = y * vz - z * vy + w * vx, uy = z * vx - x * vz + w * vy, uz = x * vy - y * vx + w * vz;
    out[3 * i] = vx + 2 * (y * uz - z * uy) + 2 * (w * dx - dw * x + y * dz - z * dy);
    out[3 * i + 1] = vy + 2 * (z * ux - x * uz) + 2 * (w * dy - dw * y + z * dx - x * dz);
    out[3 * i + 2] = vz + 2 * (x * uy - y * ux) + 2 * (w * dz - dw * z + x * dy - y * dx);
    if (turns) { turns[4 * i] = x; turns[4 * i + 1] = y; turns[4 * i + 2] = z; turns[4 * i + 3] = w; }
  }
  return out;
}

const HINGES = (['L', 'R'] as const).flatMap(s => [{ upper: `upperArm${s}`, lower: `foreArm${s}`, along: [s === 'L' ? Math.SQRT1_2 : -Math.SQRT1_2, -Math.SQRT1_2, 0], arm: true }, { upper: `thigh${s}`, lower: `shin${s}`, along: [0, -1, 0], arm: false }] as { upper: Joint; lower: Joint; along: V3; arm: boolean }[]);
/** The planes in which the halves of a bent elbow or knee meet: a point, its normal towards the lower half. */
function planes(palette: Float32Array) {
  const joint = new Float64Array(3), one = new Uint8Array(4), full = Float32Array.of(1, 0, 0, 0);
  const spin = (name: Joint, v: V3): V3 => { const o = JOINTS.indexOf(name) * BONE_FLOATS, q: V3 = [palette[o], palette[o + 1], palette[o + 2]], u = add(cross(q, v), v, palette[o + 3]); return add(v, cross(q, u), 2); };
  return HINGES.map(({ upper, lower, along }) => {
    one[0] = JOINTS.indexOf(lower);
    bend(at(lower), one, full, palette, joint);
    const m = add(spin(upper, along), spin(lower, along));
    return { at: [...joint] as V3, n: unit(m), on: len(m) < 1.8 };
  });
}

/** How far the cloth stands off the body when it lies smooth (m), and how much longer and wider it is cut than that. */
function ease(p: V3) {
  const d = down(p), sleeve = isSleeve(p);
  if (sleeve) return .009 + .011 * smooth(.02, .2, d) * smooth(.56, .44, d);
  if (p[1] < .84) return .012 + .02 * smooth(.8, .6, p[1]) * smooth(.09, .2, p[1]) + .006 * smooth(.84, .78, p[1]);
  return .009 + .017 * Math.exp(-(((p[1] - 1.08) / .09) ** 2)) + .012 * smooth(1.05, .9, p[1]) * smooth(.8, .9, p[1]);
}
const LONGER = { sleeve: .12, leg: .085, trunk: .055 }, WIDER = { sleeve: .055, leg: .04, trunk: .035 };

export type Garment = ReturnType<typeof fabric>;
/** The smooth overalls in the rest pose with everything the simulation needs, coarse for the large folds and then with four times the triangles for the small ones. */
export function overalls(model: Model, edges = [.02, .0105]): Garment[] {
  const { base, skin: [rest, heavy], weights } = model, own = new Map<number, number>(), body = base.groups.indexOf('body');
  let patch: Patch = { p: [], heavy: [], w: [], tri: [] };
  base.group.forEach((g, i) => { if (g === body) for (let k = 0; k < 3; k++) { const v = base.tri.v[3 * i + k]; if (!own.has(v)) { own.set(v, patch.p.length); patch.p.push([rest[3 * v], rest[3 * v + 1], rest[3 * v + 2]]); patch.heavy.push([heavy[3 * v] - rest[3 * v], heavy[3 * v + 1] - rest[3 * v + 1], heavy[3 * v + 2] - rest[3 * v + 2]]); patch.w.push(weights[v]); } patch.tri.push(own.get(v)!); } });
  // The neck leaves the shoulders along a ring that leans ahead.
  const collar = (p: V3) => { const ahead = p[2] - .026 - .33 * (p[1] - 1.5); return Math.min(.084 - Math.hypot(p[0], ahead), p[1] - neckline(Math.atan2(p[0], ahead))); };
  const wrist = (p: V3) => down(p) - CUT.wrist, ankle = (p: V3) => CUT.ankle - p[1], arms = (p: V3) => Math.abs(p[0]) > .2 && p[1] > .85 && p[1] < 1.5;
  patch = keep(patch, p => p[1] < 1.6 && !(arms(p) && down(p) > .6) && p[1] > .03);
  patch = cut(patch, collar, p => Math.abs(p[0]) < .2 && p[1] > 1.36); patch = cut(patch, wrist, arms); patch = cut(patch, ankle, p => p[1] < .2);
  patch = keep(patch, p => !(Math.abs(p[0]) < .2 && p[1] > 1.36 && collar(p) > 0) && !(arms(p) && wrist(p) > 0) && ankle(p) < 0);
  // Seams: the charts of the picture end there.
  patch = cut(patch, armholeOf, p => p[1] > 1.15); patch = cut(patch, waistline, p => p[1] < 1 && Math.abs(p[0]) < .25);
  patch = cut(patch, p => p[0], p => Math.abs(p[0]) < .05 && p[1] < .9 && waistline(p) <= 1e-4);
  patch = cut(patch, seamOf, p => chartOf(p) < 2); patch = cut(patch, p => p[2] - legAt(p[1])[2], p => chartOf(p) > 3 && Math.abs(p[0]) < Math.abs(legAt(p[1])[0])); patch = cut(patch, p => p[2] - armAt(p)[2], p => (chartOf(p) === 2 || chartOf(p) === 3) && underArm(p));
  patch = refine(patch, .026);
  return edges.map(edge => fabric(patch = refine(patch, edge)));
}
function fabric(patch: Patch) {

  const count = patch.p.length, tri = Uint32Array.from(patch.tri), flat = (list: V3[]) => Float64Array.from(list.flat()), skin = flat(patch.p), near: number[][] = Array.from({ length: count }, () => []);
  for (let i = 0; i < tri.length; i += 3) for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) { const x = tri[i + a], y = tri[i + b]; if (!near[x].includes(y)) near[x].push(y); if (!near[y].includes(x)) near[y].push(x); }
  const sides = new Map<number, number[]>();
  for (let i = 0; i < tri.length; i += 3) for (let k = 0; k < 3; k++) { const a = tri[i + k], b = tri[i + (k + 1) % 3], key = Math.min(a, b) * count + Math.max(a, b), list = sides.get(key), other = tri[i + (k + 2) % 3]; if (list) list.push(other); else sides.set(key, [other]); }
  const rim = new Uint8Array(count);
  for (const [key, list] of sides) if (list.length === 1) { rim[Math.floor(key / count)] = 1; rim[key % count] = 1; }

  // The body below, a little rounded, and the cloth over it: smoothed until the shape of muscles is gone, but never into the skin.
  const relaxed = (p: Float64Array, rounds: number, k: number, hold?: (i: number, q: Float64Array) => void) => {
    let now = p.slice();
    for (let r = 0; r < rounds; r++) {
      const next = now.slice();
      for (let i = 0; i < count; i++) {
        const list = rim[i] ? near[i].filter(j => rim[j]) : near[i];
        if (list.length < 2) continue;
        for (let c = 0; c < 3; c++) { let s = 0; for (const j of list) s += now[3 * j + c]; next[3 * i + c] += k * (s / list.length - next[3 * i + c]); }
      }
      now = next;
      if (hold) for (let i = 0; i < count; i++) hold(i, now);
    }
    return now;
  };
  // The cleft of the seat is spanned first: the mesh of the body is dense there, and the cloth would follow it in.
  // So is the hollow between belly and thighs.
  const seat = patch.p.map(([x, y, z]) => Math.max(smooth(.1, .05, Math.hypot(x, (y - .88) * .8, Math.max(0, z + .02))), smooth(.13, .08, Math.abs(y - .845)) * smooth(-.01, .03, z) * smooth(.2, .16, Math.abs(x)) * smooth(.8, .83, y + .5 * Math.max(0, Math.abs(x) - .01))));
  for (let r = 0; r < 240; r++) { const now = skin.slice(); for (let i = 0; i < count; i++) if (seat[i] > 0) for (let c = 0; c < 3; c++) { let s = 0; for (const j of near[i]) s += now[3 * j + c]; skin[3 * i + c] += .5 * seat[i] * (s / near[i].length - now[3 * i + c]); } }
  const flesh = relaxed(skin, 3, .5), out = normalsOf(flesh, tri), wanted = patch.p.map(ease);
  let smoothed = out; for (let r = 0; r < 6; r++) { const next = smoothed.slice(); for (let i = 0; i < count; i++) { for (const j of near[i]) for (let c = 0; c < 3; c++) next[3 * i + c] += smoothed[3 * j + c]; const l = Math.hypot(next[3 * i], next[3 * i + 1], next[3 * i + 2]) || 1; for (let c = 0; c < 3; c++) next[3 * i + c] /= l; } smoothed = next; }
  const start = flesh.map((x, i) => x + smoothed[i] * wanted[Math.floor(i / 3)]);
  const cloth = relaxed(start, 60, .5, (i, q) => { const o = 3 * i, over = (q[o] - flesh[o]) * smoothed[o] + (q[o + 1] - flesh[o + 1]) * smoothed[o + 1] + (q[o + 2] - flesh[o + 2]) * smoothed[o + 2], less = wanted[i] * .9 - over; if (less > 0) for (let c = 0; c < 3; c++) q[o + c] += smoothed[o + c] * less; });

  // What the cloth lies on spans the hollows of the body as the cloth does: nobody sees muscles through overalls.
  const outside = normalsOf(cloth, tri), under = cloth.map((x, i) => x - outside[i] * wanted[Math.floor(i / 3)] * .9);

  // Weights of the cloth: those of the skin below, spread under the arms and between the legs.
  const loose = (p: V3) => .9 * Math.max(1 - smooth(.09, .21, Math.hypot(Math.abs(p[0]) - .19, p[1] - 1.31, (p[2] + .02) * .6)), 1 - smooth(.07, .19, Math.hypot(p[0] * .8, p[1] - .82, (p[2] - .02) * .6)));
  let spread: Weights[] = patch.p.map((p, i) => new Map(settle(patch.w[i], p)));
  const some = patch.p.flatMap((p, i) => { const s = Math.max(.25, loose(p)); return [[i, s] as const]; });
  for (let r = 0; r < 26; r++) { const next = [...spread]; for (const [i, s] of some) { if (r > 5 && s <= .25) continue; const m: Weights = new Map(); for (const [b, x] of spread[i]) m.set(b, x * (1 - s)); for (const j of near[i]) for (const [b, x] of spread[j]) m.set(b, (m.get(b) ?? 0) + x * s / near[i].length); next[i] = m; } spread = next; }
  const bones = new Uint8Array(4 * count), shares = new Float32Array(4 * count), list = spread.map(w => { const four = [...w].filter(([, s]) => s > .01).sort((a, b) => b[1] - a[1]).slice(0, 4), sum = four.reduce((s, [, x]) => s + x, 0); return four.map(([b, s]) => [b, s / sum] as [number, number]); });
  list.forEach((w, i) => w.forEach(([b, s], k) => { bones[4 * i + k] = b; shares[4 * i + k] = s; }));
  const p = Array.from({ length: count }, (_, i): V3 => [cloth[3 * i], cloth[3 * i + 1], cloth[3 * i + 2]]);
  return { from: patch.from!, count, tri, p, cloth, normals: outside, flesh: under, heavy: patch.heavy, weights: list, bones, shares, near, sides, rim };
}

/** How high the collar is sewn on, around the neck (0 in front). */
export const neckline = (a: number) => 1.468 + .046 * smooth(0, .75, (1 - Math.cos(a)) / 2);
/** Poses the figure by turns of its joints from the rest pose, `k` 0..1 of the way. */
export function posed(layer: (typeof LAYERS)[number], k: number, side = 0) {
  const f = createFigure(), { elbow, raise, spread, knee, hip, apart, lean } = layer.pose, q = new Float64Array(JOINTS.length * 4);
  const turnBy = (name: Joint, turns: [V3, number][]) => {
    const j = JOINTS.indexOf(name), parent = PARENTS[j], times = (a: number[], b: number[]) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
    let own = parent < 0 ? [0, 0, 0, 1] : [...q.subarray(4 * parent, 4 * parent + 4)];
    for (const [axis, angle] of turns) { const u = unit(axis), s = Math.sin(angle * k / 2); own = times(own, [u[0] * s, u[1] * s, u[2] * s, Math.cos(angle * k / 2)]); }
    q.set(own, 4 * j);
    if (parent >= 0) {
      const d = sub([...REST[j]] as V3, [...REST[parent]] as V3), o = 4 * parent, r: V3 = [q[o], q[o + 1], q[o + 2]], u = add(cross(r, d), d, q[o + 3]), v = add(d, cross(r, u), 2);
      for (let c = 0; c < 3; c++) f[8 * j + c] = f[8 * parent + c] + v[c];
    }
    f.set(own, 8 * j + 4);
  };
  for (const name of JOINTS) {
    const s = name.endsWith('R') ? -1 : 1, part = name.replace(/[LR]$/, '');
    // Left and right do not do quite the same: the two sleeves crease differently.
    const more = 1 + .06 * s * side;
    turnBy(name, part === 'spine' ? [[[1, 0, 0], lean * .45]] : part === 'chest' ? [[[1, 0, 0], lean * .55]] : part === 'clavicle' ? [[[0, 0, 1], s * Math.max(0, raise - 1.6) * .3]]
      : part === 'upperArm' ? [[[1, 0, 0], -raise * more], [[0, 0, 1], s * (spread - Math.PI / 4)]] : part === 'foreArm' ? [[[-Math.SQRT1_2 * 1, -Math.SQRT1_2 * s, 0], elbow * more]]
      : part === 'thigh' ? [[[1, 0, 0], -hip * more], [[0, 0, 1], s * apart]] : part === 'shin' ? [[[1, 0, 0], knee * more]] : part === 'foot' ? [[[1, 0, 0], (hip - knee) * .85]] : []);
  }
  return f;
}
const PARENTS = JOINTS.map(name => { const s = name.slice(-1), stem = name.slice(0, -1); return JOINTS.indexOf(({ pelvis: '', spine: 'pelvis', chest: 'spine', neck: 'chest', head: 'neck' } as Record<string, string>)[name] ?? `${({ clavicle: '', upperArm: 'clavicle', foreArm: 'upperArm', hand: 'foreArm', thumb: 'hand', thumbTip: 'thumb', index: 'hand', indexTip: 'index', fingers: 'hand', fingersTip: 'fingers', thigh: '', shin: 'thigh', foot: 'shin', toe: 'foot' } as Record<string, string>)[stem] ?? ''}${s}` as Joint) })
  .map((parent, i) => parent >= 0 ? parent : JOINTS[i].startsWith('clavicle') ? JOINTS.indexOf('chest') : JOINTS[i].startsWith('thigh') ? 0 : -1);

/** Drapes the overalls in one pose: position based dynamics with small steps (Macklin 2016), the body moving from the rest pose into this one. */
export function drape(g: Garment, layer: (typeof LAYERS)[number], { steps = 500, seed = 1, log = false, start }: { steps?: number; seed?: number; log?: boolean; /** the shifts of the coarser cloth */ start?: Float64Array } = {}) {
  const fine = !!start, weight = 2.5, more = fine ? .028 : 0, FREE = .028, { count, tri, cloth, flesh, bones, shares, near, sides, rim, p: rest } = g, palette = new Float32Array(PALETTE_FLOATS);
  // How long each thread is cut: longer than the smooth shape along the limb, wider around it.
  const axisOf = (p: V3): [V3, number, number] => isSleeve(p) ? [[Math.sign(p[0]) * Math.SQRT1_2, -Math.SQRT1_2, 0], LONGER.sleeve * smooth(.02, .12, down(p)), WIDER.sleeve * smooth(.04, .15, down(p)) * smooth(.55, .5, down(p))]
    // Little to spare at the hips, or it hangs over the legs like the hem of a jacket.
    : p[1] < .84 ? [[0, 1, 0], LONGER.trunk * .3 + (LONGER.leg - LONGER.trunk * .3) * smooth(.84, .66, p[1]), (WIDER.trunk * .4 + (WIDER.leg - WIDER.trunk * .4) * smooth(.84, .7, p[1])) * smooth(.11, .2, p[1])] : [[0, 1, 0], (p[1] < 1 ? .3 : 1) * LONGER.trunk * smooth(1.32, 1.15, p[1]), (p[1] < 1 ? .4 : 1) * WIDER.trunk * smooth(1.36, 1.2, p[1])];
  const pairs: number[] = [], lengths: number[] = [], soft: number[] = [], long = (a: number, b: number) => {
    const middle = mul(add(rest[a], rest[b]), .5), [axis, longer, wider] = axisOf(middle), d = sub(rest[b], rest[a]), l = dot(d, axis), small = more * (1 - .75 * smooth(.72, .8, middle[1]) * smooth(1.02, .98, middle[1]) * +!isSleeve(middle));
    return len(add(mul(axis, l * (1 + longer + small)), add(d, axis, -l), 1 + wider + small));
  };
  for (const [key, list] of sides) {
    const a = Math.floor(key / count), b = key % count;
    pairs.push(a, b); lengths.push(long(a, b)); soft.push(0);
    if (list.length === 2) { pairs.push(list[0], list[1]); lengths.push(long(list[0], list[1])); soft.push(1); }
  }
  // Two rings further: what makes the folds of thick cloth wide and round.
  for (let i = 0; i < count; i++) for (const j of near[i]) { const d = sub(rest[j], rest[i]); let best = -1, far = .9; for (const k of near[j]) { const e = sub(rest[k], rest[j]), c = dot(d, e) / (len(d) * len(e) || 1); if (k !== i && c > far) { far = c; best = k; } } if (best > i) { pairs.push(i, best); lengths.push(long(i, best)); soft.push(2); } }
  const order = Uint32Array.from({ length: soft.length }, (_, i) => i); { let s = 7 + seed; for (let i = order.length - 1; i > 0; i--) { s = Math.imul(s, 1664525) + 1013904223 | 0; const j = (s >>> 0) % (i + 1); [order[i], order[j]] = [order[j], order[i]]; } }
  const P = Uint32Array.from(order, i => 0).fill(0), E = new Uint32Array(2 * soft.length), L = new Float64Array(soft.length), S = new Uint8Array(soft.length); void P;
  order.forEach((from, i) => { E[2 * i] = pairs[2 * from]; E[2 * i + 1] = pairs[2 * from + 1]; L[i] = lengths[from]; S[i] = soft[from]; });

  // Held: at the wrists, the ankles and the collar for good, by the belt around the waist.
  const held = Float64Array.from({ length: count }, (_, i) => rim[i] ? 1 : 0), belt = rest.map(p => isSleeve(p) ? down(p) > .515 ? 1 : 0 : Math.abs(p[1] - 1.0) < .022 || p[1] < .128 ? 1 : 0);
  const body = flesh.slice(), before = flesh.slice(), next = flesh.slice(), laid = cloth.slice(), normals = normalsOf(flesh, tri);
  const x = cloth.slice(), v = new Float64Array(3 * count), old = x.slice(), closest = Uint32Array.from({ length: count }, (_, i) => i);
  let r = seed * 7919; const random = () => { r = Math.imul(r ^ r >>> 15, 1 | r) + 0x6d2b79f5 | 0; return ((r ^ r >>> 14) >>> 0) / 4294967296 - .5; };
  for (let i = 0; i < x.length; i++) x[i] += .002 * random();
  const h = 1 / 420, moving = fine ? 1 : Math.round(steps * .55), chart = rest.map(chartOf), inner = rest.map(p => isSleeve(p) ? p[2] > armAt(p)[2] - .012 : p[1] < .84 && p[2] < legAt(p[1])[2] + .012), KEYS = 12, thick = .0035;
  let bounds = planes(palette);
  // Which hinge each vertex belongs to on the side where its limb folds, and which half it is.
  const hinge = Int8Array.from(rest, (q, i) => inner[i] ? HINGES.findIndex(({ arm }, k) => (q[0] > 0) === (k < 2) && arm === isSleeve(q)) : -1), half = Int8Array.from(rest, (q, i) => hinge[i] < 0 ? 0 : dot(sub(q, [...at(HINGES[hinge[i]].lower)] as V3), HINGES[hinge[i]].along) > 0 ? 1 : -1);
  const start0 = new Uint32Array(count + 1), list = Uint32Array.from(near.flat()); near.forEach((n, i) => { start0[i + 1] = start0[i] + n.length; });
  for (let step = 0; step < steps; step++) {
    const phase = step % KEYS;
    if (!phase) {
      before.set(next);
      const k = Math.min(1, (step + KEYS) / moving);
      writePalette(posed(layer, k * k * (3 - 2 * k), 1), palette);
      bend(flesh, bones, shares, palette, next); bend(cloth, bones, shares, palette, laid);
      bounds = planes(palette); normalsOf(next, tri, normals);
      if (start && !step) {
        // Carry on where the coarse cloth lies.
        before.set(next);
        const turns = new Float64Array(4 * count), carried = bend(cloth, bones, shares, palette, undefined, turns);
        for (let i = 0; i < count; i++) {
          const [a, b] = g.from[i], d: V3 = [0, 1, 2].map(c => (start[3 * a + c] + start[3 * b + c]) / 2) as V3, q: V3 = [turns[4 * i], turns[4 * i + 1], turns[4 * i + 2]], u = add(cross(q, d), d, turns[4 * i + 3]), s = add(d, cross(q, u), 2);
          for (let c = 0; c < 3; c++) x[3 * i + c] = carried[3 * i + c] + s[c] + .0012 * random();
        }
      }
    }
    const share = (phase + 1) / KEYS, late = step > steps - 120 ? .9 : .985;
    for (let i = 0; i < body.length; i++) body[i] = before[i] + (next[i] - before[i]) * share;
    for (let i = 0; i < count; i++) {
      const o = 3 * i;
      v[o + 1] -= weight * h;
      for (let c = 0; c < 3; c++) { v[o + c] *= late; old[o + c] = x[o + c]; x[o + c] += v[o + c] * h; }
    }
    for (let round = 0; round < 2; round++) for (let e = 0; e < L.length; e++) {
      const a = 3 * E[2 * e], b = 3 * E[2 * e + 1], dx = x[b] - x[a], dy = x[b + 1] - x[a + 1], dz = x[b + 2] - x[a + 2], l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-9, off = l - L[e], kind = S[e];
      const stiff = kind === 0 ? off > 0 ? .5 : .42 : kind === 1 ? (off > 0 ? .06 : .075) : (off > 0 ? 0 : fine ? .06 : .1), wa = held[E[2 * e]] ? 0 : 1, wb = held[E[2 * e + 1]] ? 0 : 1, sum = wa + wb;
      if (!sum) continue;
      const k = 2 * stiff * off / l / sum;
      x[a] += dx * k * wa; x[a + 1] += dy * k * wa; x[a + 2] += dz * k * wa; x[b] -= dx * k * wb; x[b + 1] -= dy * k * wb; x[b + 2] -= dz * k * wb;
    }
    for (let i = 0; i < count; i++) {
      const o = 3 * i;
      // Seams and friction keep the whole of it in its place: it may fold, not hang down.
      const lx = laid[o] - x[o], ly = laid[o + 1] - x[o + 1], lz = laid[o + 2] - x[o + 2], away = Math.sqrt(lx * lx + ly * ly + lz * lz), pull = held[i] ? .3 : away > FREE ? .3 * (1 - FREE / away) : 0;
      if (pull) { x[o] += lx * pull; x[o + 1] += ly * pull; x[o + 2] += lz * pull; }
      // The nearest point of the body, walked to from the last one.
      const px = x[o], py = x[o + 1], pz = x[o + 2];
      let n = closest[i], far = (px - body[3 * n]) ** 2 + (py - body[3 * n + 1]) ** 2 + (pz - body[3 * n + 2]) ** 2;
      for (let moved = true, tries = 0; moved && tries < 3; tries++) { moved = false; for (let e = start0[n], to = start0[n + 1]; e < to; e++) { const j = list[e], dx = px - body[3 * j], dy = py - body[3 * j + 1], dz = pz - body[3 * j + 2], d = dx * dx + dy * dy + dz * dz; if (d < far) { far = d; n = j; moved = true; } } }
      closest[i] = n;
      const m = 3 * n, nx = normals[m], ny = normals[m + 1], nz = normals[m + 2], over = (px - body[m]) * nx + (py - body[m + 1]) * ny + (pz - body[m + 2]) * nz;
      if (over < thick) {
        const push = thick - over;
        // Friction: it goes along with the skin.
        x[o] += nx * push; x[o + 1] += ny * push; x[o + 2] += nz * push;
        for (let c = 0; c < 3; c++) x[o + c] -= .35 * (x[o + c] - old[o + c] - (next[m + c] - before[m + c]) / KEYS);
      } else if (belt[i] && over > .006) { const back = (over - .006) * .5; x[o] -= nx * back; x[o + 1] -= ny * back; x[o + 2] -= nz * back; }
      // The halves of a bent limb lie against each other.
      if (hinge[i] >= 0 && bounds[hinge[i]].on) {
        const { at, n } = bounds[hinge[i]], gap = ((x[o] - at[0]) * n[0] + (x[o + 1] - at[1]) * n[1] + (x[o + 2] - at[2]) * n[2]) * half[i] - .001;
        if (gap < 0) for (let c = 0; c < 3; c++) x[o + c] -= n[c] * gap * half[i];
      }
      // So do the legs.
      if (chart[i] > 3) { const s = chart[i] === 4 ? 1 : -1; if (x[o] * s < .0015) x[o] = .0015 * s; }
      for (let c = 0; c < 3; c++) v[o + c] = Math.max(-4, Math.min(4, (x[o + c] - old[o + c]) / h));
    }
  }
  // The body as a reference, and how far the cloth has moved from where its bones alone would carry it, turned back into the rest pose.
  const turns = new Float64Array(4 * count), carried = bend(cloth, bones, shares, palette, undefined, turns), shift = new Float64Array(3 * count);
  let most = 0;
  for (let i = 0; i < count; i++) {
    const q: V3 = [-turns[4 * i], -turns[4 * i + 1], -turns[4 * i + 2]], w = turns[4 * i + 3], d: V3 = [x[3 * i] - carried[3 * i], x[3 * i + 1] - carried[3 * i + 1], x[3 * i + 2] - carried[3 * i + 2]], u = add(cross(q, d), d, w), back = add(d, cross(q, u), 2);
    shift.set(back, 3 * i); most = Math.max(most, len(back));
  }
  if (log) console.log(layer.name, 'constraints', L.length, 'furthest shift', most.toFixed(3));
  return { x, carried, shift, palette };
}

/** Rays from every vertex against the cloth itself: how open it is to the light within a hand's breadth. */
export function openness(x: ArrayLike<number>, n: ArrayLike<number>, tri: Uint32Array) {
  const piece = { ...empty(), p: Array.from(x), n: Array.from(n), idx: Array.from(tri) };
  return shade(piece, x.length / 3, { near: .0025, reach: .07, rays: 48 });
}

/** The pieces of the suit laid flat side by side: a place in the picture for every corner of a triangle. */
export function flatten(g: Garment) {
  const { tri, p, cloth } = g, ids = new Map<string, number>(), corner = new Uint32Array(tri.length), vertex: number[] = [], uv: number[] = [], charts: number[] = [];
  const spin = (q: V3, chart: number): [number, number] => {
    // u runs along cross(n, down), v down the limb
    const s = chart % 2 ? -1 : 1, arm = chart < 4, m = arm ? armAt(q) : legAt(q[1]), axis: V3 = arm ? [Math.SQRT1_2, -Math.SQRT1_2, 0] : [0, -1, 0], out: V3 = arm ? [Math.SQRT1_2, Math.SQRT1_2, 0] : [1, 0, 0];
    const d = sub([Math.abs(q[0]), q[1], q[2]], m), a = Math.atan2(-d[2], dot(d, out));
    return [a * s, arm ? down(q) : -q[1] + 0 * axis[1]];
  };
  for (let i = 0; i < tri.length; i += 3) {
    const t = [tri[i], tri[i + 1], tri[i + 2]], middle = mul(t.reduce((s, v) => add(s, p[v]), [0, 0, 0] as V3), 1 / 3), chart = chartOf(middle), turn = chart > 1 ? spin(middle, chart)[0] : 0;
    t.forEach((v, k) => {
      let u = 0, w = 0, side = 0;
      if (chart < 2) { u = chart ? -p[v][0] : p[v][0]; w = -p[v][1]; }
      else { let [a, y] = spin(p[v], chart); if (a - turn > Math.PI) a -= 2 * Math.PI; else if (turn - a > Math.PI) a += 2 * Math.PI; side = Math.sign(a) * +(Math.abs(a) > 2.4); u = a * (chart < 4 ? .055 : .085); w = y; }
      const key = `${v}/${chart}/${side}`;
      let own = ids.get(key);
      if (own === undefined) { ids.set(key, own = vertex.length); vertex.push(v); uv.push(u, w); charts.push(chart); }
      corner[i + k] = own;
    });
  }
  // Springs as long as the edges on the body lay it flat.
  const edges = new Map<string, [number, number, number]>(), far = (a: number, b: number) => Math.hypot(cloth[3 * a] - cloth[3 * b], cloth[3 * a + 1] - cloth[3 * b + 1], cloth[3 * a + 2] - cloth[3 * b + 2]);
  for (let i = 0; i < tri.length; i += 3) for (let k = 0; k < 3; k++) { const a = corner[i + k], b = corner[i + (k + 1) % 3], key = a < b ? `${a}/${b}` : `${b}/${a}`; if (!edges.has(key)) edges.set(key, [a, b, far(vertex[a], vertex[b])]); }
  const list = [...edges.values()];
  for (let r = 0; r < 500; r++) for (let e = 0; e < list.length; e++) {
    const [a, b, l] = list[r % 2 ? e : list.length - 1 - e], dx = uv[2 * b] - uv[2 * a], dy = uv[2 * b + 1] - uv[2 * a + 1], now = Math.hypot(dx, dy) || 1e-9, k = .4 * (now - l) / now;
    uv[2 * a] += dx * k; uv[2 * a + 1] += dy * k; uv[2 * b] -= dx * k; uv[2 * b + 1] -= dy * k;
  }
  // Two rows: the legs and a sleeve, front and back and the other sleeve. The sleeves stand on the right, so that the shader knows them by their place.
  const box = Array.from({ length: 6 }, () => [Infinity, Infinity, -Infinity, -Infinity]), gap = .016;
  for (let i = 0; i < charts.length; i++) { const b = box[charts[i]]; b[0] = Math.min(b[0], uv[2 * i]); b[1] = Math.min(b[1], uv[2 * i + 1]); b[2] = Math.max(b[2], uv[2 * i]); b[3] = Math.max(b[3], uv[2 * i + 1]); }
  const wide = (c: number) => box[c][2] - box[c][0] + 2 * gap, high = (c: number) => box[c][3] - box[c][1] + 2 * gap;
  const left = Math.max(wide(4) + wide(5), wide(0) + wide(1)), W = left + Math.max(wide(2), wide(3)), first = Math.max(high(4), high(5), high(2)), H = first + Math.max(high(0), high(1), high(3));
  const from: [number, number][] = [[0, first], [wide(0), first], [left, 0], [left, first], [0, 0], [wide(4), 0]];
  for (let i = 0; i < charts.length; i++) { const c = charts[i]; uv[2 * i] = (uv[2 * i] - box[c][0] + gap + from[c][0]) / W; uv[2 * i + 1] = (uv[2 * i + 1] - box[c][1] + gap + from[c][1]) / H; }
  let worst = 0; for (const [a, b, l] of list) if (l > .003) worst = Math.max(worst, Math.abs(Math.hypot((uv[2 * a] - uv[2 * b]) * W, (uv[2 * a + 1] - uv[2 * b + 1]) * H) - l) / l);
  return { corner, vertex, uv, charts, size: [W, H], sleeves: left / W, worst };
}
/** Down the limb in the rest pose: what the pictures of the folds call down. */
export const downwards = (chart: number): V3 => chart === 2 ? [Math.SQRT1_2, -Math.SQRT1_2, 0] : chart === 3 ? [-Math.SQRT1_2, -Math.SQRT1_2, 0] : [0, -1, 0];
