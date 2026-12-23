import { Matrix4 } from 'three';
import { smoothstep } from '../core/math';
import type { BuiltTrack } from '../core/types';
import { PIT_BOX_COUNT, PIT_BOX_SPACING, type TrackFrame } from '../render/track/trackFrame';
import { indexAtS, sampleAt } from '../track/loop';
import { poseAt, projectToTrack } from '../track/project';
import { pointAt, project } from './circuit';
import { LIGHTS } from './render/frame';

/** A floodlight: where its lens is, and which way its head reaches over the road. */
export interface Floodlight { x: number; y: number; z: number; aimX: number; aimZ: number }

/**
 * What one head lights, as slopes from straight below it: along the road to both sides, across it from behind the mast to the
 * far verge. The beam in wgsl/lamps.wgsl ends inside these. A shadow map looks straight down through the same window, so its
 * texels are squares on the road.
 */
const BEAM = { along: 4.4, behind: .9, across: 2.7 };
/** Nearest and farthest things below a lens that cast shadows (m). Light ends at FAR: a mast up on a hill does not light the road at its foot. */
const NEAR = .6, FAR = 20;
/** Length of road under one shadow map (m), below a lens at its usual height. */
export const LAMP_REACH = 2 * BEAM.along * 12;
/** The lamps are looked up by the square of ground a point stands on (m). */
const CELL = 16, MOST = 255;
/** The upper bits of a cell name the garage before which it lies, from 1. How far the lamps of the pits reach: out of the doors, and past the ends of the row (m). */
const PIT_BITS = 27, PIT_REACH = { out: 17, aside: 9 };
/** The glow of lamps in the air ends at this distance (m). */
const GLOW = 260;
/** One garage of the pits: the middle of its door at the height of the lane, the way out to the lane, how deep it is and how far the row goes on along the lane, to both sides (m). */
export interface Garage { x: number; y: number; z: number; outX: number; outZ: number; depth: number; before: number; after: number }
/** Where each of them stands, as raceDetails() in circuit/racing.ts builds them. */
export function garageRow(track: BuiltTrack, { barrierR, barrierL, garageDepth }: TrackFrame): Garage[] {
  const { side, box } = track.pit, barrier = side > 0 ? barrierR : barrierL;
  return Array.from({ length: PIT_BOX_COUNT }, (_, i) => {
    const s = box + (i - (PIT_BOX_COUNT - 1) / 2) * PIT_BOX_SPACING, lat = side * sampleAt(track, barrier, s);
    const door = poseAt(track, s, lat), lane = poseAt(track, s, lat - side);
    const outX = lane.x - door.x, outZ = lane.z - door.z, next = poseAt(track, s + 1, lat);
    // `along` in wgsl/pits.wgsl is (-outZ, outX): does the lap run that way?
    const onwards = (next.z - door.z) * outX - (next.x - door.x) * outZ > 0, below = (i + .5) * PIT_BOX_SPACING, above = (PIT_BOX_COUNT - i - .5) * PIT_BOX_SPACING;
    return { x: door.x, y: door.y, z: door.z, outX, outZ, depth: Math.min(10, garageDepth[indexAtS(track, s)]), before: onwards ? below : above, after: onwards ? above : below };
  });
}

/** The floodlights of a circuit: all of them light the ground, the nearest ones glow in the air and cast shadows. */
export class Floodlights {
  readonly lamps: Floodlight[] = [];

  /** `positions`: x, y, z of each lens. `garages`: those of the pits, which are lit as well. */
  constructor(positions: ArrayLike<number>, layout?: BuiltTrack, private readonly garages: readonly Garage[] = []) {
    for (let i = 0; i < positions.length; i += 3) {
      const [x, y, z] = [positions[i], positions[i + 1], positions[i + 2]];
      let road: { x: number; z: number };
      if (layout) {
        const { index } = projectToTrack(layout, x, z, undefined, y - 12);
        road = { x: layout.px[index], z: layout.pz[index] };
      } else road = pointAt(project(x, z).s);
      const reach = Math.hypot(road.x - x, road.z - z) || 1;
      this.lamps.push({ x, y, z, aimX: (road.x - x) / reach, aimZ: (road.z - z) / reach });
    }
  }

  /** With `y`, lamps so far above it that they do not light it come late. */
  private nearest(x: number, z: number, y = Infinity) {
    return this.lamps.map((lamp, index) => ({ lamp, index, far: Math.hypot(lamp.x - x, lamp.z - z) + 4 * Math.max(0, lamp.y - y - .7 * FAR) })).sort((a, b) => a.far - b.far);
  }

  /** The LIGHTS nearest lamps with their strength. None of them switches on or off: each fades with the distance of the first one left out. */
  glowing(x: number, z: number) {
    const near = this.nearest(x, z), end = Math.min(GLOW, near[LIGHTS]?.far ?? Infinity);
    return near.slice(0, LIGHTS).map(({ lamp, far }) => ({ ...lamp, strength: 1 - smoothstep(end * .7, end, far) }));
  }

  /** The lamps that cast shadows around a car, likewise. */
  casting({ x, y, z }: { x: number; y: number; z: number }, count: number) {
    const near = this.nearest(x, z, y), end = near[count]?.far ?? Infinity;
    return near.slice(0, count).map(({ lamp, index, far }) => ({ lamp, index, strength: 1 - (end < Infinity ? smoothstep(end * .8, end, far) : 0) }))
      .filter(({ strength }) => strength > 0);
  }

  /** The buffer that `floodlights` in wgsl/lamps.wgsl reads. */
  pack(): Float32Array<ArrayBuffer> {
    const { lamps } = this;
    if (lamps.length > MOST) throw Error('Too many floodlights');
    // A box around all that each lamp lights.
    const boxes = lamps.map(({ x, z, aimX, aimZ }) => {
      const corners = [-BEAM.along, BEAM.along].flatMap(u => [-BEAM.behind, BEAM.across].map(v =>
        [x + FAR * (v * aimX - u * aimZ), z + FAR * (v * aimZ + u * aimX)]));
      const xs = corners.map(c => c[0]), zs = corners.map(c => c[1]);
      return { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
    });
    const left = Math.min(0, ...boxes.map(b => b.x0)), top = Math.min(0, ...boxes.map(b => b.z0));
    const width = Math.ceil((Math.max(1, ...boxes.map(b => b.x1)) - left) / CELL), depth = Math.ceil((Math.max(1, ...boxes.map(b => b.z1)) - top) / CELL);
    // Each cell tells how many lamps may light its ground and where their list starts. The lists follow the cells.
    const cells: number[] = new Array(width * depth), slack = Math.SQRT1_2 * CELL;
    const { along, behind, across } = BEAM;
    for (let j = 0; j < depth; j++) for (let i = 0; i < width; i++) {
      const x = left + (i + .5) * CELL, z = top + (j + .5) * CELL;
      const start = cells.length;
      lamps.forEach((lamp, index) => {
        const { x0, x1, z0, z1 } = boxes[index];
        if (Math.max(x0 - x, x - x1, z0 - z, z - z1) >= CELL / 2) return;
        const u = (x - lamp.x) * -lamp.aimZ + (z - lamp.z) * lamp.aimX, v = (x - lamp.x) * lamp.aimX + (z - lamp.z) * lamp.aimZ;
        if (Math.max(Math.abs(u) - along * FAR, v - across * FAR, -v - behind * FAR) < slack) cells.push(index);
      });
      cells[j * width + i] = start * 256 + cells.length - start;
    }
    // Which cells the lamps of the pits reach, from the back of the garages on, and the nearest garage. The rows are so straight that it does for the whole cell.
    const reached = new Map<number, { garage: number; far: number }>(), beside = PIT_BOX_SPACING / 2 + PIT_REACH.aside;
    this.garages.forEach(({ x, z, outX, outZ, depth: deep }, garage) => {
      for (let out = -deep - 1; out <= PIT_REACH.out; out += 2) for (let off = -beside; off <= beside; off += 2) {
        const i = Math.floor((x + out * outX - off * outZ - left) / CELL), j = Math.floor((z + out * outZ + off * outX - top) / CELL), cell = j * width + i;
        if (i < 0 || i >= width || j < 0 || j >= depth) continue;
        const far = Math.hypot(left + (i + .5) * CELL - x, top + (j + .5) * CELL - z);
        if (far < (reached.get(cell)?.far ?? Infinity)) reached.set(cell, { garage, far });
      }
    });
    for (const [cell, { garage }] of reached) cells[cell] += (garage + 1) * 2 ** PIT_BITS;
    const HEAD = 4 + 8 * (MOST + PIT_BOX_COUNT);
    const data = new Float32Array(HEAD + Math.max(4, cells.length)), words = new Uint32Array(data.buffer);
    data.set([left, top]);
    words.set([width, depth], 2);
    lamps.forEach(({ x, y, z, aimX, aimZ }, i) => data.set([x, y, z, 0, aimX, aimZ], 4 + 8 * i));
    this.garages.forEach(({ x, y, z, outX, outZ, depth, before, after }, i) => data.set([x, y, z, depth, outX, outZ, before, after], 4 + 8 * (MOST + i)));
    words.set(cells, HEAD);
    return data;
  }
}

/** World to clip space of the shadow map under a lamp: along the road from left to right, across it from bottom to top. */
export function lampClip({ x, y, z, aimX, aimZ }: Floodlight): Matrix4 {
  const { along, behind, across } = BEAM, half = (across + behind) / 2, middle = (across - behind) / 2, k = FAR / (FAR - NEAR);
  // Before the division by the distance below the lens.
  return new Matrix4().set(
    -aimZ / along, 0, aimX / along, 0,
    aimX / half, middle / half, aimZ / half, 0,
    0, -k, 0, -k * NEAR,
    0, -1, 0, 0,
  ).multiply(new Matrix4().makeTranslation(-x, -y, -z));
}

/** What wgsl/lamps.wgsl shares with this file. */
export const FLOODLIGHTS_WGSL = `struct Floodlight { at: vec4f, aim: vec4f }
struct Garage { door: vec4f, out: vec2f, along: vec2f }
struct Floodlights { corner: vec2f, width: u32, depth: u32, lamps: array<Floodlight, ${MOST}>, garages: array<Garage, ${PIT_BOX_COUNT}>, cells: array<u32> }
const LAMP_CELL = f32(${CELL});
const PIT_BITS = ${PIT_BITS}u;
const PIT_REACH = vec2f(${PIT_REACH.out}, ${PIT_REACH.aside});
const BEAM_ALONG = f32(${BEAM.along});
const BEAM_BEHIND = f32(${BEAM.behind});
const BEAM_ACROSS = f32(${BEAM.across});
const LAMP_NEAR = f32(${NEAR});
const LAMP_FAR = f32(${FAR});`;
