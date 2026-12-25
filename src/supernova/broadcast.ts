/** Who films a race for television: cameras on the car, cameras with long lenses along the barriers, which pan with it, and a helicopter. */
import { Vector3 } from 'three';
import { angleDiff, smoothstep } from '../core/math';
import type { BuiltTrack, CarRenderState } from '../core/types';
import type { axleGeometry } from '../physics/spec';
import type { RigContext } from '../render/cameras';
import type { TrackFrame } from '../render/track/trackFrame';
import { poseAt } from '../track/project';
import type { Furniture } from './circuit/furniture';

/** The cameras on a car, in the frame of the physics: car/ is drawn stretched to its axles. */
export function onboard({ cgToFront, cgToRear, wheelbase }: ReturnType<typeof axleGeometry>): NonNullable<RigContext['mounts']> {
  const on = (x: number, y: number, z: number): [number, number, number] => [x, y, (cgToFront - cgToRear) / 2 + z * wheelbase / 3.6];
  return {
    // In the middle of the bar on the roll hoop, with the halo, both mirrors and two fifths of the picture above the horizon.
    tcam: { at: on(0, 1.115, -.07), to: on(0, -.1, 14), fov: 54 },
    // Behind the visor, between the eyes. The pillar of the halo stands right before it: render/layers/cars.ts draws it so that what is
    // behind shows. Any higher, and the front of the halo would hide the start lights from the second place on the grid.
    cockpit: { at: on(0, .74, .215), to: on(0, .55, 12), fov: 74 },
    // Before the left one of the two pods on the nose, over the flaps of the front wing.
    nose: { at: on(.25, .51, 2.17), to: on(.16, 0, 14), fov: 58 },
  };
}

interface Post { s: number; position: Vector3; tall: number }
/** Where a picture is taken from, and how many metres of the car's place it is high: the lens follows from both. */
export interface Shot { position: Vector3; tall: number }

/** Metres between two places for a camera, and how far beyond the edge of the track one may stand. */
const SPACING = 45, BEYOND = 26;
/** Room (m) around a recovery vehicle that no picture is taken from or through, and to the nearest soft block. */
const TRUCK = { stand: 24, look: 4 }, BLOCK_ROOM = 6;
/** A camera takes the car over up to so far ahead of it (m), and lets it go so far behind (m), but holds each picture for a while (s). */
const PICK_UP = 420, NEXT = 20, LET_GO = 110, HOLD = 2.5;
/** The helicopter takes every so many-th picture, for so many metres of the lap. */
const TURN = 6, FLIGHT = 400;
/** How far it flies behind the car, beside it and above it, and how much of the place its picture shows (m). */
const FLIGHT_AT = { back: 78, side: 52, up: 62, tall: 27 };

const hash = (n: number) => { const v = Math.sin(n * 91.7 + 3.1) * 43758.5453; return v - Math.floor(v); };

export class Director {
  private readonly posts: Post[] = [];
  private post = -1;
  private since = 0;
  /** Of the flight: where on the lap it began, and the heading it follows. */
  private flight?: { from: number; heading: number };
  private hint: number | undefined;

  constructor(private readonly track: BuiltTrack, private readonly frame: TrackFrame, tunnels: readonly { s0: number; s1: number }[] = [],
    private readonly bays: Furniture['bays'] = [], blocks: Furniture['blocks'] = []) {
    const { length, halfWidth, curvature, count, spacing } = track;
    for (let i = 0; i < Math.floor(length / SPACING); i++) {
      const s = i * SPACING, k = Math.round(s / spacing) % count;
      if (tunnels.some(({ s0, s1 }) => (s - s0 + 30 + length) % length < (s1 - s0 + 60 + length) % length)) continue;
      // Outside of a corner the car comes towards the lens. On a straight they take sides.
      const bend = curvature[(k + Math.round(30 / spacing)) % count], side = Math.abs(bend) > .003 ? -Math.sign(bend) : hash(i) < .5 ? 1 : -1;
      const out = (sign: number) => Math.min(frame.barrierAt(k, sign) - .7, halfWidth[k] + BEYOND);
      const { x, y, z } = poseAt(track, s, side * out(side)), near = (reach: number) => (o: { x: number; z: number }) => Math.hypot(o.x - x, o.z - z) < reach;
      if (bays.some(near(TRUCK.stand)) || blocks.some(near(BLOCK_ROOM))) continue;
      this.posts.push({ s, position: new Vector3(x, y + 2.4 + 3.2 * hash(i + .5), z), tall: 5.4 + 3.6 * hash(i + .25) });
    }
  }

  /** Is nothing but the track and its run-off between a camera and the car? */
  private sees({ x, y, z }: Vector3, car: CarRenderState) {
    const { track, frame } = this, dx = car.x - x, dz = car.z - z, long = dx * dx + dz * dz || 1;
    if (this.bays.some(o => {
      const t = Math.min(1, Math.max(0, ((o.x - x) * dx + (o.z - z) * dz) / long));
      return Math.hypot(x + dx * t - o.x, z + dz * t - o.z) < TRUCK.look;
    })) return false;
    // Two roads may run back to back with only their barriers between them.
    const steps = Math.min(90, Math.ceil(Math.sqrt(long) / 1.5));
    for (let i = 1; i < steps; i++) {
      const t = i / steps, px = x + dx * t, pz = z + dz * t, { index, lateral } = frame.nearest(px, pz);
      if (Math.abs(lateral) > frame.barrierAt(index, lateral) + .5 || y + (car.y + .6 - y) * t < track.py[index] + .35) return false;
    }
    return true;
  }

  /** The picture of this moment. `snap`: the clock or the car jumped. */
  shoot(car: CarRenderState, snap: boolean, dt: number, flying: boolean): Shot | undefined {
    const { track, posts } = this, { length } = track;
    if (!posts.length) return;
    const near = this.frame.nearest(car.x, car.z, snap ? undefined : this.hint), s = track.s[near.index];
    this.hint = near.index;
    this.since += dt;
    const ahead = (to: number, from = s) => ((to - from) % length + length) % length;
    const past = this.post < 0 ? 0 : length - ahead(posts[this.post].s), gone = past < length / 2 ? past : 0;
    const over = this.flight ? ahead(s, this.flight.from) > FLIGHT || !flying
      : gone > LET_GO || this.since > HOLD && (gone > 25 && this.since > 6 || !this.sees(posts[this.post].position, car));
    if (snap || this.post < 0 || over) {
      const wanted = posts.map((post, i) => ({ i, far: ahead(post.s) })).filter(({ far }) => far > NEXT && far < PICK_UP).sort((a, b) => b.far - a.far);
      const clear = wanted.find(({ i }) => this.sees(posts[i].position, car)), blind = snap || gone > LET_GO || this.post < 0;
      const next = (clear ?? wanted.at(-1))?.i ?? this.post;
      // Where no camera sees it, the one it has may still see it come round. Else the helicopter does.
      if (clear || blind || this.flight && !flying) {
        const takesOff = flying && (!clear || !this.flight && next % TURN === TURN - 1);
        this.flight = takesOff ? { from: s, heading: car.yaw } : undefined;
        this.post = next;
        this.since = 0;
      }
    }
    if (!this.flight) return posts[this.post];
    // It flies wide of the corners: its own heading follows that of the car slowly.
    this.flight.heading += angleDiff(this.flight.heading, car.yaw) * (1 - Math.exp(-.7 * dt * smoothstep(5, 40, car.speed)));
    const sin = Math.sin(this.flight.heading), cos = Math.cos(this.flight.heading), { back, side, up, tall } = FLIGHT_AT;
    return { position: new Vector3(car.x - back * sin + side * cos, car.y + up, car.z - back * cos - side * sin), tall };
  }
}
