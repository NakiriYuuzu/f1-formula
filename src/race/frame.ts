/**
 * View-model builders: RenderFrame for renderer / audio (cars in world.cars order plus the time-trial ghost,
 * carId -1, interpolated at player 0's current lap time) and best-lap ghost extraction.
 */
import type { BuiltTrack, CarEntry, CarPhysicsState, CarRenderState, GhostData, RenderFrame, SafetyCarRenderState, WorldState } from '../core/types';
import { matrixOf, attitudeOf, turned } from '../core/attitude';
import { TAU, angleDiff, clamp01, wrapAngle } from '../core/math';
import { axleGeometry } from '../physics/spec';
import { lieOf, roadUnder } from '../track/road';
import { sampleAt } from '../track/track';
import { wheelSlides } from '../physics/body';
import { cornerHeight } from '../physics/suspension';
import { fin, inGarage } from './events';
import { isHazard } from './control';
import { GHOST_DT } from './timing';
import { pitNext, pitWork } from './pitWork';

/** Half the distance (m) over which the road grade under a car is measured (≈ half its wheelbase). */
const GRADE_HALF_SPAN = 1.8;

/** Grade of the lap at `s` as a nose-up pitch angle (rad). */
function gradePitch(track: BuiltTrack, s: number): number {
  if (!Number.isFinite(s)) return 0;
  const rise = sampleAt(track, track.py, s + GRADE_HALF_SPAN) - sampleAt(track, track.py, s - GRADE_HALF_SPAN);
  return Math.atan(fin(rise) / (2 * GRADE_HALF_SPAN));
}

/** Where a car standing in its box is in its stop (CarRenderState.pitService): the tyre change runs over the time after
 * the hold. */
function pitService(car: CarEntry): number {
  const r = car.race;
  const elapsed = r.pitStopTotal - car.pit.timer;
  return (elapsed - r.pitHold) / (r.pitStopTotal - r.pitHold);
}

/** A car off its wheels: its attitude over the road, tilted with the road's grade, and its height. */
function wreckPose(track: BuiltTrack, p: CarPhysicsState, lift: number, grade: number): Pick<CarRenderState, 'yaw' | 'pitch' | 'roll' | 'lift' | 'groundPitch'> {
  const tx = track.tx[p.trackIndex], tz = track.tz[p.trackIndex];
  const groundPitch = grade * (tx * Math.sin(p.yaw) + tz * Math.cos(p.yaw));
  return { ...attitudeOf(turned(matrixOf(p), -tz * grade, 0, tx * grade)), lift, groundPitch };
}

function carState(world: WorldState, track: BuiltTrack, car: CarEntry): CarRenderState {
  const p = car.phys;
  const w = world.weather;
  const wet = car.phys.tire.compound === 'inter' || car.phys.tire.compound === 'wet';
  // (online host: a held / extra step of a remote player's car drawn spread out)
  const d = car.race.netDraw;
  const x = fin(p.x + (d ? d.x : 0)), z = fin(p.z + (d ? d.z : 0));
  const { suspension, wreck } = p.internal;
  const under = roadUnder(track, car.spec, x, z, fin(p.yaw), p.trackIndex, p.y - (wreck?.lift ?? 0)), ground = lieOf(under);
  // (without load a wheel hangs at the end of its travel, over the road)
  const gap = (i: number): number => {
    const w = suspension!.wheels[i];
    return w.load > 0 ? 0 : Math.max(0, w.compression + cornerHeight(p, suspension!, car.spec, i) - w.height);
  };
  const slides = suspension && (wreck ? suspension.wheels.map((wheel) => (wheel.load > 0 && p.speed > 3 ? 2 : 0)) : wheelSlides(p, car.spec, suspension));
  const off = wreck && wreckPose(track, p, wreck.lift, gradePitch(track, p.s));
  const serviced = car.pit.phase === 'stopped' && car.race.pitStopTotal > car.race.pitHold;
  // Every field in every state, undefined where there is nothing to tell: with fields that come and go, the first car to spark, crash or
  // stop would look new to all the code that reads these states, and the engine would throw away what it has compiled of it in one frame.
  return {
    carId: car.id,
    x,
    y: fin(p.y + (d ? d.y : 0)),
    z,
    yaw: off ? off.yaw : fin(p.yaw),
    pitch: off ? off.pitch : fin(p.pitch) + ground.pitch,
    groundPitch: off ? off.groundPitch : ground.pitch,
    roll: off ? off.roll : fin(p.roll) + ground.roll,
    groundRoll: ground.roll,
    lift: off?.lift,
    speed: fin(p.speed),
    steerAngle: fin(p.steerAngle),
    wheelSpin: fin(p.wheelSpin) % TAU,
    heave: suspension && suspension.heave + (wreck ? 0 : under.middle - p.y),
    wheels: slides && suspension?.wheels.map(({ spin, compression, load, water, slip, spray }, i) =>
      ({ spin, compression, load, water, slip, spray, slide: slides[i], ride: Math.max(0, car.spec.rideHeight - compression), gap: gap(i) })),
    skid: suspension?.skid && !wreck && suspension.skid[0] + suspension.skid[1] > 0 ? suspension.skid : undefined,
    rubs: wreck?.rubs.length ? wreck.rubs : undefined,
    tread: [...p.tire.tread],
    discs: [...p.discs],
    throttle: fin(p.throttle),
    brake: fin(p.brake),
    rpm: fin(p.rpm),
    gear: p.gear,
    drsOpen: p.drs.open,
    compound: p.tire.compound,
    tyre: { laps: p.tire.laps + clamp01(fin(p.s / track.length)), wear: clamp01(fin(p.tire.wear)) },
    rainLight: w.rain > 0.12 || w.wetness > 0.25 || wet,
    limiter: p.limiter,
    pitService: serviced ? pitService(car) : undefined,
    pitWork: serviced ? pitWork(car) : undefined,
    pitNext: pitNext(world, track, car),
    damage: {
      frontWing: clamp01(fin(p.damage.frontWing)),
      rearWing: clamp01(fin(p.damage.rearWing)),
      floor: clamp01(fin(p.damage.floor)),
      suspension: clamp01(fin(p.damage.suspension)),
      corner: p.damageCorner,
      torn: p.torn || undefined,
    },
    slip: clamp01(Math.max(Math.abs(fin(p.slipAngleRear)) / 0.15, Math.abs(fin(p.slipRatio)) * 3, fin(p.lockup))),
    lockup: clamp01(fin(p.lockup)),
    impact: Math.max(0, fin(p.impact)),
    surface: p.surface,
    boost: p.ers.overtakeActive,
    visible: (car.status !== 'retired' || isHazard(car)) && !inGarage(world, car),
    ghost: false,
  };
}

/** Ghost car at `lapTime` seconds into its lap; null when no sample data. */
function ghostState(track: BuiltTrack, ghost: GhostData, lapTime: number, visible: boolean): CarRenderState | null {
  const n = Math.floor(ghost.samples.length / 4);
  const dt = ghost.dt > 0 ? ghost.dt : GHOST_DT;
  if (n < 1) return null;
  const u = Math.max(0, fin(lapTime) / dt);
  const i = Math.min(n - 1, Math.floor(u));
  const j = Math.min(n - 1, i + 1);
  const f = j > i ? Math.min(1, u - i) : 0;
  const s = ghost.samples;
  const x = fin(s[i * 4] + (s[j * 4] - s[i * 4]) * f);
  const y = fin(s[i * 4 + 1] + (s[j * 4 + 1] - s[i * 4 + 1]) * f);
  const z = fin(s[i * 4 + 2] + (s[j * 4 + 2] - s[i * 4 + 2]) * f);
  const yaw = wrapAngle(fin(s[i * 4 + 3]) + angleDiff(fin(s[i * 4 + 3]), fin(s[j * 4 + 3])) * f);
  const speed = j > i ? Math.hypot(s[j * 4] - s[i * 4], s[j * 4 + 2] - s[i * 4 + 2]) / dt : 0;
  const ground = lieOf(roadUnder(track, axleGeometry(), x, z, yaw, undefined, y));
  return {
    carId: -1,
    x,
    y,
    z,
    yaw,
    ...ground,
    groundPitch: ground.pitch,
    groundRoll: ground.roll,
    speed: fin(speed),
    steerAngle: 0,
    wheelSpin: 0,
    throttle: 0,
    brake: 0,
    rpm: 0,
    gear: 0,
    drsOpen: false,
    compound: 'soft',
    rainLight: false,
    limiter: false,
    damage: { frontWing: 0, rearWing: 0 },
    slip: 0,
    lockup: 0,
    impact: 0,
    surface: 'asphalt',
    boost: false,
    visible,
    ghost: true,
  };
}

function safetyCarState(world: WorldState, track: BuiltTrack): SafetyCarRenderState | null {
  const sc = world.session.control.safetyCar;
  if (world.session.kind !== 'race' || !sc.onTrack) return null;
  return {
    x: fin(sc.x), y: fin(sc.y), z: fin(sc.z), yaw: fin(sc.yaw), pitch: gradePitch(track, sc.s),
    speed: fin(sc.speed), wheelSpin: fin(sc.wheelSpin), lightsOn: sc.lightsOn, greenLight: world.cars.some((c) => c.flags.duty === 'waved'),
  };
}

/** What the marshals show beside the cautions: blue flags and the finish. Online guests take it from their mirror world. */
export function marshalFlags(world: WorldState): Pick<NonNullable<RenderFrame['raceControl']>, 'blue' | 'chequered' | 'brokenMarkers'> {
  const blue = world.cars.filter((c) => c.flags.shown === 'blue').map((c) => c.id);
  const at = world.session.chequeredAt;
  const { brokenMarkers } = world.session.control;
  return { ...(blue.length > 0 && { blue }), ...(at !== null && { chequered: at }), ...(brokenMarkers && { brokenMarkers: brokenMarkers.slice() }) };
}

export function renderFrame(world: WorldState, track: BuiltTrack): RenderFrame {
  const cars = world.cars.map((c) => carState(world, track, c));
  const ghost = world.config.ghost;
  if (ghost && ghost.layoutId === track.id && world.session.kind === 'timeTrial') {
    const player = world.cars.find((c) => c.playerIndex === 0);
    const lap = player ? player.timing.lap : 0;
    const lapTime = player ? player.timing.currentLapTime : 0;
    const visible = !!player && lap >= 1 && lapTime <= fin(ghost.lapTime, 0) + 1 && player.status !== 'retired';
    const g = ghostState(track, ghost, visible ? lapTime : 0, visible);
    if (g) cars.push(g);
  }
  const s = world.session;
  const raceStarted = s.kind !== 'race' || (s.phase !== 'pre' && s.phase !== 'lights');
  return {
    time: world.time,
    cars,
    startLights: { lit: s.lightsOn, out: raceStarted },
    weather: {
      kind: world.weather.kind, rain: clamp01(fin(world.weather.rain)),
      wetness: clamp01(fin(world.weather.wetness)), offLine: clamp01(fin(world.weather.offLine, world.weather.wetness)),
    },
    safetyCar: safetyCarState(world, track),
    raceControl: s.kind === 'race' ? { mode: s.control.mode, sectorFlags: s.control.sectorFlags.slice(), ...marshalFlags(world) } : undefined,
  };
}

/** Best valid lap of a car as ghost data (recorded for human cars outside races), or null. */
export function ghostOf(world: WorldState, carId: number): GhostData | null {
  const car = world.cars[carId];
  if (!car || car.race.ghostBestTime === null || car.race.ghostBest.length < 8) return null;
  return {
    layoutId: world.config.layoutId,
    lapTime: car.race.ghostBestTime,
    driverId: car.driverId,
    teamId: car.teamId,
    dt: GHOST_DT,
    samples: car.race.ghostBest.slice(),
  };
}
