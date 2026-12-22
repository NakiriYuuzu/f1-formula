/**
 * The way of something thrown: a rigid box or wheel that flies, strikes the ground and the barriers, slides and comes to rest.
 * It is worked out once, when it is thrown, and then read at any time: a pause, slow motion and a replay all show the same.
 */
export type Vec3 = [x: number, y: number, z: number];
export type Quat = [x: number, y: number, z: number, w: number];

export interface Thrown {
  at: Vec3;
  turn: Quat;
  /** m/s, rad/s, in the world */
  velocity: Vec3;
  spin: Vec3;
}
export interface Shape {
  /** half the size of the box: left, up, ahead (m) */
  half: Vec3;
  /** a wheel of this radius that turns about its x axis */
  round?: number;
  /** kg per square metre of its largest side: how little the air slows it */
  heavy: number;
  /** 0..1 */
  bounce: number;
  grip: number;
}
/** What lies under a place: its height, the way up from it, and how far it is to the barrier (m) with the direction away from that. */
export interface Ground { height: number; normal: Vec3; room: number; away: [x: number, z: number] }
export type GroundAt = (x: number, y: number, z: number) => Ground;

/** Samples per second of a way, and floats in each: place and turn. */
const RATE = 60, FLOATS = 7;
const SUB = 4, H = 1 / (RATE * SUB), G = 9.81, LONGEST = 14;
/** What is lower than this stops at the barrier (m). */
const WALL = 1.15;

export interface Way {
  readonly samples: Float32Array;
  /** seconds until it lies still */
  readonly rest: number;
}

function corners({ half: [a, b, c], round }: Shape): Vec3[] {
  if (!round) return [-1, 1].flatMap(i => [-1, 1].flatMap(j => [-1, 1].map((k): Vec3 => [i * a, j * b, k * c])));
  return [-1, 1].flatMap(i => Array.from({ length: 14 }, (_, k): Vec3 => [i * a * .82, round * Math.cos(k * Math.PI / 7), round * Math.sin(k * Math.PI / 7)]));
}
export function rotate([x, y, z, w]: ArrayLike<number> & Iterable<number>, [a, b, c]: Vec3): Vec3 {
  const u = 2 * (y * c - z * b), v = 2 * (z * a - x * c), t = 2 * (x * b - y * a);
  return [a + w * u + y * t - z * v, b + w * v + z * u - x * t, c + w * t + x * v - y * u];
}
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export function tumble(start: Thrown, shape: Shape, groundAt: GroundAt): Way {
  const { half: [a, b, c], round } = shape, points = corners(shape);
  const at = [...start.at] as Vec3, v = [...start.velocity] as Vec3, w = [...start.spin] as Vec3, q = [...start.turn] as Quat;
  // Inertia of a box over its mass. That of a wheel is close to a box as wide as it.
  const r = round ?? 0, inertia: Vec3 = round ? [r * r * .7, r * r * .42, r * r * .42] : [(b * b + c * c) / 3, (a * a + c * c) / 3, (a * a + b * b) / 3].map(i => Math.max(i, .004)) as Vec3;
  /** Turns an angular impulse over the mass into a change of spin. */
  function yields(torque: Vec3): Vec3 {
    const own = rotate([-q[0], -q[1], -q[2], q[3]], torque);
    return rotate(q, [own[0] / inertia[0], own[1] / inertia[1], own[2] / inertia[2]]);
  }
  function strike(arm: Vec3, n: Vec3) {
    const spin = cross(w, arm), u: Vec3 = [v[0] + spin[0], v[1] + spin[1], v[2] + spin[2]];
    const into = dot(u, n);
    if (into >= 0) return;
    const give = 1 + dot(n, cross(yields(cross(arm, n)), arm));
    // What only rests on the ground does not bounce.
    const push = -(1 + (into < -.6 ? shape.bounce : 0)) * into / give;
    const slide: Vec3 = [u[0] - into * n[0], u[1] - into * n[1], u[2] - into * n[2]], fast = Math.hypot(...slide);
    let impulse: Vec3 = [n[0] * push, n[1] * push, n[2] * push];
    if (fast > 1e-4) {
      const t: Vec3 = [slide[0] / fast, slide[1] / fast, slide[2] / fast];
      const rub = Math.min(shape.grip * push, fast / (1 + dot(t, cross(yields(cross(arm, t)), arm))));
      impulse = [impulse[0] - t[0] * rub, impulse[1] - t[1] * rub, impulse[2] - t[2] * rub];
    }
    const turned = yields(cross(arm, impulse));
    for (let i = 0; i < 3; i++) { v[i] += impulse[i]; w[i] += turned[i]; }
  }
  const samples: number[] = [...at, ...q];
  let still = 0, rest = LONGEST;
  // Flat things meet more air: the largest side counts, a share of it on average.
  const air = .35 / shape.heavy;
  let ground = groundAt(...at), old = 0;
  for (let step = 1; step <= LONGEST * RATE * SUB; step++) {
    if (++old >= 10) { ground = groundAt(...at); old = 0; }
    const speed = Math.hypot(...v), slow = Math.exp(-air * speed * H), damp = Math.exp(-(.25 + (round ? 0 : .02 * speed)) * H);
    for (let i = 0; i < 3; i++) { v[i] *= slow; w[i] *= damp; }
    v[1] -= G * H;
    for (let i = 0; i < 3; i++) at[i] += v[i] * H;
    const [x, y, z, s] = q, k = H / 2;
    q[0] += k * (w[0] * s + w[1] * z - w[2] * y);
    q[1] += k * (w[1] * s + w[2] * x - w[0] * z);
    q[2] += k * (w[2] * s + w[0] * y - w[1] * x);
    q[3] -= k * (w[0] * x + w[1] * y + w[2] * z);
    const length = Math.hypot(...q);
    for (let i = 0; i < 4; i++) q[i] /= length;

    const { normal: n, height, room, away } = ground;
    let sunk = 0, through = 0, touching = 0;
    for (const point of points) {
      const arm = rotate(q, point);
      const deep = height - (at[1] + arm[1]);
      if (deep > 0) { strike(arm, n); sunk = Math.max(sunk, deep); touching++; }
      const beyond = arm[0] * -away[0] + arm[2] * -away[1] - room;
      if (beyond > 0 && at[1] + arm[1] < height + WALL) { strike(arm, [away[0], 0, away[1]]); through = Math.max(through, beyond); }
    }
    at[1] += sunk * .4;
    if (through) {
      const out = Math.min(through, .05);
      at[0] += away[0] * out;
      at[2] += away[1] * out;
      ground = { ...ground, room: room + out };
    } else if (room < 6) ground = { ...ground, room: room + (v[0] * away[0] + v[2] * away[1]) * H };
    // A wheel that rolls on and on is brought to a stop before the end.
    if (step * H > LONGEST - 5) for (let i = 0; i < 3; i++) { v[i] *= 1 - 1.5 * H; w[i] *= 1 - 1.5 * H; }
    // Rolling and rubbing take the last of it.
    if (touching) for (let i = 0; i < 3; i++) w[i] *= 1 - (round ? .4 : 2.2) * H;
    still = touching && Math.hypot(...v) < .12 && Math.hypot(...w) < .5 ? still + H : 0;
    if (step % SUB === 0) samples.push(...at, ...q);
    if (still > .25) { rest = step * H; break; }
  }
  return { samples: new Float32Array(samples), rest };
}

/** Place and turn `age` seconds after the throw. */
export function along({ samples }: Way, age: number): { at: Vec3; turn: Quat } {
  const last = samples.length / FLOATS - 1, u = Math.min(last, Math.max(0, age * RATE)), i = Math.min(last - 1, Math.floor(u)), t = u - i;
  if (last < 1) return { at: [samples[0], samples[1], samples[2]], turn: [samples[3], samples[4], samples[5], samples[6]] };
  const a = i * FLOATS, b = a + FLOATS;
  const at = [0, 1, 2].map(k => samples[a + k] + (samples[b + k] - samples[a + k]) * t) as Vec3;
  // Neighbours are close together: the straight way between two turns is good enough.
  const same = samples[a + 3] * samples[b + 3] + samples[a + 4] * samples[b + 4] + samples[a + 5] * samples[b + 5] + samples[a + 6] * samples[b + 6] < 0 ? -1 : 1;
  const turn = [3, 4, 5, 6].map(k => samples[a + k] * (1 - t) + samples[b + k] * t * same) as Quat, length = Math.hypot(...turn);
  return { at, turn: turn.map(k => k / length) as Quat };
}
