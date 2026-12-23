/**
 * Contacts: barrier containment from barrierLimits (pit wall aware, both sides of it; a hard hit is a wreck's: wreck.ts),
 * car-vs-car collisions for nearby pairs (skipped in the pit lane, for retired cars and those back in the garage, on different levels of a grade-separated crossing and
 * when rules.collisions is off), impact damage and the
 * rate-limited collision / damage events.
 */
import type { BuiltTrack, CarEntry, DamageState, TrackProjection, WorldState } from '../core/types';
import { angleDiff, rightX, rightZ } from '../core/math';
import { applyImpactDamage, collideCars, collideWithBarrier, contactCorner, isCarHeld, isFrontalContact, liftWheel, setCarHeld } from '../physics/index';
import type { CarContact } from '../physics/collision';
import { REST, collideWreck } from '../physics/wreck';
import { barrierLimits, isInPitStraight, projectToTrack, sameLevel, signedDeltaS } from '../track/track';
import { applyProjection, emit, fin, inGarage } from './events';
import { noteContact } from './stewards';
import { climbed, wallAhead } from './wreck';

/** Impulse (N·s) above which a collision event is emitted. */
export const COLLISION_EVENT_IMPULSE = 1200;
/** Minimum seconds between two collision events of the same car. */
const COLLISION_EVENT_COOLDOWN = 0.4;
/** Damage increase that triggers a new damage event. */
const DAMAGE_EVENT_STEP = 0.05;
const DAMAGE_PARTS: (keyof DamageState)[] = ['frontWing', 'rearWing', 'floor', 'suspension'];

export function damageMultiplier(world: WorldState): number {
  const d = world.config.rules.damage;
  return d === 'full' ? 1 : d === 'reduced' ? 0.5 : 0;
}

export function reportContact(world: WorldState, car: CarEntry, other: number | null, impulse: number, blame = -1): void {
  const r = car.race;
  if (r.netGuess) return;
  if (impulse > r.impactPeak) {
    r.impactPeak = impulse;
    r.impactCar = other;
  }
  if (other !== null && impulse > COLLISION_EVENT_IMPULSE) {
    r.carContactAt = world.time;
    r.contactBlame = blame;
  }
  if (impulse > COLLISION_EVENT_IMPULSE && r.collisionCooldown <= 0) {
    r.collisionCooldown = COLLISION_EVENT_COOLDOWN;
    emit(world, { type: 'collision', carId: car.id, otherCarId: other, impulse });
  }
  const dmg = car.phys.damage;
  for (let i = 0; i < DAMAGE_PARTS.length; i++) {
    const part = DAMAGE_PARTS[i];
    const level = fin(dmg[part]);
    if (level - (r.reportedDamage[i] ?? 0) >= DAMAGE_EVENT_STEP) {
      r.reportedDamage[i] = level;
      emit(world, { type: 'damage', carId: car.id, part, level });
    }
  }
}

/** Contact with another car this many seconds before a hit makes it one with another car involved (a player's wreck without
 * one red-flags the race with full damage: control.ts). */
const CONTACT_LOOKBACK_SEC = 3;

/** Was another car involved in what has just happened to this one? A car off its wheels counts from when it left them. */
export function afterContact(world: WorldState, car: CarEntry): boolean {
  const { carContactAt } = car.race;
  return carContactAt !== null && carContactAt >= world.time - CONTACT_LOOKBACK_SEC - (car.phys.internal.wreck?.age ?? 0);
}

/** Who a hit of this car is put down to: whoever ran into it, or it into another car, a moment ago, else the car itself. */
export const blameFor = (world: WorldState, car: CarEntry): number => (afterContact(world, car) ? car.race.contactBlame : car.id);

/** How far (m) the body reaches across the track from its middle. */
function bodyReach(car: CarEntry, proj: TrackProjection): number {
  const rel = angleDiff(proj.heading, car.phys.yaw);
  return Math.abs(Math.sin(rel)) * car.spec.length * 0.5 + Math.abs(Math.cos(rel)) * car.spec.width * 0.5;
}

/** Keep a car out of the pit wall when it is (illegally) on the lane side of it. */
function pushFromPitWall(car: CarEntry, track: BuiltTrack, proj: TrackProjection): void {
  const p = car.phys;
  const side = track.pit.side;
  const wall = Math.abs(track.pit.wallOffset);
  const pen = wall - (Math.abs(proj.lateral) - bodyReach(car, proj));
  if (!(pen > 0)) return;
  const nx = rightX(proj.heading) * side;
  const nz = rightZ(proj.heading) * side;
  const push = Math.min(pen, 3);
  p.x += nx * push;
  p.z += nz * push;
  const vIn = -(p.vx * nx + p.vz * nz);
  if (vIn > 0) {
    p.vx += nx * vIn * 1.2;
    p.vz += nz * vIn * 1.2;
  }
}

/**
 * Barrier contact for one car after its physics step. Returns the (possibly updated) projection. `wrecks` false: a
 * guest's prediction, which leaves a hard hit to the host.
 */
export function barrierContact(world: WorldState, track: BuiltTrack, car: CarEntry, proj: TrackProjection, dt: number, wrecks = true): TrackProjection {
  const p = car.phys;
  const lim = barrierLimits(track, proj.s, proj.lateral);
  const laneSide =
    isInPitStraight(track, proj.s) &&
    Math.sign(proj.lateral) === track.pit.side &&
    Math.abs(proj.lateral) > Math.abs(track.pit.wallOffset);
  if (laneSide) pushFromPitWall(car, track, proj);
  const wall = proj.lateral >= 0 ? lim.max : -lim.min;
  if (!(wall > 0) || Math.abs(proj.lateral) + car.spec.length * 0.5 + (wrecks ? p.speed * dt : 0) < wall) {
    return laneSide ? projectToTrack(track, p.x, p.z, proj.index) : proj;
  }
  if (wrecks && !laneSide && wallAhead(world, car, proj, wall, bodyReach(car, proj), dt)) return proj;
  const impulse = collideWithBarrier(p, car.spec, { ...proj, wallDistance: wall }, proj.heading);
  if (impulse > 0) {
    const side = proj.lateral >= 0 ? 1 : -1;
    const rel = angleDiff(proj.heading, p.yaw);
    const frontal = side * -Math.sin(rel) > 0.35;
    // the wall lies along the track's right vector on the car's side
    const corner = contactCorner(p, p.x + rightX(proj.heading) * side, p.z + rightZ(proj.heading) * side);
    applyImpactDamage(p, impulse, frontal, damageMultiplier(world) * car.spec.damageScale, corner);
    reportContact(world, car, null, impulse);
  }
  return projectToTrack(track, p.x, p.z, proj.index);
}

/** Contact point of the latest car-vs-car impulse (collideCars fills it). */
const contactPoint: CarContact = { x: 0, z: 0 };
/** Impulse (N·s, at full damage) a front wing takes from another car before it breaks off and lets its wheels through. */
const WING_HOLDS = 6000;
/** Seconds after that in which what is behind the wing meets the other car: one hit, with the damage of one. */
const WING_GAP = 0.25;

const collidable = (world: WorldState, car: CarEntry): boolean =>
  (car.status !== 'retired' || car.race.hazard) && car.pit.phase === 'none' && !car.race.netGhost && !inGarage(world, car);

/** Car-vs-car contacts for all close pairs (deterministic id order). */
export function carContacts(world: WorldState, track: BuiltTrack): void {
  if (!world.config.rules.collisions) return;
  const cars = world.cars;
  const mult = damageMultiplier(world);
  for (let i = 0; i < cars.length; i++) {
    const a = cars[i];
    if (!collidable(world, a)) continue;
    for (let j = i + 1; j < cars.length; j++) {
      const b = cars[j];
      if (!collidable(world, b)) continue;
      const dx = b.phys.x - a.phys.x;
      const dz = b.phys.z - a.phys.z;
      const wreckA = a.phys.internal.wreck;
      const wreckB = b.phys.internal.wreck;
      const reach = (a.spec.length + b.spec.length) * 0.5 + 0.5;
      if (dx * dx + dz * dz >= reach * reach) continue;
      if (!sameLevel(track, a.phys.s, b.phys.s)) continue;
      a.race.touchAt = world.time;
      b.race.touchAt = world.time;
      const ax = a.phys.x;
      const az = a.phys.z;
      const bx = b.phys.x;
      const bz = b.phys.z;
      if (wreckA || wreckB) {
        // what a wreck runs into is put down to whoever sent it there, a hit on one that lies there to the driver
        const lay = (wreckA ?? wreckB)!.still >= REST;
        const sent = blameFor(world, wreckA ? a : b);
        const hit = collideWreck(a.phys, a.spec, b.phys, b.spec, contactPoint);
        if (hit > 0) {
          for (const [car, other] of [[a, b], [b, a]]) {
            // (a wreck's own blow is counted while it lasts: wreck.ts)
            if (car.phys.internal.wreck) {
              if (hit > COLLISION_EVENT_IMPULSE && !car.race.netGuess) {
                car.race.contactBlame = blameFor(world, car);
                car.race.carContactAt = world.time;
              }
              continue;
            }
            applyImpactDamage(car.phys, hit, isFrontalContact(car.phys, car.spec, other.phys.x, other.phys.z), mult * car.spec.damageScale, contactCorner(car.phys, contactPoint.x, contactPoint.z));
            reportContact(world, car, other.id, hit, lay ? car.id : sent);
          }
        }
        for (const car of [a, b]) applyProjection(car, projectToTrack(track, car.phys.x, car.phys.z, car.phys.trackIndex));
        continue;
      }
      contactPoint.wingHolds = mult > 0 ? WING_HOLDS / mult : undefined;
      const impulse = collideCars(a.phys, a.spec, b.phys, b.spec, contactPoint);
      // a wreck stays at rest: nothing would take the speed of a hit off it again, and the others would read it as driving
      for (const { phys } of [a, b]) if (isCarHeld(phys)) setCarHeld(phys, true);
      if (impulse > 0) {
        const { x: cx, z: cz } = contactPoint;
        const { climb, lostWing } = contactPoint;
        const noseA = isFrontalContact(a.phys, a.spec, bx, bz);
        const noseB = isFrontalContact(b.phys, b.spec, ax, az);
        // who ran into whom: the one whose nose was in it, of two noses or none the one behind
        const byA = noseA === noseB ? signedDeltaS(track, a.phys.s, b.phys.s) >= 0 : noseA;
        for (const [car, other, nose] of [[a, b, noseA], [b, a, noseB]] as const) {
          const wing = car.race.wingHit;
          const earlier = wing && world.time - wing.at < WING_GAP ? wing.impulse : 0;
          applyImpactDamage(car.phys, impulse, nose, mult * car.spec.damageScale, contactCorner(car.phys, cx, cz), earlier);
          reportContact(world, car, other.id, earlier + impulse, byA ? a.id : b.id);
          if (typeof lostWing === 'number') car.race.wingHit = { at: world.time, impulse };
        }
        if (!a.race.netGuess && !b.race.netGuess) noteContact(world, track, a, b, impulse);
        if (typeof lostWing === 'number') (lostWing === 0 ? a : b).phys.damage.frontWing = 1;
        if (climb) {
          const riser = climb.car === 0 ? a : b;
          if (!climbed(world, riser, climb.wheel, climb.impulse)) liftWheel(riser.phys, riser.spec, climb.wheel, climb.impulse);
        }
      }
      if (a.phys.x !== ax || a.phys.z !== az) applyProjection(a, projectToTrack(track, a.phys.x, a.phys.z, a.phys.trackIndex));
      if (b.phys.x !== bx || b.phys.z !== bz) applyProjection(b, projectToTrack(track, b.phys.x, b.phys.z, b.phys.trackIndex));
    }
  }
}
