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
/** Nearest and farthest things below a lamp that it lights or that cast shadows (m). */
const NEAR = .6, FAR = 45;
/** Length of road under one shadow map (m), below a lens at its usual height. */
export const LAMP_REACH = 2 * BEAM.along * 12;
/** The lamps are looked up by the square of ground a point stands on (m), at most four each. */
const CELL = 16, PER_CELL = 4, NONE = 255;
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

  private nearest(x: number, z: number) {
    return this.lamps.map((lamp, index) => ({ lamp, index, far: Math.hypot(lamp.x - x, lamp.z - z) })).sort((a, b) => a.far - b.far);
  }

  /** The LIGHTS nearest lamps with their strength. None of them switches on or off: each fades with the distance of the first one left out. */
  glowing(x: number, z: number) {
    const near = this.nearest(x, z), end = Math.min(GLOW, near[LIGHTS]?.far ?? Infinity);
    return near.slice(0, LIGHTS).map(({ lamp, far }) => ({ ...lamp, strength: 1 - smoothstep(end * .7, end, far) }));
  }

  /** The lamps that cast shadows, likewise. */
  casting(x: number, z: number, count: number) {
    const near = this.nearest(x, z), end = near[count]?.far ?? Infinity;
    return near.slice(0, count).map(({ lamp, index, far }) => ({ lamp, index, strength: 1 - (end < Infinity ? smoothstep(end * .8, end, far) : 0) }))
      .filter(({ strength }) => strength > 0);
  }

  /** The buffer that `floodlights` in wgsl/lamps.wgsl reads. */
  pack(): Float32Array<ArrayBuffer> {
    const { lamps } = this;
    if (lamps.length >= NONE) throw Error('Too many floodlights');
    // A box around what each lamp lights on ground that lies up to 6 m lower than the road.
    const boxes = lamps.map(({ x, y, z, aimX, aimZ }) => {
      const deep = 19, corners = [-BEAM.along, BEAM.along].flatMap(u => [-BEAM.behind, BEAM.across].map(v =>
        [x + deep * (v * aimX - u * aimZ), z + deep * (v * aimZ + u * aimX)]));
      const xs = corners.map(c => c[0]), zs = corners.map(c => c[1]);
      return { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs), y };
    });
    const left = Math.min(0, ...boxes.map(b => b.x0)), top = Math.min(0, ...boxes.map(b => b.z0));
    const width = Math.ceil((Math.max(1, ...boxes.map(b => b.x1)) - left) / CELL), depth = Math.ceil((Math.max(1, ...boxes.map(b => b.z1)) - top) / CELL);
    const HEAD = 4 + 8 * NONE;
    const data = new Float32Array(HEAD + width * depth), words = new Uint32Array(data.buffer);
    data.set([left, top]);
    words.set([width, depth], 2);
    lamps.forEach(({ x, y, z, aimX, aimZ }, i) => data.set([x, y, z, 0, aimX, aimZ], 4 + 8 * i));
    words.fill(0xffffffff, HEAD);
    const { along, behind, across } = BEAM;
    for (let j = 0; j < depth; j++) for (let i = 0; i < width; i++) {
      const x = left + (i + .5) * CELL, z = top + (j + .5) * CELL;
      // How far beyond the edge of the beam the middle of the cell lies, as a slope.
      const reaching = lamps.map((lamp, index) => {
        const u = (x - lamp.x) * -lamp.aimZ + (z - lamp.z) * lamp.aimX, v = (x - lamp.x) * lamp.aimX + (z - lamp.z) * lamp.aimZ;
        const slack = .71 * CELL, off = Math.max(Math.abs(u) - slack - along * 19, v - slack - across * 19, -v - slack - behind * 19);
        return { index, off, far: Math.hypot(u, v) };
      }).filter(({ off }) => off < 0).sort((a, b) => a.far - b.far).slice(0, PER_CELL);
      let word = 0;
      for (let k = 0; k < PER_CELL; k++) word |= (reaching[k]?.index ?? NONE) << (8 * k);
      words[HEAD + j * width + i] = word >>> 0;
    }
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
struct Floodlights { corner: vec2f, width: u32, depth: u32, lamps: array<Floodlight, ${NONE}>, cells: array<u32> }
const LAMP_CELL = f32(${CELL});
const BEAM_ALONG = f32(${BEAM.along});
const BEAM_BEHIND = f32(${BEAM.behind});
const BEAM_ACROSS = f32(${BEAM.across});
const LAMP_NEAR = f32(${NEAR});
const LAMP_FAR = f32(${FAR});`;
