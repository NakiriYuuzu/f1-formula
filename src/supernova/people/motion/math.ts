/** Movement in plain numbers: no three.js, and nothing is allocated while a frame is made. */

/** Math.hypot takes many times as long. */
export const norm = (x: number, y: number, z: number) => Math.sqrt(x * x + y * y + z * z);
/** From rest to rest with the least jerk (Flash and Hogan 1985): how a hand reaches. */
export const ease = (s: number) => s <= 0 ? 0 : s >= 1 ? 1 : s * s * s * (10 + s * (6 * s - 15));
export const span = (t: number, from: number, to: number) => ease((t - from) / (to - from));
/** From rest to rest at a steady speed in between: how a foot swings. */
export const glide = (s: number) => {
  const near = Math.max(0, Math.min(s, 1 - s)), x = near / .3, way = x >= 1 ? (near - .15) / .7 : .3 / .7 * x * x * x * (1 - x / 2);
  return s > .5 ? 1 - way : way;
};
/** 0, up to 1 in the middle, 0: with speed and acceleration 0 at both ends. */
export const hump = (s: number) => s <= 0 || s >= 1 ? 0 : 64 * (s * (1 - s)) ** 3;
/** What x has above 0, without a kink at 0. */
export const excess = (x: number, soft: number) => x <= -soft ? 0 : x >= soft ? x : (x + soft) ** 2 / (4 * soft);
/** x kept within +-limit, straight in the middle and without a kink. */
export const within = (x: number, limit: number) => limit * Math.tanh(x / limit);
/** A number of 0..1 that belongs to a seed and a place. */
export const chance = (seed: number, place: number) => { const v = Math.sin(seed * 127.1 + place * 311.7 + 1.3) * 43758.5453; return v - Math.floor(v); };
/** Slow wandering within +-1 that never repeats soon: how somebody stands who waits. */
export const wander = (t: number, seed: number, place: number) => {
  const a = chance(seed, place) * 6.283, b = .8 + .4 * chance(seed, place + 7);
  return .5 * Math.sin(b * .9 * t + a) + .3 * Math.sin(b * 1.63 * t + 2.1 * a) + .2 * Math.sin(b * 2.71 * t + 4.7 * a);
};

/** Values that pass through keys [time, ...values] with a steady speed and no jump in acceleration; still before the first and after the last. */
export class Curve {
  private readonly t: Float64Array;
  private readonly v: Float64Array;
  private readonly m: Float64Array;
  private readonly n: number;
  private i = 0;
  constructor(keys: readonly (readonly number[])[]) {
    const n = this.n = keys[0].length - 1, k = keys.length;
    this.t = Float64Array.from(keys, key => key[0]);
    this.v = Float64Array.from(keys.flatMap(key => key.slice(1)));
    this.m = new Float64Array(n * k);
    for (let i = 1; i < k; i++) if (!(this.t[i] > this.t[i - 1])) throw new Error(`keys out of order at ${this.t[i]}`);
    // The slope at a key is the harmonic mean of its two sides, 0 at a turning point: no value beyond those of the keys.
    for (let i = 1; i < k - 1; i++) for (let c = 0; c < n; c++) {
      const h0 = this.t[i] - this.t[i - 1], h1 = this.t[i + 1] - this.t[i], at = i * n + c;
      const d0 = (this.v[at] - this.v[at - n]) / h0, d1 = (this.v[at + n] - this.v[at]) / h1;
      if (d0 * d1 > 0) this.m[at] = 3 * (h0 + h1) / ((2 * h1 + h0) / d0 + (h1 + 2 * h0) / d1);
    }
  }
  get start() { return this.t[0]; }
  get end() { return this.t[this.t.length - 1]; }
  read(time: number, out: Float64Array, o = 0): void {
    const { t, v, m, n } = this, last = t.length - 1;
    if (time <= t[0] || time >= t[last]) { const from = time <= t[0] ? 0 : last * n; for (let c = 0; c < n; c++) out[o + c] = v[from + c]; return; }
    let i = this.i;
    while (time < t[i]) i--;
    while (time >= t[i + 1]) i++;
    this.i = i;
    const h = t[i + 1] - t[i], s = (time - t[i]) / h, s3 = s * s * s;
    const e = s3 * (10 + s * (6 * s - 15)), m0 = h * (s + s3 * (-6 + s * (8 - 3 * s))), m1 = h * s3 * (-4 + s * (7 - 3 * s));
    for (let c = 0, a = i * n; c < n; c++, a++) out[o + c] = v[a] + (v[a + n] - v[a]) * e + m[a] * m0 + m[a + n] * m1;
  }
}

/** Arrays of x, y, z, w: out = a b, the turn b first. */
export function qMul(out: Float64Array, o: number, a: Float64Array, i: number, b: Float64Array, j: number): void {
  const ax = a[i], ay = a[i + 1], az = a[i + 2], aw = a[i + 3], bx = b[j], by = b[j + 1], bz = b[j + 2], bw = b[j + 3];
  out[o] = aw * bx + ax * bw + ay * bz - az * by;
  out[o + 1] = aw * by - ax * bz + ay * bw + az * bx;
  out[o + 2] = aw * bz + ax * by - ay * bx + az * bw;
  out[o + 3] = aw * bw - ax * bx - ay * by - az * bz;
}
/** The turn by the length of a vector about its direction. */
export function qVector(out: Float64Array, o: number, x: number, y: number, z: number): void {
  const a = norm(x, y, z), k = a < 1e-9 ? .5 : Math.sin(a / 2) / a;
  out[o] = x * k; out[o + 1] = y * k; out[o + 2] = z * k; out[o + 3] = Math.cos(a / 2);
}
/** Turned about the vertical, then tipped forward (+Y towards +Z), then to the side: Ry Rx Rz. */
export function qBody(out: Float64Array, o: number, yaw: number, lean: number, roll: number): void {
  const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2), cx = Math.cos(lean / 2), sx = Math.sin(lean / 2), cz = Math.cos(roll / 2), sz = Math.sin(roll / 2);
  out[o] = cy * sx * cz + sy * cx * sz;
  out[o + 1] = sy * cx * cz - cy * sx * sz;
  out[o + 2] = cy * cx * sz - sy * sx * cz;
  out[o + 3] = cy * cx * cz + sy * sx * sz;
}
/** out = q v */
export function turn(out: Float64Array, o: number, q: Float64Array, i: number, x: number, y: number, z: number): void {
  const a = q[i], b = q[i + 1], c = q[i + 2], w = q[i + 3];
  const tx = 2 * (b * z - c * y), ty = 2 * (c * x - a * z), tz = 2 * (a * y - b * x);
  out[o] = x + w * tx + b * tz - c * ty;
  out[o + 1] = y + w * ty + c * tx - a * tz;
  out[o + 2] = z + w * tz + a * ty - b * tx;
}
/** out = the inverse of q, times v */
export function unturn(out: Float64Array, o: number, q: Float64Array, i: number, x: number, y: number, z: number): void {
  const a = -q[i], b = -q[i + 1], c = -q[i + 2], w = q[i + 3];
  const tx = 2 * (b * z - c * y), ty = 2 * (c * x - a * z), tz = 2 * (a * y - b * x);
  out[o] = x + w * tx + b * tz - c * ty;
  out[o + 1] = y + w * ty + c * tx - a * tz;
  out[o + 2] = z + w * tz + a * ty - b * tx;
}
/** Three unit vectors square to each other from two: rows d, h and d x h. */
export const pair = (dx: number, dy: number, dz: number, hx: number, hy: number, hz: number) =>
  Float64Array.of(dx, dy, dz, hx, hy, hz, dy * hz - dz * hy, dz * hx - dx * hz, dx * hy - dy * hx);
/** The turn that carries the pair `rest` to the unit vectors d and h (square to each other). */
export function qPair(out: Float64Array, o: number, rest: Float64Array, dx: number, dy: number, dz: number, hx: number, hy: number, hz: number): void {
  const cx = dy * hz - dz * hy, cy = dz * hx - dx * hz, cz = dx * hy - dy * hx;
  const m00 = dx * rest[0] + hx * rest[3] + cx * rest[6], m01 = dx * rest[1] + hx * rest[4] + cx * rest[7], m02 = dx * rest[2] + hx * rest[5] + cx * rest[8];
  const m10 = dy * rest[0] + hy * rest[3] + cy * rest[6], m11 = dy * rest[1] + hy * rest[4] + cy * rest[7], m12 = dy * rest[2] + hy * rest[5] + cy * rest[8];
  const m20 = dz * rest[0] + hz * rest[3] + cz * rest[6], m21 = dz * rest[1] + hz * rest[4] + cz * rest[7], m22 = dz * rest[2] + hz * rest[5] + cz * rest[8];
  const trace = m00 + m11 + m22;
  let x: number, y: number, z: number, w: number;
  if (trace > 0) { w = 1 + trace; x = m21 - m12; y = m02 - m20; z = m10 - m01; }
  else if (m00 > m11 && m00 > m22) { w = m21 - m12; x = 1 + m00 - m11 - m22; y = m01 + m10; z = m02 + m20; }
  else if (m11 > m22) { w = m02 - m20; x = m01 + m10; y = 1 + m11 - m00 - m22; z = m12 + m21; }
  else { w = m10 - m01; x = m02 + m20; y = m12 + m21; z = 1 + m22 - m00 - m11; }
  const k = 1 / Math.sqrt(x * x + y * y + z * z + w * w);
  out[o] = x * k; out[o + 1] = y * k; out[o + 2] = z * k; out[o + 3] = w * k;
}
/** Part of the way from a to b, the short way round. */
export function qMix(out: Float64Array, o: number, a: Float64Array, i: number, b: Float64Array, j: number, s: number): void {
  const side = a[i] * b[j] + a[i + 1] * b[j + 1] + a[i + 2] * b[j + 2] + a[i + 3] * b[j + 3] < 0 ? -s : s, r = 1 - s;
  const x = a[i] * r + b[j] * side, y = a[i + 1] * r + b[j + 1] * side, z = a[i + 2] * r + b[j + 2] * side, w = a[i + 3] * r + b[j + 3] * side;
  const k = 1 / Math.sqrt(x * x + y * y + z * z + w * w);
  out[o] = x * k; out[o + 1] = y * k; out[o + 2] = z * k; out[o + 3] = w * k;
}
