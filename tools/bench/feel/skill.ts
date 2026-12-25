/**
 * What a practised driver knows about his car: how much it turns for how much steering at every speed, and where it
 * ends. Learned by driving it round in circles at constant speed with the wheel wound on slowly (ISO 4138, constant-speed
 * method), never read from the code, so that it stays true whatever the physics becomes.
 */
import { control, DEG, G, type Condition, type Preset, type Reading, type Tree } from './tree';

export const LEARN_AT = [40, 65, 90, 120, 150, 185, 220, 255, 290, 325] as const;
const WIND_ON = 5;
/** Most lateral acceleration (g) of the original game: bends and turns are sized by it, so that every tree drives the same ones. */
export const LIKED_G: Record<number, number> = { 90: 2.11, 150: 2.72, 220: 3.77, 290: 4.89 };

interface Row {
  speed: number;
  steer: number[];
  /** curvature of the path (1/m) for each of them, rising, and the angle of the front wheels (rad) */
  bend: number[];
  wheel: number[];
  /** most lateral acceleration (m/s²) and the body slip and rear slip there (rad) */
  most: number;
  beta: number;
  rear: number;
  /** wheel angle per lateral acceleration beyond the bend's own, between 0.2 and 0.6 of the most (degrees per g; + = understeer) */
  understeer: number;
  /** the wheel wound on slowly to the stop turned it round */
  spun: boolean;
  /** time (s) until 63 % of the turning is there after a step to half of the most */
  lag: number;
}

export type Skill = ReturnType<typeof learn>;

const LEVELS = [0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1] as const;
/** The pedal that stops the car best, or drives it best, straight on (all of it with ABS or traction control, without them that is too much), and what it gives (m/s²). */
function pedalOf(tree: Tree, preset: Preset, condition: Condition, kmh: number, pedal: 'throttle' | 'brake', helped: boolean, tyre?: string) {
  const pad = new tree.Pad(preset, kmh, condition, null, tyre);
  for (let i = 0; i < 20; i++) pad.step(control(0.3, 0, 0));
  let best = 0, level = 1;
  for (const l of helped ? [1] : LEVELS) {
    const twin = pad.fork(), v = twin.phys.speed;
    for (let i = 0; i < 0.4 / tree.DT; i++) twin.step(pedal === 'brake' ? control(0, l, 0) : control(l, 0, 0));
    const got = Math.abs(twin.phys.speed - v);
    if (got > 1.02 * best) { best = got; level = l; }
  }
  return { level, pull: best / 0.4 };
}

/** Throttle that keeps a speed. */
export function cruise(want: number, start = 0.3) {
  let sum = start;
  return (speed: number, dt: number): number => {
    const miss = want - speed;
    sum = Math.max(0, Math.min(1, sum + 0.4 * miss * dt));
    return Math.max(0, Math.min(1, sum + 0.5 * miss));
  };
}

function circle(tree: Tree, preset: Preset, condition: Condition, kmh: number, tyre?: string): Row {
  const pad = new tree.Pad(preset, kmh, condition, null, tyre);
  const { DT } = tree, v = kmh / 3.6, gas = cruise(v), log: Reading[] = [];
  for (let i = 0; i < 60; i++) pad.step(control(gas(pad.phys.speed, DT), 0, 0));
  const n = Math.round(WIND_ON / DT);
  let spun = false;
  for (let i = 0; i < n && !spun; i++) {
    const at = pad.step(control(gas(pad.phys.speed, DT), 0, i / n));
    log.push(at);
    spun = Math.abs(at.beta) > 0.5;
  }
  const row: Row = { speed: v, steer: [0], bend: [0], wheel: [0], most: 0, beta: 0, rear: 0, understeer: 0, spun, lag: 0 };
  const wheelbase = pad.spec.wheelbase, points: { ay: number; extra: number }[] = [];
  const block = 12;
  for (let i = block; i + block <= log.length; i += block) {
    const part = log.slice(i - block / 2, i + block / 2);
    const avg = (f: (r: Reading) => number) => part.reduce((s, r) => s + f(r), 0) / part.length;
    const r = avg((x) => x.r), speed = avg((x) => x.speed), ay = r * speed, bend = r / speed;
    // (what lies past the most he can do is of no use to him)
    if (Math.abs(avg((x) => x.beta)) > 0.3) break;
    points.push({ ay, extra: avg((x) => x.wheel) - wheelbase * bend });
    if (bend > row.bend.at(-1)!) {
      row.steer.push((i + 0.5) / n);
      row.bend.push(bend);
      row.wheel.push(Math.max(row.wheel.at(-1)! + 1e-6, avg((x) => x.wheel)));
    }
    if (ay > row.most) Object.assign(row, { most: ay, beta: avg((x) => x.beta), rear: avg((x) => x.rear) });
  }
  const lin = points.filter((p) => p.ay > 0.2 * row.most && p.ay < 0.6 * row.most);
  if (lin.length > 1) {
    const [a, b] = [lin[0], lin.at(-1)!];
    row.understeer = ((b.extra - a.extra) * DEG) / ((b.ay - a.ay) / G);
  }
  return row;
}

const between1 = (xs: readonly number[], ys: readonly number[], x: number): number => {
  const j = xs.findIndex((k) => k >= x);
  if (j < 0) return ys.at(-1)!;
  if (j === 0) return ys[0];
  return ys[j - 1] + ((ys[j] - ys[j - 1]) * (x - xs[j - 1])) / (xs[j] - xs[j - 1]);
};

function lagOf(tree: Tree, preset: Preset, condition: Condition, row: Row, tyre?: string): number {
  const pad = new tree.Pad(preset, row.speed * 3.6, condition, null, tyre), { DT } = tree, gas = cruise(row.speed);
  const steer = between1(row.bend, row.steer, 0.5 * row.bend.at(-1)!), xs: number[] = [];
  for (let i = 0; i < 30; i++) pad.step(control(gas(pad.phys.speed, DT), 0, 0));
  for (let i = 0; i < 1.6 / DT; i++) xs.push(pad.step(control(gas(pad.phys.speed, DT), 0, steer)).r);
  const end = xs.slice(-24).reduce((a, b) => a + b, 0) / 24;
  return (xs.findIndex((x) => x >= 0.632 * end) + 1) * DT;
}

export function learn(tree: Tree, preset: Preset, condition: Condition, tyre?: string) {
  const rows = LEARN_AT.map((kmh) => circle(tree, preset, condition, kmh, tyre)), { abs, traction } = tree.defaults.ASSIST_PRESETS[preset];
  const foot = {
    brake: LEARN_AT.map((v) => pedalOf(tree, preset, condition, v, 'brake', abs, tyre)),
    throttle: LEARN_AT.map((v) => pedalOf(tree, preset, condition, v, 'throttle', traction !== 'off', tyre)),
  };
  for (const row of rows) row.lag = lagOf(tree, preset, condition, row, tyre);
  const between = (speed: number, f: (r: Row) => number): number => {
    if (speed <= rows[0].speed) return f(rows[0]);
    const j = rows.findIndex((r) => r.speed >= speed);
    if (j < 0) return f(rows.at(-1)!);
    const a = rows[j - 1], b = rows[j], u = (speed - a.speed) / (b.speed - a.speed);
    return f(a) + (f(b) - f(a)) * u;
  };
  const steerOf = (r: Row, bend: number): number => (bend > r.bend.at(-1)! ? 1 : between1(r.bend, r.steer, bend));
  return {
    rows,
    /** steering input for a bend (1/m, + right) */
    steerFor: (speed: number, bend: number): number => Math.sign(bend) * between(speed, (r) => steerOf(r, Math.abs(bend))),
    /** the bend a steering ends in, and how long (s) the car takes to get there */
    bendFor: (speed: number, steer: number): number => Math.sign(steer) * between(speed, (r) => between1(r.steer, r.bend, Math.abs(steer))),
    /** the steering that turns the front wheels to an angle (rad) */
    steerTo: (speed: number, angle: number): number => Math.sign(angle) * between(speed, (r) => (Math.abs(angle) > r.wheel.at(-1)! ? 1 : between1(r.wheel, r.steer, Math.abs(angle)))),
    lag: (speed: number): number => between(speed, (r) => r.lag),
    /** most lateral acceleration (m/s²) */
    most: (speed: number): number => between(speed, (r) => r.most),
    /** the most of a pedal that is of use at a speed, straight on */
    foot: (speed: number, pedal: 'throttle' | 'brake'): number => between1(rows.map((r) => r.speed), foot[pedal].map((x) => x.level), speed),
    /** how hard it brakes straight on (m/s²) */
    stop: (speed: number): number => between1(rows.map((r) => r.speed), foot.brake.map((x) => x.pull), speed),
    /** yaw rate (rad/s) a full share of steering is worth, near the middle */
    gain: (speed: number): number => between(speed, (r) => r.speed / Math.max(1e-3, steerOf(r, 0.4 * r.bend.at(-1)!) / (0.4 * r.bend.at(-1)!))),
    /** speed (m/s) at which a radius (m) takes `share` of the most */
    speedFor(radius: number, share: number): number {
      let v = 30;
      for (let i = 0; i < 40; i++) v = 0.5 * (v + Math.sqrt(share * this.most(v) * radius));
      return v;
    },
  };
}
