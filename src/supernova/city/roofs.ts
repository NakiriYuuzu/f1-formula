import { areaOf, centreOf, convexPieces, cut, inset, inside, outward, type Piece, type Ring } from './outline';
import type { P3, Paint, Solid } from './solid';

export interface Pitched {
  /** rise per metre */
  slope: number;
  /** how far the eaves reach beyond the walls (m) */
  eaves: number;
  gabled: boolean;
  /** whether the building goes on beyond the edge of the outline that starts at this index */
  joined(edge: number): boolean;
}
interface Slope { face: Ring; at(x: number, z: number): number }
export interface Roof { slopes: Slope[]; gables: { line: [number, number, number, number]; apex: [number, number, number] }[]; eaves: [number, number, number, number][]; rise: number; drop: number }

/** The roof over one convex piece: from every edge a plane rises inwards, and the lowest of them is the roof (heights above the walls). */
function pieceRoof(whole: Ring, { ring, edges: sources }: Piece, { slope, eaves, gabled, joined }: Pitched): Roof | undefined {
  const n = ring.length, edges = Array.from({ length: n / 2 }, (_, k) => {
    const i = 2 * k, [nx, nz, length] = outward(ring, i), before = outward(ring, (i + n - 2) % n), after = outward(ring, (i + 2) % n);
    return { i, nx, nz, length, inner: sources[k] < 0, facing: before[0] * after[0] + before[1] * after[1] < -.85 };
  });
  const outer = edges.filter(e => !e.inner), least = Math.min(...outer.map(e => e.length));
  // A gable closes the short side, and a side shared with the neighbour.
  const gable = (e: typeof edges[number]) => !e.inner && e.facing && n <= 10 && ((gabled && e.length <= Math.max(least * 1.15, 1)) || joined(sources[e.i / 2]));
  const kinds = edges.map(e => e.inner ? 'open' as const : gable(e) ? 'gable' as const : 'eave' as const);
  if (kinds.filter(k => k === 'eave').length < 2) {
    if (!outer.length) return;
    kinds.forEach((k, i) => { if (k === 'gable') kinds[i] = 'eave'; });
  }
  // A wing runs on into the body of the house, where its ridge meets the other roof, but not out on the other side of it. The eaves of
  // a very sharp corner would reach far beyond the walls.
  const far = (wide: Ring) => edges.some(({ i }) => Math.hypot(wide[i] - ring[i], wide[i + 1] - ring[i + 1]) > 4 * eaves && !inside(whole, wide[i], wide[i + 1]));
  const wide = [.5, 0].map(share => inset(ring, i => kinds[i / 2] === 'open' ? -edges[i / 2].length * share : -eaves)).find(wide => wide && !far(wide));
  if (!wide) return;
  const planes = edges.flatMap((e, k) => {
    if (kinds[k] !== 'eave') return [];
    const a = -e.nx * slope, b = -e.nz * slope;
    return [{ k, a, b, c: -(a * wide[e.i] + b * wide[e.i + 1]) }];
  });
  let rise = 0;
  const slopes = planes.flatMap(p => {
    let face = wide;
    for (const q of planes) if (q !== p && face.length) face = cut(face, q.a - p.a, q.b - p.b, p.c - q.c);
    if (face.length < 6 || Math.abs(areaOf(face)) < .05) return [];
    const at = (x: number, z: number) => p.a * x + p.b * z + p.c;
    for (let i = 0; i < face.length; i += 2) rise = Math.max(rise, at(face[i], face[i + 1]));
    return [{ face, at }];
  });
  const height = (x: number, z: number) => Math.min(...planes.map(p => p.a * x + p.b * z + p.c));
  const gables: Roof['gables'] = [], drop = slope * eaves;
  edges.forEach((e, k) => {
    if (kinds[k] !== 'gable') return;
    const j = (e.i + 2) % n, [ax, az, bx, bz] = [ring[e.i], ring[e.i + 1], ring[j], ring[j + 1]];
    let best = 0, top = -Infinity;
    for (let s = 1; s < 20; s++) { const h = height(ax + (bx - ax) * s / 20, az + (bz - az) * s / 20); if (h > top) { top = h; best = s / 20; } }
    gables.push({ line: [ax, az, bx, bz], apex: [ax + (bx - ax) * best, az + (bz - az) * best, top - drop] });
  });
  const lines = edges.flatMap((e, k): Roof['eaves'] => { const j = (e.i + 2) % n; return kinds[k] === 'open' ? [] : [[wide[e.i], wide[e.i + 1], wide[j], wide[j + 1]]]; });
  return { slopes, gables, eaves: lines, rise: rise - drop, drop };
}

/** Roofs over an outline that falls into few convex pieces. Undefined for others. */
export function pitched(ring: Ring, options: Pitched): Roof[] | undefined {
  const pieces = convexPieces(ring);
  if (!pieces) return;
  const roofs = pieces.map(piece => pieceRoof(ring, piece, options));
  return roofs.every(roof => !!roof) ? roofs as Roof[] : undefined;
}

export function drawPitched(solid: Solid, roofs: readonly Roof[], top: number, cover: Paint, wall: Paint, edge?: Paint) {
  for (const { slopes, gables, eaves, drop } of roofs) {
    const y = top - drop;
    for (const { face, at } of slopes) solid.face(Array.from({ length: face.length / 2 }, (_, i): P3 => [face[2 * i], y + at(face[2 * i], face[2 * i + 1]), face[2 * i + 1]]), cover);
    for (const { line: [ax, az, bx, bz], apex: [x, z, h] } of gables) solid.face([[ax, top, az], [bx, top, bz], [x, top + h, z]], wall);
    if (edge) for (const [ax, az, bx, bz] of eaves) {
      const at = (x: number, z: number) => Math.min(...slopes.map(s => Math.max(0, s.at(x, z))));
      const a = at(ax, az), b = at(bx, bz);
      if (a < .05 && b < .05) solid.face([[ax, y - .16, az], [bx, y - .16, bz], [bx, y + .02, bz], [ax, y + .02, az]], edge);
    }
  }
}

/** A level roof behind a parapet. Returns the height of the roof. */
export function drawFlat(solid: Solid, ring: Ring, holes: readonly Ring[], top: number, parapet: number, cover: Paint, rim: Paint) {
  const thick = .28, inner = parapet ? inset(ring, thick) : undefined;
  if (!inner || holes.length) { solid.level(ring, holes, parapet ? top - .02 : top, cover); return top; }
  const y = top - parapet;
  solid.level(inner, [], y, cover);
  for (let i = 0; i < ring.length; i += 2) {
    const j = (i + 2) % ring.length;
    solid.face([[ring[i], top, ring[i + 1]], [ring[j], top, ring[j + 1]], [inner[j], top, inner[j + 1]], [inner[i], top, inner[i + 1]]], rim);
    solid.face([[inner[j], y, inner[j + 1]], [inner[i], y, inner[i + 1]], [inner[i], top, inner[i + 1]], [inner[j], top, inner[j + 1]]], rim);
  }
  return y;
}

/** A steep storey of slate under a flat top, with dormers over the bays. False where the outline is too narrow. */
export function drawMansard(solid: Solid, ring: Ring, top: number, storey: number, slate: Paint, lead: Paint, trim: Paint, pane: Paint, dormers: boolean) {
  const run = 1.15, upper = inset(ring, run), crest = upper && inset(upper, 2.2);
  if (!upper || areaOf(upper) < 40) return false;
  const y = top + storey;
  for (let i = 0; i < ring.length; i += 2) {
    const j = (i + 2) % ring.length, [nx, nz, length] = outward(ring, i);
    solid.face([[ring[i], top, ring[i + 1]], [ring[j], top, ring[j + 1]], [upper[j], y, upper[j + 1]], [upper[i], y, upper[i + 1]]], slate);
    if (crest) solid.face([[upper[i], y, upper[i + 1]], [upper[j], y, upper[j + 1]], [crest[j], y + .7, crest[j + 1]], [crest[i], y + .7, crest[i + 1]]], lead);
    if (!dormers) continue;
    const tx = (ring[j] - ring[i]) / length, tz = (ring[j + 1] - ring[i + 1]) / length, bays = Math.floor((length - 1.6) / 3.3);
    for (let b = 0; b < bays; b++) {
      const s = length / 2 + (b - (bays - 1) / 2) * 3.3, at = (u: number, h: number, out: number): P3 => [ring[i] + tx * (s + u) + nx * out, top + h, ring[i + 1] + tz * (s + u) + nz * out];
      const w = .72, low = .35, high = Math.min(2.2, storey - .4), front = -.12, back = -run;
      solid.face([at(-w + .1, low + .1, front + .02), at(w - .1, low + .1, front + .02), at(w - .1, high - .1, front + .02), at(-w + .1, high - .1, front + .02)], pane);
      solid.face([at(-w, low, front), at(w, low, front), at(w, high, front), at(-w, high, front)], trim);
      solid.face([at(-w, low, back), at(-w, low, front), at(-w, high, front), at(-w, high, back)], slate);
      solid.face([at(w, low, front), at(w, low, back), at(w, high, back), at(w, high, front)], slate);
      solid.face([at(-w - .1, high, front + .12), at(w + .1, high, front + .12), at(w + .1, high + .12, back - .3), at(-w - .1, high + .12, back - .3)], lead);
    }
  }
  if (crest) solid.level(crest, [], y + .7, lead); else solid.level(upper, [], y, lead);
  return true;
}

/** The outline drawn together towards its middle in rings, as high as a quarter circle: domes and glasshouses. */
export function drawDome(solid: Solid, ring: Ring, top: number, rise: number, look: Paint, steps = 9) {
  const [cx, cz] = centreOf(ring);
  const rings = Array.from({ length: steps + 1 }, (_, k) => {
    const t = k / steps * Math.PI / 2, share = Math.max(.001, Math.cos(t));
    return Array.from({ length: ring.length / 2 }, (_, i): P3 => [cx + (ring[2 * i] - cx) * share, top + rise * Math.sin(t), cz + (ring[2 * i + 1] - cz) * share]);
  });
  solid.lathe(rings, look);
}
