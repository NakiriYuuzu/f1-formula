import { Color } from 'three';
import type { BuiltTrack } from '../core/types';
import type { Furniture } from './circuit/furniture';
import { WATER, type Part } from './contract';

// Interleaved GPU layout, shared by the circuit and all car instances.
export const VERTEX_FLOATS = 14;
export const JOINTS = 9; // chassis, 4 rotating wheels, 4 non-rotating uprights
export const finishes = {
  paint: 1, asphalt: 2, grass: 3, kerb: 4, lamp: 5, rubber: 6, brake: 7, rainLight: 8, glass: 9,
  line: 10, start: 11, podLeft: 12, podRight: 13, centre: 14, headlight: 15, compound: 16,
  flap: 17, frontWing: 18, rearWing: 19, terrain: 20, leaves: 21, facade: 22, barrier: 23, meshFence: 24, crew: 25, spectator: 26, steering: 27,
  carbon: 30, visor: 31, roadPaint: 32, tyreWall: 33, guardRail: 34, panel: 35, cloth: 36, display: 37, // 28 and 29 belong to the land
};
export interface Mesh {
  vertices: Float32Array<ArrayBuffer>;
  indices: Uint32Array<ArrayBuffer>;
}
export interface RaceMeshes {
  /** `mid` and `far` stand in for the car at a distance; the far mesh carries its own helmet, so no decals are drawn on it */
  cars: Map<number, { car: Mesh; mid?: Mesh; far?: Mesh; decals?: Mesh }>;
  full: Mesh;
  corners?: Mesh;
}
export interface Models {
  race?: RaceMeshes;
  teams: { car: Mesh; numbers: [Mesh, Mesh] }[];
  layout?: BuiltTrack;
  /** what stands beside the lap and moves, see circuit/furniture.ts */
  furniture?: Furniture;
  circuits: { id: string; name: string; classic: boolean }[];
  track: Mesh;
  lamps: Float32Array<ArrayBuffer>;
}

export function joint(part: Part): number {
  if (!part.group || part.group === 'body') return 0;
  if (part.corner === undefined) throw Error(`${part.name} 缺少輪位`);
  return (part.group === 'wheel' ? 1 : 5) + part.corner;
}

export function pack(parts: Part[], road = false): Mesh {
  let n = 0, count = 0;
  for (const { geometry } of parts) {
    n += geometry.getAttribute('position').count;
    count += geometry.index?.count ?? geometry.getAttribute('position').count;
  }
  const vertices = new Float32Array(n * VERTEX_FLOATS);
  const indices = new Uint32Array(count);
  let offset = 0, base = 0, element = 0;
  for (const part of parts) {
    const geometry = part.geometry;
    const pos = geometry.getAttribute('position');
    const normal = geometry.getAttribute('normal');
    const color = geometry.getAttribute('color');
    const mask = geometry.getAttribute('tintMask');
    const roadUV = geometry.getAttribute('roadUV');
    const roadState = geometry.getAttribute('roadState');
    const tint = new Color(part.color);
    const finish = part.finish ? finishes[part.finish] : 0;
    const water = part.finish === 'asphalt' || part.finish === 'kerb' ? WATER[part.finish] : 0;
    const bone = road ? 0 : 1 + joint(part);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      vertices[offset++] = x;
      vertices[offset++] = pos.getY(i);
      vertices[offset++] = z;
      vertices[offset++] = normal.getX(i);
      vertices[offset++] = normal.getY(i);
      vertices[offset++] = normal.getZ(i);
      // wgsl/road.wgsl knows the colour of the road and wants to know its shape instead.
      vertices[offset++] = roadState?.getX(i) ?? tint.r * (color?.getX(i) ?? 1);
      vertices[offset++] = roadState?.getY(i) ?? tint.g * (color?.getY(i) ?? 1);
      vertices[offset++] = roadState?.getZ(i) ?? tint.b * (color?.getZ(i) ?? 1);
      // Billboard and wall quads use the two constant material channels for local UVs.
      if (roadUV) {
        vertices[offset++] = roadUV.getX(i);
        vertices[offset++] = roadUV.getY(i) + 1;
      } else if (part.finish === 'leaves' || part.finish === 'spectator') {
        const variant = part.finish === 'spectator' ? 2 * ((i >> 2) % 61) : 0;
        vertices[offset++] = variant + Number(i % 4 === 1 || i % 4 === 2);
        vertices[offset++] = Number(i % 4 < 2);
      } else if (part.finish === 'facade') {
        const start = i - i % 4;
        const width = Math.hypot(x - pos.getX(start), z - pos.getZ(start));
        vertices[offset++] = Math.round(width / 2.85);
        vertices[offset++] = (pos.getY(start + 2) - pos.getY(i)) / 3.3;
      } else {
        vertices[offset++] = part.roughness;
        vertices[offset++] = part.metalness ?? 0;
      }
      vertices[offset++] = finish;
      vertices[offset++] = part.finish === 'crew' ? mask?.getX(i) ?? 1 : bone;
      // Of the wings the fraction tells how far inside its painted field a place lies, 100 mm either way: wgsl/car.wgsl.
      const field = part.painted ? Math.min(.999, Math.max(.001, .5 + 5 * part.painted(x, pos.getY(i), z))) : 0;
      vertices[offset++] = part.startLight ? -part.startLight : (part.piece ?? water * 1000) + field;
    }
    const index = geometry.index;
    for (let i = 0; i < (index?.count ?? pos.count); i++) indices[element++] = base + (index ? index.getX(i) : i);
    base += pos.count;
  }
  return { vertices, indices };
}
