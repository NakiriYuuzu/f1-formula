/**
 * One person from a few goals: where the hips are, where the feet stand, what the hands hold and what the eyes look at. The body
 * follows: legs and arms bend to reach, the back leans into a reach that the arms alone do not make, the head turns to what
 * is looked at. Metres; x left, y up, z forward, in the frame the goals are given in.
 */
import { FIGURE_FLOATS, JOINT_FLOATS, JOINTS, PARENT, REST, type Figure, type Joint } from '../skeleton';
import { excess, pair, qBody, qMul, qPair, qVector, span, turn, unturn, within } from './math';

/** Things that hands hold, seven numbers each: x, y, z and a unit quaternion. */
export const THING_FLOATS = 7;
/** What a goal may hang on besides a thing (0 and up): the person's own chest or knees. */
export const CHEST = -1, KNEE_L = -2, KNEE_R = -3;

/** Where one hand belongs. */
export interface Goal {
  /** the thing the goal moves with, or CHEST, KNEE_L, KNEE_R */
  on: number;
  /** a grip: the middle of the bar in the fist. flat: the spot the palm rests on. In the axes of `on` */
  x: number; y: number; z: number;
  /** a grip: along the bar, towards the thumb. flat: into the surface */
  ax: number; ay: number; az: number;
  flat: boolean;
  /** fingers: 0 straight, 1 a fist around 35 mm */
  close: number;
  /** which way the fingers point; 0 0 0: as the forearm likes it */
  fx: number; fy: number; fz: number;
  /** elbow away from the body: 0 as it hangs, 1 about level with the shoulder */
  out: number;
  /** the wrist of a hand held free, see atEase */
  wrist?: Float64Array;
}
/** A hand on its way from one goal to the next; s = 0 or 1 while it holds. */
export interface Hand {
  from: Goal; to: Goal; s: number;
  /** swerve in the middle of the way (m) */
  vx: number; vy: number; vz: number;
  /** the wrist as he leaves the one and as he has the other: on the way from one to the other it is the joints that turn */
  left?: Float64Array; taken?: Float64Array;
}

/** The pelvis: x, y, z, yaw, lean forward, lean to the left (-); the back on top of it: bend, side, twist; how much each knee is on the ground. */
export const BODY = 11;
/** Of each foot: x, y, z of the ball, yaw, heel (rad, + raised about the ball, - toes raised about the heel). */
export const FOOT = 5;

const of = (name: Joint) => JOINTS.indexOf(name);
const N = JOINTS.length;
const CHEST_J = of('chest'), SPINE = of('spine'), NECK = of('neck'), HEAD = of('head');
const OFFSET = Float64Array.from(REST.flatMap((at, j) => PARENT[j] < 0 ? at : at.map((v, c) => v - REST[PARENT[j]][c])));
const between = (a: Joint, b: Joint) => REST[of(b)].map((v, i) => v - REST[of(a)][i]);
const long = (v: number[]) => Math.hypot(...v);
const THIGH = long(between('thighL', 'shinL')), SHIN = long(between('shinL', 'footL'));
const UPPER = long(between('upperArmL', 'foreArmL')), FORE = long(between('foreArmL', 'handL'));
const LEG = THIGH + SHIN, ARM = UPPER + FORE;
/** height of the joint of a knee on the ground */
const KNEE = .058;
/** how far a loaded ankle bends, toes up and toes down (rad) */
const ANKLE_UP = .58, ANKLE_DOWN = .85;
/** the balls of the feet stand this high; the heel behind them */
const BALL = REST[of('toeL')], ANKLE = between('toeL', 'footL'), HEEL_Z = -.19;

const unit = (v: number[]) => v.map(c => c / long(v));
/** How far a bar in a fist runs along the fingers for so much towards the thumb. Fist and grip are those of people/hands.ts and person.ts, a test compares them. */
const ASLANT = .285, LEVEL = Math.sqrt(1 - ASLANT * ASLANT);
const FIST = { knuckle: 1.6, middle: .8, about: .63 * Math.SQRT1_2, thumb: -.09, tip: .68 };
/** So far along the fingers and out of the palm, the rest towards the thumb, in the axes of the rest pose. The glove itself lies aslant to them: flat on a table, with nothing of it more than 3 mm in, at these. */
const laid = (sign: number, along: number, out: number) => [sign * (along - out) * Math.SQRT1_2, -(along + out) * Math.SQRT1_2, along ? .01 : .995] as const;
const PALMAR = [1, -1].map(sign => [sign * (.0998 - .99) * Math.SQRT1_2, -(.0998 + .99) * Math.SQRT1_2, -.0993]);
// In the rest pose: along the bone, and the axis it bends about.
const thigh0 = unit(between('thighL', 'shinL')), shin0 = unit(between('shinL', 'footL'));
const LIMBS = {
  thigh: pair(thigh0[0], thigh0[1], thigh0[2], 1, 0, 0), shin: pair(shin0[0], shin0[1], shin0[2], 1, 0, 0),
  arm: [pair(Math.SQRT1_2, -Math.SQRT1_2, 0, -Math.SQRT1_2, -Math.SQRT1_2, 0), pair(-Math.SQRT1_2, -Math.SQRT1_2, 0, -Math.SQRT1_2, Math.SQRT1_2, 0)],
  /** along the fingers, and towards the thumb, of a hand laid flat */
  hand: [1, -1].map(sign => pair(...laid(sign, .995, -.0993), ...laid(sign, 0, .0998))),
  /** across a bar that is held, and along it towards the thumb: it lies aslant in the hand */
  fist: [1, -1].map(sign => pair(sign * LEVEL * Math.SQRT1_2, -LEVEL * Math.SQRT1_2, -ASLANT, sign * ASLANT * Math.SQRT1_2, -ASLANT * Math.SQRT1_2, LEVEL)),
};
/** a quarter of a turn of the forearm is 1.57: the palm half way down */
const HALFWAY = (() => { const h = Math.sin(.3) * Math.SQRT1_2; return Float64Array.of(h, -h, 0, Math.cos(.3), h, h, 0, Math.cos(.3)); })();
/** An arm that hangs a little forward, and where its elbow points then. For another direction this pair is turned the short way: the elbow is
 *  below an arm that reaches out, before one that is raised, and it never jumps where an arm can be. */
const HANG = unit([.12, -.8, .5]), ELBOW = unit([.42, -.45, -.8208]);
/** From the wrist to what the hand holds: along the fingers, out of the palm, towards the thumb. */
const GRIP = [.045, .040, .008], PALM = [.073, .024, -.010];
const SIDES = [
  { sign: 1, clavicle: of('clavicleL'), upper: of('upperArmL'), fore: of('foreArmL'), hand: of('handL'), thumb: of('thumbL'), index: of('indexL'), fingers: of('fingersL'), thigh: of('thighL'), shin: of('shinL'), foot: of('footL'), toe: of('toeL') },
  { sign: -1, clavicle: of('clavicleR'), upper: of('upperArmR'), fore: of('foreArmR'), hand: of('handR'), thumb: of('thumbR'), index: of('indexR'), fingers: of('fingersR'), thigh: of('thighR'), shin: of('shinR'), foot: of('footR'), toe: of('toeR') },
];

const rest: Goal = { on: CHEST, x: 0, y: 0, z: 0, ax: 0, ay: 0, az: 1, flat: false, close: .3, fx: 0, fy: 0, fz: 0, out: 0 };
/** What the solver is told; one for all, filled again for each person. */
export const goals = {
  body: new Float64Array(BODY),
  feet: new Float64Array(2 * FOOT),
  hands: [{ from: rest, to: rest, s: 0, vx: 0, vy: 0, vz: 0 }, { from: rest, to: rest, s: 0, vx: 0, vy: 0, vz: 0 }] as [Hand, Hand],
  /** 0..1: how straight the legs may be: a man who stands lets his knees rest */
  rest: 0,
  /** the point looked at */
  look: new Float64Array(3),
};

const Q = new Float64Array(N * 4), P = new Float64Array(N * 3);
const q0 = new Float64Array(4), q1 = new Float64Array(4), lean = new Float64Array(4), half = new Float64Array(4), v = new Float64Array(3), w = new Float64Array(3);
const ankles = new Float64Array(6), aim = new Float64Array(3), spot = new Float64Array(3), hold = new Float64Array(3), palm = new Float64Array(4), elbow = new Float64Array(3), wrist = new Float64Array(3), pole = new Float64Array(3);
const J = (j: number) => j * 3, O = (j: number, c: number) => OFFSET[j * 3 + c];
/** the joint where its parent carries it */
const carry = (j: number) => {
  const p = PARENT[j];
  turn(P, J(j), Q, p * 4, O(j, 0), O(j, 1), O(j, 2));
  P[J(j)] += P[J(p)]; P[J(j) + 1] += P[J(p) + 1]; P[J(j) + 2] += P[J(p) + 2];
};

function place(goal: Goal, k: number, things: Float64Array, out: Float64Array): void {
  if (goal.on >= 0) {
    const o = goal.on * THING_FLOATS;
    turn(out, 0, things, o + 3, goal.x, goal.y, goal.z);
    out[0] = (out[0] + things[o]) * k; out[1] = (out[1] + things[o + 1]) * k; out[2] = (out[2] + things[o + 2]) * k;
  } else {
    // thigh turned already, its knee not placed yet: the chest is
    const chest = goal.on === CHEST, side = SIDES[goal.on === KNEE_L ? 0 : 1], j = chest ? CHEST_J : side.shin;
    turn(out, 0, Q, (chest ? CHEST_J : side.thigh) * 4, goal.x, goal.y, goal.z);
    out[0] += P[J(j)]; out[1] += P[J(j) + 1]; out[2] += P[J(j) + 2];
  }
}
function direct(goal: Goal, x: number, y: number, z: number, things: Float64Array, out: Float64Array): void {
  if (goal.on >= 0) turn(out, 0, things, goal.on * THING_FLOATS + 3, x, y, z);
  else turn(out, 0, Q, (goal.on === CHEST ? CHEST_J : SIDES[goal.on === KNEE_L ? 0 : 1].thigh) * 4, x, y, z);
}
/** Half a turn is as far to one side as to the other: what asks for nearly that asks for nothing. */
const fading = (angle: number) => 1 - span(angle, 2.4, 3.1);
/** How far off the surface (m), at a third of the way .148 of this. */
const OVER = .6;
/** The hand's turn for a goal: from where it lies half pronated on this forearm the shortest way to what the goal asks. */
function orient(goal: Goal, i: number, fore: number, things: Float64Array, out: Float64Array): void {
  const sign = SIDES[i].sign;
  direct(goal, goal.ax, goal.ay, goal.az, things, v);
  if (goal.fx || goal.fy || goal.fz) {
    // the fingers too
    direct(goal, goal.fx, goal.fy, goal.fz, things, w);
    const along = w[0] * v[0] + w[1] * v[1] + w[2] * v[2], x = w[0] - along * v[0], y = w[1] - along * v[1], z = w[2] - along * v[2], l = 1 / Math.max(1e-6, Math.hypot(x, y, z));
    if (goal.flat) qPair(out, 0, LIMBS.hand[i], x * l, y * l, z * l, sign * l * (v[1] * z - v[2] * y), sign * l * (v[2] * x - v[0] * z), sign * l * (v[0] * y - v[1] * x));
    else qPair(out, 0, LIMBS.fist[i], x * l, y * l, z * l, v[0], v[1], v[2]);
    return;
  }
  qMul(out, 0, Q, fore * 4, HALFWAY, i * 4);
  if (goal.flat) turn(w, 0, out, 0, PALMAR[i][0], PALMAR[i][1], PALMAR[i][2]); else turn(w, 0, out, 0, sign * ASLANT * Math.SQRT1_2, -ASLANT * Math.SQRT1_2, LEVEL);
  const x = w[1] * v[2] - w[2] * v[1], y = w[2] * v[0] - w[0] * v[2], z = w[0] * v[1] - w[1] * v[0], n = Math.max(1e-6, Math.hypot(x, y, z)), angle = Math.atan2(n, w[0] * v[0] + w[1] * v[1] + w[2] * v[2]);
  const half = angle * fading(angle) / 2, l = Math.sin(half) / n;
  q0[0] = x * l; q0[1] = y * l; q0[2] = z * l; q0[3] = Math.cos(half);
  qMul(out, 0, q0, 0, out, 0);
}
/** Elbow for a wrist, turned by `swing` about the line from the shoulder from where it would hang. The wrist comes back within reach. */
function bend(sx: number, sy: number, sz: number, sign: number, swing: number): void {
  let ux = wrist[0] - sx, uy = wrist[1] - sy, uz = wrist[2] - sz;
  const far = Math.hypot(ux, uy, uz), d = Math.min(Math.max(far, .12), ARM - .0006);
  ux /= far; uy /= far; uz /= far;
  wrist[0] = sx + ux * d; wrist[1] = sy + uy * d; wrist[2] = sz + uz * d;
  unturn(w, 0, Q, CHEST_J * 4, ux, uy, uz);
  const hx = sign * HANG[0], ex = sign * ELBOW[0], g = -(ex * w[0] + ELBOW[1] * w[1] + ELBOW[2] * w[2]) / Math.max(.04, 1 + hx * w[0] + HANG[1] * w[1] + HANG[2] * w[2]);
  turn(pole, 0, Q, CHEST_J * 4, ex + g * (hx + w[0]), ELBOW[1] + g * (HANG[1] + w[1]), ELBOW[2] + g * (HANG[2] + w[2]));
  // Straight against that it is not quite square to the arm any more.
  const off = pole[0] * ux + pole[1] * uy + pole[2] * uz, one = 1 / Math.hypot(pole[0] - off * ux, pole[1] - off * uy, pole[2] - off * uz);
  pole[0] = (pole[0] - off * ux) * one; pole[1] = (pole[1] - off * uy) * one; pole[2] = (pole[2] - off * uz) * one;
  const cos = Math.cos(swing), sin = Math.sin(swing), cx = uy * pole[2] - uz * pole[1], cy = uz * pole[0] - ux * pole[2], cz = ux * pole[1] - uy * pole[0];
  pole[0] = pole[0] * cos + cx * sin; pole[1] = pole[1] * cos + cy * sin; pole[2] = pole[2] * cos + cz * sin;
  const a = (UPPER * UPPER - FORE * FORE + d * d) / (2 * d), h = Math.sqrt(Math.max(0, UPPER * UPPER - a * a));
  elbow[0] = sx + ux * a + pole[0] * h; elbow[1] = sy + uy * a + pole[1] * h; elbow[2] = sz + uz * a + pole[2] * h;
}

/** Turns a foot as its goal says but for the heel, about the ball while that is up, about the heel while the toes are: where its ankle is. */
function footing(i: number, heel: number, k: number): void {
  const { foot, toe, sign } = SIDES[i], o = i * FOOT, { feet } = goals, yaw = feet[o + 3];
  qBody(Q, foot * 4, yaw, heel, 0);
  qBody(Q, toe * 4, yaw, Math.min(heel, 0), 0);
  let bx = feet[o] * k, by = feet[o + 1] * k + BALL[1], bz = feet[o + 2] * k;
  if (heel < 0) {
    turn(v, 0, Q, foot * 4, 0, BALL[1], -HEEL_Z);
    bx += v[0] + HEEL_Z * Math.sin(yaw); by += v[1] - BALL[1]; bz += v[2] + HEEL_Z * Math.cos(yaw);
  }
  turn(ankles, i * 3, Q, foot * 4, sign * ANKLE[0], ANKLE[1], ANKLE[2]);
  ankles[i * 3] += bx; ankles[i * 3 + 1] += by; ankles[i * 3 + 2] += bz;
}

/**
 * Writes the figure of a person `scale` times the rest pose, whose origin is the ground below the pelvis: its x and z (m, in the
 * frame of the goals) come back in `at`.
 */
export function solve(figure: Figure, scale: number, things: Float64Array, at: Float64Array): void {
  const { body, feet, hands, look } = goals, k = 1 / scale, soft = .024 - .02 * goals.rest, long = LEG * (.99 + .011 * goals.rest);
  let px = body[0] * k, py = body[1] * k, pz = body[2] * k;
  qBody(Q, 0, body[3], body[4], body[5]);
  for (let i = 0; i < 2; i++) footing(i, feet[i * FOOT + 4], k);
  // The trunk gives way until legs and arms are long enough.
  let ox = 0, oy = 0, oz = 0;
  for (let round = 0; ; round++) {
    for (let i = 0; i < 2; i++) {
      const { thigh } = SIDES[i];
      turn(v, 0, Q, 0, O(thigh, 0), O(thigh, 1), O(thigh, 2));
      const dx = ankles[i * 3] - px - v[0], dy = ankles[i * 3 + 1] - py - v[1], dz = ankles[i * 3 + 2] - pz - v[2], d = Math.hypot(dx, dy, dz), e = excess(d - long, soft) / d;
      px += dx * e; py += dy * e; pz += dz * e;
    }
    // A knee on the ground carries the pelvis.
    for (let i = 0; i < 2; i++) {
      const down = body[9 + i];
      if (down < .001) continue;
      const { thigh } = SIDES[i];
      turn(v, 0, Q, 0, O(thigh, 0), O(thigh, 1), O(thigh, 2));
      const dx = ankles[i * 3] - px - v[0], dy = ankles[i * 3 + 1] - py - v[1], dz = ankles[i * 3 + 2] - pz - v[2], d = Math.hypot(dx, dy, dz), flat = Math.hypot(dx, dz);
      const a = (THIGH * THIGH - SHIN * SHIN + d * d) / (2 * d), h = Math.sqrt(Math.max(0, THIGH * THIGH - a * a));
      py += down * (KNEE - (py + v[1] + (dy * a - flat * h) / d));
    }
    P[0] = px; P[1] = py; P[2] = pz;
    qBody(q0, 0, body[8] / 2, body[6] / 2, body[7] / 2); qMul(q1, 0, Q, 0, q0, 0); qVector(half, 0, ox / 2, oy / 2, oz / 2); qMul(Q, SPINE * 4, half, 0, q1, 0);
    qBody(q0, 0, body[8], body[6], body[7]); qMul(q1, 0, Q, 0, q0, 0); qVector(lean, 0, ox, oy, oz); qMul(Q, CHEST_J * 4, lean, 0, q1, 0);
    carry(SPINE); carry(CHEST_J);
    if (round === 4) break;
    let mx = 0, my = 0, mz = 0;
    for (let i = 0; i < 2; i++) {
      const { from, to, s, vx, vy, vz } = hands[i], hump = s * (1 - s) * 4, held = (from.on >= 0 ? 1 - s : 0) + (to.on >= 0 ? s : 0);
      if (held < 1e-6) continue;
      const sign = SIDES[i].sign;
      // the shoulder, taken as moving with the chest
      turn(w, 0, Q, CHEST_J * 4, sign * .185, .205, -.002);
      w[0] += P[J(CHEST_J)]; w[1] += P[J(CHEST_J) + 1]; w[2] += P[J(CHEST_J) + 2];
      place(from.on >= 0 ? from : to, k, things, spot);
      if (from.on >= 0 && to.on >= 0 && s > 0) { place(to, k, things, hold); for (let c = 0; c < 3; c++) spot[c] += (hold[c] - spot[c]) * s; }
      const dx = spot[0] + vx * hump * k - w[0], dy = spot[1] + vy * hump * k - w[1], dz = spot[2] + vz * hump * k - w[2], d = Math.hypot(dx, dy, dz);
      const e = excess(d - .555, .05) * held * .62 / d, ex = dx * e, ey = dy * e, ez = dz * e;
      const rx = w[0] - P[J(SPINE)], ry = w[1] - P[J(SPINE) + 1], rz = w[2] - P[J(SPINE) + 2], g = .75 / (rx * rx + ry * ry + rz * rz);
      ox += (ry * ez - rz * ey) * g; oy += (rz * ex - rx * ez) * g; oz += (rx * ey - ry * ex) * g;
      mx += ex * .45; my += ey * .3; mz += ez * .45;
    }
    px += mx; py += my; pz += mz;
  }
  // Legs: the knee bends the way that hip and foot point.
  for (let i = 0; i < 2; i++) {
    const { thigh, shin, foot } = SIDES[i], o = i * FOOT, yaw = body[3] + (feet[o + 3] - body[3]) * .6;
    carry(thigh);
    const hx = P[J(thigh)], hy = P[J(thigh) + 1], hz = P[J(thigh) + 2];
    let heel = feet[o + 4], dx = 0, dy = 0, dz = 0, d = 0, fx = 0, fy = 0, fz = 0, kx = 0, ky = 0, kz = 0;
    for (let round = 0; ; round++) {
      dx = ankles[i * 3] - hx; dy = ankles[i * 3 + 1] - hy; dz = ankles[i * 3 + 2] - hz;
      const far = Math.hypot(dx, dy, dz);
      d = Math.min(Math.max(far, .2), THIGH + SHIN - 1e-4);
      dx /= far; dy /= far; dz /= far;
      // square to the leg and to the hinge, whichever way the leg goes
      const cos = Math.cos(yaw), sin = Math.sin(yaw);
      fx = -dy * sin; fy = dz * cos + dx * sin; fz = -dy * cos;
      const l = 1 / Math.max(1e-6, Math.hypot(fx, fy, fz));
      fx *= l; fy *= l; fz *= l;
      const a = (THIGH * THIGH - SHIN * SHIN + d * d) / (2 * d), h = Math.sqrt(Math.max(0, THIGH * THIGH - a * a));
      kx = dx * a + fx * h; ky = dy * a + fy * h; kz = dz * a + fz * h;
      if (round === 3) break;
      // An ankle bends only so far: then the heel comes up, or down again. The ball of the foot stays where it is.
      turn(v, 0, Q, foot * 4, 0, 0, 1);
      const up = Math.asin(Math.max(-1, Math.min(1, (v[0] * (kx - dx * d) + v[1] * (ky - dy * d) + v[2] * (kz - dz * d)) / SHIN)));
      const more = .5 * (excess(up - ANKLE_UP, .12) - excess(-up - ANKLE_DOWN, .12));
      if (Math.abs(more) < 1e-4 || (more < 0 && heel <= 0)) break;
      footing(i, heel = more < 0 ? Math.max(0, heel + more) : heel + more, k);
    }
    // the hinge: up the leg x forward
    const nx = -(dy * fz - dz * fy), ny = -(dz * fx - dx * fz), nz = -(dx * fy - dy * fx);
    qPair(Q, thigh * 4, LIMBS.thigh, kx / THIGH, ky / THIGH, kz / THIGH, nx, ny, nz);
    qPair(Q, shin * 4, LIMBS.shin, (dx * d - kx) / SHIN, (dy * d - ky) / SHIN, (dz * d - kz) / SHIN, nx, ny, nz);
    carry(shin);
  }
  for (let i = 0; i < 2; i++) reach(i, hands[i], k, things);
  // Head: 45 % of the turn in the neck.
  turn(v, 0, Q, CHEST_J * 4, 0, .365, .013);
  unturn(w, 0, Q, CHEST_J * 4, look[0] * k - v[0] - P[J(CHEST_J)], look[1] * k - v[1] - P[J(CHEST_J) + 1], look[2] * k - v[2] - P[J(CHEST_J) + 2]);
  const flat = Math.hypot(w[0], w[2]) + 1e-6, front = w[2] > .2 * flat ? w[2] : .2 * flat * Math.exp(w[2] / (.2 * flat) - 1);
  // What is behind him he does not turn to.
  const yaw = within(Math.atan2(w[0], front), 1.35) * (1 - span(Math.abs(Math.atan2(w[0], w[2])), 2.1, 3.1)) * span(flat / Math.hypot(flat, w[1]), .1, .5), nod = within(-Math.atan2(w[1], flat), 1.15);
  qBody(q0, 0, yaw * .45, nod * .45, -body[7] * .3); qMul(Q, NECK * 4, Q, CHEST_J * 4, q0, 0);
  qBody(q0, 0, yaw, nod, -body[7] * .6); qMul(Q, HEAD * 4, Q, CHEST_J * 4, q0, 0);

  at[0] = px * scale; at[1] = pz * scale;
  for (let j = 0, o = 0; j < N; j++, o += JOINT_FLOATS) {
    if (j) carry(j);
    figure[o] = P[J(j)] - px; figure[o + 1] = P[J(j) + 1]; figure[o + 2] = P[J(j) + 2] - pz;
    figure[o + 4] = Q[j * 4]; figure[o + 5] = Q[j * 4 + 1]; figure[o + 6] = Q[j * 4 + 2]; figure[o + 7] = Q[j * 4 + 3];
  }
}

/** How far the joints of a hand turn (rad): twist of the forearm to either side of thumb up, the wrist to the palm or back, and sideways. */
const TWIST = 1.5, FLEX = 1.2, SIDEWAYS = .5;
/** x as it is well within the limit, and never beyond it. */
const limit = (x: number, most: number) => { const a = Math.abs(x), free = .7 * most; return a <= free ? x : Math.sign(x) * (free + .3 * most * Math.tanh((a - free) / (.3 * most))); };
const wristA = new Float64Array(3), wristB = new Float64Array(3);
/** The turn of a forearm from elbow, wrist and pole. */
function forearm(i: number, sx: number, sy: number, sz: number, fore: number): void {
  let ax = wrist[0] - sx, ay = wrist[1] - sy, az = wrist[2] - sz;
  const d = 1 / Math.hypot(ax, ay, az);
  ax *= d; ay *= d; az *= d;
  qPair(Q, fore * 4, LIMBS.arm[i], (wrist[0] - elbow[0]) / FORE, (wrist[1] - elbow[1]) / FORE, (wrist[2] - elbow[2]) / FORE,
    -(ay * pole[2] - az * pole[1]), -(az * pole[0] - ax * pole[2]), -(ax * pole[1] - ay * pole[0]));
}
/** `palm` as the joints of the hand on this forearm: twist, towards the palm, sideways. */
function joints(i: number, fore: number, out: Float64Array): void {
  const sign = SIDES[i].sign, f = fore * 4;
  q0[0] = -Q[f]; q0[1] = -Q[f + 1]; q0[2] = -Q[f + 2]; q0[3] = Q[f + 3];
  qMul(q1, 0, q0, 0, palm, 0);
  if (q1[3] < 0) { q1[0] = -q1[0]; q1[1] = -q1[1]; q1[2] = -q1[2]; q1[3] = -q1[3]; }
  const along = (sign * q1[0] - q1[1]) * Math.SQRT1_2, l = Math.hypot(along, q1[3]);
  if (l < 1e-6) { out[0] = out[1] = out[2] = 0; return; }
  out[0] = 2 * Math.atan2(along, q1[3]);
  out[0] *= fading(Math.abs(out[0]));
  q0[0] = -sign * along / l * Math.SQRT1_2; q0[1] = along / l * Math.SQRT1_2; q0[2] = 0; q0[3] = q1[3] / l;
  qMul(q1, 0, q0, 0, q1, 0);
  const n = Math.hypot(q1[0], q1[1], q1[2]), bent = 2 * Math.atan2(n, q1[3]), k = n < 1e-9 ? 2 : bent * fading(bent) / n;
  out[1] = -sign * q1[2] * k;
  out[2] = (-sign * q1[0] - q1[1]) * Math.SQRT1_2 * k;
}

/** Of each hand in the last figure the wrist: its twist, towards the palm, sideways, and the swing of the elbow. */
export const wrists = [new Float64Array(4), new Float64Array(4)] as const;
/** A hand held free keeps wrist and elbow as they are when he stands straight, wherever the arm goes from there. */
export function atEase(goal: Goal, i: number): Goal {
  if (goal.on !== CHEST || goal.wrist) return goal;
  Q.fill(0, CHEST_J * 4, CHEST_J * 4 + 3); Q[CHEST_J * 4 + 3] = 1;
  for (let c = 0; c < 3; c++) P[J(CHEST_J) + c] = REST[CHEST_J][c];
  reach(i, { from: goal, to: goal, s: 0, vx: 0, vy: 0, vz: 0 }, 1, nothing);
  goal.wrist = wrists[i].slice();
  return goal;
}
const nothing = new Float64Array(0);

function reach(i: number, { from, to, s, vx, vy, vz, left, taken }: Hand, k: number, things: Float64Array): void {
  const side = SIDES[i], { sign, clavicle, upper, fore, hand } = side, hump = 4 * s * (1 - s), r = 1 - s;
  place(from, k, things, aim);
  if (s > 0) { place(to, k, things, spot); for (let c = 0; c < 3; c++) aim[c] = aim[c] * r + spot[c] * s; }
  aim[0] += vx * hump * k; aim[1] += vy * hump * k; aim[2] += vz * hump * k;
  // A palm leaves a surface, and comes to one, straight from above it; on the same one it goes as high as it goes far.
  const over = OVER * k * (s > 0 && from.on === to.on && from.flat && to.flat ? Math.min(1, Math.hypot(from.x - to.x, from.y - to.y, from.z - to.z) / .3) : 1);
  if (s > 0) for (const [goal, h] of [[from, s * r * r], [to, s * s * r]] as const) if (goal.flat && goal.on >= 0) {
    direct(goal, goal.ax, goal.ay, goal.az, things, v);
    for (let c = 0; c < 3; c++) aim[c] -= v[c] * h * over;
  }
  // The collar bone lifts and swings a little with the arm.
  turn(v, 0, Q, CHEST_J * 4, sign * .185, .205, -.002);
  unturn(w, 0, Q, CHEST_J * 4, aim[0] - v[0] - P[J(CHEST_J)], aim[1] - v[1] - P[J(CHEST_J) + 1], aim[2] - v[2] - P[J(CHEST_J) + 2]);
  const l = Math.hypot(w[0], w[1], w[2]);
  qVector(q0, 0, 0, -sign * .24 * excess(w[2] / l - .2, .2), sign * .4 * excess(w[1] / l + .35, .25));
  qMul(Q, clavicle * 4, Q, CHEST_J * 4, q0, 0);
  carry(clavicle); carry(upper);
  const sx = P[J(upper)], sy = P[J(upper) + 1], sz = P[J(upper) + 2];
  const a = from.wrist ?? left, b = s > 0 ? to.wrist ?? taken : a, known = (s > 0 || from.wrist) && a && b;
  let swing = known ? a[3] * r + b[3] * s : sign * 1.2 * (from.out * r + to.out * s);
  const flat = (from.flat ? r : 0) + (to.flat ? s : 0), close = from.close * r + to.close * s;
  const gx = GRIP[0] + (PALM[0] - GRIP[0]) * flat, gy = GRIP[1] + (PALM[1] - GRIP[1]) * flat, gz = GRIP[2] + (PALM[2] - GRIP[2]) * flat;
  // Forearm and hand depend on each other: a few times round, the first time from the bare point. The hand is held as the joints of
  // forearm and wrist allow, and on its way from one goal to the next it is these joints that turn.
  // Known joints alone would find the place of a folded arm slowly: the goals bring it near.
  const near = known && (from.on >= 0 || to.on >= 0) ? -2 : 0;
  wrist.set(aim);
  bend(sx, sy, sz, sign, swing);
  for (let round = near; ; round++) {
    forearm(i, sx, sy, sz, fore);
    if (!known || round < 0) {
      orient(from, i, fore, things, palm);
      joints(i, fore, wristA);
      if (s > 0) { orient(to, i, fore, things, palm); joints(i, fore, wristB); for (let c = 0; c < 3; c++) wristA[c] += (wristB[c] - wristA[c]) * s; }
    } else if (round === 0 && known) for (let c = 0; c < 3; c++) wristA[c] = a[c] * r + b[c] * s;
    const twist = wristA[0];
    // twist about the forearm, then the wrist: to the palm about the thumb's axis, sideways about the palm's
    const t = limit(twist, TWIST) / 2, sin = Math.sin(t) * Math.SQRT1_2, side = limit(wristA[2], SIDEWAYS) * Math.SQRT1_2;
    q0[0] = sign * sin; q0[1] = -sin; q0[2] = 0; q0[3] = Math.cos(t);
    qMul(q1, 0, Q, fore * 4, q0, 0);
    qVector(q0, 0, -sign * side, -side, -sign * limit(wristA[1], FLEX));
    qMul(palm, 0, q1, 0, q0, 0);
    // along the fingers, out of the palm, towards the thumb, in the rest axes of this hand
    turn(v, 0, palm, 0, sign * (gx - gy) * Math.SQRT1_2, -(gx + gy) * Math.SQRT1_2, gz);
    wrist[0] = aim[0] - v[0]; wrist[1] = aim[1] - v[1]; wrist[2] = aim[2] - v[2];
    // A forearm twisted far lets the elbow swing out or in.
    const size = Math.abs(twist);
    if (!known && round < 2) swing += Math.sign(twist) * within(excess(size - .8, .3) * .9, 1.2) * (1 - span(size, 2.2, 3));
    bend(sx, sy, sz, sign, swing);
    if (round === 3) break;
  }
  wrists[i].set(wristA); wrists[i][3] = swing;
  forearm(i, sx, sy, sz, fore);
  let ax = wrist[0] - sx, ay = wrist[1] - sy, az = wrist[2] - sz;
  const d = 1 / Math.hypot(ax, ay, az);
  ax *= d; ay *= d; az *= d;
  qPair(Q, upper * 4, LIMBS.arm[i], (elbow[0] - sx) / UPPER, (elbow[1] - sy) / UPPER, (elbow[2] - sz) / UPPER,
    -(ay * pole[2] - az * pole[1]), -(az * pole[0] - ax * pole[2]), -(ax * pole[1] - ay * pole[0]));
  Q.set(palm, hand * 4);
  // Fingers curl about the hand's Z, the thumb is turned towards them first.
  const curl = (j: number, base: Float64Array, knuckle: number, middle: number) => {
    qVector(q0, 0, 0, 0, -sign * knuckle * close); qMul(Q, j * 4, base, 0, q0, 0);
    qVector(q0, 0, 0, 0, -sign * (knuckle + middle) * close); qMul(Q, (j + 1) * 4, base, 0, q0, 0);
  };
  curl(side.index, palm, FIST.knuckle, FIST.middle);
  curl(side.fingers, palm, FIST.knuckle, FIST.middle);
  qVector(q0, 0, FIST.about * close, -sign * FIST.about * close, 0); qMul(q1, 0, palm, 0, q0, 0);
  curl(side.thumb, q1, FIST.thumb, FIST.tip);
}

if (FIGURE_FLOATS !== N * JOINT_FLOATS) throw new Error('skeleton changed');
