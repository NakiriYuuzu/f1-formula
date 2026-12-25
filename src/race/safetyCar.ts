/**
 * The safety car (FIA 2023 Sporting Regulations, Article 55): one procedure, SafetyCarState.stage, and what it asks of each
 * car, set anew every step: CarFlagState.duty (whom the car may pass, legality.ts) and, until it has crossed the first
 * safety car line twice, the minimum time (delta). The AI, the HUD, the radio, the text state and an online guest read
 * these.
 *
 *   ordered → joining → out → (lapped →) inThisLap → in → null, once every car races again and it is out of sight
 *
 * The first safety car line is the pit entry, the second the pit exit. The car itself is kinematic: it keeps out of the
 * way of the cars that go past it and passes slower ones; nothing can hit it. It also leads the lap after a red flag
 * (control.ts), where nobody has a duty.
 */
import type { BuiltTrack, CarEntry, SafetyCarDuty, WorldState } from '../core/types';
import { clamp, moveToward, damp } from '../core/math';
import { RULEBOOK } from '../data/rulebook';
import { forwardDistance, pitLaneOffsetAt, poseAt, sampleAt, signedDeltaS, wrapS } from '../track/track';
import { drsDelay } from './drs';
import { emit, isRacing, setMode } from './events';
import { GIVE_BACK_SEC, ILLEGAL_PASS_PENALTY, applyTimePenalty } from './legality';
import { safetyCarPace } from './neutralPace';
import { radioAll, radioDuty } from './radio';

/** It waits this far (m) before the pit exit, and is out of sight this far past the pit entry. */
const EXIT_RUN = 200;
const PIT_RUN = 260;
/** Across the road between the pit lane and its line (m/s). */
const LANE_RATE = 8;
const ACCEL = 7;
const DECEL = 10;
const WHEEL_RADIUS = 0.34;
/** The line: ten car lengths from car to car at most (55.7, 55.10). */
export const LINE_GAP = 10;
/** Its pace: as long as the leader is further behind than WAIT_GAP (m), and until the line is complete. */
const WAIT_GAP = 160;
const WAIT_PACE = 0.35;
const CLOSE_UP_PACE = 0.65;
/** ... and with lapped cars on their way past the line: there are twenty to pass, on the straights of one lap. */
const UNLAP_PACE = 0.8;
/** The lap after a red flag: slower for a leader that drops back, and quicker with its lights off, to be gone before the grid. */
const RESTART_WAIT_PACE = 0.75;
const PULL_AWAY = 1.15;
/** The leader is let by when the safety car comes out so close before it that it could not stay behind at this deceleration (m/s²). */
const JOIN_DECEL = 8;
/** Cars that go past within this distance (m) behind: it keeps aside. */
const WAVE_RANGE = 120;
/** Margin (m) from the road edge when it keeps aside; lateral clearance (m) when passing a slower car / hazard; it follows one
 * that is closer than FOLLOW_GAP (m) without that room. Slower cars count within AVOID_RANGE (m); with cars going past it only
 * those under this share of its own speed. */
const ASIDE_MARGIN = 2.2;
const AVOID_CLEAR = 3.2;
const FOLLOW_GAP = 25;
const AVOID_RANGE = 80;
const CRAWLING = 0.5;
/** "In this lap" is only announced in a lap of which at least this share is left before the pit entry, to the leader too. */
const IN_NOTICE = 0.4;
/** This far (m) ahead of it counts as having passed it; one it lets by is clear of it, and joins the others, at CLEAR (m). */
const PASSED_MARGIN = 5;
const CLEAR = 10;

const onRoad = (world: WorldState): boolean => {
  const { onTrack, stage } = world.session.control.safetyCar;
  return onTrack && stage !== null && stage !== 'joining' && stage !== 'in';
};

/** Driving in the line or towards it: on the track, not stopped and not pulling over. */
const formsUp = (car: CarEntry): boolean => car.status === 'running' && car.pit.phase === 'none' && !car.ai.failing && car.race.stopTime === 0;

/** The leader for the safety car: the first car of the order on the track, unless it has gone past the safety car and has to drop back. */
export const lineLeader = (world: WorldState): CarEntry | null =>
  world.cars.reduce<CarEntry | null>((first, car) => {
    const inLine = car.status === 'running' && car.pit.phase === 'none' && car.race.scAheadTime === 0;
    return inLine && (!first || car.timing.position < first.timing.position) ? car : first;
  }, null);

export function placeSafetyCar(world: WorldState, track: BuiltTrack, s: number, lateral: number): void {
  const sc = world.session.control.safetyCar;
  sc.s = wrapS(track, s);
  sc.lateral = lateral;
  const pose = poseAt(track, sc.s, sc.lateral);
  sc.x = pose.x;
  sc.y = pose.y;
  sc.z = pose.z;
  sc.yaw = pose.yaw;
}

/** 55.4, 55.6: it is ordered out, and goes at once, wherever the leader is. */
export function orderSafetyCar(world: WorldState, track: BuiltTrack, reason: string): void {
  const c = world.session.control;
  const sc = c.safetyCar;
  setMode(world, 'sc', reason);
  c.counts.sc += 1;
  sc.lightsOn = true;
  // (one that came in a moment ago drives on through the pit lane)
  if (!sc.onTrack) {
    const from = track.pit.exit - EXIT_RUN;
    placeSafetyCar(world, track, from, pitLaneOffsetAt(track, from) ?? track.pit.laneOffset);
    sc.speed = track.pit.speedLimit;
    sc.onTrack = true;
  }
  sc.stage = 'joining';
  world.race.scDueSince = null;
  world.race.scInLap = 0;
  for (const car of world.cars) {
    car.flags.duty = isRacing(car) ? 'queue' : null;
    car.race.scLines = 0;
    car.race.scLapped = null;
    car.race.scAheadTime = 0;
    car.race.deltaPenalised = false;
  }
  radioAll(world, '安全車出動，減速並守住差值，不得超車。');
}

/** Another incident while it is on its way in: it stays out, or comes out again. */
export function keepSafetyCarOut(world: WorldState, track: BuiltTrack, reason: string): void {
  const sc = world.session.control.safetyCar;
  if (sc.stage !== 'inThisLap') {
    orderSafetyCar(world, track, reason);
    return;
  }
  sc.lightsOn = true;
  sc.stage = 'out';
  world.race.scInLap = 0;
  setMode(world, 'sc', reason);
  radioAll(world, '又有狀況，安全車這圈不進站。繼續跟隨安全車，不得超車。');
}

/** Out of the race for good, or stopped with it (red flag). */
export function clearSafetyCar(world: WorldState): void {
  const sc = world.session.control.safetyCar;
  sc.stage = null;
  sc.onTrack = false;
  sc.lightsOn = false;
  for (const car of world.cars) {
    car.flags.duty = null;
    car.race.scAheadTime = 0;
  }
}

/** How far (m) a car on the road is behind it: 0 while they are level, up to the margin at which a car has passed it. */
function gapTo(world: WorldState, track: BuiltTrack, car: CarEntry): number {
  const gap = forwardDistance(track, car.phys.s, world.session.control.safetyCar.s);
  return gap < track.length - PASSED_MARGIN ? gap : 0;
}

/** Where it drives on the road, and how fast it may go there. */
function lineOnRoad(world: WorldState, track: BuiltTrack): { lateral: number; speedCap: number } {
  const sc = world.session.control.safetyCar;
  const hw = sampleAt(track, track.halfWidth, sc.s);
  const aside = Math.max(0.5, hw - ASIDE_MARGIN);
  let lateral = sampleAt(track, track.racingLine, sc.s) * 0.5;
  let blocker: CarEntry | null = null;
  let blockGap = Infinity;
  let waving = false;
  for (const o of world.cars) {
    if (o.pit.phase !== 'none' || o.status === 'finished' || (o.status === 'retired' && !o.race.hazard)) continue;
    const ahead = forwardDistance(track, sc.s, o.phys.s);
    const here = Math.abs(o.phys.lateral) < sampleAt(track, track.halfWidth, o.phys.s) + 1;
    if (here && ahead < AVOID_RANGE && ahead < blockGap && o.phys.speed < sc.speed) {
      blocker = o;
      blockGap = ahead;
    }
    // (until it is clear ahead: moving back beside it would be into it)
    const past = signedDeltaS(track, sc.s, o.phys.s);
    if ((o.flags.duty === 'waved' || o.flags.duty === 'unlap') && past > -WAVE_RANGE && past < CLEAR) waving = true;
  }
  // the side away from the racing line, and the same one until they are all by: changing it would cut them off
  if (!waving) sc.aside = 0;
  else if (sc.aside === 0) sc.aside = sc.lateral >= sampleAt(track, track.racingLine, sc.s) ? 1 : -1;
  if (waving) lateral = sc.aside * aside;
  let speedCap = Infinity;
  if (blocker) {
    const bl = blocker.phys.lateral;
    if ((!waving || blocker.phys.speed < sc.speed * CRAWLING) && Math.abs(bl - lateral) < AVOID_CLEAR) lateral = clamp(bl >= 0 ? bl - AVOID_CLEAR : bl + AVOID_CLEAR, -aside, aside);
    if (blockGap < FOLLOW_GAP && Math.abs(bl - sc.lateral) < AVOID_CLEAR * 0.8) speedCap = Math.max(0, blocker.phys.speed);
  }
  return { lateral, speedCap };
}

/** Its pace on the road: slow until the leader is behind it, a little slower than it could until everybody is. */
function roadPace(world: WorldState, track: BuiltTrack, lead: CarEntry | null, lined: boolean): number {
  const sc = world.session.control.safetyCar;
  const pace = safetyCarPace(track, sc.s);
  const gap = lead ? gapTo(world, track, lead) : Infinity;
  if (world.session.phase === 'formation') {
    if (sc.stage === 'inThisLap') return pace * PULL_AWAY;
    return gap > WAIT_GAP && gap < track.length / 2 ? pace * RESTART_WAIT_PACE : pace;
  }
  if (world.cars.some((car) => car.flags.duty === 'unlap')) return pace * UNLAP_PACE;
  if (sc.stage !== 'out') return pace;
  return gap > WAIT_GAP ? pace * WAIT_PACE : lined ? pace : pace * CLOSE_UP_PACE;
}

function drive(world: WorldState, track: BuiltTrack, lead: CarEntry | null, lined: boolean, dt: number): void {
  const sc = world.session.control.safetyCar;
  const { pit } = track;
  const road = onRoad(world) ? lineOnRoad(world, track) : null;
  const slowing = 1 - forwardDistance(track, pit.entry, sc.s) / PIT_RUN;
  let pace = pit.speedLimit;
  if (road) pace = Math.min(roadPace(world, track, lead, lined), road.speedCap);
  else if (sc.stage === 'in') pace = Math.max(pace, safetyCarPace(track, sc.s) * slowing);
  sc.speed = moveToward(sc.speed, pace, (pace > sc.speed ? ACCEL : DECEL) * dt);
  const step = sc.speed * dt;
  const from = sc.s;
  const passes = (s: number): boolean => forwardDistance(track, from, s) < step;
  if (sc.stage === 'joining' && passes(pit.exit)) {
    sc.stage = sc.lightsOn ? 'out' : 'inThisLap';
    for (const car of world.cars) {
      const gap = signedDeltaS(track, car.phys.s, pit.exit);
      const closing = car === lead ? Math.max(0, car.phys.speed - sc.speed) : 0;
      if (!car.flags.duty || gap <= -CLEAR || gap >= (closing * closing) / (2 * JOIN_DECEL)) continue;
      car.flags.duty = 'waved';
      radioDuty(world, car);
    }
  } else if (sc.stage === 'inThisLap' && passes(pit.entry)) sc.stage = 'in';
  sc.s = wrapS(track, from + step);
  const lateral = road ? damp(sc.lateral, road.lateral, 1.5, dt) : moveToward(sc.lateral, pitLaneOffsetAt(track, sc.s) ?? sc.lateral, LANE_RATE * dt);
  placeSafetyCar(world, track, sc.s, lateral);
  sc.wheelSpin = (sc.wheelSpin + step / WHEEL_RADIUS) % (Math.PI * 2);
  if (sc.stage === 'in' && forwardDistance(track, pit.entry, sc.s) >= PIT_RUN) sc.onTrack = false;
}

/** The line behind it (55.7, 55.10): from the safety car back, as far as nobody is more than ten car lengths behind the car ahead. */
export function carsInLine(world: WorldState, track: BuiltTrack): CarEntry[] {
  if (!onRoad(world)) return [];
  const cars = world.cars.filter(formsUp).sort((a, b) => gapTo(world, track, a) - gapTo(world, track, b));
  const end = cars.findIndex((car, i) => gapTo(world, track, car) - (i > 0 ? gapTo(world, track, cars[i - 1]) : 0) > LINE_GAP * car.spec.length);
  return end < 0 ? cars : cars.slice(0, end);
}

/** The line is complete (55.10): everybody is in it, the leader at its head. */
function linedUp(world: WorldState, track: BuiltTrack, lead: CarEntry | null): boolean {
  const line = carsInLine(world, track);
  return line.length > 0 && line[0] === lead && line.length === world.cars.filter(formsUp).length;
}

/** What the procedure asks of each car now. */
function setDuties(world: WorldState, track: BuiltTrack, lead: CarEntry | null): void {
  const sc = world.session.control.safetyCar;
  const leadGap = lead && onRoad(world) ? gapTo(world, track, lead) : 0;
  // 55.9: between the safety car and the leader. Not level with him, nor past him or it a moment ago: that car drops back
  const between = (car: CarEntry, was: SafetyCarDuty): boolean => {
    if (car === lead || car.race.scAheadTime > 0) return false;
    const gap = gapTo(world, track, car);
    return was === 'waved' ? gap < leadGap : !car.flags.giveBack && gap < leadGap - PASSED_MARGIN;
  };
  // (from the message on, also in the lap it comes in)
  const unlapping = world.race.scInLap > 0 && (sc.stage === 'lapped' || sc.stage === 'inThisLap');
  for (const car of world.cars) {
    const f = car.flags;
    const r = car.race;
    if (!isRacing(car)) {
      f.duty = null;
      continue;
    }
    const ahead = signedDeltaS(track, sc.s, car.phys.s);
    const step = Math.max(0, signedDeltaS(track, r.ctlS, car.phys.s));
    const crossed = (s: number): boolean => forwardDistance(track, r.ctlS, s) < step;
    if (crossed(track.pit.entry)) r.scLines += 1;
    const atLine = crossed(0);
    if (atLine && r.scLapped === null && r.scLines >= 2) r.scLapped = car.timing.lapsDown > 0;
    if (!f.duty) continue;
    const was = f.duty;
    if (sc.stage === 'in') {
      // 55.8: free once it has crossed the Line itself; in the pits under green the restart is over for it (its box may lie past the Line)
      const free = atLine || (world.session.control.mode === 'green' && car.pit.phase !== 'none');
      f.duty = free ? null : 'restart';
      // (its lap is counted at the Line, which it may have yet to cross)
      if (free) r.drsAfterLap = car.timing.lapsCompleted + drsDelay(world.config) + (!atLine && car.phys.s > track.length / 2 ? 1 : 0);
      continue;
    }
    // 55.13: up to the front of the safety car
    if (unlapping) r.scLapped &&= ahead < CLEAR;
    if (unlapping && r.scLapped) f.duty = 'unlap';
    else f.duty = formsUp(car) && (between(car, was) || (was === 'waved' && ahead > -2 * WAVE_RANGE && ahead < CLEAR)) ? 'waved' : 'queue';
    if (f.duty !== was) radioDuty(world, car);
  }
}

/** Nobody goes past it without being told to (55.8): who does is warned, and penalised for every GIVE_BACK_SEC it does not drop
 * back (once only, racing on round to the end of the line gained a minute for it). */
function watchPasses(world: WorldState, track: BuiltTrack, dt: number): void {
  const sc = world.session.control.safetyCar;
  const road = onRoad(world);
  for (const car of world.cars) {
    const r = car.race;
    const ahead = road && car.pit.phase === 'none' && isRacing(car) ? signedDeltaS(track, sc.s, car.phys.s) : 0;
    // (half a lap away the sign turns over, and nobody has passed anybody)
    const near = Math.abs(ahead) < track.length / 4;
    if (r.scAheadTime === 0) {
      const drewAhead = near && ahead > PASSED_MARGIN && signedDeltaS(track, sc.s - sc.speed * dt, r.ctlS) <= PASSED_MARGIN;
      if (!drewAhead || car.flags.duty === 'waved' || car.flags.duty === 'unlap') continue;
    } else if (near && ahead <= PASSED_MARGIN) {
      r.scAheadTime = 0;
      continue;
    }
    const before = r.scAheadTime;
    r.scAheadTime += dt;
    const due = Math.floor(before / GIVE_BACK_SEC) < Math.floor(r.scAheadTime / GIVE_BACK_SEC);
    if (due) applyTimePenalty(world, car, ILLEGAL_PASS_PENALTY, '超越安全車');
    if (due || before === 0) emit(world, { type: 'controlWarning', carId: car.id, reason: '不得超越安全車：請退回安全車後方' });
  }
}

/** 55.14: lights out, it comes in at the end of this lap. */
function callIn(world: WorldState, reason: string, message: string): void {
  const { safetyCar: sc } = world.session.control;
  sc.lightsOn = false;
  if (sc.stage !== 'joining') sc.stage = 'inThisLap';
  setMode(world, 'scEnding', reason);
  radioAll(world, message);
}

/** When the lapped cars go past, when it comes in, when the race is on again. */
function decide(world: WorldState, track: BuiltTrack, lead: CarEntry | null, lined: boolean, blocking: boolean): void {
  const s = world.session;
  const c = s.control;
  const sc = c.safetyCar;
  const r = world.race;
  if (c.mode === 'scEnding' && sc.stage === 'in' && (!lead || !lead.flags.duty)) {
    c.drsLockUntilLap = s.leaderLap + drsDelay(world.config);
    setMode(world, 'green', '');
    radioAll(world, '綠旗！過了終點線才能超車。');
  }
  if (c.mode !== 'sc') return;
  // 55.16
  if (s.leaderLap >= s.totalLaps) {
    callIn(world, '最後一圈，維持順位至方格旗，不得超車。', '安全車本圈進站，保持順位通過終點，不得超車。');
    return;
  }
  if (blocking) r.scDueSince = null;
  else r.scDueSince ??= world.time;
  if (!lead || sc.stage === 'joining' || r.scDueSince === null) return;
  const notice = Math.max(sc.s, lead.phys.s) <= track.pit.entry - track.length * IN_NOTICE;
  if (sc.stage === 'lapped') {
    if (lead.timing.lap >= r.scInLap && notice) callIn(world, c.reason, '安全車本圈進站，準備重新起跑。');
    return;
  }
  const { lineUp, lapped } = RULEBOOK.safetyCar;
  const waited = world.time - r.scDueSince >= lineUp.value.waitLaps * track.referenceLapTime;
  if (!lined && !waited) return;
  // 55.13: the lapped cars go past if there is a race left for them afterwards, 55.12: and the road is dry enough
  const down = world.cars.filter((car) => formsUp(car) && car.timing.lapsDown > 0);
  // (who is lapped is settled when they have crossed the first safety car line twice)
  const from = lead.timing.lap + (lead.race.scLapped === null ? Math.max(1, 2 - lead.race.scLines) : 0);
  const worth = down.length > 0 && s.totalLaps - from - 1 >= lapped.value.lapsLeft;
  const wet = world.weather.wetness >= RULEBOOK.redFlag.restart.value.wetness;
  if (worth && !wet) {
    if (!waited && down.some((car) => car.race.scLapped === null)) return;
    if (down.some((car) => car.race.scLapped)) {
      sc.stage = 'lapped';
      r.scInLap = lead.timing.lap + 1;
      radioAll(world, '被套圈的車現在可以超車，超過領先圈的車和安全車。安全車下一圈進站。');
      return;
    }
  }
  if (notice) callIn(world, c.reason, worth && wet ? '路面太濕，被套圈的車不得超車。安全車本圈進站。' : '安全車本圈進站，準備重新起跑。');
}

/** One step of the procedure. `blocking`: an incident still needs it. */
export function stepSafetyCar(world: WorldState, track: BuiltTrack, dt: number, blocking: boolean): void {
  const { control: c, phase } = world.session;
  const sc = c.safetyCar;
  // (red flag: it waits at the pit exit)
  if (!sc.stage || c.mode === 'red') return;
  watchPasses(world, track, dt);
  const lead = lineLeader(world);
  const lined = linedUp(world, track, lead);
  if (sc.onTrack) drive(world, track, lead, lined, dt);
  if (phase !== 'formation') setDuties(world, track, lead);
  if (phase === 'running') decide(world, track, lead, lined, blocking);
  if (sc.stage === 'in' && !sc.onTrack && !world.cars.some((car) => car.flags.duty)) sc.stage = null;
}
