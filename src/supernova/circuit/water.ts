/**
 * Where the water of a circuit lies: how far every node of the ground is from the shore and how high the water stands there.
 * Shores come from the outlines of the survey, not from its grid, so that they keep their shape. Race coordinates.
 */
import { SIZE, COVER, type Geo } from '../../geo';
import { distances, type Field } from './ground';

export const BODIES = { sea: 1, lake: 2, river: 3, pool: 4, stream: 5 } as const;

/** Of the nodes of a field. */
export interface Shores {
  /** Metres to the shore, negative on water. True to centimetres within `BAND` nodes of it, coarser beyond. */
  shore: Float32Array<ArrayBuffer>;
  /** Height of the water, known a few nodes inland too. NaN where there is none. */
  level: Float32Array<ArrayBuffer>;
  /** BODIES of the water, likewise. 0: none. */
  body: Uint8Array<ArrayBuffer>;
}
type Plan = Omit<Field, 'heights'>;
interface Body { kind: number; level: number; rings: number[][]; box: number[] }

/** Nodes on both sides of a shore that know their exact distance from it, and how far inland the level is known. */
const BAND = 3, INLAND = 5;
/** The outlines are cut off this far outside the near ring (m): no shore. */
const CUT = 15;
/** The quay or bank between the barrier and the water beside it (m). */
export const LEDGE = 1.2;
/** Fall of the horizon with the curve of the Earth, metres from the middle: as tools/supernova/bake-geo.py lays the far ring. */
const fall = (metres: number) => Math.max(0, metres * metres - 3840 ** 2) * .87 / (2 * 6371000);

export function inRings(rings: readonly number[][], x: number, z: number) {
  let inside = false;
  for (const ring of rings) for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    if ((ring[i + 1] > z) !== (ring[j + 1] > z) && x < (ring[j] - ring[i]) * (z - ring[i + 1]) / (ring[j + 1] - ring[i + 1]) + ring[i]) inside = !inside;
  }
  return inside;
}

function bodiesOf({ water, meta: { offset } }: Geo, scale: number): Body[] {
  return water.polygons.map(({ kind, level, ring, holes }) => {
    const rings = [ring, ...holes].map(r => r.map(v => v / scale)), box = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i < rings[0].length; i++) { box[i % 2] = Math.min(box[i % 2], rings[0][i]); box[2 + i % 2] = Math.max(box[2 + i % 2], rings[0][i]); }
    return { kind: BODIES[kind], level: level - offset, rings, box };
  });
}

/** The parts of the outlines with land on one side, four numbers each: rivers are cut into reaches, and waters meet. */
function shoreLines(bodies: Body[], cx: number, cz: number, half: number) {
  const lines: number[] = [];
  const within = ({ box }: Body, x0: number, z0: number, x1: number, z1: number) => box[0] <= x1 && box[2] >= x0 && box[1] <= z1 && box[3] >= z0;
  for (const own of bodies) for (const ring of own.rings) for (let i = 0; i < ring.length; i += 2) {
    const ax = ring[i], az = ring[i + 1], bx = ring[(i + 2) % ring.length], bz = ring[(i + 3) % ring.length], length = Math.hypot(bx - ax, bz - az);
    if (!length || [ax - cx, cx - ax].some((v, n) => v > half && (n ? cx - bx : bx - cx) > half) || [az - cz, cz - az].some((v, n) => v > half && (n ? cz - bz : bz - cz) > half)) continue;
    const others = bodies.filter(b => b !== own && within(b, Math.min(ax, bx) - 1, Math.min(az, bz) - 1, Math.max(ax, bx) + 1, Math.max(az, bz) + 1));
    const pieces = others.length ? Math.ceil(length / 6) : 1, nx = .6 * (bz - az) / length, nz = .6 * (ax - bx) / length;
    for (let p = 0; p < pieces; p++) {
      const at = (t: number) => [ax + (bx - ax) * t, az + (bz - az) * t], [mx, mz] = at((p + .5) / pieces);
      if (others.some(b => inRings(b.rings, mx + nx, mz + nz) || inRings(b.rings, mx - nx, mz - nz))) continue;
      lines.push(...at(p / pieces), ...at((p + 1) / pieces));
    }
  }
  return lines;
}

/** Number of the body on every node, from 1. */
function flood({ x0, z0, step, width, depth }: Plan, bodies: Body[]) {
  const out = new Int16Array(width * depth);
  for (const [n, { rings, box }] of bodies.entries()) {
    for (let j = Math.max(0, Math.ceil((box[1] - z0) / step)), last = Math.min(depth - 1, Math.floor((box[3] - z0) / step)); j <= last; j++) {
      const z = z0 + j * step, cuts: number[] = [];
      for (const ring of rings) for (let i = 0, k = ring.length - 2; i < ring.length; k = i, i += 2) {
        if ((ring[i + 1] > z) !== (ring[k + 1] > z)) cuts.push((ring[k] - ring[i]) * (z - ring[i + 1]) / (ring[k + 1] - ring[i + 1]) + ring[i]);
      }
      cuts.sort((a, b) => a - b);
      for (let c = 0; c + 1 < cuts.length; c += 2) {
        const from = Math.max(0, Math.ceil((cuts[c] - x0) / step)), to = Math.min(width - 1, Math.floor((cuts[c + 1] - x0) / step));
        if (from <= to) out.fill(n + 1, j * width + from, j * width + to + 1);
      }
    }
  }
  return out;
}

/** Distance from the shore lines, where it is less than BAND nodes. */
function toLines({ x0, z0, step, width, depth }: Plan, lines: number[]) {
  const band = BAND * step, out = new Float32Array(width * depth).fill(Infinity);
  for (let l = 0; l < lines.length; l += 4) {
    const [ax, az, bx, bz] = lines.slice(l, l + 4), dx = bx - ax, dz = bz - az, length = dx * dx + dz * dz || 1;
    const right = Math.min(width - 1, Math.floor((Math.max(ax, bx) + band - x0) / step)), low = Math.min(depth - 1, Math.floor((Math.max(az, bz) + band - z0) / step));
    for (let j = Math.max(0, Math.ceil((Math.min(az, bz) - band - z0) / step)); j <= low; j++) for (let i = Math.max(0, Math.ceil((Math.min(ax, bx) - band - x0) / step)); i <= right; i++) {
      const x = x0 + i * step - ax, z = z0 + j * step - az, t = Math.max(0, Math.min(1, (x * dx + z * dz) / length)), k = j * width + i;
      const d = (x - t * dx) ** 2 + (z - t * dz) ** 2;
      if (d < out[k] ** 2) out[k] = Math.sqrt(d);
    }
  }
  return out;
}

/** Hands level and body on from the water to the dry nodes around it. */
function carry({ level, body }: Shores, width: number, depth: number, nodes: number) {
  let rim: number[] = [];
  for (let k = 0; k < level.length; k++) if (body[k]) rim.push(k);
  for (let pass = 0; pass < nodes; pass++) {
    const next: number[] = [];
    for (const k of rim) {
      const i = k % width, j = Math.floor(k / width);
      for (let b = Math.max(0, j - 1); b <= Math.min(depth - 1, j + 1); b++) for (let a = Math.max(0, i - 1); a <= Math.min(width - 1, i + 1); a++) {
        const n = b * width + a;
        if (body[n]) continue;
        body[n] = body[k];
        level[n] = level[k];
        next.push(n);
      }
    }
    rim = next;
  }
}

/** Rivers come in flat reaches. Their steps are spread along the course until the water runs down it evenly. */
function run(level: Float32Array, body: Uint8Array, width: number) {
  const nodes: number[] = [];
  for (let k = width; k < level.length - width; k++) if (body[k] === BODIES.river && k % width && k % width < width - 1) nodes.push(k);
  if (!nodes.length) return;
  const beside = nodes.map(k => [k - 1, k + 1, k - width, k + width].filter(n => body[n]));
  for (let pass = 0; pass < 500; pass++) {
    // Back and forth, so that a step passes many nodes at once.
    const from = pass % 2 ? nodes.length - 1 : 0, by = pass % 2 ? -1 : 1;
    for (let n = from; n >= 0 && n < nodes.length; n += by) {
      const around = beside[n];
      let sum = 0;
      for (const k of around) sum += level[k];
      if (around.length) level[nodes[n]] = sum / around.length;
    }
  }
}

/** Shores of a grid that knows its water by the node only, smoothed. */
function ofNodes(wet: (k: number) => boolean, width: number, depth: number, step: number) {
  const mask = new Uint8Array(width * depth);
  for (let k = 0; k < mask.length; k++) mask[k] = +wet(k);
  const out = distances(mask, width, depth), land = distances(mask.map(m => 1 - m), width, depth);
  for (let k = 0; k < out.length; k++) out[k] = (mask[k] ? .5 - land[k] : out[k] - .5) * step;
  const smooth = Float32Array.from(out);
  for (let j = 1; j < depth - 1; j++) for (let i = 1; i < width - 1; i++) {
    const k = j * width + i;
    if (Math.abs(out[k]) < 6 * step) smooth[k] = (4 * out[k] + 2 * (out[k - 1] + out[k + 1] + out[k - width] + out[k + width]) + out[k - width - 1] + out[k - width + 1] + out[k + width - 1] + out[k + width + 1]) / 16;
  }
  return smooth;
}

export interface WaterSurvey {
  near: Shores;
  far: Shores;
  /**
   * Of a finer grid inside the near one. `lap`: metres outside the barriers of the lap, where the water ends at a wall.
   * Swimming pools have no level yet: they lie in the ground as it is laid, see fillPools().
   */
  beside(plan: Plan, lap: Float32Array): Shores & { pools: number[][] };
}

export function surveyWater(geo: Geo, near: Field, far: Field, scale: number): WaterSurvey {
  const count = SIZE * SIZE, sea = geo.meta.seaLevel - geo.meta.offset, bodies = bodiesOf(geo, scale);
  const cx = geo.meta.centre[0] / scale, cz = geo.meta.centre[1] / scale, lines = shoreLines(bodies, cx, cz, (3840 + CUT) / scale);
  const empty = (): Shores => ({ shore: new Float32Array(count), level: new Float32Array(count).fill(NaN), body: new Uint8Array(count) });
  const inner = empty(), outer = empty();

  if (bodies.length) {
    const owner = flood(near, bodies), exact = toLines(near, lines), coarse = ofNodes(k => owner[k] > 0, SIZE, SIZE, near.step), band = BAND * near.step;
    for (let k = 0; k < count; k++) {
      const wet = owner[k] > 0, far = Math.max(band, Math.abs(coarse[k]));
      inner.shore[k] = (wet ? -1 : 1) * (exact[k] < band ? exact[k] : far);
      if (wet) { inner.level[k] = bodies[owner[k] - 1].level; inner.body[k] = bodies[owner[k] - 1].kind; }
    }
    run(inner.level, inner.body, SIZE);
  } else {
    // The coasts of the circuits that exist nowhere are nodes only.
    const wet = (k: number) => geo.near.cover[k] === COVER.water;
    inner.shore.set(ofNodes(wet, SIZE, SIZE, near.step));
    for (let k = 0; k < count; k++) if (wet(k)) { inner.level[k] = near.heights[k]; inner.body[k] = BODIES.sea; }
  }
  carry(inner, SIZE, SIZE, INLAND);

  const wet = (k: number) => geo.far.cover[k] === COVER.water;
  outer.shore.set(ofNodes(wet, SIZE, SIZE, far.step));
  for (let k = 0; k < count; k++) if (wet(k)) {
    const curve = sea - fall(Math.hypot(k % SIZE - (SIZE >> 1), Math.floor(k / SIZE) - (SIZE >> 1)) * 80), open = Math.abs(far.heights[k] - curve) < 2;
    outer.level[k] = open ? curve : far.heights[k];
    outer.body[k] = open ? BODIES.sea : BODIES.lake;
  }
  carry(outer, SIZE, SIZE, 2);

  /** A river between the nodes of the near ring, if there is one. */
  function riverAt(x: number, z: number) {
    const u = (x - near.x0) / near.step, v = (z - near.z0) / near.step, i = Math.floor(u), j = Math.floor(v);
    if (i < 0 || j < 0 || i >= SIZE - 1 || j >= SIZE - 1) return NaN;
    let sum = 0, weight = 0;
    for (const [a, b] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const k = (j + b) * SIZE + i + a, w = Math.abs(1 - a - (u - i)) * Math.abs(1 - b - (v - j));
      if (inner.body[k] === BODIES.river) { sum += w * inner.level[k]; weight += w; }
    }
    return weight > .2 ? sum / weight : NaN;
  }
  return {
    near: inner, far: outer,
    beside(plan, lap) {
      const { x0, z0, step, width, depth } = plan, nodes = width * depth, band = BAND * step;
      const pools = new Map<number, number[]>(), out: Shores = { shore: new Float32Array(nodes), level: new Float32Array(nodes).fill(NaN), body: new Uint8Array(nodes) };
      const owner = flood(plan, bodies), exact = toLines(plan, lines);
      for (let k = 0; k < nodes; k++) {
        const u = (x0 + k % width * step - near.x0) / near.step, v = (z0 + Math.floor(k / width) * step - near.z0) / near.step;
        const i = Math.min(SIZE - 2, Math.floor(u)), j = Math.min(SIZE - 2, Math.floor(v)), n = j * SIZE + i, p = u - i, q = v - j, s = inner.shore;
        const coarse = (s[n] * (1 - p) + s[n + 1] * p) * (1 - q) + (s[n + SIZE] * (1 - p) + s[n + SIZE + 1] * p) * q;
        const wet = bodies.length ? owner[k] > 0 : coarse < 0;
        const away = !bodies.length ? Math.abs(coarse) : exact[k] < band ? exact[k] : Math.max(band, wet === coarse < 0 ? Math.abs(coarse) : 0);
        // The barrier is a shore only close to it: farther out the water soon counts as open.
        out.shore[k] = Math.max(wet ? -away : away, LEDGE - lap[k] * (1 + (lap[k] / 8) ** 2));
        if (!wet) continue;
        const own = bodies[owner[k] - 1];
        out.body[k] = own?.kind ?? BODIES.sea;
        if (own?.kind === BODIES.pool) {
          if (out.shore[k] < 0) pools.set(owner[k], [...pools.get(owner[k]) ?? [], k]);
          continue;
        }
        const flowing = own?.kind === BODIES.river ? riverAt(x0 + k % width * step, z0 + Math.floor(k / width) * step) : NaN;
        out.level[k] = own ? Number.isNaN(flowing) ? own.level : flowing : sea;
      }
      carry(out, width, depth, INLAND);
      return { ...out, pools: [...pools.values()] };
    },
  };
}

/** A stream too narrow to be an area of water: x, height and z of points every few metres downstream, race coordinates. */
export interface Brook { line: [x: number, y: number, z: number][]; width: number }
/** How far the water of a stream lies under the ground beside it (m), at least and at most: under a higher rise it runs in a pipe. */
const CUTTING = [.4, 2.6] as const;
/** Streams are drawn at least this wide (m): the ground has a node every 5 m or so, and a thinner line of water frays. */
const NARROWEST = 4.2;

/** A line with its corners cut. */
function eased(line: number[]) {
  const out = line.slice(0, 2);
  for (let i = 0; i + 3 < line.length; i += 2) for (const t of [.25, .75]) out.push(line[i] * (1 - t) + line[i + 2] * t, line[i + 1] * (1 - t) + line[i + 3] * t);
  return [...out, ...line.slice(-2)];
}
/**
 * Lets the streams into the finished ground. The survey knows their height, but beside the lap the ground has been raised
 * and lowered: they take theirs from it and never flow uphill.
 */
export function layStreams({ rivers }: Geo['water'], scale: number, { x0, z0, step, width, depth, heights }: Field, { shore, level, body }: Shores, lap: Float32Array): Brook[] {
  const runs: Brook[] = [], brooks: Brook[] = [], inside = (x: number, z: number) => x > x0 + step && z > z0 + step && x < x0 + (width - 2) * step && z < z0 + (depth - 2) * step;
  const heightAt = (x: number, z: number) => {
    const u = (x - x0) / step, v = (z - z0) / step, i = Math.floor(u), j = Math.floor(v), k = j * width + i, p = u - i, q = v - j;
    return (heights[k] * (1 - p) + heights[k + 1] * p) * (1 - q) + (heights[k + width] * (1 - p) + heights[k + width + 1] * p) * q;
  };
  for (const { kind, line, width: across } of rivers) {
    if (kind === 'ditch' || kind === 'drain') continue;
    const half = Math.max(NARROWEST, across) / 2, course = eased(line);
    let run: Brook['line'] = [];
    const end = () => { if (run.length > 3) runs.push({ line: run, width: 2 * half }); run = []; };
    for (let i = 2; i < course.length; i += 2) {
      const [ax, az, bx, bz] = [course[i - 2], course[i - 1], course[i], course[i + 1]].map(v => v / scale), pieces = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / (1.5 * step)));
      for (let p = i > 2 ? 1 : 0; p <= pieces; p++) {
        const x = ax + (bx - ax) * p / pieces, z = az + (bz - az) * p / pieces;
        if (inside(x, z)) run.push([x, 0, z]); else end();
      }
    }
    end();
  }
  for (const { line, width } of runs) {
    const ground = line.map(([x, , z]) => heightAt(x, z));
    let last = Infinity, open: Brook['line'] = [];
    for (const [i, point] of line.entries()) {
      const around = ground.slice(Math.max(0, i - 3), i + 4), smooth = around.reduce((a, b) => a + b) / around.length;
      point[1] = last = Math.min(last, smooth - CUTTING[0], ground[i] - CUTTING[0]);
      if (ground[i] - last < CUTTING[1]) open.push(point);
      if (open.length && (ground[i] - last >= CUTTING[1] || i === line.length - 1)) {
        if (open.length > 3) brooks.push({ line: open, width });
        open = [];
      }
    }
  }
  for (const { line, width: across } of brooks) for (let n = 1; n < line.length; n++) {
    const [ax, ay, az] = line[n - 1], [bx, by, bz] = line[n], dx = bx - ax, dz = bz - az, square = dx * dx + dz * dz || 1, reach = across / 2 + (INLAND + 1) * step;
    const first = (a: number, b: number, origin: number) => Math.max(0, Math.ceil((Math.min(a, b) - reach - origin) / step)), end = (a: number, b: number, origin: number, size: number) => Math.min(size - 1, Math.floor((Math.max(a, b) + reach - origin) / step));
    for (let j = first(az, bz, z0); j <= end(az, bz, z0, depth); j++) for (let i = first(ax, bx, x0); i <= end(ax, bx, x0, width); i++) {
      const k = j * width + i, x = x0 + i * step - ax, z = z0 + j * step - az, t = Math.max(0, Math.min(1, (x * dx + z * dz) / square));
      const s = Math.max(Math.hypot(x - t * dx, z - t * dz) - across / 2, LEDGE - lap[k]);
      if (s >= shore[k] || s > (INLAND + 1) * step) continue;
      shore[k] = s;
      level[k] = ay + (by - ay) * t;
      body[k] = BODIES.stream;
    }
  }
  for (let k = 0; k < shore.length; k++) if (body[k] === BODIES.stream && shore[k] < 0) heights[k] = level[k];
  return brooks;
}

/** Lets the pools into the finished ground. */
export function fillPools(heights: Float32Array, { level, body, pools }: Shores & { pools: number[][] }, width: number, depth: number) {
  for (const nodes of pools) {
    const surface = Math.min(...nodes.map(k => heights[k])) - .12;
    for (const k of nodes) for (let b = -INLAND; b <= INLAND; b++) for (let a = -INLAND; a <= INLAND; a++) {
      const i = k % width + a, j = Math.floor(k / width) + b, n = j * width + i;
      if (i >= 0 && j >= 0 && i < width && j < depth && body[n] === BODIES.pool) level[n] = surface;
    }
  }
}

/** The shore maps hold distances up to these (m), beside the lap and near, and far. */
export const SHORE_REACH = [32, 320] as const;

/** How deep the drawn ground lies under water at most (m). It shows through clear shallows only. */
export const DRAWN = 4;
/** How far behind the wall of a quay the ground comes up (m). */
const BEHIND = 1.2;
/**
 * Lays the ground beside water so that it passes the level of the water exactly at the shore: the triangles of the ground run
 * straight between its nodes, so the same slope goes up on one side and down on the other. Behind the wall of a quay it drops
 * under the paving. `fixed`: nodes to leave alone. `walled`: metres from the next quay.
 */
export function layShores(heights: Float32Array, { step, width, depth }: Pick<Plan, 'step' | 'width' | 'depth'>, { shore, level }: Shores, fixed?: (k: number) => boolean, walled?: Uint8Array) {
  const own = Float32Array.from(heights), reach = 1.5 * step;
  const at = (values: Float32Array, u: number, v: number) => {
    const i = Math.max(0, Math.min(width - 2, Math.floor(u))), j = Math.max(0, Math.min(depth - 2, Math.floor(v))), k = j * width + i, p = Math.min(1, Math.max(0, u - i)), q = Math.min(1, Math.max(0, v - j));
    return (values[k] * (1 - p) + values[k + 1] * p) * (1 - q) + (values[k + width] * (1 - p) + values[k + width + 1] * p) * q;
  };
  for (let k = 0; k < heights.length; k++) {
    const s = shore[k], L = level[k];
    if (s >= reach || Number.isNaN(L) || fixed?.(k)) continue;
    if (walled && walled[k] < 8) {
      if (s < BEHIND) heights[k] = L - Math.min(DRAWN, 2 * (BEHIND - s));
      continue;
    }
    const i = k % width, j = Math.floor(k / width);
    let rise = .25;
    if (s > -2.5 * step) {
      const l = Math.max(0, i - 1), r = Math.min(width - 1, i + 1), t = Math.max(0, j - 1), b = Math.min(depth - 1, j + 1);
      const gx = shore[j * width + r] - shore[j * width + l], gz = shore[b * width + i] - shore[t * width + i], length = Math.hypot(gx, gz) || 1;
      rise = Math.max(rise, at(own, i + gx / length * (reach - s) / step, j + gz / length * (reach - s) / step) - L);
    }
    const slope = rise / reach;
    // Beyond the first nodes the bed falls as gently as beaches do.
    heights[k] = s >= 0 ? L + slope * s : L - Math.min(DRAWN, slope * Math.min(-s, reach) + .12 * Math.max(0, -s - reach));
  }
}
