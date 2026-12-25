// Pose probe: where the guest draws the other cars against where the host has them at the frame's time, in the moments
// the smoothness probe (probe.ts) does not score: a spin, grades, a wall hit, a link outage, the safety car.
// Host and one guest on the target link (LoopbackNetwork, manual clock), frames at 60 fps. Read-only; BENCH_ROOT as in
// probe.ts. Usage: bun run tools/bench/net/pose.ts [spin|height|wall|flight|outage|sc|all]
const ROOT = (process.env.BENCH_ROOT ?? new URL('../../..', import.meta.url).pathname.replace(/\/$/, '')) + '/src';
const { DEFAULT_ASSISTS, DEFAULT_RULES, DEFAULT_SETUP, SIM_DT } = await import(`${ROOT}/core/defaults`);
const { DRIVERS, TEAMS } = await import(`${ROOT}/data/teams`);
const { getLayout } = await import(`${ROOT}/data/tracks/index`);
const { computeAIInput } = await import(`${ROOT}/ai/index`);
const R = await import(`${ROOT}/race/index`);
const { HostSession } = await import(`${ROOT}/net/host`);
const { ClientSession } = await import(`${ROOT}/net/client`);
const { LoopbackNetwork } = await import(`${ROOT}/net/loopback`);
const M = await import(`${ROOT}/core/math`);
const A = await import(`${ROOT}/core/attitude`).catch(() => null);
const W = await import(`${ROOT}/race/wreck`).catch(() => null);
const T = await import(`${ROOT}/track/track`);

export const TARGET = { delayMs: 50, jitterMs: 30, loss: 0.03, retransmitMs: 260 };
const RACERS = DRIVERS.filter((d: any) => d.teamId !== '');

interface Pose { x: number; y: number; z: number; yaw: number; speed: number; yawRate: number; pitch?: number; roll?: number; lift?: number }
interface Frame { step: number; hostTime: number; time: number; cars: Map<number, any>; sc: any | null }

function config(o: { layout?: string; weather?: string; safetyCar?: string }): any {
  const ids = RACERS.slice(0, 12);
  const seats = [0, 1];
  return {
    mode: 'splitScreen', kind: 'race', layoutId: o.layout ?? 'monza', laps: 50, timeLimit: null, qualifyingLaps: 0,
    weather: o.weather ?? 'clear', dynamicWeather: false, timeOfDay: 'day', aiDifficulty: 80,
    players: seats.map((pi) => ({ playerIndex: pi, driverId: ids[pi].id, teamId: ids[pi].teamId, setup: { ...DEFAULT_SETUP }, assists: { ...DEFAULT_ASSISTS, pitAssist: true } })),
    grid: ids.map((d: any, i: number) => ({ driverId: d.id, teamId: d.teamId, playerIndex: seats.includes(i) ? i : -1, startCompound: 'medium' })),
    teams: TEAMS, drivers: RACERS, rules: { ...DEFAULT_RULES, safetyCar: o.safetyCar ?? 'off' }, seed: 21, ghost: null, objective: null,
  };
}

/** A host and one guest on the target link; the host's every step kept to look its cars up at any time. */
function session(o: { layout?: string; weather?: string; safetyCar?: string; netSeed: number; loss?: number }) {
  const cfg = config(o);
  const track = getLayout(cfg.layoutId);
  const net = new LoopbackNetwork({ ...TARGET, loss: o.loss ?? TARGET.loss, seed: o.netSeed });
  const [h, c] = net.pair();
  const world = R.createWorld(cfg, track);
  const host = new HostSession(world, track, 1, [{ playerIndex: 1, name: 'Ann', transport: h }], { now: () => net.now });
  const guest = new ClientSession(cfg, track, 1, 1, c);
  const hist: { t: number; cars: Pose[]; sc: Pose | null }[] = [];
  let steps = 0;
  const pose = (c: any, yawRate: number): Pose => ({ x: c.x, y: c.y, z: c.z, yaw: c.yaw, speed: c.speed, yawRate, pitch: c.pitch, roll: c.roll, lift: c.lift });
  return {
    track, world, guest, net,
    get steps() { return steps; },
    /** one 120 Hz step of host and guest (`before` runs on the host's world first, `after` before its events are dropped) */
    step(before?: (w: any) => void, after?: (w: any) => void): void {
      before?.(world);
      const inputs: any[] = [null, null, null, null];
      inputs[0] = computeAIInput(world, world.cars[R.getPlayerCarId(world, 0)]!, track, SIM_DT);
      host.fillInputs(inputs);
      R.stepWorld(world, track, inputs, SIM_DT);
      after?.(world);
      world.events.length = 0;
      host.afterStep();
      const f = R.buildRenderFrame(world, track);
      hist.push({ t: world.time, cars: f.cars.map((c: any) => pose(c, world.cars[c.carId].phys.yawRate)), sc: f.safetyCar ? pose(f.safetyCar, 0) : null });
      guest.step(computeAIInput(guest.world, guest.car!, track, SIM_DT));
      guest.takeEvents();
      net.advance(SIM_DT * 1000);
      steps++;
    },
    /** the guest's frame at 60 fps */
    frame(): Frame {
      const fr = guest.renderFrame(2 * SIM_DT);
      return { step: steps, hostTime: world.time, time: fr.time, cars: new Map(fr.cars.map((c: any) => [c.carId, c])), sc: fr.safetyCar };
    },
    /** car `id` (-1: the safety car) as the host had it at host time `t` */
    truth(t: number, id: number): Pose | null {
      let lo = 0;
      let hi = hist.length - 1;
      if (hi < 1 || t < hist[0]!.t || t > hist[hi]!.t) return null;
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (hist[m]!.t <= t) lo = m;
        else hi = m;
      }
      const a = id < 0 ? hist[lo]!.sc : hist[lo]!.cars[id];
      const b = id < 0 ? hist[hi]!.sc : hist[hi]!.cars[id];
      if (!a || !b) return null;
      const f = (t - hist[lo]!.t) / (hist[hi]!.t - hist[lo]!.t);
      const l = (p: number, q: number) => p + (q - p) * f;
      const near = f < 0.5 ? a : b;
      return {
        x: l(a.x, b.x), y: l(a.y, b.y), z: l(a.z, b.z), yaw: a.yaw + M.angleDiff(a.yaw, b.yaw) * f, speed: l(a.speed, b.speed), yawRate: l(a.yawRate, b.yawRate),
        pitch: near.pitch, roll: near.roll, lift: near.lift,
      };
    },
  };
}

const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b);
const pct = (xs: number[], p: number) => (xs.length ? sorted(xs)[Math.min(xs.length - 1, Math.floor(p * xs.length))]! : NaN);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const max = (xs: number[]) => (xs.length ? Math.max(...xs) : NaN);
const yawErr = (a: number, b: number) => Math.abs(M.angleDiff(a, b));
/** The angle (rad) between two attitudes. */
const turnBetween = (a: any, b: any): number => A.turnBetween(a, b);
/** How far a frame's step is off the car's drawn speed × the frame's host time step (smooth motion: millimetres). */
const jumpOf = (c: any, p: any, dt: number) => Math.abs(Math.hypot(c.x - p.x, c.z - p.z) - ((c.speed + p.speed) / 2) * dt);

/**
 * A scene is something done to one car. Where a seeded race has such a car at such a second depends on every change of
 * the physics, so a scene is looked for by what has to happen in it: at each moment the act is tried on a copy of the
 * host's race, and the first car that goes on as wanted gets it in the race itself. Only the host is asked, never the
 * guest's picture, and a scene the race then plays differently is left out.
 */
export type Act = (world: any, car: any) => boolean | void;

/** What the car did after the act, as the host has it (times in s after it). */
export interface Played {
  /** its contacts with cars, and with all else: a barrier, or the ground it comes down on off its wheels */
  blows: number[];
  cars: number[];
  wrecked: boolean;
  /** it has been on its roof; the highest it was over the road (m) */
  over: boolean;
  highest: number;
  /** driving on its wheels at the end, right way up (if only as a wreck), or upside down */
  standing: boolean;
  upright: boolean;
  upturned: boolean;
  /** how long its nose turned (over 1 rad/s), and how long it was slow and barely turned */
  spinning: number;
  slow: number;
}

/** Slow and barely turning. */
const still = (speed: number, yawRate: number): boolean => speed < 3 && Math.abs(yawRate) < 0.2;
const nothing = (): Played => ({ blows: [], cars: [], wrecked: false, over: false, highest: 0, standing: true, upright: true, upturned: false, spinning: 0, slow: 0 });

function note(p: Played, w: any, id: number, t: number): void {
  for (const e of w.events) {
    if (e.type === 'collision' && (e.carId === id || e.otherCarId === id)) (e.otherCarId === null ? p.blows : p.cars).push(t);
  }
  const c = w.cars[id].phys;
  const wreck = c.internal.wreck;
  p.wrecked ||= !!wreck;
  p.over ||= !!wreck?.over;
  p.highest = Math.max(p.highest, wreck?.lift ?? 0);
  p.standing = !wreck;
  p.upright = A.uprightness(c) > 0.97;
  p.upturned = !!wreck && A.uprightness(c) < 0;
  if (Math.abs(c.yawRate) > 1) p.spinning += SIM_DT;
  if (still(c.speed, c.yawRate)) p.slow += SIM_DT;
}

/** What has to happen in a scene, looked at when it is over, and what must not happen in it at any time. */
export interface Wish {
  want: (p: Played) => boolean;
  not: (p: Played) => boolean;
}

/** The act on a copy of the race, every car driven by the AI: does the car go on as wanted? */
function rehearse(s: ReturnType<typeof session>, id: number, { act, secs, want, not }: Wish & { act: Act; secs: number }): boolean {
  const w = structuredClone(s.world);
  if (act(w, w.cars[id]) === false) return false;
  const p = nothing();
  for (let t = SIM_DT; t < secs; t += SIM_DT) {
    const drive = (seat: number) => computeAIInput(w, w.cars[R.getPlayerCarId(w, seat)]!, s.track, SIM_DT);
    R.stepWorld(w, s.track, [drive(0), drive(1), null, null], SIM_DT);
    note(p, w, id, t);
    w.events.length = 0;
    if (not(p)) return false;
  }
  return want(p);
}

export interface Scene {
  id: number;
  /** host time (s) of the act and the car's speed (m/s) at it */
  at: number;
  speed: number;
  played: Played;
  frames: Frame[];
}

/**
 * `count` scenes of `secs` s, one after the other in one race: the act on a running AI car (`own`: the guest's) at
 * `from` to `to` m/s, no car twice.
 */
export function scenes(o: Wish & { netSeed: number; act: Act; count: number; secs: number; from: number; to?: number; own?: boolean; loss?: number }): { s: ReturnType<typeof session>; list: Scene[] } {
  const s = session(o);
  const list: Scene[] = [];
  const had = new Set<number>();
  let now: Scene | null = null;
  let look = 14;
  while (list.length < o.count && s.world.time < SEARCH) {
    s.step((w) => {
      if (now || w.time < look) return;
      look += 1;
      for (const c of w.cars) {
        if ((o.own ? c.playerIndex !== 1 : c.playerIndex !== -1) || had.has(c.id) || c.status !== 'running' || c.pit.phase !== 'none' || c.ai.crashTimer > 0 || c.phys.speed <= o.from || c.phys.speed > (o.to ?? Infinity)) continue;
        if (!rehearse(s, c.id, o)) continue;
        if (!o.own) had.add(c.id);
        now = { id: c.id, at: w.time, speed: c.phys.speed, played: nothing(), frames: [] };
        o.act(w, c);
        return;
      }
    }, (w) => { if (now) note(now.played, w, now.id, w.time - now.at); });
    if (s.steps % 2 === 0 && s.world.time >= 12) {
      const f = s.frame();
      (now as Scene | null)?.frames.push(f);
    }
    const done = now as Scene | null;
    if (!done || s.world.time < done.at + o.secs) continue;
    if (o.want(done.played) && !o.not(done.played)) list.push(done);
    now = null;
    look = s.world.time + 1;
  }
  return { s, list };
}

/** Host time (s) at which the search for scenes ends: what a race does not have by then it is not going to have. */
const SEARCH = 240;

const alone = (p: Played): boolean => p.cars.length === 0;
/** A spin on open road, touching nothing, that ends slow. */
export const OPEN_ROAD: Wish = { not: (p) => !alone(p) || p.blows.length > 0, want: (p) => p.spinning > 0.7 && p.slow > 0.3 };
/** A spin that ends at a barrier or goes along it, on its wheels, and one that ends there as a wreck. */
export const ALONG_BARRIER: Wish = { not: (p) => !alone(p) || p.wrecked, want: (p) => p.spinning > 0.7 && p.blows.length > 0 };
export const WRECKED: Wish = { not: (p) => !alone(p), want: (p) => p.spinning > 0.7 && p.blows.length > 0 && p.wrecked };
/** Straight into the barrier. */
export const INTO_BARRIER: Wish = { not: (p) => !alone(p), want: (p) => p.blows.length > 0 };
/** Up and down again onto its wheels, and on: one that turns quickly for longer than a landing takes is a spin's scene. */
export const HOP: Wish = { not: (p) => !alone(p) || p.blows.length > 0 || p.over || p.spinning > 0.3, want: (p) => p.highest > 0.3 && p.standing };
/** Over in the air and down onto its roof, on which it comes to rest: no more than one blow after the landing. */
export const OVER: Wish = { not: (p) => !alone(p) || p.blows.length > 2, want: (p) => p.highest > 1.5 && p.upturned };
/** Once round in the air and down onto its wheels again: that is its one blow (a barrier after it turns it in a step no guest can foresee). */
export const ROUND: Wish = { not: (p) => !alone(p) || p.blows.length > 1, want: (p) => p.over && p.upright };

/** A random crash (race/control.ts startSpin, replicated): the nose snaps round, the path veers to the nearer edge. */
export const spinAct: Act = (_w, c) => {
  const p = c.phys;
  const toward = p.lateral >= 0 ? 1 : -1;
  p.yaw = M.wrapAngle(p.yaw + 0.55);
  p.yawRate = 2.4;
  const v = Math.hypot(p.vx, p.vz);
  const rx = M.rightX(p.yaw);
  const rz = M.rightZ(p.yaw);
  p.vx = p.vx * Math.cos(0.22) + rx * v * Math.sin(0.22) * toward;
  p.vz = p.vz * Math.cos(0.22) + rz * v * Math.sin(0.22) * toward;
  c.ai.crashTimer = 5;
};

/** Turned `angle` rad toward the nearer barrier, heading and velocity both. */
export const wallAct = (angle: number): Act => (_w, c) => {
  const p = c.phys;
  p.yaw = M.wrapAngle(p.yaw - (p.lateral >= 0 ? 1 : -1) * angle);
  p.vx = M.forwardX(p.yaw) * p.speed;
  p.vz = M.forwardZ(p.yaw) * p.speed;
  p.yawRate = 0;
};

/** Its front left wheel climbs a tyre (race/wreck.ts) with `impulse` N·s. */
export const climbAct = (impulse: number): Act => (w, c) => W.climbed(w, c, 0, impulse);

/** … and it is thrown up hard enough to turn over in the air: `up` m/s, rolling to its right at `roll` rad/s. */
export const rollAct = (up: number, roll: number): Act => (w, c) => {
  if (!W.climbed(w, c, 0, 1500)) return false;
  const { phys: p } = c;
  Object.assign(p.internal.wreck, { vy: up, wx: roll * M.forwardX(p.yaw), wz: roll * M.forwardZ(p.yaw) });
};

/** How late (s) a guest hears of something at the worst (a packet sent again), and the time (s) its speed is taken over there. */
const LATE = (TARGET.delayMs + TARGET.retransmitMs) / 1000;
const LATE_STEP = 0.02;

/**
 * How the guest draws spinning cars: the drawn yaw (off its wheels: attitude) against the host's while it spins (host yaw
 * rate over 1 rad/s), while it is slow and barely turns, and once it has stood for half a second; its drawn place against
 * the host's, also as a share (`placeShare`) of the largest error of a guest that hears of everything LATE s late and
 * carries it straight on: how far off a car can be drawn goes with how hard it is thrown about.
 */
export function spins(o: Wish & { netSeed: number; count: number }) {
  const { s, list } = scenes({ ...o, act: spinAct, secs: 6, from: 40 });
  return list.map(({ id, at, speed, played, frames }) => {
    const spinning: number[] = [], slow: number[] = [], rest: number[] = [], place: number[] = [], late: number[] = [];
    let stood = at;
    for (const fr of frames) {
      const c = fr.cars.get(id), h = s.truth(fr.time, id);
      if (!h || !c.visible) continue;
      const e = h.lift === undefined ? yawErr(c.yaw, h.yaw) : turnBetween(c, h);
      if (Math.abs(h.yawRate) > 1) spinning.push(e);
      if (still(h.speed, h.yawRate)) slow.push(e);
      if (h.speed > 0.3) stood = fr.time;
      else if (fr.time - stood > 0.5) rest.push(e);
      place.push(Math.hypot(c.x - h.x, c.z - h.z));
      const a = s.truth(fr.time - LATE - LATE_STEP, id)!, b = s.truth(fr.time - LATE, id)!;
      late.push(Math.hypot(h.x - b.x - ((b.x - a.x) / LATE_STEP) * LATE, h.z - b.z - ((b.z - a.z) / LATE_STEP) * LATE));
    }
    return {
      id, at, speed, played, spinYawMean: mean(spinning), spinYawMax: max(spinning), slowYawMax: max(slow), slowFrames: slow.length, restYawMax: rest.length ? max(rest) : 0,
      placeMean: mean(place), placeMax: max(place), placeShare: max(place) / max(late),
    };
  });
}

/** Seconds after a car has come down until the guest has heard of it and shown it: the link's delay, a lost packet, the glide. */
const TOLD = 0.5;

/**
 * How the guest draws cars that climb a tyre, fly, tumble and come to rest, once it has heard of it (0.2 s): how far the
 * drawn attitude (rad) and the drawn height over the road (m) are off the host's, the largest turn between two frames, and
 * the height over the road it is still drawn at when it has been back on its wheels for a moment.
 */
export function flights(o: Wish & { netSeed: number; act: Act; count: number; own?: boolean }) {
  const { s, list } = scenes({ ...o, secs: 6, from: 40 });
  return list.map(({ id, at, played, frames }) => {
    const turn: number[] = [], lift: number[] = [], steps: number[] = [], place: number[] = [];
    let prev: any = null, off = Infinity, floating = 0, down = 0;
    for (const fr of frames) {
      const c = fr.cars.get(id), h = s.truth(fr.time, id);
      if (!h || fr.hostTime < at + 0.2) continue;
      turn.push(turnBetween(c, h));
      lift.push(Math.abs((c.lift ?? 0) - (h.lift ?? 0)));
      place.push(Math.hypot(c.x - h.x, c.z - h.z));
      if (prev) steps.push(turnBetween(c, prev));
      prev = c;
      if (h.lift !== undefined) off = fr.time;
      else if (fr.time > off + TOLD) {
        down++;
        floating = Math.max(floating, c.y - T.projectToTrack(s.track, c.x, c.z, undefined, c.y).height);
      }
    }
    return { id, at, played, turnMean: mean(turn), turnP95: pct(turn, 0.95), liftMean: mean(lift), liftMax: max(lift), frameTurnMax: max(steps), placeMean: mean(place), downFrames: down, floatMax: floating };
  });
}

/**
 * Every other car's drawn height against the host's, from 12 s to `secs`, and against the road's under the drawn place
 * (a car floating or sunk in the road; the host takes a car's height from there). Frames in which the host has the car off
 * its wheels, or had it until a moment ago, are counted apart (`air`): how much higher over the road it is drawn there
 * than the host ever had it around that time. So are those of a car that was hit a moment ago (`hit`), which no guest can
 * foresee.
 */
export function height(layout = 'spa', netSeed = 9, secs = 70, weather = 'clear') {
  const s = session({ layout, weather, netSeed });
  const frames: Frame[] = [];
  // [host time, height over the road] of every step a car is off its wheels
  const flown = new Map<number, [number, number][]>();
  const blows: [number, number][] = [];
  while (s.world.time < secs) {
    s.step(undefined, (w) => {
      for (const e of w.events) if (e.type === 'collision') blows.push([w.time, e.carId], [w.time, e.otherCarId ?? -1]);
      for (const c of w.cars) {
        const { wreck } = c.phys.internal;
        if (!wreck) continue;
        if (!flown.has(c.id)) flown.set(c.id, []);
        flown.get(c.id)!.push([w.time, wreck.lift]);
      }
    });
    if (s.steps % 2 === 0 && s.world.time >= 12) frames.push(s.frame());
  }
  const dy: number[] = [];
  let float = 0, air = 0, above = 0, hit = 0;
  for (const fr of frames) {
    for (const [id, c] of fr.cars) {
      if (id === s.guest.carId || !c.visible) continue;
      const over = c.y - T.projectToTrack(s.track, c.x, c.z, undefined, c.y).height;
      const near = flown.get(id)?.filter(([t]) => t > fr.time - TOLD && t < fr.time + TOLD);
      if (near?.length) {
        air++;
        above = Math.max(above, over - Math.max(...near.map(([, lift]) => lift)));
        continue;
      }
      float = Math.max(float, Math.abs(over));
      const h = s.truth(fr.time, id);
      if (!h) continue;
      if (blows.some(([t, car]) => car === id && t > fr.time - TOLD && t < fr.time)) hit++;
      else dy.push(Math.abs(c.y - h.y));
    }
  }
  return { dyMean: mean(dy), dyP99: pct(dy, 0.99), dyMax: max(dy), over20cm: dy.filter((x) => x > 0.2).length, floatMax: float, frames: dy.length, air, airAbove: above, hit };
}

/** How far (m) a car body at this pose reaches past the barrier (race/contact.ts barrierContact; ≤ 0: inside). */
function intoBarrier(track: any, spec: any, x: number, z: number, yaw: number): number {
  const proj = T.projectToTrack(track, x, z);
  const lim = T.barrierLimits(track, proj.s, proj.lateral);
  const wall = proj.lateral >= 0 ? lim.max : -lim.min;
  const rel = M.angleDiff(proj.heading, yaw);
  return Math.abs(proj.lateral) + Math.abs(Math.sin(rel)) * spec.length * 0.5 + Math.abs(Math.cos(rel)) * spec.width * 0.5 - wall;
}

/**
 * AI cars at 60 to 70 m/s turned `angle` rad toward the nearer barrier. For 2 s: frames the guest draws the body past the
 * barrier (by over 5 cm) and the host's own count, frames drawn more than 1 m further off the road than the host has it,
 * each frame's jump, and the drawn place's error. No car can turn like that: with a packet lost just then the guest takes
 * it for one that was put somewhere else and shows it there at once, as it should, so the link loses none here.
 */
export function walls(o: Wish & { netSeed: number; angle: number; count: number }) {
  const { s, list } = scenes({ ...o, act: wallAct(o.angle), secs: 2, from: 60, to: 70, loss: 0 });
  return list.map(({ id, at, speed, played, frames }) => {
    const spec = s.world.cars[id].spec;
    const place: number[] = [], jumps: number[] = [];
    let past = 0, hostPast = 0, offRoad = 0, prev: any = null, prevTime = 0;
    for (const fr of frames) {
      const c = fr.cars.get(id), h = s.truth(fr.time, id);
      if (prev) {
        // (a frame in which it is stopped by the barrier: by how much its step is longer or shorter than either speed gives)
        const step = Math.hypot(c.x - prev.x, c.z - prev.z), dt = fr.time - prevTime;
        jumps.push(Math.max(0, step - Math.max(c.speed, prev.speed) * dt, Math.min(c.speed, prev.speed) * dt - step));
      }
      prev = c;
      prevTime = fr.time;
      if (!h) continue;
      place.push(Math.hypot(c.x - h.x, c.z - h.z));
      if (intoBarrier(s.track, spec, c.x, c.z, c.yaw) > 0.05) past++;
      if (intoBarrier(s.track, spec, h.x, h.z, h.yaw) > 0.05) hostPast++;
      if (Math.abs(T.projectToTrack(s.track, c.x, c.z).lateral) - Math.abs(T.projectToTrack(s.track, h.x, h.z).lateral) > 1) offRoad++;
    }
    return { id, at, speed, played, pastBarrier: past, hostPastBarrier: hostPast, offRoad, jumpMax: max(jumps), jumpsOver50cm: jumps.filter((j) => j > 0.5).length, placeMean: mean(place), placeMax: max(place) };
  });
}

/**
 * The link stalls for `ms` at 20 s (everything sent meanwhile held, then let through). For 3 s after it, each other
 * car's frame jumps: frames over 0.5 m, cars put back at once (one frame over 0.5 m), cars that slid back (more than
 * one), and the largest jump under 10 m.
 */
export function outage(ms = 1900, netSeed = 9) {
  const s = session({ netSeed });
  let stalled = false;
  let prevTime = 0;
  const prev = new Map<number, any>();
  const over = new Map<number, number[]>();
  const all: number[] = [];
  while (s.world.time < 20 + ms / 1000 + 3) {
    s.step(() => {
      if (!stalled && s.world.time >= 20) {
        stalled = true;
        s.net.stall(ms);
      }
    });
    if (s.steps % 2 !== 0) continue;
    const fr = s.frame();
    for (const [id, c] of fr.cars) {
      const p = prev.get(id);
      prev.set(id, c);
      if (!p || id === s.guest.carId || !c.visible || s.world.time < 20 + ms / 1000) continue;
      const j = jumpOf(c, p, fr.time - prevTime);
      all.push(j);
      if (j > 0.5) over.set(id, [...(over.get(id) ?? []), j]);
    }
    prevTime = fr.time;
  }
  const put = [...over.values()].filter((js) => js.length === 1).length;
  const slid = [...over.values()].filter((js) => js.length > 1).length;
  return { over50cm: all.filter((j) => j > 0.5).length, carsPut: put, carsSlid: slid, slideMax: max(all.filter((j) => j < 10)) };
}

/** A safety car called at 15 s: once it is out, its drawn place and per-frame jump against the host's for 30 s. */
export function sc(netSeed = 9) {
  const s = session({ netSeed, safetyCar: 'standard' });
  let called = false;
  let out = Infinity;
  let prev: any = null;
  let prevTime = 0;
  const frames: Frame[] = [];
  const jumps: number[] = [];
  while (s.world.time < Math.min(out + 30, 240)) {
    s.step((w) => {
      if (!called && w.time >= 15) called = R.forceIncident(w, s.track, 'sc');
    });
    if (s.steps % 2 !== 0 || !called) continue;
    const fr = s.frame();
    if (!fr.sc) {
      prev = null;
      continue;
    }
    out = Math.min(out, s.world.time);
    if (prev) jumps.push(jumpOf(fr.sc, prev, fr.time - prevTime));
    prev = fr.sc;
    prevTime = fr.time;
    frames.push(fr);
  }
  const place: number[] = [];
  for (const fr of frames) {
    const h = s.truth(fr.time, -1);
    if (h) place.push(Math.hypot(fr.sc.x - h.x, fr.sc.z - h.z));
  }
  return { frames: place.length, placeMean: mean(place), placeP99: pct(place, 0.99), placeMax: max(place), jumpP99: pct(jumps, 0.99), jumpMax: max(jumps) };
}

/**
 * The sparks of the other cars: what the friction of their skids on the road turns into heat (MJ, all of them together) by the
 * host's physics and by the guest's own springs under the poses it is sent, and which share of the host's cars that strike the
 * road in some second the guest has striking within a second of it.
 */
export function skids(layout: string, netSeed: number, secs: number) {
  const s = session({ layout, netSeed });
  const heat = { host: 0, guest: 0 };
  const struck = { host: new Set<string>(), guest: new Set<string>() };
  const add = (who: 'host' | 'guest', c: any, t: number, dt: number) => {
    if (!c.skid) return;
    heat[who] += (0.3 * (c.skid[0] + c.skid[1]) * c.speed * dt) / 1e6;
    struck[who].add(`${c.carId} ${Math.floor(t)}`);
  };
  while (s.world.time < secs) {
    s.step();
    for (const c of R.buildRenderFrame(s.world, s.track).cars) if (c.carId > 1) add('host', c, s.world.time, SIM_DT);
    if (s.steps % 2) continue;
    const fr = s.frame();
    for (const [id, c] of fr.cars) if (id > 1) add('guest', c, fr.time, 2 * SIM_DT);
  }
  const shared = [...struck.host].filter((key) => {
    const [id, t] = key.split(' ').map(Number);
    return [t! - 1, t!, t! + 1].some((at) => struck.guest.has(`${id} ${at}`));
  });
  return { host: heat.host, guest: heat.guest, strikes: struck.host.size, shared: shared.length / Math.max(1, struck.host.size) };
}

const RUNS: Record<string, [string, () => object][]> = {
  spin: [
    ['open road 9', () => spins({ netSeed: 9, count: 3, ...OPEN_ROAD })],
    ['open road 11', () => spins({ netSeed: 11, count: 3, ...OPEN_ROAD })],
    ['along the barrier 9', () => spins({ netSeed: 9, count: 3, ...ALONG_BARRIER })],
    ['wrecked 9', () => spins({ netSeed: 9, count: 3, ...WRECKED })],
  ],
  wall: [['into the barrier 9', () => walls({ netSeed: 9, count: 3, angle: 1.2, ...INTO_BARRIER })]],
  flight: [
    ['hop 9', () => flights({ netSeed: 9, count: 2, act: climbAct(1500), ...HOP })],
    ['over 9', () => flights({ netSeed: 9, count: 2, act: rollAct(6, 3), ...OVER })],
    ['own hop 9', () => flights({ netSeed: 9, count: 2, act: climbAct(1500), own: true, ...HOP })],
  ],
  height: [
    ['height spa 9 70', () => height('spa', 9, 70)],
    ['height monza 9 50', () => height('monza', 9, 50)],
    ['height suzuka 9 70', () => height('suzuka', 9, 70)],
    ['height spa heavyRain 10 70', () => height('spa', 10, 70, 'heavyRain')],
  ],
  outage: [1000, 1600, 1900].map((ms) => [`outage ${ms} ms`, () => outage(ms, 9)] as [string, () => object]),
  skids: [['skids spa 9 45', () => skids('spa', 9, 45)], ['skids las-vegas 9 40', () => skids('las-vegas', 9, 40)]],
  sc: [['sc 9', () => sc(9)], ['sc 10', () => sc(10)]],
};

if (import.meta.main) {
  const which = process.argv[2] ?? 'all';
  const fmt = (v: unknown): string =>
    typeof v === 'number' && !Number.isInteger(v) ? v.toFixed(3) : v && typeof v === 'object' ? `[${Object.values(v).map(fmt).join(' ')}]` : String(v);
  console.log(`root=${ROOT}`);
  for (const k of which === 'all' ? Object.keys(RUNS) : which.split(',')) {
    for (const [label, run] of RUNS[k] ?? []) {
      for (const r of [run()].flat()) console.log(`${label.padEnd(28)} ${Object.entries(r).map(([n, v]) => `${n}=${fmt(v)}`).join(' ')}`);
    }
  }
}
