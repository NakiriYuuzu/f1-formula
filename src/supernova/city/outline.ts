/** Outlines of buildings as flat lists x, z, x, z... in race metres (x east, z south), anticlockwise on a map: areaOf() is positive. */
export type Ring = number[];

/** Positive for the orientation used here. */
export function areaOf(ring: ArrayLike<number>) {
  let sum = 0;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) sum += ring[i] * ring[j + 1] - ring[j] * ring[i + 1];
  return sum / 2;
}
export function centreOf(ring: ArrayLike<number>): [number, number] {
  let x = 0, z = 0;
  for (let i = 0; i < ring.length; i += 2) { x += ring[i]; z += ring[i + 1]; }
  return [2 * x / ring.length, 2 * z / ring.length];
}
/** The two corners farthest apart, and their distance. */
export function spanOf(ring: ArrayLike<number>) {
  let span = [0, 0, 0, 0, 0] as [ax: number, az: number, bx: number, bz: number, length: number];
  for (let i = 0; i < ring.length; i += 2) for (let j = 0; j < i; j += 2) {
    const length = Math.hypot(ring[i] - ring[j], ring[i + 1] - ring[j + 1]);
    if (length > span[4]) span = [ring[i], ring[i + 1], ring[j], ring[j + 1], length];
  }
  return span;
}
export function reversed(ring: Ring): Ring {
  const out: Ring = [];
  for (let i = ring.length - 2; i >= 0; i -= 2) out.push(ring[i], ring[i + 1]);
  return out;
}
export function inside(ring: ArrayLike<number>, x: number, z: number) {
  let odd = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    if (ring[i + 1] > z !== ring[j + 1] > z && x < (ring[j] - ring[i]) * (z - ring[i + 1]) / (ring[j + 1] - ring[i + 1]) + ring[i]) odd = !odd;
  }
  return odd;
}

/** Without corners that lie within `tolerance` of the line between their neighbours, and without doubled points. */
export function simplified(ring: ArrayLike<number>, tolerance: number): Ring {
  const out: Ring = Array.from(ring);
  for (let i = 0; i < out.length && out.length > 6;) {
    const n = out.length, a = (i + n - 2) % n, b = (i + 2) % n;
    const dx = out[b] - out[a], dz = out[b + 1] - out[a + 1], px = out[i] - out[a], pz = out[i + 1] - out[a + 1], length = Math.hypot(dx, dz);
    const off = length < .05 ? 0 : Math.abs(dx * pz - dz * px) / length;
    if (off < tolerance && (px * dx + pz * dz >= 0 || Math.hypot(px, pz) < tolerance)) { out.splice(i, 2); i = Math.max(0, i - 2); } else i += 2;
  }
  return out;
}

/** What of a convex or simple outline lies on the side of the line where nx * x + nz * z >= d. */
export function cut(ring: ArrayLike<number>, nx: number, nz: number, d: number): Ring {
  const out: Ring = [];
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const a = nx * ring[j] + nz * ring[j + 1] - d, b = nx * ring[i] + nz * ring[i + 1] - d;
    if (a < 0 !== b < 0) { const t = a / (a - b); out.push(ring[j] + (ring[i] - ring[j]) * t, ring[j + 1] + (ring[i + 1] - ring[j + 1]) * t); }
    if (b >= 0) out.push(ring[i], ring[i + 1]);
  }
  return out;
}

/** The outward normal of the edge that starts at index i. */
export function outward(ring: ArrayLike<number>, i: number): [nx: number, nz: number, length: number] {
  const j = (i + 2) % ring.length, dx = ring[j] - ring[i], dz = ring[j + 1] - ring[i + 1], length = Math.hypot(dx, dz) || 1e-6;
  return [-dz / length, dx / length, length];
}

/** Every edge moved inwards by its own distance (outwards below 0). Undefined where an edge would vanish or turn round. */
export function inset(ring: ArrayLike<number>, by: number | ((edge: number) => number)): Ring | undefined {
  const n = ring.length, out: Ring = [], distance = typeof by === 'number' ? () => by : by;
  for (let i = 0; i < n; i += 2) {
    const h = (i + n - 2) % n, [ax, az] = outward(ring, h), [bx, bz] = outward(ring, i), d = -distance(h), e = -distance(i), det = ax * bz - az * bx;
    if (Math.abs(det) < .05) { out.push(ring[i] + bx * e, ring[i + 1] + bz * e); continue; }
    out.push(ring[i] + (d * bz - e * az) / det, ring[i + 1] + (e * ax - d * bx) / det);
  }
  for (let i = 0; i < n; i += 2) {
    const j = (i + 2) % n;
    if ((out[j] - out[i]) * (ring[j] - ring[i]) + (out[j + 1] - out[i + 1]) * (ring[j + 1] - ring[i + 1]) <= 0) return;
  }
  return out;
}

export interface Piece {
  ring: Ring;
  /** per corner: which edge of the whole outline the edge that starts here belongs to, -1 where it runs through the building */
  edges: number[];
}
/** Cuts an outline with few inward corners into convex pieces, along the walls that end in those corners. Undefined if it takes too many. */
export function convexPieces(ring: Ring, most = 4): Piece[] | undefined {
  const done: Piece[] = [], open: Piece[] = [{ ring, edges: Array.from({ length: ring.length / 2 }, (_, k) => 2 * k) }];
  while (open.length) {
    const piece = open.pop()!, { ring: r, edges } = piece, n = r.length;
    let best: { i: number; edge: number; t: number; x: number; z: number; length: number } | undefined;
    for (let i = 0; i < n; i += 2) {
      const h = (i + n - 2) % n, j = (i + 2) % n, ax = r[i] - r[h], az = r[i + 1] - r[h + 1], bx = r[j] - r[i], bz = r[j + 1] - r[i + 1];
      const turn = (az * bx - ax * bz) / (Math.hypot(ax, az) * Math.hypot(bx, bz) || 1);
      if (turn >= -.06) continue;
      // On along the wall before the corner, or back along the one after it.
      for (const [dx, dz] of [[ax, az], [-bx, -bz]]) {
        const l = Math.hypot(dx, dz) || 1, ux = dx / l, uz = dz / l;
        let hit: typeof best;
        for (let e = 0; e < n; e += 2) {
          if (e === i || e === h) continue;
          const f = (e + 2) % n, ex = r[f] - r[e], ez = r[f + 1] - r[e + 1], det = ux * ez - uz * ex;
          if (Math.abs(det) < 1e-6) continue;
          const wx = r[e] - r[i], wz = r[e + 1] - r[i + 1], s = (wx * ez - wz * ex) / det, t = (wx * uz - wz * ux) / det;
          if (s > .01 && t > -1e-6 && t < 1 + 1e-6 && (!hit || s < hit.length)) hit = { i, edge: e, t, x: r[i] + ux * s, z: r[i + 1] + uz * s, length: s };
        }
        if (hit && (!best || hit.length < best.length)) best = hit;
      }
    }
    if (!best) { done.push(piece); continue; }
    if (done.length + open.length + 2 > most) return;
    const { i, edge, x, z } = best, one: Piece = { ring: [], edges: [] }, two: Piece = { ring: [], edges: [] };
    // From the corner round to the hit, and from the hit round to the corner.
    for (let k = i; ; k = (k + 2) % n) { one.ring.push(r[k], r[k + 1]); one.edges.push(edges[k / 2]); if (k === edge) break; }
    one.ring.push(x, z); one.edges.push(-1);
    two.ring.push(x, z); two.edges.push(edges[edge / 2]);
    for (let k = (edge + 2) % n; k !== i; k = (k + 2) % n) { two.ring.push(r[k], r[k + 1]); two.edges.push(edges[k / 2]); }
    two.ring.push(r[i], r[i + 1]); two.edges.push(-1);
    for (const part of [one, two]) {
      // The hit may fall on a corner.
      for (let k = 0; k < part.ring.length && part.ring.length > 6;) {
        const m = (k + 2) % part.ring.length;
        if (Math.hypot(part.ring[m] - part.ring[k], part.ring[m + 1] - part.ring[k + 1]) < .05) { part.ring.splice(k, 2); part.edges.splice(k / 2, 1); } else k += 2;
      }
      if (part.ring.length >= 6 && areaOf(part.ring) > .5) open.push(part);
    }
  }
  return done;
}
