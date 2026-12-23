/**
 * Foam markers in the run-off at the exit of the slower corners (RULEBOOK.incidents.markers). They stop nobody: a car that
 * runs wide goes through them, and the pieces on the road are race control's problem (control.ts). Where they stand follows
 * from the track alone; which are broken is `control.brokenMarkers`.
 */
import type { BuiltTrack, WorldState } from '../core/types';
import { forwardX, forwardZ, rightX, rightZ } from '../core/math';
import { isInPitZone, poseAt, sampleAt, wrapS } from '../track/track';

export interface TrackMarker {
  s: number;
  lateral: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

/** Corners taken slower than this (m/s) have markers. */
const CORNER_SPEED = 50;
/** Markers of a corner, and the metres between them. */
const COUNT = 3;
const APART = 7;
/** Distance (m) beyond the kerb, and the run-off a marker needs behind it. */
const BEYOND_KERB = 2.2;
const ROOM = 3;
/** Half the marker (m) and the slowest car (m/s) that breaks it. */
const HALF_SIZE = 0.35;
const BREAK_SPEED = 4;

const cache = new WeakMap<BuiltTrack, readonly TrackMarker[]>();

export function trackMarkers(track: BuiltTrack): readonly TrackMarker[] {
  const known = cache.get(track);
  if (known) return known;
  const out: TrackMarker[] = [];
  for (const corner of track.corners) {
    if (corner.minSpeed > CORNER_SPEED) continue;
    // a car runs wide on the outside
    const right = corner.direction < 0;
    const [kerb, runoff] = right ? [track.kerbRight, track.runoffRight] : [track.kerbLeft, track.runoffLeft];
    for (let i = 0; i < COUNT; i++) {
      const s = wrapS(track, corner.endS + (i - 1) * APART);
      const beyond = sampleAt(track, kerb, s) + BEYOND_KERB;
      const deck = track.deck[Math.round(s / track.spacing) % track.count] === 1;
      if (deck || isInPitZone(track, s) || sampleAt(track, runoff, s) < beyond + ROOM) continue;
      const lateral = (right ? 1 : -1) * (sampleAt(track, track.halfWidth, s) + beyond);
      const pose = poseAt(track, s, lateral);
      out.push({ s, lateral, x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw });
    }
  }
  cache.set(track, out);
  return out;
}

/** Break the markers the cars have run through in this step. Returns them, each with the car (id). */
export function breakMarkers(world: WorldState, track: BuiltTrack): (TrackMarker & { carId: number })[] {
  const hit: (TrackMarker & { carId: number })[] = [];
  const markers = trackMarkers(track);
  const broken = (world.session.control.brokenMarkers ??= []);
  for (const car of world.cars) {
    const { x, z, yaw, speed, lateral, s } = car.phys;
    if (car.status !== 'running' || speed < BREAK_SPEED || Math.abs(lateral) < sampleAt(track, track.halfWidth, s)) continue;
    for (let i = 0; i < markers.length; i++) {
      const dx = markers[i].x - x;
      const dz = markers[i].z - z;
      if (Math.abs(dx * forwardX(yaw) + dz * forwardZ(yaw)) > car.spec.length / 2 + HALF_SIZE) continue;
      if (Math.abs(dx * rightX(yaw) + dz * rightZ(yaw)) > car.spec.width / 2 + HALF_SIZE) continue;
      if (broken.includes(i)) continue;
      broken.push(i);
      hit.push({ ...markers[i], carId: car.id });
    }
  }
  return hit;
}
