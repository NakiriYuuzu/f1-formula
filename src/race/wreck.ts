/**
 * Wrecks in the race: what lets a car go from its wheels (another car's tyre, a kerb taken sideways, a wall hit hard),
 * what stands around it while it flies, tumbles and slides (physics/wreck.ts moves it), the damage of its blows, and
 * how it ends — on its wheels and still sound it drives on, otherwise it is broken and lies there, and the rules for
 * terminal damage (damageRules.ts, control.ts) take over. Without damage, and in a time trial, there are no wrecks.
 */
import type { BuiltTrack, CarEntry, SurfaceKind, TrackProjection, WorldState } from '../core/types';
import { G, clamp, forwardX, forwardZ, rightX, rightZ } from '../core/math';
import { applyImpactDamage, isBroken, liftWheel } from '../physics/index';
import { REST, endWreck, heft, kick, standing, startWreck, stepWreck, takeBlow, type Place, type Wall, type WreckCause } from '../physics/wreck';
import { tyreHalf, wheelX, wheelZ } from '../physics/hull';
import { kerbUnder, roadUnder } from '../track/road';
import { bumpAt } from '../track/roughness';
import { barrierLimits, projectToTrack, sampleAt } from '../track/track';
import { damageMultiplier, reportContact } from './contact';
import { applyProjection } from './events';

/** Speed (m/s) straight into a barrier from which the car is let go: the wall is hit in three dimensions. */
const WALL_SPEED = 10;
/** A car hops on its springs up to this height (m) and tilt (rad); past them, or thrown up at LAUNCH (m/s) at a wheel, it flies. */
const HOP_HEIGHT = 0.12;
const HOP_TILT = 0.16;
const LAUNCH = 3;
/** … and the most (m/s) its springs are given where there are no wrecks: a hop inside HOP_TILT. */
const SPRING_HOP = 1;
/** Sliding sideways this fast (m/s) the floor's edge runs up a kerb's face (rise in m per m, of the steepest kerb) and
 * is thrown up at KICK times the speed of the climb: the teeth and the edge of the kerb are steeper than its face. */
const KICK_SPEED = 20;
const KICK = 2;
const KERB_SLOPE = 0.14;
/** Impulse (N·s at full damage) at one wheel that tears it off a corner. */
const TEAR = 7000;

/** Friction of a sliding tyre and of bodywork by surface. Gravel gives way under an edge: it digs in. */
const FRICTION: Record<SurfaceKind, readonly [number, number]> = {
  asphalt: [1.1, 0.38], kerb: [1, 0.38], pitlane: [1.1, 0.38], runoff: [1.1, 0.42], grass: [0.5, 0.45], gravel: [0.9, 0.8],
};
const WET_FRICTION = 0.65;
/** Half the length (m) over which the road's slope under a wreck and the run of the barriers beside it are measured. */
const SLOPE_SPAN = 1.8;
/** Sideways per metre a barrier runs at most (a step in it, as at the end of the pit wall, is no face to hit). */
const MAX_LEAN = 0.6;

/** Can this car be wrecked now? (a guest's guess leaves nothing behind that a replay cannot undo) */
const wreckable = (world: WorldState, car: CarEntry): boolean =>
  damageMultiplier(world) > 0 && world.config.kind !== 'timeTrial' && car.pit.phase === 'none' && !car.race.netGuess && !car.phys.internal.wreck;

function letGo(world: WorldState, car: CarEntry, cause: WreckCause): boolean {
  if (!wreckable(world, car)) return false;
  startWreck(car.phys, car.spec, cause);
  return true;
}

/** About to hit the barrier hard? Let go a step before, so that the hit itself is taken as a wreck. */
export function wallAhead(world: WorldState, car: CarEntry, proj: TrackProjection, wall: number, reach: number, dt: number): boolean {
  const p = car.phys;
  const side = proj.lateral >= 0 ? 1 : -1;
  const into = side * (p.vx * rightX(proj.heading) + p.vz * rightZ(proj.heading));
  return into > WALL_SPEED && Math.abs(proj.lateral) + reach + into * dt > wall && letGo(world, car, 'barrier');
}

/** A tyre climbed another one with this impulse (N·s): the car leaves its wheels (true) or hops on its springs. */
export function climbed(world: WorldState, car: CarEntry, wheel: number, impulse: number): boolean {
  const { phys: p, spec } = car;
  const hub = [wheelX(wheel), spec.wheelRadius, wheelZ(spec, wheel)] as const;
  const mass = heft(p, spec, hub), speed = impulse / mass;
  if (speed > LAUNCH && letGo(world, car, 'wheel')) {
    kick(p, spec, hub, speed);
    return true;
  }
  // (a car that cannot be wrecked gets no more than its springs take)
  const state = p.internal.suspension;
  const rising = state ? state.heaveRate + hub[2] * state.pitchRate + hub[0] * state.rollRate : 0;
  liftWheel(p, spec, wheel, wreckable(world, car) ? impulse : Math.min(impulse, mass * Math.max(0, SPRING_HOP - rising)));
  return false;
}

/** After a step on its wheels: thrown off them, or caught sideways by a kerb? `heights`: the kerb under each wheel before. */
export function leftWheels(world: WorldState, car: CarEntry, heights: readonly number[], dt: number): void {
  const { phys: p, spec } = car;
  const state = p.internal.suspension;
  if (!state) return;
  if (state.heave > HOP_HEIGHT || Math.abs(p.pitch) > HOP_TILT || Math.abs(p.roll) > HOP_TILT) {
    letGo(world, car, p.surface === 'kerb' ? 'kerb' : 'wheel');
    return;
  }
  const slide = Math.abs(p.vLat);
  if (slide < KICK_SPEED) return;
  for (const i of p.vLat > 0 ? [1, 3] : [0, 2]) {
    const slope = Math.min(KERB_SLOPE, (state.wheels[i].height - (heights[i] ?? 0)) / (slide * dt));
    if (slope < KERB_SLOPE / 2 || !letGo(world, car, 'kerb')) continue;
    kick(p, spec, [Math.sign(wheelX(i)) * 0.7, 0.05, wheelZ(spec, i) * 0.6], KICK * slope * slide);
    return;
  }
}

function surroundings(world: WorldState, track: BuiltTrack, car: CarEntry, proj: TrackProjection): Place {
  const p = car.phys;
  const [tyre, hull] = FRICTION[proj.surface];
  const wet = 1 - (1 - WET_FRICTION) * Math.min(1, Math.max(0, world.weather.wetness));
  const slope = (sampleAt(track, track.py, proj.s + SLOPE_SPAN) - sampleAt(track, track.py, proj.s - SLOPE_SPAN)) / (2 * SLOPE_SPAN);
  const lim = barrierLimits(track, proj.s, proj.lateral);
  const rx = rightX(proj.heading), rz = rightZ(proj.heading);
  // each barrier runs its own way: outwards or inwards from the road, by what it moves over the span
  const before = barrierLimits(track, proj.s - SLOPE_SPAN, proj.lateral), after = barrierLimits(track, proj.s + SLOPE_SPAN, proj.lateral);
  const wall = (side: 1 | -1, limit: number, from: number, to: number): Wall => {
    const lean = clamp((to - from) / (2 * SLOPE_SPAN), -MAX_LEAN, MAX_LEAN), k = side / Math.hypot(1, lean);
    const nx = k * (rx - lean * forwardX(proj.heading)), nz = k * (rz - lean * forwardZ(proj.heading));
    return { nx, nz, d: nx * p.x + nz * p.z + Math.abs(k) * side * (limit - proj.lateral) };
  };
  const walls = [wall(1, lim.max, before.max, after.max), wall(-1, lim.min, before.min, after.min)];
  const along = p.vx * forwardX(proj.heading) + p.vz * forwardZ(proj.heading);
  const { hits } = roadUnder(track, car.spec, p.x, p.z, p.yaw, proj.index, proj.height);
  return {
    tyre: tyre * wet, hull, ax: -G * slope * forwardX(proj.heading), az: -G * slope * forwardZ(proj.heading), walls,
    bend: sampleAt(track, track.bend, proj.s) * along * along, under: hits.map((hit, i) => kerbUnder(track, hit, p.yaw, tyreHalf(i)).rise + bumpAt(track, hit.s, hit.lateral)),
  };
}

/** One step of a car off its wheels. */
export function stepWrecked(world: WorldState, track: BuiltTrack, car: CarEntry, dt: number): void {
  const { phys: p, spec } = car;
  const w = p.internal.wreck;
  if (!w || (w.still >= REST && isBroken(p))) return; // it lies there
  // (the road under it: the height it flies at must not take it for a car on a bridge)
  const place = (): TrackProjection => projectToTrack(track, p.x, p.z, p.trackIndex, p.y - w.lift);
  stepWreck(p, spec, surroundings(world, track, car, place()), dt);
  applyProjection(car, place());

  const mult = damageMultiplier(world) * spec.damageScale;
  const blow = takeBlow(p);
  if (blow) {
    applyImpactDamage(p, blow.impulse, blow.forward > spec.length * 0.3, mult, (blow.forward >= 0 ? 0 : 2) + (blow.left < 0 ? 1 : 0), blow.earlier);
    // the corner that broke lets its wheel go, and so does any other that took a hit like that
    if (isBroken(p)) blow.wheels.forEach((j, i) => { if (i === p.damageCorner || j * mult > TEAR) p.torn = (p.torn ?? 0) | (1 << i); });
    reportContact(world, car, null, blow.earlier + blow.impulse);
  }
  if (isBroken(p)) return;
  if (standing(p)) endWreck(p, car.spec);
  else if (w.over || w.still >= REST) {
    // on its roof, or left leaning on something: nobody drives on from there
    p.damage.suspension = 1;
    if (w.over) p.damage.rearWing = 1;
  }
}
