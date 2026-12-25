import { BufferGeometry, Float32BufferAttribute } from 'three';
import { smoothstep } from '../../core/math';
import type { CarRenderState } from '../../core/types';
import type { Part } from '../contract';
import { VERTEX_FLOATS, type Mesh } from '../mesh';
import { EXCHANGED, NOSE, ON, TAIL } from '../people/motion/jobs';
import { cut, type Field } from './geometry';

/** What can come off a car, by its bit in the mask of what is gone. The left of a pair is even, the right one more; wheels are in the order FL, FR, RL, RR. */
export const PIECE = { tip: 2, wing: 4, floorEdge: 6, mirror: 8, wheel: 10, endplate: 14, rearWing: 16,
  /** the bar on the roll hoop, and the driver's head: never break off, but the picture filmed from there does not show them */ camera: 17, head: 18,
  /** the rest of a nose with its wing: only the crew takes it off */ nose: 19,
  /** of the halo: never breaks off, but its driver sees past it */ pillar: 20 } as const;
/** Every piece that can break off. */
export const PIECES = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
export const isWheel = (piece: number) => piece >= PIECE.wheel && piece < PIECE.wheel + 4;
const bit = (piece: number) => 1 << piece;
const bits = (...pieces: number[]) => pieces.reduce((mask, piece) => mask | bit(piece), 0);

// What each part of CarRenderState.damage can cost the car.
const AT = {
  frontWing: bits(PIECE.tip, PIECE.tip + 1, PIECE.wing, PIECE.wing + 1),
  rearWing: bits(PIECE.rearWing, PIECE.endplate, PIECE.endplate + 1),
  floor: bits(PIECE.floorEdge, PIECE.floorEdge + 1, PIECE.mirror, PIECE.mirror + 1),
  suspension: bits(PIECE.wheel, PIECE.wheel + 1, PIECE.wheel + 2, PIECE.wheel + 3),
};
/** What a crew carries away and brings anew as one. */
export const EXCHANGE = { nose: AT.frontWing | bit(PIECE.nose), tail: AT.rearWing };
export type Harm = Required<Omit<CarRenderState['damage'], 'torn'>> & {
  /** it is off its wheels or has torn one: the physics says where each hangs on its tethers (render/car/wreckPose.ts) */
  tethered?: boolean;
};

/** The damage that still shows: the crew takes the broken parts off and puts new ones on in the course of its jobs. */
export function harmOf({ damage: { frontWing, rearWing, floor = 0, suspension = 0, corner = 0, torn }, pitWork: job, lift }: Pick<CarRenderState, 'damage' | 'pitWork' | 'lift'>): Harm {
  const after = (kind: string, ...earlier: string[]) => !job || job.kind === 'penalty' || earlier.includes(job.kind) ? 0 : job.kind === kind ? job.progress : 1;
  const front = after('frontWing'), rear = after('rearWing', 'frontWing'), aligned = after('suspension', 'frontWing', 'rearWing', 'floor');
  // a new wing is whole from the moment it is on, scratches go bit by bit
  const left = (damage: number, done: number, on: number) => damage * (damage >= EXCHANGED ? +(done < on) : 1 - smoothstep(.3, .65, done));
  return {
    frontWing: left(frontWing, front, ON.nose / NOSE), rearWing: left(rearWing, rear, ON.tail / TAIL), floor,
    suspension: suspension - Math.max(0, suspension - .25) * aligned, corner, ...((lift !== undefined || torn) && { tethered: true }),
  };
}

/** From here on a bent suspension has cut the tyre as well, and with `FOLDED` broken ones the wheel stays on its tethers. So do all of a car that left its wheels. */
export const PUNCTURE = .5;
const FOLDED = .35;
const chance = (id: number, corner: number) => Math.abs(Math.sin((id + 2) * 12.9898 + corner * 78.233) * 43758.5453) % 1;

/** What a car with this damage has lost. The same damage gives the same picture, in a replay as on every screen of an online race. */
export function brokenOff({ frontWing, rearWing, floor, suspension, corner, tethered }: Harm, id: number) {
  const hit = corner % 2, other = 1 - hit;
  let gone = 0;
  if (frontWing >= .3) gone |= bit(PIECE.tip + hit);
  if (frontWing >= .72) gone |= bits(PIECE.tip + other, PIECE.wing + hit);
  if (frontWing >= .92) gone |= bit(PIECE.wing + other);
  if (rearWing >= .25) gone |= bit(PIECE.endplate + hit);
  if (rearWing >= .75) gone |= AT.rearWing;
  if (floor >= .2) gone |= bit(PIECE.mirror + hit);
  if (floor >= .32) gone |= bit(PIECE.floorEdge + hit);
  if (floor >= .75) gone |= AT.floor;
  if (suspension >= 1 && !tethered && chance(id, corner) >= FOLDED) gone |= bit(PIECE.wheel + corner);
  return gone;
}
/** How far the front wing hangs on the side that was hit, as a slope: near the end of its strength it reaches the road. */
export const frontSag = (damage: number) => damage < .3 ? .05 * damage / .3 : .05 + .14 * Math.min(1, (damage - .3) / .25);

/** Keeps what a car has lost until it is repaired, also when a later hit does more harm on the other side. */
export class Breakage {
  private readonly cars = new Map<number, { gone: number; worst: Harm }>();

  /** What car `id` has lost by now. */
  follow(id: number, harm: Harm) {
    const last = this.cars.get(id), worst = { ...harm };
    let gone = brokenOff(harm, id);
    // A repair takes seconds, a sliver of the damage in each frame: only against the worst it was does it show.
    if (last) for (const part of ['frontWing', 'rearWing', 'floor', 'suspension'] as const) {
      if (harm[part] <= last.worst[part] - .04) continue;
      gone |= last.gone & AT[part];
      worst[part] = Math.max(harm[part], last.worst[part]);
    }
    this.cars.set(id, { gone, worst });
    return gone;
  }
  /** The clock jumped: only the damage itself is known. */
  forget() { this.cars.clear(); }
}

const saw = (v: number) => Math.abs(v - Math.floor(v) - .5);
/** A torn edge: positive beyond `at` metres from the middle, on one side of the car. */
const torn = (side: 1 | -1, at: number): Field => (x, y, z) => side * x - at - .06 * saw(z * 9.7 + y * 4) - .034 * saw(z * 27.1 + 3 * y);
const MIDDLE = .13, TIP = .56, ARM = .4, SLAB = .64;
/** The nose comes off here, just ahead of the front tyres (m). */
const BULKHEAD = 2.17;
const ahead: Field = (_x, _y, z) => z - BULKHEAD;
/** The strip of the floor that ends in the edge wing. */
const strip = (side: 1 | -1): Field => {
  const outside = torn(side, SLAB);
  return (x, y, z) => Math.min(outside(x, y, z), z + 1.12 + .1 * side * x, .48 - z);
};
const WHEEL_END = /^(front|rear)-(leading-|trailing-)?(lower-|upper-)?(arm|track-link|pushrod|driveshaft|ball-joint|lower-joint|joint)/;

/** Marks what can break off a car, and cuts parts in two where they would tear. */
export function breakable(parts: Part[]): Part[] {
  const out: Part[] = [];
  function divide(part: Part, ...cuts: [field: Field, piece: number][]) {
    let rest: Part | undefined = part;
    for (const [field, piece] of cuts) {
      if (!rest) return;
      const [inside, outside] = cut(rest.geometry, field);
      if (inside) out.push({ ...rest, geometry: inside, piece });
      rest = outside ? { ...rest, geometry: outside } : undefined;
    }
    if (rest) out.push(rest);
  }
  for (const part of parts) {
    const { name, corner, group } = part;
    const right = +name.includes('-right'), side = right ? -1 : 1;
    if (corner !== undefined && group !== 'body') out.push({ ...part, piece: PIECE.wheel + corner });
    else if (/^front-(mainplane|slot|cascade|fence|tip|diveplane|footplate)/.test(name)) {
      divide(part, [torn(1, TIP), PIECE.tip], [torn(-1, TIP), PIECE.tip + 1], [torn(1, MIDDLE), PIECE.wing], [torn(-1, MIDDLE), PIECE.wing + 1], [ahead, PIECE.nose]);
    } else if (/^(front-)?nose/.test(name)) {
      divide(part, [ahead, PIECE.nose]);
      if (name === 'nose') out.push(...closed(part, out[out.length - 1].geometry));
    } else if (/^rear-(scroll|marker)/.test(name)) out.push({ ...part, piece: PIECE.endplate + right });
    else if (/^rear-(cranked|swept|flight)|^flap-/.test(name)) out.push({ ...part, piece: PIECE.rearWing });
    else if (/^floor-(edge|bargeboard)/.test(name)) out.push({ ...part, piece: PIECE.floorEdge + right });
    else if (name.startsWith('venturi-floor')) divide(part, [strip(side), PIECE.floorEdge + right]);
    else if (name.startsWith('mirror-')) out.push({ ...part, piece: PIECE.mirror + right });
    else if (WHEEL_END.test(name)) divide(part, [torn(side, ARM), PIECE.wheel + 2 * +name.startsWith('rear') + right]);
    else out.push(part);
  }
  return out;
}

/** What shows where the nose has come off: a dark wall on the car, and one on the nose. */
function closed(part: Part, geometry: BufferGeometry): Part[] {
  const at = geometry.getAttribute('position').array, rim: [number, number][] = [];
  for (let i = 0; i < at.length; i += 3) if (Math.abs(at[i + 2] - BULKHEAD) < 1e-4) rim.push([at[i], at[i + 1]]);
  const middle = rim.reduce((sum, [, y]) => sum + y / rim.length, 0);
  rim.sort((a, b) => Math.atan2(a[1] - middle, a[0]) - Math.atan2(b[1] - middle, b[0]));
  return ([[1, 0], [-1, PIECE.nose]] as const).map(([side, piece]) => {
    const wall = new BufferGeometry(), index = rim.flatMap((_, i) => side > 0 ? [0, i + 1, (i + 1) % rim.length + 1] : [0, (i + 1) % rim.length + 1, i + 1]);
    wall.setAttribute('position', new Float32BufferAttribute([0, middle, BULKHEAD, ...rim.flatMap(([x, y]) => [x, y, BULKHEAD])], 3));
    wall.setAttribute('normal', new Float32BufferAttribute([...rim, 0].flatMap(() => [0, 0, side]), 3));
    wall.setIndex(index);
    return { ...part, name: 'bulkhead', geometry: wall, color: 0x101113, finish: 'carbon', ...(piece && { piece }) };
  });
}

export interface Loose {
  mesh: Mesh;
  /** where its middle was on the car (left, up, ahead), and half its size (m) */
  centre: [number, number, number];
  half: [number, number, number];
}
/** Takes everything that can break off out of the packed mesh of a car, by piece and each about its own middle. A wheel comes without the ends of its arms. */
export function loosen({ vertices, indices }: Mesh): Map<number, Loose> {
  // Every vertex belongs to one piece: where it stands in the mesh of that, and which one stands there.
  const place = new Int32Array(vertices.length / VERTEX_FLOATS).fill(-1), found = new Map(PIECES.map(piece => [piece, { from: [] as number[], index: [] as number[] }]));
  for (let i = 0; i < indices.length; i += 3) {
    const o = indices[i] * VERTEX_FLOATS, piece = Math.floor(vertices[o + 13]), part = found.get(piece);
    if (!part || (isWheel(piece) && vertices[o + 12] === 1)) continue;
    for (let j = i; j < i + 3; j++) {
      const v = indices[j];
      if (place[v] < 0) place[v] = part.from.push(v) - 1;
      part.index.push(place[v]);
    }
  }
  const out = new Map<number, Loose>();
  for (const [piece, { from, index }] of found) {
    if (!index.length) continue;
    const own = new Float32Array(from.length * VERTEX_FLOATS), low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
    from.forEach((v, k) => {
      own.set(vertices.subarray(v * VERTEX_FLOATS, (v + 1) * VERTEX_FLOATS), k * VERTEX_FLOATS);
      for (let c = 0; c < 3; c++) { const x = own[k * VERTEX_FLOATS + c]; low[c] = Math.min(low[c], x); high[c] = Math.max(high[c], x); }
    });
    // A wheel turns about its hub.
    const centre = isWheel(piece) ? [0, 0, 0] : low.map((v, c) => (v + high[c]) / 2);
    for (let o = 0; o < own.length; o += VERTEX_FLOATS) for (let c = 0; c < 3; c++) own[o + c] -= centre[c];
    out.set(piece, { mesh: { vertices: own, indices: new Uint32Array(index) }, centre: centre as Loose['centre'], half: low.map((v, c) => Math.max(.004, (high[c] - v) / 2)) as Loose['half'] });
  }
  return out;
}
