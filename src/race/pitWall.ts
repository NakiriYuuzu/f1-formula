/**
 * The pit wall (owner: race/AI agent): what a player calls from it — another plan (ai/plans.ts), a dummy box call, an
 * order to the team-mate — and what it asks of a player: let a quicker team-mate by, hold the pack up while the
 * team-mate stops, give a place back. The player decides: an order that is not followed runs out without a word and
 * without a penalty. AI drivers do as they are told; between two AI team-mates the strategy decides (ai/strategy.ts).
 */
import type { BuiltTrack, CarEntry, PlanId, TeamOrderKind, WorldState } from '../core/types';
import { TEAM_GAP, TEAM_LAPS, TEAM_PACE, YIELD_HOLD, YIELD_TIME } from '../ai/strategy';
import { estimatedPace } from '../ai/traffic';
import { RULEBOOK } from '../data/rulebook';
import { forwardDistance } from '../track/track';
import { isHuman } from './events';
import { radioBluff, radioOrder, radioOrderDone, radioPlan, radioRivalBoxing } from './radio';

const { every: ASK_EVERY, laps: ORDER_LAPS, swapAfter: SWAP_AFTER, holdLaps: HOLD_LAPS } = RULEBOOK.orders.ask.value;
/** A dummy call closer than this (m) to the pit entry is for the next lap: the AI decides its stops up to 700 m before it. */
const BLUFF_NOTICE = 800;
/** The team-mate can be asked to let us by from this far behind it (s). */
const ASK_GAP = 5;
/** The wall asks for the pack to be held up from this many laps before the team-mate's window. */
const HOLD_AHEAD = 2;
/** … with a car this close (s) behind the driver asked: a pack to hold up. */
const PACK_GAP = 5;

const racing = (car: CarEntry): boolean => car.status === 'running' && car.pit.phase === 'none';
const live = (world: WorldState): boolean => world.config.kind === 'race' && world.session.phase === 'running' && world.session.control.mode !== 'red';

function mateOf(world: WorldState, car: CarEntry): CarEntry | undefined {
  return world.cars.find((o) => o !== car && o.teamId === car.teamId && racing(o) && o.timing.lapsDown === car.timing.lapsDown);
}

/** The team-mate right ahead (-1) or behind (+1) of the car: the gap (s) to it, else null. */
function gapTo(car: CarEntry, mate: CarEntry, side: -1 | 1): number | null {
  if (mate.timing.position !== car.timing.position + side) return null;
  const gap = side < 0 ? car.timing.interval : mate.timing.interval;
  return gap > 0 ? gap : null;
}

/** The player changes to another of its plans. */
export function setPlan(world: WorldState, car: CarEntry, id: PlanId): void {
  const plan = car.race.plans.find((p) => p.id === id);
  if (!isHuman(car) || !plan || car.race.plan === id) return;
  car.race.plan = id;
  car.race.planTold = '';
  radioPlan(world, car, plan);
}

/** The player sends the crew out for a stop it will not make; again: calls it off. */
export function callBluff(world: WorldState, track: BuiltTrack, car: CarEntry): void {
  const r = car.race;
  if (!isHuman(car) || !live(world) || !racing(car) || car.pit.requested) return;
  if (r.bluff) {
    r.bluff = null;
    return;
  }
  const toEntry = forwardDistance(track, car.phys.s, track.pit.entry);
  r.bluff = { until: car.timing.progress + toEntry + (toEntry < BLUFF_NOTICE ? track.length : 0), fell: -1 };
  r.bluffs++;
  radioBluff(world, car, toEntry < BLUFF_NOTICE ? 'next' : 'now');
  radioRivalBoxing(world, car, RULEBOOK.plans.bluff.value.reach);
}

/** The car runs behind its team-mate by a whole pit stop: nothing more to hold up. */
const clearBy = (car: CarEntry, mate: CarEntry, pitLoss: number): boolean =>
  mate.timing.position < car.timing.position && car.timing.gapToLeader - mate.timing.gapToLeader >= pitLoss;

/** What the player may ask of its team-mate as they run now (null: nothing). */
export function mateOrder(world: WorldState, car: CarEntry, pitLoss: number): TeamOrderKind | null {
  if (!live(world) || !racing(car)) return null;
  const mate = mateOf(world, car);
  if (!mate) return null;
  if (mate.timing.position > car.timing.position) return clearBy(mate, car, pitLoss) ? null : 'holdUp';
  const gap = gapTo(car, mate, -1);
  if (gap === null || gap > ASK_GAP) return null;
  return car.race.lent?.to === mate.id ? 'swapBack' : 'letBy';
}

/** The player asks its team-mate; asked again while it is on: takes it back. */
export function askMate(world: WorldState, car: CarEntry, kind: TeamOrderKind, pitLoss: number): void {
  const mate = isHuman(car) ? mateOf(world, car) : undefined;
  if (!mate) return;
  if (mate.race.teamOrder?.kind === kind && mate.race.teamOrder.from === 'player') {
    endOrder(mate);
    radioOrderDone(world, mate, kind, car, 'off');
    return;
  }
  if (mateOrder(world, car, pitLoss) === kind) giveOrder(world, mate, kind, car, 'player');
}

/** Ask `car` something for its team-mate. */
export function giveOrder(world: WorldState, car: CarEntry, kind: TeamOrderKind, mate: CarEntry, from: 'wall' | 'player'): void {
  endOrder(car);
  car.race.teamOrder = { kind, mate: mate.id, from, until: car.timing.lap + (kind === 'holdUp' ? HOLD_LAPS : ORDER_LAPS) };
  if (!isHuman(car)) {
    const ai = car.ai;
    if (kind === 'holdUp') ai.paceMode = 'hold';
    else {
      ai.yieldFor = mate.id;
      ai.yieldTimer = YIELD_TIME;
      // once by, it is not raced straight back
      ai.noRaceFor = mate.id;
      ai.noRaceLaps = YIELD_HOLD;
    }
  }
  radioOrder(world, car, kind, mate, from);
}

function endOrder(car: CarEntry): void {
  const o = car.race.teamOrder;
  if (!o) return;
  car.race.teamOrder = null;
  if (isHuman(car)) return;
  if (o.kind === 'holdUp') car.ai.paceMode = 'standard';
  else if (car.ai.yieldFor === o.mate) car.ai.yieldFor = -1;
}

/** Every step: orders that are done or have run out, and dummy calls that reach the pit entry. */
export function stepPitWall(world: WorldState, pitLoss: number): void {
  if (world.config.kind !== 'race') return;
  for (const car of world.cars) {
    const r = car.race;
    if (r.bluff && (car.pit.requested || !racing(car) || !live(world))) r.bluff = null;
    else if (r.bluff && car.timing.progress >= r.bluff.until) {
      radioBluff(world, car, 'over', world.cars[r.bluff.fell]);
      r.bluff = null;
    }
    const o = r.teamOrder;
    if (o) checkOrder(world, car, o.kind, world.cars[o.mate], o.until, pitLoss);
  }
}

function checkOrder(world: WorldState, car: CarEntry, kind: TeamOrderKind, mate: CarEntry, until: number, pitLoss: number): void {
  const stopping = mate.status === 'pitting' || mate.pit.phase !== 'none';
  if (!live(world) || !racing(car) || (!racing(mate) && !stopping)) {
    endOrder(car);
    return;
  }
  const ahead = mate.timing.position < car.timing.position;
  if (kind === 'holdUp') {
    // enough of a gap for the stop, or the stop itself
    if (stopping || clearBy(car, mate, pitLoss)) {
      endOrder(car);
      radioOrderDone(world, car, kind, mate, 'done');
    } else if (!ahead || car.timing.lap > until) endOrder(car);
    return;
  }
  if (ahead && !stopping) {
    if (kind === 'letBy') car.race.lent = { to: mate.id, lap: car.timing.lap, position: mate.timing.position };
    else mate.race.lent = null;
    endOrder(car);
    radioOrderDone(world, car, kind, mate, 'done');
  } else if (stopping || car.timing.lap > until || (!isHuman(car) && car.ai.yieldFor !== mate.id)) endOrder(car);
}

/** Once a lap for a player with an AI team-mate, before the pit entry: what the wall has to ask, seldom. */
export function wallOrders(world: WorldState, car: CarEntry, pitLoss: number): void {
  const mate = mateOf(world, car);
  const t = car.timing;
  const r = car.race;
  if (!mate || isHuman(mate) || !live(world) || world.session.control.mode !== 'green') return;
  const last = t.lap >= world.session.totalLaps;
  const behind = gapTo(car, mate, 1);
  // measured laps only, the player's against the quicker of the team-mate's estimate and its laps
  const theirs = estimatedPace(mate, world.weather.wetness);
  const quicker = behind !== null && behind <= TEAM_GAP && car.ai.cleanLap > 0 && theirs > 0 && car.ai.cleanLap - theirs > TEAM_PACE;
  car.ai.teamFaster = quicker ? car.ai.teamFaster + 1 : 0;

  // a place lent is given back when it gained nothing: the player's to the team-mate, the team-mate's to the player
  for (const [giver, taker] of [[mate, car], [car, mate]] as const) {
    const lent = giver.race.lent;
    if (lent?.to !== taker.id || giver.timing.lap < lent.lap + SWAP_AFTER) continue;
    const gap = gapTo(taker, giver, 1);
    if (gap !== null && gap <= ASK_GAP && taker.timing.position >= lent.position && !taker.race.teamOrder) giveOrder(world, taker, 'swapBack', giver, 'wall');
    giver.race.lent = null;
    if (taker === car) r.askedLap = t.lap;
    return;
  }
  if (last || r.teamOrder || t.lap - r.askedLap < ASK_EVERY) return;
  if (car.ai.teamFaster >= TEAM_LAPS) {
    car.ai.teamFaster = 0;
    r.askedLap = t.lap;
    giveOrder(world, car, 'letBy', mate, 'wall');
    return;
  }
  const stop = mate.race.plans.find((p) => p.id === mate.race.plan)?.stops[0];
  const pack = world.cars.some((o) => o.timing.position === t.position + 1 && racing(o) && o.timing.interval > 0 && o.timing.interval < PACK_GAP);
  if (!r.askedHold && pack && gapTo(car, mate, -1) !== null && t.interval < pitLoss && stop && stop.from - t.lap <= HOLD_AHEAD) {
    r.askedHold = true;
    r.askedLap = t.lap;
    giveOrder(world, car, 'holdUp', mate, 'wall');
  }
}
