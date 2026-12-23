/**
 * The way of something thrown: a rigid box or wheel that flies, strikes the ground and the barriers, slides and comes to rest.
 * It follows from the throw alone and can be read at any time: a pause, slow motion and a replay all show the same.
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
/** A barrier along the road: how far across it stands (m), and how much farther with every metre ahead. */
export interface Barrier { across: number; slope: number }
/** What lies under a place: its height and the way up from it; how far across the road it is (m), and which way that counts; and the barriers there, in that order, and how high they are. */
export interface Ground { height: number; normal: Vec3; across: number; right: [x: number, z: number]; walls: readonly Barrier[]; high: number }
export type GroundAt = (x: number, y: number, z: number) => Ground;

/** Samples per second of a way, and floats in each: place and turn. */
const RATE = 60, FLOATS = 7;
const SUB = 4, H = 1 / (RATE * SUB), G = 9.81, LONGEST = 14;
/** Barriers give way and are smooth: a wheel that spins does not climb them like a road. */
const GIVE = .6, SLICK = .2;
/** What is this close to a barrier stays on its side of it, however that bends (m), and nothing is ever stopped by one this far behind it. */
const NEAR = .6, PAST = 1;

/** It is worked out only as far as somebody has looked: the frame in which a car breaks has no time for the ways of all its pieces. */
export class Way {
  readonly samples: number[] = [];
  private still?: number;

  /** `steps`: sample after sample, and at last `rest`. */
  constructor(private readonly steps: Generator<readonly number[], number>) {}
  /** Goes on with it until both samples around `age` are there, or it lies still. */
  reach(age: number): this {
    const last = (Math.floor(Math.max(0, age) * RATE) + 1) * FLOATS;
    while (this.still === undefined && this.samples.length <= last) {
      const { done, value } = this.steps.next();
      if (done) this.still = value; else this.samples.push(...value);
    }
    return this;
  }
  /** Does it lie still by then? */
  lies(age: number) { return age > (this.reach(age).still ?? Infinity); }
  /** Seconds until it lies still. */
  get rest(): number { return this.reach(LONGEST).still!; }
}

/** Share of its width at which a tyre has its full height. */
const RIM = .82;
function corners({ half: [a, b, c], round }: Shape): Vec3[] {
  // What is long has points in its middle too: else a barrier would pass between its ends.
  const along = (half: number) => half > .45 ? [-1, 0, 1] : [-1, 1];
  if (!round) return along(a).flatMap(i => along(b).flatMap(j => along(c).map((k): Vec3 => [i * a, j * b, k * c])));
  return [-1, 1].flatMap(i => Array.from({ length: 14 }, (_, k): Vec3 => [i * a * RIM, round * Math.cos(k * Math.PI / 7), round * Math.sin(k * Math.PI / 7)]));
}
export function rotate([x, y, z, w]: ArrayLike<number> & Iterable<number>, [a, b, c]: Vec3): Vec3 {
  const u = 2 * (y * c - z * b), v = 2 * (z * a - x * c), t = 2 * (x * b - y * a);
  return [a + w * u + y * t - z * v, b + w * v + z * u - x * t, c + w * t + x * v - y * u];
}
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** Closer to lying on its side than this, a wheel rests on the whole of its rim. */
const LYING = .3;
/**
 * Where it meets first what lies in the direction `to`, from its middle: any corner of a box, but of a wheel the foremost point
 * of either rim. As a polygon a fast wheel would kick itself into the air with every corner.
 */
function contacts(shape: Shape, q: Quat) {
  const { half: [a], round } = shape;
  let all: Vec3[] | undefined;
  const every = () => all ??= corners(shape).map(point => rotate(q, point)), axle = round ? rotate(q, [1, 0, 0]) : undefined;
  return (to: Vec3): Vec3[] => {
    if (!round || !axle) return every();
    const lean = dot(axle, to), out = to.map((v, i) => v - lean * axle[i]), long = Math.hypot(...out);
    return long < LYING ? every() : [-RIM * a, RIM * a].map(rim => out.map((v, i) => v * round / long + rim * axle[i]) as Vec3);
  };
}
/** The barriers to the left and to the right of a place, `ahead` metres on from where they were looked up. */
const between = (walls: readonly Barrier[], across: number, ahead = 0): [left?: Barrier, right?: Barrier] =>
  [walls.findLast(wall => wall.across + wall.slope * ahead < across), walls.find(wall => wall.across + wall.slope * ahead >= across)];

/** `from` is a place on the side of the barriers it is thrown from: the nose of a car that has hit one may be in it. */
export const tumble = (start: Thrown, shape: Shape, groundAt: GroundAt, from = start.at) => new Way(travel(start, shape, groundAt, from));
function* travel(start: Thrown, shape: Shape, groundAt: GroundAt, from: Vec3): Generator<readonly number[], number> {
  const { half: [a, b, c], round } = shape, size = Math.hypot(a, b, c);
  const at = [...start.at] as Vec3, v = [...start.velocity] as Vec3, w = [...start.spin] as Vec3, q = [...start.turn] as Quat;
  // Inertia of a box over its mass. That of a wheel is close to a box as wide as it.
  const r = round ?? 0, inertia: Vec3 = round ? [r * r * .7, r * r * .42, r * r * .42] : [(b * b + c * c) / 3, (a * a + c * c) / 3, (a * a + b * b) / 3].map(i => Math.max(i, .004)) as Vec3;
  /** Turns an angular impulse over the mass into a change of spin. */
  function yields(torque: Vec3): Vec3 {
    const own = rotate([-q[0], -q[1], -q[2], q[3]], torque);
    return rotate(q, [own[0] / inertia[0], own[1] / inertia[1], own[2] / inertia[2]]);
  }
  function strike(arm: Vec3, n: Vec3, { bounce, grip }: Pick<Shape, 'bounce' | 'grip'>) {
    const spin = cross(w, arm), u: Vec3 = [v[0] + spin[0], v[1] + spin[1], v[2] + spin[2]];
    const into = dot(u, n);
    if (into >= 0) return;
    const give = 1 + dot(n, cross(yields(cross(arm, n)), arm));
    // What only rests on the ground does not bounce.
    const push = -(1 + (into < -.6 ? bounce : 0)) * into / give;
    const slide: Vec3 = [u[0] - into * n[0], u[1] - into * n[1], u[2] - into * n[2]], fast = Math.hypot(...slide);
    let impulse: Vec3 = [n[0] * push, n[1] * push, n[2] * push];
    if (fast > 1e-4) {
      const t: Vec3 = [slide[0] / fast, slide[1] / fast, slide[2] / fast];
      const rub = Math.min(grip * push, fast / (1 + dot(t, cross(yields(cross(arm, t)), arm))));
      impulse = [impulse[0] - t[0] * rub, impulse[1] - t[1] * rub, impulse[2] - t[2] * rub];
    }
    const turned = yields(cross(arm, impulse));
    for (let i = 0; i < 3; i++) { v[i] += impulse[i]; w[i] += turned[i]; }
  }
  // Flat things meet more air: the largest side counts, a share of it on average.
  const air = .35 / shape.heavy, barrier = { bounce: shape.bounce * GIVE, grip: Math.min(shape.grip, SLICK) };
  let ground = groundAt(...from), old = 0, lane = between(ground.walls, ground.across), ahead = 0, { across } = ground = groundAt(...at);
  /** How far it is to the barrier on its left (0) or right (1). */
  const room = (side: 0 | 1) => { const wall = lane[side]; return wall ? (2 * side - 1) * (wall.across + wall.slope * ahead - across) : Infinity; };
  // What a car had in a barrier when it broke off comes out at the face of it.
  for (const side of [0, 1] as const) {
    const out = (1 - 2 * side) * Math.max(0, .1 - room(side)), { right: [rx, rz] } = ground;
    at[0] += rx * out;
    at[2] += rz * out;
    across += out;
  }
  yield [...at, ...q];
  let still = 0;
  for (let step = 1; step <= LONGEST * RATE * SUB; step++) {
    const speed = Math.hypot(...v);
    // Beside a barrier it looks more often: that may bend.
    if (++old >= 10 || (old * speed * H > .4 && Math.min(room(0), room(1)) < 1.5)) {
      const lean = room(1) < NEAR ? -NEAR : room(0) < NEAR ? NEAR : 0;
      ({ across } = ground = groundAt(...at));
      lane = between(ground.walls, across + lean);
      old = ahead = 0;
    }
    const slow = Math.exp(-air * speed * H), damp = Math.exp(-(.25 + (round ? 0 : .02 * speed)) * H);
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

    const { normal: n, height, right: [rx, rz], walls, high } = ground, top = height + high;
    across += (v[0] * rx + v[2] * rz) * H;
    // Ahead is where the right-hand side of the road turns to with a quarter to the left.
    ahead += (v[2] * -rx + v[0] * rz) * H;
    // It changes sides over the top only.
    if (at[1] > top || Math.min(room(0), room(1)) < -PAST) lane = between(walls, across, ahead);
    const foremost = contacts(shape, q);
    let sunk = 0, touching = 0;
    for (const arm of foremost([-n[0], -n[1], -n[2]])) {
      const deep = height - (at[1] + arm[1]);
      if (deep > 0) { strike(arm, n, shape); sunk = Math.max(sunk, deep); touching++; }
    }
    at[1] += sunk * .4;
    for (const side of [0, 1] as const) {
      const wall = lane[side], gap = room(side);
      if (!wall || gap > 1.1 * size) continue;
      // Off the barrier, which does not run along with the road everywhere.
      const long = Math.hypot(1, wall.slope), way = (1 - 2 * side) / long, off: Vec3 = [way * (rx - wall.slope * rz), 0, way * (rz + wall.slope * rx)];
      let through = 0;
      for (const arm of foremost([-off[0], 0, -off[2]])) {
        const beyond = -dot(arm, off) - gap / long;
        if (beyond <= 0 || at[1] + arm[1] > top) continue;
        strike(arm, off, barrier);
        through = Math.max(through, beyond);
      }
      const out = Math.min(through, .05);
      at[0] += off[0] * out;
      at[2] += off[2] * out;
      across += (off[0] * rx + off[2] * rz) * out;
    }
    // A wheel that rolls on and on is brought to a stop before the end.
    if (step * H > LONGEST - 5) for (let i = 0; i < 3; i++) { v[i] *= 1 - 1.5 * H; w[i] *= 1 - 1.5 * H; }
    // Rolling and rubbing take the last of it.
    if (touching) for (let i = 0; i < 3; i++) w[i] *= 1 - (round ? .4 : 2.2) * H;
    still = touching && Math.hypot(...v) < .12 && Math.hypot(...w) < .5 ? still + H : 0;
    if (step % SUB === 0) yield [...at, ...q];
    if (still > .25) return step * H;
  }
  return LONGEST;
}

/** Place and turn `age` seconds after the throw. */
export function along(way: Way, age: number): { at: Vec3; turn: Quat } {
  const { samples } = way.reach(age), last = samples.length / FLOATS - 1, u = Math.min(last, Math.max(0, age * RATE)), i = Math.min(last - 1, Math.floor(u)), t = u - i;
  if (last < 1) return { at: [samples[0], samples[1], samples[2]], turn: [samples[3], samples[4], samples[5], samples[6]] };
  const a = i * FLOATS, b = a + FLOATS;
  const at = [0, 1, 2].map(k => samples[a + k] + (samples[b + k] - samples[a + k]) * t) as Vec3;
  // Neighbours are close together: the straight way between two turns is good enough.
  const same = samples[a + 3] * samples[b + 3] + samples[a + 4] * samples[b + 4] + samples[a + 5] * samples[b + 5] + samples[a + 6] * samples[b + 6] < 0 ? -1 : 1;
  const turn = [3, 4, 5, 6].map(k => samples[a + k] * (1 - t) + samples[b + k] * t * same) as Quat, length = Math.hypot(...turn);
  return { at, turn: turn.map(k => k / length) as Quat };
}
