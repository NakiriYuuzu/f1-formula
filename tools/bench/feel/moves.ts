/**
 * The manoeuvres of vehicle testing on an endless flat field, by the names of their standards, on the game's own physics
 * step. What is measured is what a player feels: how soon the car answers, how far it swings past, how it settles, how
 * roughly it is thrown about, and how long he has between the first slide and the spin.
 */
import { byHand, keep, play, type Take } from './chain';
import { Cockpit, HANDS, type Device, type Hand } from './cockpit';
import { Driver, SPIN, save, type Course } from './driver';
import { decay, dice, maxAbs, mean, quantile, rate, restless, reversals, rms, seedOf, smooth, tone } from './signal';
import { LIKED_G, cruise, type Skill } from './skill';
import { CONDITIONS, control, DEG, G, type Condition, type Pad, type Preset, type Reading, type Tree } from './tree';

export const SPEEDS = [90, 150, 220, 290] as const;

const settle = (tree: Tree, pad: Pad, seconds = 0.6) => {
  const gas = cruise(pad.kmh / 3.6);
  for (let i = 0; i < seconds / tree.DT; i++) pad.step(control(gas(pad.phys.speed, tree.DT), 0, 0));
  return gas;
};
/** Roughness of the turning (rad/s³) and of the sideways push (m/s³): 99 % of the time below, and the worst. */
function roughness(log: readonly Reading[], dt: number) {
  const yaw = rate(rate(log.map((r) => r.r), dt), dt), side = rate(log.map((r) => r.ay), dt);
  return {
    yawAcc: maxAbs(rate(log.map((r) => r.r), dt)), yawJerk: quantile(yaw, 0.99), yawJerkMax: maxAbs(yaw),
    sideJerk: quantile(side, 0.99), sideJerkMax: maxAbs(side),
  };
}
const spinAt = (log: readonly Reading[]): number | null => log.find((r) => Math.abs(r.beta) > SPIN)?.t ?? null;

/** ISO 7401 step input: the stick goes over at once to the steering of half the grip (or a key is held to the stop). */
export function step(tree: Tree, preset: Preset, skill: Skill, kmh: number, by: 'half' | 'keys') {
  const pad = new tree.Pad(preset, kmh, 'dry', null, 'medium'), gas = settle(tree, pad), { DT } = tree;
  const v = kmh / 3.6, half = skill.steerFor(v, (0.5 * skill.most(v)) / (v * v)), log: Reading[] = [];
  const cockpit = new Cockpit(tree, 'keys', dice(1));
  if (by === 'keys') cockpit.core.keyDown('KeyD');
  const read = (steer: number) => log.push(pad.step(control(gas(pad.phys.speed, DT), 0, steer)));
  if (by === 'half') for (let i = 0; i < 2 / DT; i++) read(half);
  else for (let i = 0; i < 2 * 60; i++) cockpit.core.update(1 / 60, []), cockpit.core.setVehicleSpeed?.(0, pad.phys.speed), read(cockpit.core.getControl(0).steer), read(cockpit.core.getControl(0).steer);
  const last = log.slice(Math.round(1.2 / DT));
  const answer = (f: (r: Reading) => number) => {
    const end = mean(last.map(f)), xs = log.map((r) => f(r) / end);
    const peak = Math.max(...xs);
    return { t90: (xs.findIndex((x) => x >= 0.9) + 1) * DT, over: peak - 1, settled: (xs.findLastIndex((x) => Math.abs(x - 1) > 0.05) + 1) * DT };
  };
  return { yaw: answer((r) => r.r), side: answer((r) => r.r * r.speed), ...roughness(log, DT), slip: maxAbs(log.map((r) => r.beta)) * DEG, spin: spinAt(log) };
}

/** ISO 7401 sinusoidal input, continuous: how far the car lags behind the hand (ms) and whether it swings up at a rhythm. */
export function sine(tree: Tree, preset: Preset, skill: Skill, kmh: number, hz: number) {
  const pad = new tree.Pad(preset, kmh, 'dry', null, 'medium'), gas = settle(tree, pad), { DT } = tree;
  const v = kmh / 3.6, size = skill.steerFor(v, (0.35 * skill.most(v)) / (v * v));
  const period = Math.round(1 / hz / DT), log: Reading[] = [], hand: number[] = [];
  for (let i = 0; i < 4 * period; i++) {
    const steer = size * Math.sin((2 * Math.PI * i) / period);
    const at = pad.step(control(gas(pad.phys.speed, DT), 0, steer));
    if (i >= 2 * period) { log.push(at); hand.push(steer); }
  }
  const f = 1 / (period * DT), input = tone(hand, DT, f);
  const lag = (g: (r: Reading) => number) => {
    const out = tone(log.map(g), DT, f);
    let phase = input.phase - out.phase;
    while (phase < -0.5) phase += 2 * Math.PI;
    return { ms: (1000 * phase) / (2 * Math.PI * f), gain: out.size / input.size };
  };
  return { yaw: lag((r) => r.r), side: lag((r) => r.ay) };
}

/** The car's own swing: turned by a small push, wheel held still (free-steer damping). `share`: of the most it can corner. */
export function swing(tree: Tree, preset: Preset, skill: Skill, kmh: number, share: number) {
  const { DT } = tree, v = kmh / 3.6, pad = new tree.Pad(preset, kmh, 'dry', null, 'medium'), gas = settle(tree, pad);
  const steer = share ? skill.steerFor(v, (share * skill.most(v)) / (v * v)) : 0;
  for (let i = 0; i < 2 / DT; i++) pad.step(control(gas(pad.phys.speed, DT), 0, steer * Math.min(1, i * DT)));
  const throttle = gas(pad.phys.speed, DT), pushed = pad.fork(), xs: number[] = [];
  pushed.phys.yawRate -= 0.05;
  for (let i = 0; i < 0.9 / DT; i++) {
    const a = pad.step(control(throttle, 0, steer)), b = pushed.step(control(throttle, 0, steer));
    if (i % 2 === 0) xs.push(b.r - a.r);
  }
  const top = maxAbs(xs);
  return { ...decay(xs, 2 * DT), gone: (xs.findLastIndex((x) => Math.abs(x) > 0.1 * top) + 1) * 2 * DT };
}

/** Left, right, left, right on two keys (or the stick thrown over), half a second each, at a frame rate: the player's complaint. */
export function weave(tree: Tree, preset: Preset, kmh: number, device: Device, fps: number) {
  const pad = new tree.Pad(preset, kmh, 'dry', null, 'medium'), { DT } = tree, gas = settle(tree, pad);
  const cockpit = new Cockpit(tree, device, dice(7)), log: Reading[] = [], wheel: number[] = [];
  let jump = 0, was = 0;
  while (cockpit.t < 5) {
    const way = Math.floor(cockpit.t / 0.5) % 2 ? 1 : -1;
    cockpit.frame(1 / fps, pad.phys.speed, { steer: way, throttle: 0, brake: 0 }, (input) => {
      jump = Math.max(jump, Math.abs(input.steer - was));
      was = input.steer;
      log.push(pad.step(control(gas(pad.phys.speed, DT), 0, input.steer)));
      wheel.push(pad.phys.steerAngle);
    });
  }
  return { ...roughness(log, DT), jump, slip: maxAbs(log.map((r) => r.beta)) * DEG, spin: spinAt(log), g: maxAbs(log.map((r) => r.r * r.speed)) / G };
}

/** Half the lock held by tapping a key, as every key player holds a bend: how much of it comes through as a shake. */
export function tapped(tree: Tree, preset: Preset, skill: Skill, kmh: number, fps = 60) {
  const pad = new tree.Pad(preset, kmh, 'dry', null, 'medium'), { DT } = tree, gas = settle(tree, pad), v = kmh / 3.6;
  const cockpit = new Cockpit(tree, 'keys', dice(7)), log: Reading[] = [], steer = skill.steerFor(v, (0.6 * skill.most(v)) / (v * v));
  while (cockpit.t < 4) cockpit.frame(1 / fps, pad.phys.speed, { steer, throttle: 0, brake: 0 }, (input) => log.push(pad.step(control(gas(pad.phys.speed, DT), 0, input.steer))));
  const held = log.slice(Math.round(1.5 / DT)), r = held.map((x) => x.r), avg = mean(r);
  return { ...roughness(held, DT), ripple: (Math.max(...r) - Math.min(...r)) / Math.abs(avg) };
}

/** The key of the other side after one held for `hold` seconds: how long (s) until the car runs straight, and until it turns half as fast as it can the other way. */
export function flip(tree: Tree, kmh: number, hold: number) {
  const { key, states } = play(tree, kmh, hold + 1.5, (t) => (t < hold ? 1 : -1)), from = key.indexOf(-1), half = (0.5 * LIKED_G[kmh] * G) / (kmh / 3.6);
  const after = (r: number) => (states.findIndex((s, i) => i >= from && s.r <= r) - from) * tree.DT;
  return { straight: after(0), other: after(-half) };
}

/**
 * Left, right, left, right, each key held for as long as the other but for the error of a hand: where the car goes should
 * not hang on that error. How far the heading strays (deg, rms), the swings of a beat taken out.
 */
export function wander(tree: Tree, kmh: number, changes: number, seed: number): number {
  const { DT } = tree, { states } = play(tree, kmh, 5, byHand(changes, seed));
  return rms(smooth(states.slice(Math.round(1 / DT)).map((s) => s.yaw * DEG), DT, 0.35));
}

/**
 * A bend held by tapping, by one of many people on keys: `share` of the grip, the same bend for every tree. He has found
 * the steering it takes and only trims it slowly, so that what sways is the taps and not his own watching of the road (the
 * driver of driver.ts sways by himself in a long bend, without any keys). `fast`: turning to and fro (deg/s); `want`: the
 * turning (rad/s) of the bend. (`tapped` holds a share of the steering, which is another bend in every tree.)
 */
export function held(tree: Tree, skill: Skill, kmh: number, share: number, hand: Hand) {
  const { DT } = tree, v = kmh / 3.6, want = (share * LIKED_G[kmh] * G) / v, gain = skill.gain(v), take: Take = { key: [], states: [] };
  const pad = new tree.Pad('intermediate', kmh, 'dry', null, 'medium'), gas = settle(tree, pad), cockpit = new Cockpit(tree, 'keys', dice(7), hand);
  let steer = skill.steerFor(v, want / v);
  while (cockpit.t < 7) cockpit.frame(1 / 60, pad.phys.speed, { steer, throttle: 0, brake: 0 }, (input) => {
    const at = pad.step(control(gas(pad.phys.speed, DT), 0, input.steer));
    keep(take, cockpit, pad.phys, DT);
    if (cockpit.t > 0.5) steer = Math.max(0, Math.min(1, steer + (((want - at.r) / gain) * DT) / 1.2));
  });
  return { fast: restless(take.states.slice(Math.round(HELD_FROM / DT)).map((s) => s.r * DEG), DT), take, want };
}
/** Seconds until he has found the steering of the bend. */
export const HELD_FROM = 3;

/** One short tap of a key (0.1 s) on the straight: how much the car makes of it, and when. A numb car answers late and little. */
export function tap(tree: Tree, preset: Preset, kmh: number, fps = 60) {
  const pad = new tree.Pad(preset, kmh, 'dry', null, 'medium'), { DT } = tree, gas = settle(tree, pad), start = pad.read().yaw;
  const cockpit = new Cockpit(tree, 'keys', dice(7)), log: Reading[] = [];
  while (cockpit.t < 1.5) cockpit.frame(1 / fps, pad.phys.speed, { steer: cockpit.t < 0.1 - 1e-6 ? 1 : 0, throttle: 0, brake: 0 }, (input) => log.push(pad.step(control(gas(pad.phys.speed, DT), 0, input.steer))));
  const r = log.map((x) => x.r), peak = Math.max(...r);
  return { peak: peak * DEG, half: (r.findIndex((x) => x >= 0.5 * peak) + 1) * DT, gone: (r.findLastIndex((x) => Math.abs(x) > 0.1 * peak) + 1) * DT, turned: (start - log.at(-1)!.yaw) * DEG };
}

/** Turns of the yaw rate to the other side by more than a share of its peak, the largest of them, and when it is over. */
function sway(log: readonly Reading[], peak: number, dt: number) {
  let swings = 0, side = Math.sign(log[0].r), last = 0, back = 0;
  log.forEach(({ r }, i) => {
    if (r * log[0].r < 0) back = Math.max(back, Math.abs(r) / peak);
    if (Math.abs(r) < 0.05 * peak) return;
    last = i + 1;
    if (Math.sign(r) !== side) { swings++; side = Math.sign(r); }
  });
  return { swings, back, settled: last * dt };
}

/** The key held to the stop for `hold` seconds, then let go: the car must come out of it by itself, without swaying. */
export function release(tree: Tree, preset: Preset, kmh: number, hold: number, throttle: 'hold' | 'full') {
  const pad = new tree.Pad(preset, kmh, 'dry', null, 'medium'), { DT } = tree, gas = settle(tree, pad);
  const cockpit = new Cockpit(tree, 'keys', dice(7)), log: Reading[] = [];
  let peak = 0, yaw = 0;
  while (cockpit.t < hold + 3) {
    const held = cockpit.t < hold - 1e-6;
    cockpit.frame(1 / 60, pad.phys.speed, { steer: held ? 1 : 0, throttle: 0, brake: 0 }, (input) => {
      const at = pad.step(control(throttle === 'full' ? 1 : gas(pad.phys.speed, DT), 0, input.steer));
      if (held) { peak = Math.abs(at.r); yaw = at.yaw; } else log.push(at);
    });
  }
  // what the nose still turns after the key is up: a player learns that first
  return { ...sway(log, Math.max(peak, 0.05), DT), slip: maxAbs(log.map((x) => x.beta)) * DEG, runs: log.at(-1)!.yaw - yaw };
}

/** Foot flat in the rain, a key down for `hold` seconds, then let go: how long (s) the car goes on turning, how far its rear tyres slide aside at most (share of their peak), and when it has turned round. */
export function flatOut(tree: Tree, preset: Preset, kmh: number, hold: number, condition: Condition = 'rain') {
  const pad = new tree.Pad(preset, kmh, condition), { DT } = tree, log: Reading[] = [];
  for (let i = 0; i < 0.5 / DT; i++) pad.step(control(1, 0, 0));
  const cockpit = new Cockpit(tree, 'keys', dice(7));
  while (cockpit.t < hold + 3) cockpit.frame(1 / 60, pad.phys.speed, { steer: cockpit.t < hold - 1e-6 ? 1 : 0, throttle: 0, brake: 0 }, (input) => log.push(pad.step(control(1, 0, input.steer))));
  return { runs: Math.max(0, (log.findLastIndex((x) => Math.abs(x.r) > 0.02) + 1) * DT - hold), rear: maxAbs(log.map((x) => x.rear)) / tree.peak(pad.spec), spin: spinAt(log) };
}

/**
 * How he does it: closes the gap at this rate (1/s), leaves alone what is smaller than this (rad), looks this far ahead
 * (s). Tuned once on the original game, whose cars its players held straight: there he is straight after 0.5 to 0.8 s
 * with 0.5 to 0.8 swings at every speed. Do not tune it to another tree.
 */
export const PLAYER = { close: 3, near: 0.025, ahead: 0.1 };
/**
 * The same with a player: he lets go when the nose will come to rest `miss` (rad) short of the road ahead, or beyond it,
 * and taps it straight. He sees the nose and how fast it turns 0.2 s late and steers against what is left, without
 * knowing what the car still has in store: a car that answers late sways under him.
 */
export function straighten(tree: Tree, preset: Preset, skill: Skill, kmh: number, hold: number, throttle: 'hold' | 'full', miss: number) {
  const pad = new tree.Pad(preset, kmh, 'dry', null, 'medium'), { DT } = tree, gas = settle(tree, pad), late = HANDS.keys.reaction;
  const cockpit = new Cockpit(tree, 'keys', dice(7)), log: Reading[] = [], seen: Reading[] = [], { runs } = release(tree, preset, kmh, hold, throttle);
  let peak = 0, road = 0, taps = 0, was = 0;
  while (cockpit.t < hold + 5 && !(log.length && Math.abs(log.at(-1)!.beta) > SPIN)) {
    const held = cockpit.t < hold - 1e-6;
    seen.push(pad.read());
    const now = seen[Math.max(0, seen.length - 1 - Math.round(late * 60))];
    const left = now.yaw - now.r * PLAYER.ahead - road; // + = the nose will point too far to the left
    const steer = held ? 1 : Math.abs(left) < PLAYER.near ? 0 : Math.sign(left) * Math.min(1, Math.max(0.13, (PLAYER.close * Math.abs(left)) / skill.gain(now.speed)));
    cockpit.frame(1 / 60, pad.phys.speed, { steer, throttle: 0, brake: 0 }, (input) => {
      const at = pad.step(control(throttle === 'full' ? 1 : gas(pad.phys.speed, DT), 0, input.steer));
      if (held) { peak = Math.abs(at.r); road = at.yaw + runs + miss; } else log.push(at);
    });
    const key = cockpit.key;
    if (!held && key !== was && key !== 0) taps++;
    was = key;
  }
  const straight = log.findLastIndex((x) => Math.abs(x.yaw - road) > 0.03 || Math.abs(x.r) > 0.06) + 1;
  return { ...sway(log, Math.max(peak, 0.05), DT), straight: straight * DT, taps, spin: spinAt(log) !== null };
}

/** Foot down out of a bend, up through the gears, the steering held: the largest blows in a single step, along (m/s²) and to the nose (rad/s²). */
export function pull(tree: Tree, preset: Preset, skill: Skill, kmh: number) {
  const pad = new tree.Pad(preset, kmh, 'dry', null, 'medium'), { DT } = tree, gas = settle(tree, pad), v = kmh / 3.6, log: Reading[] = [];
  const steer = skill.steerFor(v, (0.5 * skill.most(v)) / (v * v));
  for (let i = 0; i < 0.8 / DT; i++) pad.step(control(gas(pad.phys.speed, DT), 0, steer));
  // (the pedal goes down like a key does, not at a stroke)
  for (let i = 0; i < 3 / DT; i++) log.push(pad.step(control(Math.min(1, 0.3 + i * DT * 4), 0, steer)));
  const blow = (xs: number[]) => maxAbs(xs.slice(1).map((x, i) => x - xs[i]));
  return { along: blow(rate(log.map((x) => x.speed), DT)), yaw: blow(rate(log.map((x) => x.r), DT)), spin: spinAt(log) };
}

/**
 * The brake in a steady bend, and one tap: the steering eased by a fifth for a tenth of a second. How much the front wheels
 * still go to and fro by themselves when the tap is over (deg, rms), faster than ten times a second. The steering wheel and
 * the hands in the cockpit show nine times as much.
 */
export function shake(tree: Tree, kmh: number, brake: number, steer: number): number {
  const pad = new tree.Pad('intermediate', kmh, 'dry', null, 'medium'), { DT } = tree, gas = settle(tree, pad), wheel: number[] = [];
  for (let i = 0; i < 1.2 / DT; i++) pad.step(control(gas(pad.phys.speed, DT), 0, steer * Math.min(1, (i * DT) / 0.3)));
  for (let i = 0; i < 0.68 / DT; i++) {
    const t = i * DT, tap = t >= 0.2 && t < 0.3 ? 0.2 : 0;
    wheel.push(pad.step(control(0, brake * Math.min(1, t * 8), steer - tap)).wheel * DEG);
  }
  return restless(wheel.slice(Math.round(0.38 / DT)), DT, 0.02);
}

// ───────────── in a turn: ISO 7975 (brake), ISO 9816 (lift off), power on, a kerb, a wet patch ─────────────

export type Upset = 'lift' | 'brake' | 'trail' | 'power' | 'kerb' | 'patch';
/** radius (m) of the bend and the share of the most the car holds in it when it happens */
export const UPSETS: Record<Upset, { radius: number; share: number }> = {
  lift: { radius: 130, share: 0.95 },
  brake: { radius: 80, share: 0.85 },
  trail: { radius: 80, share: 0.95 },
  power: { radius: 25, share: 0.85 },
  kerb: { radius: 80, share: 0.9 },
  patch: { radius: 80, share: 0.85 },
};
const PEDALS: Record<Upset, ((held: number) => [number, number]) | null> = {
  lift: () => [0, 0], brake: () => [0, 1], trail: () => [0, 0.35], power: () => [1, 0], kerb: null, patch: null,
};
const HAPPENS = 4, WATCH = 3;

export async function upsets(tree: Tree) {
  const [route, raceEnv] = await Promise.all([tree.maybe('supernova/circuit/route'), tree.maybe('race/env')]);
  const kerbRise = route?.kerbRise ?? ((d: number, w: number) => (d <= 0 || d >= w ? 0 : 0.05 * Math.min(d / w / 0.35, (1 - d / w) / 0.65)));

  /** The car on its circle (steered and driven by an instrument), then what happens to it with the wheel held still. */
  function turn(preset: Preset, skill: Skill, upset: Upset, condition: Condition = 'dry') {
    const { radius, share } = UPSETS[upset], { DT } = tree;
    const v = skill.speedFor(radius, share), pad = new tree.Pad(preset, v * 3.6, condition, null, condition === 'dry' ? 'medium' : undefined);
    const gas = cruise(v);
    let extra = 0, steer = 0, throttle = 0;
    for (let i = 0; i < HAPPENS / DT; i++) {
      const wind = Math.min(1, (i * DT) / 1.2), bend = (wind / radius);
      if (wind === 1) extra += (bend - pad.read().r / pad.phys.speed) * radius * 0.4 * DT;
      steer = Math.max(-1, Math.min(1, skill.steerFor(pad.phys.speed, bend) + Math.max(-0.3, Math.min(0.3, extra))));
      throttle = gas(pad.phys.speed, DT);
      pad.step(control(throttle, 0, steer));
    }
    const start = pad.read(), held = { steer, throttle };
    // the circle it is on: centre to its right
    const path = start.yaw - start.beta, cx = start.x - Math.cos(path) * radius, cz = start.z + Math.sin(path) * radius;
    const wet = CONDITIONS[condition].wetness, half = pad.spec.trackWidth / 2;
    const angleOf = (x: number, z: number) => {
      const a = Math.atan2(x - cx, z - cz) - Math.atan2(start.x - cx, start.z - cz);
      return -Math.atan2(Math.sin(a), Math.cos(a)) * radius;
    };
    if (upset === 'patch') pad.road = (x, z) => { const s = angleOf(x, z); return { surface: 'asphalt', height: 0, wet: s > 5 && s < 13 ? 0.45 : wet }; };
    if (upset === 'kerb') pad.road = (x, z) => {
      // the inner wheels run up a kerb 1.2 m wide, for 25 m
      const s = angleOf(x, z), wide = 1.2 * Math.max(0, Math.min(1, (s - 5) / 5, (30 - s) / 5)), d = radius - half + 0.4 - Math.hypot(x - cx, z - cz);
      if (d <= 0 || d >= wide) return { surface: 'asphalt', height: 0, wet };
      return { surface: 'kerb', height: kerbRise(d, wide) * (1 + (raceEnv?.kerbTeeth?.(s, Math.max(1e-3, pad.phys.speed * DT)) ?? 0)), wet };
    };
    return { pad, held, start, radius, v };
  }

  function run(preset: Preset, skill: Skill, upset: Upset, condition: Condition = 'dry') {
    const { pad, held, start, radius } = turn(preset, skill, upset, condition), { DT } = tree;
    const feet = PEDALS[upset]?.(held.throttle) ?? [held.throttle, 0], input = control(feet[0], feet[1], held.steer);
    const log: Reading[] = [], forks: { t: number; pad: Pad }[] = [], peak = tree.peak(pad.spec);
    for (let i = 0; i < WATCH / DT; i++) {
      if (i % 6 === 0) forks.push({ t: i * DT, pad: pad.fork() });
      log.push(pad.step(input));
      if (Math.abs(log.at(-1)!.beta) > 1.2 || pad.phys.speed < 5) break;
    }
    const t0 = start.t, spin = spinAt(log);
    // it turns in (+) or runs wide (-) against its circle: yaw rate over that of the same circle at the speed it still has (ISO 9816)
    const swerve = log.slice(0, Math.round(1.5 / DT)).map((r) => (r.r * radius) / Math.max(5, r.speed) - 1);
    const tuck = swerve.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0);
    const slideAt = log.find((r) => Math.abs(r.rear) > peak)?.t ?? null;
    const slip = maxAbs(log.map((r) => r.beta)) * DEG;
    const base = { v: start.speed * 3.6, tuck, slip, ...roughness(log, DT), spin: spin === null ? null : spin - t0 };
    if (spin === null || slideAt === null) return { ...base, warning: null, keys: true, pad: true };
    // the last moment from which a perfect hand still catches it, and whether real ones do
    let last = 0;
    for (const f of forks) if (catches(skill, f.pad.fork(), 'pad', 0)) last = f.t;
    const caught = (device: Device) => {
      const from = forks.findLast((f) => f.t <= slideAt - t0 + HANDS[device].reaction + 1e-9)!;
      return catches(skill, from.pad.fork(), device, HANDS[device].reaction);
    };
    return { ...base, warning: last - (slideAt - t0), keys: caught('keys'), pad: caught('pad') };
  }

  /** Pedals up and a normal correction, seen `late` seconds late: straight again within three seconds, never round. */
  function catches(skill: Skill, pad: Pad, device: Device, late: number): boolean {
    const cockpit = new Cockpit(tree, device, dice(3)), past: Reading[] = [];
    let calm = 0;
    while (cockpit.t < WATCH) {
      past.push(pad.read());
      const seen = past[Math.max(0, past.length - 1 - Math.round(late * 60))];
      const wish = save(skill, pad.phys.speed, seen.beta, seen.r);
      cockpit.frame(1 / 60, pad.phys.speed, wish, (input) => pad.step(input));
      const at = pad.read();
      if (Math.abs(at.beta) > SPIN) return false;
      calm = Math.abs(at.beta) < 0.07 && Math.abs(at.r) < 0.35 ? calm + 1 : 0;
      if (calm > 15 || at.speed < 6) return true;
    }
    return Math.abs(pad.read().beta) < 0.2;
  }

  return run;
}

// ───────────── ISO 3888-1: the double lane change ─────────────

/**
 * Lanes of ISO 3888-1 (length, width as a multiple of the car's plus a margin, offset), the gaps between them stretched
 * with the speed over its 80 km/h, so that a fast car has the same time. He drives a smooth path through the middles.
 */
export function laneChange(tree: Tree, preset: Preset, skill: Skill, kmh: number, device: Device, seed: string, hand?: Hand) {
  const k = kmh / 80, w = 2, lanes = [
    { from: 0, to: 15 * k, at: 0, wide: 1.1 * w + 0.25 },
    { from: 45 * k, to: 70 * k, at: -3.5, wide: 1.2 * w + 0.25 },
    { from: 95 * k, to: 125 * k, at: 0, wide: 1.3 * w + 0.25 },
  ];
  const line = (s: number): number => {
    for (const [a, b] of [[lanes[0], lanes[1]], [lanes[1], lanes[2]]]) {
      if (s <= a.to) return a.at;
      if (s < b.from) { const u = (s - a.to) / (b.from - a.to); return a.at + (b.at - a.at) * (u * u * u * (10 - 15 * u + 6 * u * u)); }
    }
    return 0;
  };
  const run = 40 * k, course: Course = { place: (_x, z) => z - run, aim: (s) => ({ x: -line(s), z: s + run }), pace: () => kmh / 3.6 };
  const pad = new tree.Pad(preset, kmh, 'dry', null, 'medium'), rng = dice(seedOf(seed)), cockpit = new Cockpit(tree, device, rng, hand);
  const driver = new Driver(tree, pad.spec, skill, preset, cockpit, rng, (hand ?? HANDS[device]).reaction, 0.05, 0), log: Reading[] = [];
  let hit = 0, off = 0, n = 0;
  while (cockpit.t < 12) {
    const wish = driver.think(pad.read(), 1 / 60, course);
    cockpit.frame(1 / 60, pad.phys.speed, wish, (input) => log.push(pad.step(input)));
    const at = pad.read(), s = at.z - run;
    off += (-at.x - line(s)) ** 2;
    n++;
    // a corner of the car beyond the cones
    const lane = lanes.find((l) => s >= l.from && s <= l.to);
    if (lane) hit = Math.max(hit, Math.abs(-at.x - lane.at) + w / 2 + Math.abs(at.yaw) * 2.8 - lane.wide / 2);
    if (s > 125 * k + 20 || Math.abs(at.beta) > SPIN) break;
  }
  return { hit, ...roughness(log, tree.DT), slip: maxAbs(log.map((r) => r.beta)) * DEG, spin: spinAt(log) !== null, wobbles: reversals(log.map((r) => r.r), 0.1), fast: restless(log.map((r) => r.r * DEG), tree.DT), off: Math.sqrt(off / n) };
}
