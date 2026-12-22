/** A mesh of flat-coloured parts for wgsl/town.wgsl: 20 bytes a vertex, triangles into one of several index lists. */
import { ShapeUtils, Vector2 } from 'three';
import type { Ring } from './outline';

export type P3 = readonly [number, number, number];
/** What a face is made of. wgsl/town.wgsl knows them by name (CLAY, SLATE...). */
export const MATERIALS = ['plain', 'clay', 'slate', 'shingle', 'sheet', 'roofing', 'concrete', 'pane', 'steel', 'neon', 'led', 'flame', 'cladding', 'seats', 'lattice', 'canvas', 'lamp', 'masonry'] as const;
export type Material = typeof MATERIALS[number];
/** Colour in the red, green and blue bytes, as square roots of linear light, and the material in the fourth. */
export type Paint = number;

const linear = (v: number) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
/** `shade`: factor on the colour. */
export function paint(hex: string | number, material: Material = 'plain', shade = 1): Paint {
  const value = typeof hex === 'number' ? hex : parseInt(hex, 16);
  const [r, g, b] = [16, 8, 0].map(shift => Math.round(255 * Math.sqrt(Math.min(1, linear((value >> shift & 255) / 255) * shade))));
  return (r | g << 8 | b << 16 | MATERIALS.indexOf(material) << 24) >>> 0;
}

export const VERTEX_WORDS = 5;
export class Solid {
  private words = new Uint32Array(1 << 16);
  private floats = new Float32Array(this.words.buffer);
  count = 0;
  /** Where triangles go. */
  into: number[] = [];

  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, look: Paint) {
    const at = this.count * VERTEX_WORDS;
    if (at + VERTEX_WORDS > this.words.length) {
      const more = new Uint32Array(this.words.length * 2);
      more.set(this.words);
      this.words = more;
      this.floats = new Float32Array(more.buffer);
    }
    this.floats[at] = x;
    this.floats[at + 1] = y;
    this.floats[at + 2] = z;
    this.words[at + 3] = Math.round(nx * 127) & 255 | (Math.round(ny * 127) & 255) << 8 | (Math.round(nz * 127) & 255) << 16;
    this.words[at + 4] = look;
    return this.count++;
  }
  /** A flat convex polygon, anticlockwise as seen from its outside. */
  face(points: readonly P3[], look: Paint) {
    const [a] = points;
    let nx = 0, ny = 0, nz = 0;
    for (let i = 1; i + 1 < points.length; i++) {
      const b = points[i], c = points[i + 1], ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      nx += uy * vz - uz * vy; ny += uz * vx - ux * vz; nz += ux * vy - uy * vx;
    }
    const length = Math.hypot(nx, ny, nz);
    if (length < 1e-4) return;
    const first = this.count;
    for (const [x, y, z] of points) this.vertex(x, y, z, nx / length, ny / length, nz / length, look);
    for (let i = 1; i + 1 < points.length; i++) this.into.push(first, first + i, first + i + 1);
  }
  /** A level surface with holes. `up`: 1 a roof, -1 a ceiling. */
  level(ring: Ring, holes: readonly Ring[], y: number, look: Paint, up = 1) {
    const flat = (r: Ring) => Array.from({ length: r.length / 2 }, (_, i) => new Vector2(r[2 * i], r[2 * i + 1]));
    const outline = flat(ring), inner = holes.map(flat), points = [outline, ...inner].flat(), first = this.count;
    for (const { x, y: z } of points) this.vertex(x, y, z, 0, up, 0, look);
    for (const [a, b, c] of ShapeUtils.triangulateShape(outline, inner)) {
      const p = points[a], q = points[b], r = points[c], turn = (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
      if (turn * up < 0) this.into.push(first + a, first + b, first + c); else this.into.push(first + a, first + c, first + b);
    }
  }
  /** A box with its base at y, turned by yaw. `open` leaves out the bottom. */
  box(x: number, y: number, z: number, w: number, h: number, l: number, yaw: number, look: Paint, open = true) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const at = (u: number, v: number, q: number): P3 => [x + u * w / 2 * c + v * l / 2 * s, y + q * h, z - u * w / 2 * s + v * l / 2 * c];
    this.hexahedron([at(-1, -1, 0), at(-1, 1, 0), at(1, 1, 0), at(1, -1, 0)], [at(-1, -1, 1), at(-1, 1, 1), at(1, 1, 1), at(1, -1, 1)], look, open);
  }
  /** Four corners below and four above them, both anticlockwise from above. */
  hexahedron(low: readonly P3[], high: readonly P3[], look: Paint, open = false) {
    this.face(high, look);
    if (!open) this.face([...low].reverse(), look);
    for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; this.face([low[i], low[j], high[j], high[i]], look); }
  }
  /** A bar of rectangular section. */
  beam(a: P3, b: P3, width: number, height: number, look: Paint) {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = Math.hypot(...d) || 1, [x, y, z] = d.map(v => v / l);
    const flat = Math.hypot(x, z), u = flat < 1e-3 ? [1, 0, 0] : [z / flat, 0, -x / flat], v = [y * u[2], z * u[0] - x * u[2], -y * u[0]];
    const at = (p: P3, i: number, j: number): P3 => [0, 1, 2].map(k => p[k] + i * width / 2 * u[k] + j * height / 2 * v[k]) as unknown as P3;
    const ring = (p: P3) => [at(p, -1, -1), at(p, 1, -1), at(p, 1, 1), at(p, -1, 1)], s = ring(a), e = ring(b);
    this.face([s[3], s[2], s[1], s[0]], look);
    this.face(e, look);
    for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; this.face([s[i], s[j], e[j], e[i]], look); }
  }
  /** A round bar through points, smooth across and along. */
  tube(line: readonly P3[], radius: number, sides: number, look: Paint, closed = false) {
    const n = line.length, first = this.count;
    for (let i = 0; i < n; i++) {
      const a = line[closed ? (i + n - 1) % n : Math.max(0, i - 1)], b = line[closed ? (i + 1) % n : Math.min(n - 1, i + 1)];
      const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = Math.hypot(...d) || 1, [x, y, z] = d.map(v => v / l), flat = Math.hypot(x, z);
      const u = flat < 1e-3 ? [1, 0, 0] : [z / flat, 0, -x / flat], v = [y * u[2], z * u[0] - x * u[2], -y * u[0]];
      for (let k = 0; k < sides; k++) {
        const t = 2 * Math.PI * k / sides, c = Math.cos(t), s = Math.sin(t), m = [0, 1, 2].map(q => c * u[q] + s * v[q]);
        this.vertex(line[i][0] + radius * m[0], line[i][1] + radius * m[1], line[i][2] + radius * m[2], m[0], m[1], m[2], look);
      }
    }
    for (let i = 0; i < (closed ? n : n - 1); i++) for (let k = 0; k < sides; k++) {
      const a = first + i * sides + k, b = first + i * sides + (k + 1) % sides, c = first + (i + 1) % n * sides + k, d = first + (i + 1) % n * sides + (k + 1) % sides;
      this.into.push(a, b, d, a, d, c);
    }
  }
  /** Rings of points one above the other, smooth both ways: domes, tanks, spheres. Each ring anticlockwise from above, with as many points as the next. */
  lathe(rings: readonly (readonly P3[])[], look: Paint) {
    const n = rings[0].length, first = this.count, at = (r: number, k: number) => rings[Math.max(0, Math.min(rings.length - 1, r))][(k + n) % n];
    for (let r = 0; r < rings.length; r++) for (let k = 0; k < n; k++) {
      const a = at(r, k - 1), b = at(r, k + 1), c = at(r - 1, k), d = at(r + 1, k), p = at(r, k);
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [d[0] - c[0], d[1] - c[1], d[2] - c[2]];
      let m = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const l = Math.hypot(...m);
      m = l < 1e-6 ? [0, 1, 0] : m.map(q => q / l);
      this.vertex(p[0], p[1], p[2], m[0], m[1], m[2], look);
    }
    for (let r = 0; r + 1 < rings.length; r++) for (let k = 0; k < n; k++) {
      const a = first + r * n + k, b = first + r * n + (k + 1) % n;
      this.into.push(a, b, b + n, a, b + n, a + n);
    }
  }
  /** Upright round things. `profile`: radius and height from the bottom up. */
  round(x: number, z: number, profile: readonly (readonly [radius: number, y: number])[], sides: number, look: Paint) {
    this.lathe(profile.map(([r, y]) => Array.from({ length: sides }, (_, k): P3 => {
      const t = -2 * Math.PI * k / sides;
      return [x + r * Math.cos(t), y, z + r * Math.sin(t)];
    })), look);
  }
  /** Places of the vertices from one on. */
  each(first: number, visit: (x: number, y: number, z: number) => void) {
    for (let at = first * VERTEX_WORDS; at < this.count * VERTEX_WORDS; at += VERTEX_WORDS) visit(this.floats[at], this.floats[at + 1], this.floats[at + 2]);
  }
  /** The vertices so far, in a buffer of their own. */
  take() { return this.words.slice(0, this.count * VERTEX_WORDS); }
}
