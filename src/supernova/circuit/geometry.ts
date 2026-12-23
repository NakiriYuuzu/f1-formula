import { BufferGeometry, Float32BufferAttribute, Vector3 } from 'three';
import type { Part } from '../contract';

export type Point = [number, number, number];
/** A corner with what mesh.ts packs as `roadUV`, `roadState` and `roadWear`: see wgsl/road.wgsl, wgsl/surface.wgsl and wgsl/barriers.wgsl. */
export interface Laid { p: Point; u: number; v: number; state?: Point; wear?: number }

export function frame(x: number, z: number, yaw: number) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return (u: number, y: number, v: number): Point => [x + u * c + v * s, y, z - u * s + v * c];
}

// One mesh per assembly and material, batched only when packed for the GPU.
export class Batch {
  readonly parts: Part[] = [];
  private readonly positions: number[] = [];
  private readonly indices: number[] = [];
  private readonly places: number[] = [];
  private readonly states: number[] = [];
  private readonly wears: number[] = [];

  constructor(readonly name: string, readonly color: number, readonly roughness = 0.8,
    readonly finish?: Part['finish'], readonly metalness = 0) {}

  tri(a: Point, b: Point, c: Point) {
    const i = this.positions.length / 3;
    this.positions.push(...a, ...b, ...c);
    this.indices.push(i, i + 1, i + 2);
  }

  quad(a: Point, b: Point, c: Point, d: Point) {
    const i = this.positions.length / 3;
    this.positions.push(...a, ...b, ...c, ...d);
    this.indices.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }

  /** A quad, or a triangle without `d`, that tells its shader where on the lap it lies. A batch has these on all of its faces or on none. */
  lay(a: Laid, b: Laid, c: Laid, d?: Laid) {
    if (d) this.quad(a.p, b.p, c.p, d.p); else this.tri(a.p, b.p, c.p);
    for (const { u, v, state, wear } of d ? [a, b, c, d] : [a, b, c]) {
      this.places.push(u, v);
      if (state) this.states.push(...state);
      if (wear !== undefined) this.wears.push(wear);
    }
  }

  box(x: number, y: number, z: number, width: number, height: number, length: number, yaw = 0) {
    const dx = Math.sin(yaw) * length / 2, dz = Math.cos(yaw) * length / 2;
    this.beam([x - dx, y, z - dz], [x + dx, y, z + dz], width, height);
  }

  beam(a: Point, b: Point, width: number, height = width) {
    const axis = new Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
    const u = new Vector3(axis.z, 0, -axis.x);
    if (u.lengthSq() === 0) u.x = 1;
    u.setLength(width / 2);
    const v = new Vector3().crossVectors(axis, u).setLength(height / 2);
    const corner = (p: Point, i: number, j: number): Point => [
      p[0] + i * u.x + j * v.x, p[1] + i * u.y + j * v.y, p[2] + i * u.z + j * v.z,
    ];
    const start = [corner(a, -1, -1), corner(a, 1, -1), corner(a, 1, 1), corner(a, -1, 1)];
    const end = [corner(b, -1, -1), corner(b, 1, -1), corner(b, 1, 1), corner(b, -1, 1)];
    this.quad(start[3], start[2], start[1], start[0]);
    this.quad(end[0], end[1], end[2], end[3]);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      this.quad(start[i], start[j], end[j], end[i]);
    }
  }

  taper(x: number, z: number, y0: number, y1: number, r0: number, r1: number, sides = 8) {
    const rim = (i: number, y: number, r: number): Point => {
      const t = 2 * Math.PI * i / sides;
      return [x + Math.cos(t) * r, y, z + Math.sin(t) * r];
    };
    for (let i = 0; i < sides; i++) {
      const b = rim(i, y1, r1), c = rim(i + 1, y1, r1);
      this.quad(rim(i, y0, r0), b, c, rim(i + 1, y0, r0));
      this.tri([x, y1, z], c, b);
    }
  }

  flush(assembly?: string) {
    if (!this.positions.length) return;
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(this.positions, 3));
    geometry.setIndex(this.indices);
    geometry.computeVertexNormals();
    if (this.places.length) geometry.setAttribute('roadUV', new Float32BufferAttribute(this.places, 2));
    if (this.states.length) geometry.setAttribute('roadState', new Float32BufferAttribute(this.states, 3));
    if (this.wears.length) geometry.setAttribute('roadWear', new Float32BufferAttribute(this.wears, 1));
    const { color, roughness, finish, metalness } = this;
    const name = assembly ? `${assembly} - ${this.name}` : this.name;
    this.parts.push({ name, assembly, geometry, color, roughness, finish, metalness });
    this.positions.length = this.indices.length = this.places.length = this.states.length = this.wears.length = 0;
  }
}
