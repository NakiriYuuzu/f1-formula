import { BufferGeometry, Color, Float32BufferAttribute } from 'three';
import type { BuiltTrack } from '../../core/types';
import type { TrackFrame } from '../../render/track/trackFrame';
import { forwardDistance, inRangeS } from '../../track/loop';
import { poseAt } from '../../track/project';
import type { Part } from '../contract';
import { Batch, type Laid } from './geometry';

/** Colour of the band painted beside the kerbs, where the run-off is paved. */
export const APRON = { temperate: 0x2c6b45, autumn: 0x2c6b45, tropical: 0x2c6b45, coastal: 0x1f5a94, desert: 0x1d6388, city: 0x1f4f8a } as const;

/** How hard the cars brake at each sample of the lap, 0..1: there the rubber lies thickest. A little of it where they pull away. */
export function tyreWork(t: BuiltTrack): Float64Array {
  const raw = t.speedProfile.map((v, i) => {
    const next = t.speedProfile[(i + 1) % t.count], change = (v * v - next * next) / (2 * t.spacing);
    return change > 0 ? Math.min(1, change / 32) : Math.min(.35, -change / 30);
  });
  return raw.map((_, i) => { let sum = 0; for (let k = -3; k <= 3; k++) sum += raw[(i + k + t.count) % t.count]; return sum / 7; });
}

/** Tyres 0.62 m wide and 0.21 m high, five on top of each other, in front of the rail where a car that misses a slow corner ends up. */
const TYRE = .62, HIGH = 5 * .21, BACK = .78;
/** Slower than this at the apex (m/s). Conveyor belt hangs before the tyres where cars are faster than the second. */
const SLOW = 47, BELTED = 26;

/**
 * `set` says how far the rail stands back at each sample to make room for them: the front of the tyres is where the rail was,
 * which is where the physics stops a car.
 */
export function tyreWalls(t: BuiltTrack, f: TrackFrame, free: (i: number, side: number) => boolean) {
  const set = { left: new Float64Array(t.count), right: new Float64Array(t.count) };
  if (t.def.street) return { set, parts: [] as Part[] };
  const colors = [0x26272a, 0xd9d5ca, 0x26272a, 0xa8212b].map(hex => new Color(hex));
  const belts = new Batch('Conveyor belts', 0x3a3b3d, .7, 'belt');
  const position: number[] = [], normal: number[] = [], place: number[] = [], color: number[] = [], index: number[] = [];
  for (const { startS, endS, direction, minSpeed } of t.corners) {
    if (minSpeed > SLOW) continue;
    const side = -direction, back = side > 0 ? set.right : set.left, wall = side > 0 ? f.barrierR : f.barrierL;
    const from = startS + 12, length = forwardDistance(t, from, endS) + 26;
    if (length > 260) continue;
    // Whole samples, so that the rail steps back between two of them.
    const inside = Array.from({ length: t.count }, (_, i) => i).filter(i => inRangeS(t, t.s[i], from, from + length));
    if (inside.length < 6 || !inside.every(i => free(i, side) && !t.deck[i] && f.isClearOfOther(t.px[i] + side * (wall[i] + 1.4) * t.rx[i], t.pz[i] + side * (wall[i] + 1.4) * t.rz[i], .6, i, 60))) continue;
    for (const i of inside) back[i] = BACK;
    const ordered = inside.sort((a, b) => forwardDistance(t, from, t.s[a]) - forwardDistance(t, from, t.s[b]));
    for (let n = 0; n + 1 < ordered.length; n++) {
      const i = ordered[n], j = ordered[n + 1], a = wall[i], b = wall[j], span = Math.hypot(t.px[j] + side * b * t.rx[j] - t.px[i] - side * a * t.rx[i], t.pz[j] + side * b * t.rz[j] - t.pz[i] - side * a * t.rz[i]);
      const stacks = Math.max(1, Math.round(span / TYRE));
      if (minSpeed > BELTED) {
        const end = (k: number, h: number): Laid => { const l = side * (wall[k] - .08); return { p: [t.px[k] + l * t.rx[k], t.py[k] + h, t.pz[k] + l * t.rz[k]], u: k === i ? t.s[i] : t.s[i] + t.spacing, v: h }; };
        const corners = [end(i, -.05), end(i, .94), end(j, .94), end(j, -.05)] as const;
        if (side > 0) belts.lay(...corners); else belts.lay(corners[1], corners[0], corners[3], corners[2]);
      }
      for (let k = 0; k < stacks; k++) {
        const u = (k + .5) / stacks, s = t.s[i] + u * t.spacing, at = poseAt(t, s, side * (a + (b - a) * u + TYRE / 2));
        const block = Math.floor(s / 9.3) & 3, { r, g, b: blue } = colors[block], first = position.length / 3, radius = span / stacks / 2;
        // Half a cylinder towards the road, then the top.
        const ahead = [Math.sin(at.yaw), Math.cos(at.yaw)], road = [side * Math.cos(at.yaw), -side * Math.sin(at.yaw)];
        for (let c = 0; c <= 6; c++) {
          const angle = Math.PI * (c / 6 - .5), x = Math.sin(angle) * ahead[0] + Math.cos(angle) * road[0], z = Math.sin(angle) * ahead[1] + Math.cos(angle) * road[1];
          for (const y of [-.4, HIGH]) {
            position.push(at.x + radius * x, at.y + y, at.z + radius * z);
            normal.push(x, 0, z);
            place.push(s + angle * radius, y + 1);
            color.push(r, g, blue);
          }
          if (c) { const v = first + 2 * c; index.push(...side > 0 ? [v - 2, v - 1, v + 1, v - 2, v + 1, v] : [v - 2, v + 1, v - 1, v - 2, v, v + 1]); }
        }
        const top = position.length / 3;
        for (const [x, z] of [[-1, 0], [-.6, .8], [.6, .8], [1, 0], [1, -1.6], [-1, -1.6]]) {
          position.push(at.x + radius * (x * ahead[0] + z * road[0]), at.y + HIGH, at.z + radius * (x * ahead[1] + z * road[1]));
          normal.push(0, 1, 0);
          place.push(s + x * radius, HIGH + 1);
          color.push(r * .4, g * .4, blue * .4);
        }
        for (let c = 1; c < 5; c++) index.push(top, ...side > 0 ? [top + c, top + c + 1] : [top + c + 1, top + c]);
      }
    }
  }
  belts.flush();
  if (!index.length) return { set, parts: [] as Part[] };
  const geometry = new BufferGeometry();
  for (const [name, values, size] of [['position', position, 3], ['normal', normal, 3], ['color', color, 3], ['roadUV', place, 2]] as const) {
    geometry.setAttribute(name, new Float32BufferAttribute(values, size));
  }
  geometry.setIndex(index);
  return { set, parts: [{ name: 'Tyre stacks', geometry, color: 0xffffff, roughness: .8, finish: 'tyreWall' }, ...belts.parts] as Part[] };
}
