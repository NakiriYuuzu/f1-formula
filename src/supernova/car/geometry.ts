import { BufferAttribute, BufferGeometry, ShapeUtils, Vector2 } from 'three';
import type { Part } from '../contract';

export type Point = [x: number, y: number, z: number];
export type Finish = Pick<Part, 'color' | 'roughness' | 'metalness' | 'finish' | 'painted'>;
/** Bare weave under a thin lacquer. The wings have a finish of their own to move by, so there wgsl/car.wgsl knows it by its metalness. */
export const carbon: Finish = { color: 0x16171a, roughness: 0.52, metalness: 0.12, finish: 'carbon' };
export const matte: Finish = { color: 0x111215, roughness: 0.74 };
export const dark: Finish = { color: 0x060709, roughness: 0.86 };
export const gunmetal: Finish = { color: 0x4a4f57, roughness: 0.34, metalness: 0.78 };
export const alloy: Finish = { color: 0xb4bac1, roughness: 0.25, metalness: 0.9 };
export const gold: Finish = { color: 0xd9a441, roughness: 0.3, metalness: 0.75 };
export const glass: Finish = { color: 0x1c2630, roughness: 0.08, metalness: 0.72, finish: 'glass' };
/** Metal evaporated on glass: rear-view mirrors, and the tinted visor of a helmet. */
export const mirrorGlass: Finish = { color: 0xe2e6e8, roughness: 0.04, metalness: 1 };
export const visor: Finish = { color: 0xc9b9a2, roughness: 0.07, metalness: 1, finish: 'visor' };
export const lamp: Finish = { color: 0xb01208, roughness: 0.22, finish: 'rainLight' };

/** Level of detail: every builder asks this for its sampling and leaves out what cannot be seen. */
export type Lod = 'full' | 'mid' | 'far';
export interface Detail {
  lod: Lod;
  full: boolean;
  far: boolean;
  /** segment count at each level */
  n(full: number, mid: number, far: number): number;
}
export const DETAILS: Record<Lod, Detail> = {
  full: { lod: 'full', full: true, far: false, n: (full) => full },
  mid: { lod: 'mid', full: false, far: false, n: (_full, mid) => mid },
  far: { lod: 'far', full: false, far: true, n: (_full, _mid, far) => far },
};

export function part(name: string, geometry: BufferGeometry, finish: Finish): Part {
  return { name, geometry, group: 'body', ...finish };
}

export function mirror(source: BufferGeometry): BufferGeometry {
  const result = source.clone().scale(-1, 1, 1), index = result.index!.array;
  for (let i = 0; i < index.length; i += 3) [index[i + 1], index[i + 2]] = [index[i + 2], index[i + 1]];
  return result;
}

export function pair(name: string, geometry: BufferGeometry, finish: Finish): Part[] {
  return [part(`${name}-left`, geometry, finish), part(`${name}-right`, mirror(geometry), finish)];
}

// ── vectors ──
export const add = (a: Point, b: Point, k = 1): Point => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
export const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a: Point, b: Point): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Point, b: Point): Point =>
  [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const unit = (a: Point): Point => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
export const mix = (a: Point, b: Point, t: number): Point =>
  [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const smooth = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** Monotone cubic through rows of numbers at increasing knots: no overshoot between design stations. */
export function track(knots: number[], rows: number[][]): (t: number) => number[] {
  const n = knots.length, m = rows[0].length;
  const slope = rows.map(() => new Array<number>(m).fill(0));
  for (let c = 0; c < m; c++) {
    const d = (i: number) => (rows[i + 1][c] - rows[i][c]) / (knots[i + 1] - knots[i]);
    for (let i = 0; i < n; i++) {
      if (n < 2) continue;
      if (i === 0) slope[i][c] = d(0);
      else if (i === n - 1) slope[i][c] = d(n - 2);
      else {
        const a = d(i - 1), b = d(i);
        if (a * b <= 0) continue;
        const h0 = knots[i] - knots[i - 1], h1 = knots[i + 1] - knots[i];
        slope[i][c] = 3 * (h0 + h1) / ((2 * h1 + h0) / a + (h1 + 2 * h0) / b);
      }
    }
  }
  return t => {
    if (n === 1 || t <= knots[0]) return rows[0];
    if (t >= knots[n - 1]) return rows[n - 1];
    let i = 0;
    while (t > knots[i + 1]) i++;
    const h = knots[i + 1] - knots[i], u = (t - knots[i]) / h, v = 1 - u;
    const a = (1 + 2 * u) * v * v, b = u * v * v * h, c = u * u * (3 - 2 * u), e = -u * u * v * h;
    return rows[i].map((p, j) => a * p + b * slope[i][j] + c * rows[i + 1][j] + e * slope[i + 1][j]);
  };
}

/**
 * Polygon with rounded corners, sampled with the same count per corner so that neighbouring sections line up.
 * A corner's third number is how much of its two edges the curve takes: 1 = soft, 0.2 = tight radius.
 */
export type Corner = [x: number, y: number, r?: number];
export function rounded(poly: Corner[], steps: number, closed: boolean): [number, number][] {
  const n = poly.length, out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const [x, y, r = 1] = poly[i];
    if (!closed && (i === 0 || i === n - 1)) { out.push([x, y]); continue; }
    const p = poly[(i + n - 1) % n], q = poly[(i + 1) % n];
    const a = [x + (p[0] - x) * r / 2, y + (p[1] - y) * r / 2], b = [x + (q[0] - x) * r / 2, y + (q[1] - y) * r / 2];
    for (let k = 0; k <= steps; k++) {
      const t = k / steps, s = 1 - t;
      out.push([s * s * a[0] + 2 * s * t * x + t * t * b[0], s * s * a[1] + 2 * s * t * y + t * t * b[1]]);
    }
  }
  return out;
}

const CREASE = Math.cos(38 * Math.PI / 180);

/** Weld, drop slivers and give each corner the area-weighted normal of the faces it bends smoothly into. */
export function smoothMesh(points: Point[], triangles: number[], crease = CREASE): BufferGeometry {
  // points on the same hundredth of a millimetre are one: an open-addressed table, since a car welds 100,000 of them
  const size = 2 ** Math.ceil(Math.log2(points.length * 2 + 2)), table = new Int32Array(size).fill(-1);
  const remap = new Int32Array(points.length), grid = new Int32Array(points.length * 3), pos = new Float64Array(points.length * 3);
  let count = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i], x = Math.round(p[0] * 1e5), y = Math.round(p[1] * 1e5), z = Math.round(p[2] * 1e5);
    let h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & (size - 1);
    let j = table[h];
    while (j >= 0 && (grid[3 * j] !== x || grid[3 * j + 1] !== y || grid[3 * j + 2] !== z)) { h = (h + 1) & (size - 1); j = table[h]; }
    if (j < 0) {
      j = table[h] = count++;
      grid[3 * j] = x; grid[3 * j + 1] = y; grid[3 * j + 2] = z;
      // as the vertex buffer will hold them, so that no sliver turns over by rounding
      pos[3 * j] = Math.fround(p[0]); pos[3 * j + 1] = Math.fround(p[1]); pos[3 * j + 2] = Math.fround(p[2]);
    }
    remap[i] = j;
  }
  const tri = new Int32Array(triangles.length), face = new Float64Array(triangles.length), length = new Float64Array(triangles.length / 3);
  let used = 0;
  for (let i = 0; i < triangles.length; i += 3) {
    const a = remap[triangles[i]], b = remap[triangles[i + 1]], c = remap[triangles[i + 2]];
    if (a === b || b === c || a === c) continue;
    const ux = pos[3 * b] - pos[3 * a], uy = pos[3 * b + 1] - pos[3 * a + 1], uz = pos[3 * b + 2] - pos[3 * a + 2];
    const vx = pos[3 * c] - pos[3 * a], vy = pos[3 * c + 1] - pos[3 * a + 1], vz = pos[3 * c + 2] - pos[3 * a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (l < 1e-9) continue;
    tri[used] = a; tri[used + 1] = b; tri[used + 2] = c;
    face[used] = nx; face[used + 1] = ny; face[used + 2] = nz;
    length[used / 3] = l;
    used += 3;
  }
  const first = new Int32Array(count + 1);
  for (let i = 0; i < used; i++) first[tri[i] + 1]++;
  for (let i = 0; i < count; i++) first[i + 1] += first[i];
  const fill = first.slice(), incident = new Int32Array(used);
  for (let i = 0; i < used; i++) incident[fill[tri[i]]++] = Math.floor(i / 3);
  // corners of one point that agree on the normal share a vertex: a linked list per point
  const last = new Int32Array(count).fill(-1), next: number[] = [];
  const position: number[] = [], normal: number[] = [], index: number[] = [];
  for (let i = 0; i < used; i++) {
    const v = tri[i], f = Math.floor(i / 3), fx = face[3 * f], fy = face[3 * f + 1], fz = face[3 * f + 2], limit = crease * length[f];
    let x = 0, y = 0, z = 0;
    for (let k = first[v]; k < first[v + 1]; k++) {
      const g = incident[k], nx = face[3 * g], ny = face[3 * g + 1], nz = face[3 * g + 2];
      if (g !== f && fx * nx + fy * ny + fz * nz < limit * length[g]) continue;
      x += nx; y += ny; z += nz;
    }
    const l = Math.sqrt(x * x + y * y + z * z) || 1;
    x /= l; y /= l; z /= l;
    let at = last[v];
    while (at >= 0 && normal[3 * at] * x + normal[3 * at + 1] * y + normal[3 * at + 2] * z <= 0.9998) at = next[at];
    if (at < 0) {
      at = next.length;
      next.push(last[v]);
      last[v] = at;
      position.push(pos[3 * v], pos[3 * v + 1], pos[3 * v + 2]); normal.push(x, y, z);
    }
    index.push(at);
  }
  return buffers(position, normal, index);
}

function buffers(position: ArrayLike<number>, normal: ArrayLike<number>, index: ArrayLike<number>): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(normal), 3));
  geometry.setIndex(new BufferAttribute(new Uint32Array(index), 1));
  return geometry;
}

function volume(points: Point[], tri: number[]): number {
  let v = 0;
  for (let i = 0; i < tri.length; i += 3) v += dot(points[tri[i]], cross(points[tri[i + 1]], points[tri[i + 2]]));
  return v;
}

/** Outlines left open in the first and last ring; null closes that end. */
export type Openings = [first: Point[] | null, last: Point[] | null];

export interface GridOptions {
  /** each row is a ring */
  ring?: boolean;
  /** the last row joins the first */
  loop?: boolean;
  /** close the first and last ring, each around an opening if one is given; a closed solid is turned outwards by itself */
  caps?: boolean | Openings;
  /** open surfaces: the side the light sees, one direction or one per point */
  facing?: Point | ((p: Point) => Point);
  flip?: boolean;
  crease?: number;
}

function gridTriangles(rows: Point[][], { ring, loop }: GridOptions, base = 0): number[] {
  const w = rows[0].length, tri: number[] = [];
  for (let i = 0; i < rows.length - (loop ? 0 : 1); i++) {
    const a = base + i * w, b = base + ((i + 1) % rows.length) * w;
    for (let j = 0; j < w - (ring ? 0 : 1); j++) {
      const k = (j + 1) % w;
      // split each quad along its shorter diagonal
      const p = rows[i][j], q = rows[(i + 1) % rows.length][k], r = rows[i][k], s = rows[(i + 1) % rows.length][j];
      if (Math.hypot(...sub(p, q)) < Math.hypot(...sub(r, s))) tri.push(a + j, a + k, b + k, a + j, b + k, b + j);
      else tri.push(a + j, a + k, b + j, a + k, b + k, b + j);
    }
  }
  return tri;
}

/** Surface through rows of points. */
export function grid(rows: Point[][], options: GridOptions = {}): BufferGeometry {
  const points = rows.flat();
  let tri = gridTriangles(rows, options);
  const solid = options.ring && (options.caps || options.loop);
  if (options.caps) {
    const w = rows[0].length, [first, last] = options.caps === true ? [null, null] : options.caps;
    for (const [row, turn, opening] of [[0, true, first], [rows.length - 1, false, last]] as const) {
      const c = points.length, start = row * w;
      if (opening) {
        const [ring, hole] = [rows[row], opening].map(list => list.map(([x, y]) => new Vector2(x, y)));
        points.push(...opening);
        // these faces run anticlockwise whichever way the ring does
        const back = ShapeUtils.area(ring) < 0 !== turn;
        for (const face of ShapeUtils.triangulateShape(ring, [hole])) {
          const [i, j, k] = face.map(v => v < w ? start + v : c + v - w);
          tri.push(i, back ? k : j, back ? j : k);
        }
        continue;
      }
      const sum = rows[row].reduce((p, q) => add(p, q), [0, 0, 0] as Point);
      points.push([sum[0] / w, sum[1] / w, sum[2] / w]);
      for (let j = 0; j < w; j++) {
        const k = (j + 1) % w;
        if (turn) tri.push(c, start + k, start + j); else tri.push(c, start + j, start + k);
      }
    }
  }
  let flip = options.flip ?? false;
  if (solid) flip = volume(points, tri) < 0;
  else if (options.facing) {
    const { facing } = options;
    let s = 0;
    for (let i = 0; i < tri.length; i += 3) {
      const [a, b, c] = [points[tri[i]], points[tri[i + 1]], points[tri[i + 2]]];
      s += dot(typeof facing === 'function' ? facing(a) : facing, cross(sub(b, a), sub(c, a)));
    }
    flip = s < 0;
  }
  if (flip) tri = tri.reverse();
  return smoothMesh(points, tri, options.crease);
}

/** Thin shell: a grid of mid-surface points given a thickness, with a closed rim. */
export function sheet(rows: Point[][], thickness: number, crease?: number): BufferGeometry {
  const h = rows.length, w = rows[0].length;
  const at = (i: number, j: number) => rows[Math.min(h - 1, Math.max(0, i))][Math.min(w - 1, Math.max(0, j))];
  const top: Point[][] = [], low: Point[][] = [];
  for (let i = 0; i < h; i++) {
    top.push([]); low.push([]);
    for (let j = 0; j < w; j++) {
      const n = unit(cross(sub(at(i, j + 1), at(i, j - 1)), sub(at(i + 1, j), at(i - 1, j))));
      top[i].push(add(rows[i][j], n, thickness / 2));
      low[i].push(add(rows[i][j], n, -thickness / 2));
    }
  }
  const points = [...top.flat(), ...low.flat()], tri = gridTriangles(top, {});
  tri.push(...gridTriangles(low, {}, h * w).reverse());
  const rim: number[] = [];
  for (let j = 0; j < w; j++) rim.push(j);
  for (let i = 1; i < h; i++) rim.push(i * w + w - 1);
  for (let j = w - 2; j >= 0; j--) rim.push((h - 1) * w + j);
  for (let i = h - 2; i > 0; i--) rim.push(i * w);
  for (let k = 0; k < rim.length; k++) {
    const a = rim[k], b = rim[(k + 1) % rim.length], c = a + h * w, d = b + h * w;
    tri.push(a, c, b, b, c, d);
  }
  return smoothMesh(points, volume(points, tri) < 0 ? tri.reverse() : tri, crease);
}

// ── bodywork ──
/** Cross-section at z: polygon corners in (x, y), outline order. */
export interface Station { z: number; poly: Corner[]; bend?: number }

export interface LoftOptions {
  /** rows between two neighbouring stations */
  along: number;
  /** samples per rounded corner */
  around: number;
  /** half section from the top centre to the bottom centre, completed on the other side */
  symmetric?: boolean;
  caps?: boolean | Openings;
}

/** Interpolated section ring at z. */
export function section(stations: Station[], options: LoftOptions): (z: number) => Point[] {
  const order = stations.slice().sort((a, b) => a.z - b.z);
  const at = track(order.map(s => s.z), order.map(s => [...s.poly.flatMap(([x, y, r = 1]) => [x, y, r])]));
  return z => {
    const flat = at(z), poly: Corner[] = [];
    for (let i = 0; i < flat.length; i += 3) poly.push([flat[i], flat[i + 1], flat[i + 2]]);
    const half = rounded(poly, options.around, !options.symmetric).map(([x, y]): Point => [x, y, z]);
    if (!options.symmetric) return half;
    return [...half, ...half.slice(1, -1).reverse().map(([x, y]): Point => [-x, y, z])];
  };
}

export function loftRows(stations: Station[], options: LoftOptions): Point[][] {
  const at = section(stations, options), rows: Point[][] = [];
  for (let i = 0; i < stations.length - 1; i++) {
    for (let k = 0; k < options.along; k++) rows.push(at(lerp(stations[i].z, stations[i + 1].z, k / options.along)));
  }
  rows.push(at(stations[stations.length - 1].z));
  return rows;
}

export function loft(stations: Station[], options: LoftOptions): BufferGeometry {
  return grid(loftRows(stations, options), { ring: true, caps: options.caps ?? true });
}

/** Height of the upper side of a section ring at x. */
export function topAt(ring: Point[], x: number): number {
  let y = -Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    if ((a[0] - x) * (b[0] - x) > 0 || a[0] === b[0]) continue;
    y = Math.max(y, a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]));
  }
  return y;
}

/** How far a section ring reaches to the side at height y; -Infinity above and below it. */
export function sideAt(ring: Point[], y: number): number {
  return topAt(ring.map(([x, h, z]): Point => [h, x, z]), y);
}

// ── wings, arms and vanes ──
/** One aerofoil section: leading and trailing edge, thickness, camber depth towards the lower side. */
export interface Blade { le: Point; te: Point; t: number; bow?: number }

/**
 * Loft aerofoil sections along a span. `up` tells which side the first section's upper surface is on; the camber hangs
 * below it, as on every wing of a racing car. `edge`: half the thickness of the trailing edge. `nose`: the points along the chord
 * crowd at the leading edge alone, where a thin wing bends its reflections, and not at the straight trailing edge as well.
 */
export function foil(sections: Blade[], { up = [0, 1, 0] as Point, steps = 1, chord = 7, caps = true, power = 0.5, edge = 0.0008, nose = false } = {}): BufferGeometry {
  let list = sections;
  if (steps > 1) {
    const mids = sections.map(s => mix(s.le, s.te, 0.5));
    const knots = [0];
    for (let i = 1; i < mids.length; i++) knots.push(knots[i - 1] + Math.max(1e-6, Math.hypot(...sub(mids[i], mids[i - 1]))));
    const at = track(knots, sections.map(s => [...s.le, ...s.te, s.t, s.bow ?? 0]));
    list = [];
    for (let i = 0; i < knots.length - 1; i++) {
      for (let k = 0; k < steps; k++) list.push(blade(at(lerp(knots[i], knots[i + 1], k / steps))));
    }
    list.push(blade(at(knots[knots.length - 1])));
  }
  let previous = up;
  const rows = list.map(({ le, te, t, bow = 0 }, i) => {
    const mid = (s: Blade) => mix(s.le, s.te, 0.5);
    const tangent = sub(mid(list[Math.min(i + 1, list.length - 1)]), mid(list[Math.max(i - 1, 0)]));
    let n = unit(cross(sub(te, le), tangent));
    if (dot(n, previous) < 0) n = [-n[0], -n[1], -n[2]];
    previous = n;
    const upper: Point[] = [], lower: Point[] = [];
    for (let j = 0; j <= chord; j++) {
      const u = nose ? 1 - Math.cos(Math.PI * j / chord / 2) : (1 - Math.cos(Math.PI * j / chord)) / 2;
      // round nose, long taper, blunt trailing edge
      const half = t * 1.19 * u ** power * (1 - u) ** 0.8 + (j === 0 ? 0 : Math.min(t * 0.5, edge));
      const camber = -4 * bow * u * (1 - u);
      const p = mix(le, te, u);
      upper.push(add(p, n, camber + half));
      if (j > 0) lower.push(add(p, n, camber - half));
    }
    return [...upper, ...lower.reverse()];
  });
  return grid(rows, { ring: true, caps });
}

const blade = (v: number[]): Blade => ({ le: [v[0], v[1], v[2]], te: [v[3], v[4], v[5]], t: v[6], bow: v[7] });

/** Aero-faired arm between two points: `chord` long in the airflow, `t` thick. */
export function arm(from: Point, to: Point, chord: number, t: number, sides = 4, tip = chord): BufferGeometry {
  const s = (p: Point, c: number): Blade => ({ le: add(p, [0, 0, c / 2]), te: add(p, [0, 0, -c / 2]), t });
  return foil([s(from, chord), s(to, tip)], { chord: sides, up: [0.01, 1, 0.01] });
}

// ── tubes and turned parts ──
/** Tube along a smooth path; `radius` may give a flattened section [across, up]. `round`: its ends taper like a fingertip. */
export function tube(points: Point[], radius: number | [number, number], { steps = 4, sides = 8, closed = false, round = false } = {}): BufferGeometry {
  const caps = !closed;
  const n = points.length, path: Point[] = [];
  const at = (i: number) => closed ? points[(i + n) % n] : points[Math.min(n - 1, Math.max(0, i))];
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      path.push([0, 1, 2].map(m => 0.5 * (2 * b[m] + (c[m] - a[m]) * t + (2 * a[m] - 5 * b[m] + 4 * c[m] - d[m]) * t * t
        + (3 * b[m] - a[m] - 3 * c[m] + d[m]) * t ** 3)) as Point);
    }
  }
  if (!closed) path.push(points[n - 1]);
  const [ra, rb] = typeof radius === 'number' ? [radius, radius] : radius;
  let up: Point = [0, 1, 0];
  const rows = path.map((p, i) => {
    const prev = closed ? path[(i + path.length - 1) % path.length] : path[Math.max(0, i - 1)];
    const next = closed ? path[(i + 1) % path.length] : path[Math.min(path.length - 1, i + 1)];
    const d = unit(sub(next, prev));
    if (Math.abs(dot(up, d)) > 0.97) up = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const side = unit(cross(up, d)), top = unit(cross(d, side));
    up = top;
    const k = round && (i === 0 || i === path.length - 1) ? 0.55 : 1;
    return Array.from({ length: sides }, (_, j): Point => {
      const a = 2 * Math.PI * j / sides;
      return add(add(p, side, k * ra * Math.cos(a)), top, k * rb * Math.sin(a));
    });
  });
  return grid(rows, { ring: true, caps, loop: closed, crease: sides < 7 ? 0.2 : undefined });
}

export function rod(from: Point, to: Point, base: number, tip = base, sides = 8): BufferGeometry {
  const d = unit(sub(to, from)), up: Point = Math.abs(d[1]) > 0.9 ? [0, 0, 1] : [0, 1, 0];
  const side = unit(cross(up, d)), top = cross(d, side);
  const ring = (p: Point, r: number) => Array.from({ length: sides }, (_, j): Point => {
    const a = 2 * Math.PI * j / sides;
    return add(add(p, side, r * Math.cos(a)), top, r * Math.sin(a));
  });
  return grid([ring(from, base), ring(to, tip)], { ring: true, caps: true, crease: 0.5 });
}

/** Profile [x, radius] turned about the x axis. With x to the right and the radius up, the visible side is on the right of the way it runs. */
export function turn(profile: [x: number, radius: number][], steps: number, start = 0, arc = 2 * Math.PI, crease?: number): BufferGeometry {
  const full = arc > 6.28;
  const rows = Array.from({ length: steps + (full ? 0 : 1) }, (_, i) => {
    const a = start + arc * i / steps;
    return profile.map(([x, r]): Point => [x, r * Math.cos(a), r * Math.sin(a)]);
  });
  return grid(rows, { loop: full, crease });
}

export function oval(center: Point, radii: Point, segments = 16): BufferGeometry {
  const rows: Point[][] = [];
  const rings = Math.max(4, segments / 2);
  for (let i = 0; i <= rings; i++) {
    const t = Math.PI * i / rings;
    rows.push(Array.from({ length: segments }, (_, j): Point => {
      const a = 2 * Math.PI * j / segments;
      return [center[0] + radii[0] * Math.sin(t) * Math.cos(a), center[1] + radii[1] * Math.cos(t), center[2] + radii[2] * Math.sin(t) * Math.sin(a)];
    }));
  }
  return grid(rows, { ring: true, caps: true });
}

export function box(center: Point, size: Point): BufferGeometry {
  const [x, y, z] = center, [a, b, c] = size.map(v => v / 2);
  const ring = (k: number): Point[] => [[x - a, y - b, k], [x + a, y - b, k], [x + a, y + b, k], [x - a, y + b, k]];
  return grid([ring(z - c), ring(z + c)], { ring: true, caps: true });
}

/** Flat plate: outline in (z, y) at x, given a thickness. */
export function plate(x: number, thickness: number, zy: [number, number][]): BufferGeometry {
  const outline = zy.map(([z, y]) => new Vector2(z, y));
  // the faces come out anticlockwise, so the rim must run that way too
  if (ShapeUtils.isClockWise(outline)) outline.reverse();
  const faces = ShapeUtils.triangulateShape(outline, []), n = zy.length;
  const points = [thickness / 2, -thickness / 2].flatMap(half => outline.map((p): Point => [x + half, p.y, p.x]));
  const tri = faces.flat();
  tri.push(...faces.flatMap(([a, b, c]) => [a + n, c + n, b + n]));
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    tri.push(i, i + n, j, j, i + n, j + n);
  }
  return smoothMesh(points, volume(points, tri) < 0 ? tri.reverse() : tri);
}

// ── paint ──
/** Positive inside. */
export type Field = (x: number, y: number, z: number) => number;

/** Split a mesh along the zero line of a field, so a colour edge is as sharp as a masked paint line. */
export function cut(geometry: BufferGeometry, field: Field): [inside: BufferGeometry | null, outside: BufferGeometry | null] {
  const pos = geometry.getAttribute('position').array, nor = geometry.getAttribute('normal').array;
  const index = geometry.index!.array, count = pos.length / 3;
  const f = new Float64Array(count);
  let low = false, high = false;
  for (let i = 0; i < count; i++) {
    f[i] = field(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]);
    if (Math.abs(f[i]) < 1e-7) f[i] = 1e-7;
    if (f[i] > 0) high = true; else low = true;
  }
  if (!low) return [geometry, null];
  if (!high) return [null, geometry];
  const side = () => ({ p: [] as number[], n: [] as number[], i: [] as number[], at: new Int32Array(count).fill(-1), seen: new Map<number, number>() });
  const sides = [side(), side()];
  const vertex = (s: ReturnType<typeof side>, v: number) => {
    let k = s.at[v];
    if (k < 0) {
      k = s.at[v] = s.p.length / 3;
      s.p.push(pos[3 * v], pos[3 * v + 1], pos[3 * v + 2]); s.n.push(nor[3 * v], nor[3 * v + 1], nor[3 * v + 2]);
    }
    return k;
  };
  const between = (s: ReturnType<typeof side>, a: number, b: number) => {
    if (a > b) [a, b] = [b, a];
    const key = a * count + b;
    let k = s.seen.get(key);
    if (k === undefined) {
      const t = Math.min(0.999, Math.max(0.001, f[a] / (f[a] - f[b])));
      k = s.p.length / 3;
      const n: Point = [0, 1, 2].map(c => nor[3 * a + c] + (nor[3 * b + c] - nor[3 * a + c]) * t) as Point;
      s.p.push(...[0, 1, 2].map(c => Math.fround(pos[3 * a + c] + (pos[3 * b + c] - pos[3 * a + c]) * t))); s.n.push(...unit(n).map(Math.fround));
      s.seen.set(key, k);
    }
    return k;
  };
  const emit = (s: ReturnType<typeof side>, a: number, b: number, c: number) => {
    const [p, m] = [s.p, s.n];
    const ux = p[3 * b] - p[3 * a], uy = p[3 * b + 1] - p[3 * a + 1], uz = p[3 * b + 2] - p[3 * a + 2];
    const vx = p[3 * c] - p[3 * a], vy = p[3 * c + 1] - p[3 * a + 1], vz = p[3 * c + 2] - p[3 * a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    const facing = x * (m[3 * a] + m[3 * b] + m[3 * c]) + y * (m[3 * a + 1] + m[3 * b + 1] + m[3 * c + 1]) + z * (m[3 * a + 2] + m[3 * b + 2] + m[3 * c + 2]);
    if (facing > 1e-10) s.i.push(a, b, c);
  };
  for (let i = 0; i < index.length; i += 3) {
    let v = [index[i], index[i + 1], index[i + 2]];
    const n = Number(f[v[0]] > 0) + Number(f[v[1]] > 0) + Number(f[v[2]] > 0);
    if (n === 3 || n === 0) { const s = sides[n ? 0 : 1]; s.i.push(vertex(s, v[0]), vertex(s, v[1]), vertex(s, v[2])); continue; }
    // rotate the odd corner to the front
    const odd = v.findIndex(k => f[k] > 0 === (n === 1));
    v = [v[odd], v[(odd + 1) % 3], v[(odd + 2) % 3]];
    const one = sides[n === 1 ? 0 : 1], two = sides[n === 1 ? 1 : 0];
    emit(one, vertex(one, v[0]), between(one, v[0], v[1]), between(one, v[0], v[2]));
    const a = between(two, v[0], v[1]), b = vertex(two, v[1]), c = vertex(two, v[2]), d = between(two, v[0], v[2]);
    emit(two, a, b, c); emit(two, a, c, d);
  }
  const done = (s: ReturnType<typeof side>) => s.i.length ? buffers(s.p, s.n, s.i) : null;
  return [done(sides[0]), done(sides[1])];
}

export function join(list: BufferGeometry[]): BufferGeometry {
  if (list.length === 1) return list[0];
  const count = list.reduce((n, g) => n + g.getAttribute('position').count, 0);
  const p = new Float32Array(count * 3), n = new Float32Array(count * 3);
  const index = new Uint32Array(list.reduce((n, g) => n + g.index!.count, 0));
  let base = 0, at = 0;
  for (const g of list) {
    p.set(g.getAttribute('position').array, 3 * base);
    n.set(g.getAttribute('normal').array, 3 * base);
    for (const v of g.index!.array) index[at++] = base + v;
    base += g.getAttribute('position').count;
  }
  return buffers(p, n, index);
}

/** A coloured area: inside every field. No finish = cut away. */
export interface Block { within: Field[]; finish: Finish | null }

/** Paint blocks onto a surface, later ones on top. The unpainted rest keeps the part's name. */
export function paint(name: string, geometry: BufferGeometry, base: Finish, blocks: Block[]): Part[] {
  let areas: { finish: Finish; geometry: BufferGeometry; block: number }[] = [{ finish: base, geometry, block: 0 }];
  blocks.forEach(({ within, finish }, i) => {
    const next: typeof areas = [], painted: BufferGeometry[] = [];
    for (const area of areas) {
      const rest: BufferGeometry[] = [];
      let inside: BufferGeometry | null = area.geometry;
      for (const field of within) {
        const [a, b] = cut(inside, field);
        if (b) rest.push(b);
        inside = a;
        if (!inside) break;
      }
      if (inside) painted.push(inside);
      if (rest.length) next.push({ ...area, geometry: inside ? join(rest) : area.geometry });
    }
    if (finish && painted.length) next.push({ finish, geometry: join(painted), block: i + 1 });
    areas = next;
  });
  return areas.map(a => part(a.block ? `${name}-paint-${a.block}` : name, a.geometry, a.finish));
}

export const shade = (finish: Finish, k: number): Finish => {
  const c = (shift: number) => Math.round(((finish.color >> shift) & 255) * k) << shift;
  return { ...finish, color: c(16) | c(8) | c(0), roughness: 0.7 };
};

/** Closed outline in side view (z, y) or plan (z, x), positive inside; convex outlines only. */
export function area(view: 'side' | 'plan', outline: [number, number][]): Field[] {
  let turnSign = 0;
  for (let i = 0; i < outline.length; i++) {
    const [a, b, c] = [outline[i], outline[(i + 1) % outline.length], outline[(i + 2) % outline.length]];
    turnSign += (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
  }
  const s = Math.sign(turnSign);
  return outline.map(([z0, v0], i) => {
    const [z1, v1] = outline[(i + 1) % outline.length], l = Math.hypot(z1 - z0, v1 - v0);
    return (x: number, y: number, z: number) => s * ((z1 - z0) * ((view === 'side' ? y : Math.abs(x)) - v0) - (v1 - v0) * (z - z0)) / l;
  });
}

/** Points of an ellipse from one angle to another, in degrees anticlockwise from the right. */
const bow = (x: number, y: number, rx: number, ry: number, from: number, to: number): [number, number][] => {
  const steps = Math.ceil(Math.abs(to - from) / 30);
  return Array.from({ length: steps + 1 }, (_, i) => {
    const a = (from + (to - from) * i / steps) * Math.PI / 180;
    return [x + rx * Math.cos(a), y + ry * Math.sin(a)];
  });
};
const loop = (x: number, y: number, rx: number, ry: number) => bow(x, y, rx, ry, 0, 360).slice(1);
const SIX = [[...bow(5, 8, 5, 8, 42, 270), ...bow(5, 5.1, 5, 5.1, -90, 112).slice(1), ...bow(5, 8, 2, 5, 158, 42)], loop(5, 5.1, 2, 2.1)];
/** Outlines of the digits 0 to 9 on a field of 10 by 16, each followed by its holes. */
const DIGITS: [number, number][][][] = [
  [loop(5, 8, 5, 8), loop(5, 8, 2, 5)],
  [[[2.1, 10.6], [2.1, 13.5], [4.9, 16], [7.6, 16], [7.6, 0], [4.5, 0], [4.5, 12.2]]],
  [[...bow(5, 11, 5, 5, 172, -38), [4.7, 3], [10, 3], [10, 0], [0, 0], [0, 2.8], ...bow(5, 11, 2, 2, -38, 172)]],
  [[...bow(5, 11.2, 4.7, 4.8, 165, -43), ...bow(5, 4.65, 5, 4.65, 44, -166), ...bow(5, 4.65, 2, 1.75, -166, 90), [3.4, 6.4], [3.4, 9.3], ...bow(5, 11.2, 1.8, 1.9, -90, 165)]],
  [[[4.6, 16], [8.7, 16], [8.7, 6.1], [10, 6.1], [10, 3.2], [8.7, 3.2], [8.7, 0], [5.7, 0], [5.7, 3.2], [0, 3.2], [0, 6.2]], [[5.7, 6.1], [5.7, 12.6], [2.8, 6.1]]],
  [[[1, 16], [9.3, 16], [9.3, 13.1], [3.8, 13.1], [3.6, 9.8], ...bow(4.9, 5.1, 5.1, 5.1, 98, -166), ...bow(4.9, 5.1, 2.1, 2.1, -166, 128), [0.4, 6.9]]],
  SIX,
  [[[0, 16], [10, 16], [10, 13.3], [5.7, 0], [2.4, 0], [6.6, 13], [0, 13]]],
  [[...bow(5, 11.2, 4.7, 4.8, -43, 223), ...bow(5, 4.65, 5, 4.65, 136, 404)], loop(5, 11.2, 1.8, 1.9), loop(5, 4.65, 2, 1.75)],
  SIX.map(shape => shape.map(([x, y]): [number, number] => [10 - x, 16 - y])),
];
/** The film team's own: cut from straight bars with the corners taken off, leaning further forward. */
const CUT: [number, number][][][] = [
  [[[2.6, 0], [7.4, 0], [10, 2.6], [10, 13.4], [7.4, 16], [2.6, 16], [0, 13.4], [0, 2.6]], [[3, 3.6], [3, 12.4], [3.9, 13.3], [6.1, 13.3], [7, 12.4], [7, 3.6], [6.1, 2.7], [3.9, 2.7]]],
  [[[1.2, 13.3], [4.2, 13.3], [4.2, 0], [7.2, 0], [7.2, 16], [3.8, 16], [1.2, 14.4]]],
  [[[0, 13.3], [6.1, 13.3], [7, 12.4], [7, 9.9], [6.3, 9.2], [2.5, 9.2], [0, 6.7], [0, 0], [10, 0], [10, 2.7], [3, 2.7], [3, 5.6], [3.9, 6.5], [7.5, 6.5], [10, 9], [10, 13.4], [7.4, 16], [0, 16]]],
  [[[0, 13.3], [6.1, 13.3], [7, 12.4], [7, 10.2], [6.1, 9.3], [2.4, 9.3], [2.4, 6.7], [6.1, 6.7], [7, 5.8], [7, 3.6], [6.1, 2.7], [0, 2.7], [0, 0], [7.4, 0], [10, 2.6], [10, 6.4], [8.4, 8], [10, 9.6], [10, 13.4], [7.4, 16], [0, 16]]],
  [[[0, 16], [0, 6.4], [2.2, 4.2], [6.6, 4.2], [6.6, 0], [9.6, 0], [9.6, 16], [6.6, 16], [6.6, 6.9], [3, 6.9], [3, 16]]],
  [[[10, 16], [0, 16], [0, 6.7], [6.1, 6.7], [7, 5.8], [7, 3.6], [6.1, 2.7], [0, 2.7], [0, 0], [7.4, 0], [10, 2.6], [10, 6.8], [7.4, 9.4], [3, 9.4], [3, 13.3], [10, 13.3]]],
  [[[9.4, 16], [2.6, 16], [0, 13.4], [0, 2.6], [2.6, 0], [7.4, 0], [10, 2.6], [10, 6.9], [7.4, 9.5], [3, 9.5], [3, 12.4], [3.9, 13.3], [9.4, 13.3]], [[3, 6.8], [6.2, 6.8], [7, 6], [7, 3.5], [6.2, 2.7], [3.8, 2.7], [3, 3.5]]],
  [[[0, 16], [0, 11.4], [3, 11.4], [3, 13.3], [6.7, 13.3], [6.7, 11.9], [2.2, 0], [5.5, 0], [10, 11.6], [10, 16]]],
  [[[2.6, 16], [0, 13.4], [0, 9.6], [1.6, 8], [0, 6.4], [0, 2.6], [2.6, 0], [7.4, 0], [10, 2.6], [10, 6.4], [8.4, 8], [10, 9.6], [10, 13.4], [7.4, 16]], [[3, 3.5], [3, 5.9], [3.8, 6.7], [6.2, 6.7], [7, 5.9], [7, 3.5], [6.2, 2.7], [3.8, 2.7]], [[3, 10.1], [3, 12.5], [3.8, 13.3], [6.2, 13.3], [7, 12.5], [7, 10.1], [6.2, 9.3], [3.8, 9.3]]],
];
CUT[9] = CUT[6].map(shape => shape.map(([x, y]): [number, number] => [10 - x, 16 - y]));
/** Painted digits, sliced into so many `bands` that they lie on a curved panel. `straight`: in the film team's letter. */
export function raceNumber(number: number, place: (u: number, v: number) => Point, straight = false, bands = 5): BufferGeometry {
  const digits = String(number), points: Point[] = [], indices: number[] = [];
  for (let i = 0; i < digits.length; i++) {
    const [outline, ...holes] = (straight ? CUT : DIGITS)[Number(digits[i])].map(shape => shape.map(([x, y]) => new Vector2(
      0.5 + (i - (digits.length - 1) / 2) * 0.539 + (x - 5) * 0.045 + (y - 8) * (straight ? 0.011 : 0.007), y / 16,
    )));
    for (const face of ShapeUtils.triangulateShape(outline, holes)) indices.push(...face.map(j => points.length + j));
    points.push(...[outline, ...holes].flat().map((p): Point => [p.x, p.y, 0]));
  }
  let rest: BufferGeometry | null = smoothMesh(points, indices);
  const strips: BufferGeometry[] = [];
  for (let k = 1; k <= bands && rest; k++) {
    const [low, high]: (BufferGeometry | null)[] = k < bands ? cut(rest, (_x, y) => k / bands - y) : [rest, null];
    if (low) strips.push(low);
    rest = high;
  }
  const flat = join(strips), p = flat.getAttribute('position');
  return smoothMesh(Array.from({ length: p.count }, (_, i) => place(p.getX(i), p.getY(i))), [...flat.index!.array]);
}
