import { Matrix4 } from 'three';
import { smoothstep } from '../core/math';
import type { BuiltTrack } from '../core/types';
import { projectToTrack } from '../track/project';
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
/** The glow of lamps in the air ends at this distance (m). */
const GLOW = 260;

/** The floodlights of a circuit: all of them light the ground, the nearest ones glow in the air and cast shadows. */
export class Floodlights {
  readonly lamps: Floodlight[] = [];

  /** `positions`: x, y, z of each lens. */
  constructor(positions: ArrayLike<number>, layout?: BuiltTrack) {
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
    const HEAD = 4 + 8 * MOST;
    const data = new Float32Array(HEAD + Math.max(4, cells.length)), words = new Uint32Array(data.buffer);
    data.set([left, top]);
    words.set([width, depth], 2);
    lamps.forEach(({ x, y, z, aimX, aimZ }, i) => data.set([x, y, z, 0, aimX, aimZ], 4 + 8 * i));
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
struct Floodlights { corner: vec2f, width: u32, depth: u32, lamps: array<Floodlight, ${MOST}>, cells: array<u32> }
const LAMP_CELL = f32(${CELL});
const BEAM_ALONG = f32(${BEAM.along});
const BEAM_BEHIND = f32(${BEAM.behind});
const BEAM_ACROSS = f32(${BEAM.across});
const LAMP_NEAR = f32(${NEAR});
const LAMP_FAR = f32(${FAR});`;
