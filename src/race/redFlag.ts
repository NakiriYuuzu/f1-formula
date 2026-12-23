/**
 * Red flag (RULEBOOK.redFlag), the parts race control (control.ts) puts together: who can still come back, the queue at
 * the pit exit in running order, the work done on the cars there, the restart and a race that ends under the flag.
 */
import type { BuiltTrack, CarEntry, TireCompound, WorldState } from '../core/types';
import { chooseDryCompound, isDry, planStopMade, weatherCompound } from '../ai/index';
import { RULEBOOK } from '../data/rulebook';
import { isBroken } from '../physics/index';
import { isHuman, isRacing } from './events';
import { gridSlot } from './gridPark';
import { placeInQueue, recordTyres } from './pitlane';
import { chequer, finishCar, restartRace, retire } from './session';
import { changeSet } from './tyreSets';

/** A car that has stood on the circuit this long (s) under the red flag does not come back. */
export const STRANDED_SEC = 30;
const NOT_BACK_REASON = '紅旗期間未能自行回到維修道';

/** The cars still in the race, in the order they (re)start: the classification of the red flag, or the grid. */
export function startOrder(world: WorldState): CarEntry[] {
  const order = world.session.control.red
    ? world.race.order.map((id) => world.cars[id]!)
    : world.cars.slice().sort((a, b) => a.timing.gridPosition - b.timing.gridPosition);
  return order.filter((c) => c.status !== 'retired');
}

/** In the pit lane and standing (in the queue, or in its box while the lane beside it is full). */
export const inPits = (car: CarEntry): boolean => car.pit.phase !== 'none' && car.phys.speed < 0.1;

/** Not in the pit lane yet, but on its way: not stranded, not broken, not the car in the wall. */
export function onItsWay(world: WorldState, car: CarEntry): boolean {
  if (inPits(car) || isBroken(car.phys) || car.race.formationIdle > STRANDED_SEC) return false;
  return isHuman(car) || !world.race.incidents.some((i) => i.carId === car.id && (i.kind === 'crash' || i.kind === 'failure'));
}

/** Everyone restarts on the lap the leader was on, minus the laps they were down. */
function levelLaps(world: WorldState): void {
  const racing = startOrder(world).filter(isRacing);
  const laps = racing[0]?.timing.lapsCompleted ?? 0;
  for (const car of racing) car.timing.lapsCompleted = Math.max(0, laps - car.timing.lapsDown);
}

/**
 * The return is over: who has stayed out on the circuit is out of the race, the others, back in the pit lane or still on
 * the way, stand in running order at the pit exit.
 */
export function formQueue(world: WorldState, track: BuiltTrack): void {
  for (const car of world.cars) if (isRacing(car) && car.pit.phase === 'none' && !onItsWay(world, car)) retire(world, car, NOT_BACK_REASON);
  for (const car of world.cars) car.race.hazard = false;
  levelLaps(world);
  let place = 0;
  for (const car of startOrder(world)) {
    if (!isRacing(car)) continue;
    car.pit.requested = true;
    car.race.formationAuto = false;
    placeInQueue(track, car, place++);
  }
}

/** Tyres for the restart when nobody has chosen any: an AI car's, or a player's until they pick their own. */
export function restartCompound(world: WorldState, track: BuiltTrack, car: CarEntry): TireCompound {
  const now = car.phys.tire.compound;
  const want = weatherCompound(now, world.weather.wetness);
  if (want === 'inter' || want === 'wet') return want;
  // (null: what it runs suits the weather)
  if (want === null && !isDry(now)) return now;
  const lapsLeft = Math.max(1, world.session.totalLaps - car.timing.lapsCompleted);
  return chooseDryCompound(car, track, lapsLeft);
}

/** Race progress from the place on the circuit: the next crossing of the line starts the lap to come. */
export function rebase(world: WorldState, track: BuiltTrack, car: CarEntry, s: number): void {
  const L = track.length;
  const sp = world.race.cpSpacing;
  car.timing.progress = car.timing.lapsCompleted * L + (s > L / 2 ? s - L : s);
  car.race.cpTimes.fill(-1e9);
  car.race.cpAbs.fill(-1e9);
  car.race.cpLast = sp > 0 ? Math.floor(car.timing.progress / sp) : 0;
  car.ai.stintStartProgress = car.timing.progress;
}

/** The ten minutes are over: cars repaired, on the chosen tyres, with their grid slot for the restart. */
export function refit(world: WorldState, track: BuiltTrack): void {
  let index = 0;
  for (const car of startOrder(world)) {
    if (!isRacing(car)) continue;
    const p = car.phys;
    const r = car.race;
    const slot = gridSlot(track, index++);
    r.gridS = slot.s;
    r.gridLat = slot.lateral;
    r.parking = false;
    r.parked = false;
    r.formationDist = 0;
    r.placeLost = false;
    r.heldUp = false;
    r.formationIdle = 0;
    r.ctlS = p.s;
    // accident damage may be repaired during the suspension; a broken suspension took the car out (RULEBOOK.redFlag.wrecks)
    p.damage.frontWing = 0;
    p.damage.rearWing = 0;
    p.damage.floor = 0;
    p.damage.suspension = 0;
    r.reportedDamage.fill(0);
    changeSet(car, isHuman(car) ? car.pit.nextCompound : restartCompound(world, track, car), true);
    recordTyres(car);
    r.plans = planStopMade(r.plans);
    car.ai.stintWear = p.tire.wear;
    delete car.pit.fuelTarget;
    rebase(world, track, car, slot.s);
    r.stopTime = 0;
    r.warnCooldown = 0;
    car.flags.delta = null;
    car.flags.giveBack = null;
    car.ai.mode = 'race';
    car.ai.offset = 0;
    car.ai.integral = 0;
  }
}

/** Wet restart: the race is on when the leader crosses the line, everyone where they are. */
export function rollingStart(world: WorldState, track: BuiltTrack): void {
  for (const car of world.cars) {
    if (!isRacing(car)) continue;
    car.race.formationAuto = false;
    rebase(world, track, car, car.phys.s);
  }
  restartRace(world);
}

/** Too few laps left for a restart: classified as they ran when the flag came out. */
export function endUnderRed(world: WorldState): void {
  for (const car of world.cars) if (isRacing(car) && isBroken(car.phys)) retire(world, car, NOT_BACK_REASON);
  levelLaps(world);
  const racing = startOrder(world).filter(isRacing);
  chequer(world);
  for (const car of racing) finishCar(world, car, world.time + car.timing.gapToLeader);
}

/** Enough laps left for a restart, the leader's current one included. An elimination race always goes on. */
export function canRestart(world: WorldState, leader: CarEntry | null): boolean {
  const s = world.session;
  return s.elimination != null || s.totalLaps - (leader?.timing.lapsCompleted ?? 0) >= RULEBOOK.redFlag.minLaps.value;
}
