/** Grandstands: rows of seats behind the barriers and in the outlines of the survey. Who sits there is up to ../people/crowd.ts. */
import type { BuiltTrack } from '../../core/types';
import { Rng } from '../../render/core/canvas';
import type { SceneryContext } from '../../render/track/context';
import type { TrackFrame } from '../../render/track/trackFrame';
import type { Ground } from '../circuit/ground';
import { standAt } from '../circuit/site';
import { fillRow, type Seat } from '../people/crowd';
import { areaOf, centreOf, inside, outward, type Ring } from './outline';
import { paint, type P3, type Solid } from './solid';

/** Floats of a row that people sit in: its ends (x, z, x, z), the lap on the left of the way from one to the other, and the height of the floor. */
export const ROW_FLOATS = 5;
/** Depth of a row and width of the stairs between two blocks (m). */
const STEP = .82, AISLE = 1.25;

export interface Stand {
  /** Points along the front row, the lap on the left of the way from one to the next. */
  front: Ring;
  /** Unit vectors away from the lap at those points, longer in corners. */
  back: Ring;
  /** Height of the ground under the points and of the first row. */
  ground: number[];
  first: number;
  rows: number;
  rise: number;
  roof: boolean;
  /** Whether a place is on the stand: the outline may cut rows short. */
  holds?(x: number, z: number): boolean;
}

/** `people` takes the rows of a stand that is near enough to the lap to watch it: one with details. */
export function drawStand(solid: Solid, people: number[], { front, back, ground, first, rows, rise, roof, holds }: Stand, colours: { seats: string; trim: string }, detailed = true) {
  const n = front.length / 2, seats = paint(colours.seats, 'seats'), concrete = paint('b3b0a8', 'concrete'), steel = paint('d9dbdb', 'steel'), dark = paint('4c5357', 'steel'), cladding = paint('c9cccb', 'cladding'), sheet = paint('989fa3', 'sheet'), trim = paint(colours.trim);
  const depth = rows * STEP, last = first + (rows - 1) * rise;
  const at = (i: number, d: number, y: number): P3 => [front[2 * i] + back[2 * i] * d, y, front[2 * i + 1] + back[2 * i + 1] * d];
  const pale = paint('cfccc2', 'concrete');
  /** Between two points of a section, `share` of the way to the second one. */
  const between = ([ax, ay, az]: P3, [bx, by, bz]: P3, share: number): P3 => [ax + (bx - ax) * share, ay + (by - ay) * share, az + (bz - az) * share];
  for (let i = 0; i + 1 < n; i++) {
    const j = i + 1, low = Math.min(ground[i], ground[j]) - 1;
    // The walk before the first row, with its wall and rail.
    solid.face([at(i, -1.7, low), at(i, -1.7, first), at(j, -1.7, first), at(j, -1.7, low)].reverse(), concrete);
    solid.face([at(i, -1.7, first), at(j, -1.7, first), at(j, 0, first), at(i, 0, first)].reverse(), concrete);
    solid.face([at(i, -1.72, first - .75), at(i, -1.72, first - .05), at(j, -1.72, first - .05), at(j, -1.72, first - .75)].reverse(), trim);
    if (detailed) for (const h of [.55, 1.05]) solid.beam(at(i, -1.62, first + h), at(j, -1.62, first + h), .05, .05, steel);
    // A flight of stairs runs up beside every second section.
    const wide = Math.hypot(front[2 * j] - front[2 * i], front[2 * j + 1] - front[2 * i + 1]), stairs = detailed && i % 2 === 1 && wide > 5 ? AISLE / wide : 0;
    let top = -1;
    for (let r = 0; r < rows; r++) {
      const y = first + r * rise, a = at(i, (r + .5) * STEP, y), b = at(j, (r + .5) * STEP, y);
      if (holds && !holds((a[0] + b[0]) / 2, (a[2] + b[2]) / 2)) { if (top >= 0) break; continue; }
      top = r;
      if (detailed) {
        solid.face([at(i, r * STEP, y - rise), at(i, r * STEP, y), at(j, r * STEP, y), at(j, r * STEP, y - rise)].reverse(), concrete);
        solid.face([at(i, r * STEP, y), at(j, r * STEP, y), at(j, (r + 1) * STEP, y), at(i, (r + 1) * STEP, y)].reverse(), concrete);
        const seat = (d: number, h: number) => { const b = at(j, (r + d) * STEP, y + h); return [between(at(i, (r + d) * STEP, y + h), b, stairs), b] as const; }, [low0, low1] = seat(.62, .42), [high0, high1] = seat(.78, .84);
        solid.face([low0, high0, high1, low1].reverse(), seats);
        if (stairs && r) {
          // Two steps for every row, the edge of each in a lighter paint.
          const step = (d: number, h: number) => { const a = at(i, (r + d) * STEP, y + h); return [a, between(a, at(j, (r + d) * STEP, y + h), stairs)] as const; }, [a, b] = step(-.5, -rise / 2), [c, d] = step(0, -rise / 2), [e, f] = step(-.5, -rise);
          solid.face([e, a, b, f].reverse(), pale);
          solid.face([a, b, d, c].reverse(), pale);
        }
        const p = between(at(i, (r + .52) * STEP, y), at(j, (r + .52) * STEP, y), stairs), q = at(j, (r + .52) * STEP, y);
        people.push(p[0], p[2], q[0], q[2], y);
      } else if (r === 0) solid.face([at(i, 0, y), at(j, 0, y), at(j, depth, last), at(i, depth, last)].reverse(), seats);
    }
    if (top < 0) continue;
    const rear = (top + 1) * STEP, high = first + top * rise;
    if (stairs) {
      // A rail up the side of the stairs, on a post at every third row.
      const rail = (r: number, h: number) => between(at(i, r * STEP, first + r * rise + h), at(j, r * STEP, first + r * rise + h), stairs * .96);
      solid.beam(rail(.4, .95), rail(top + .4, .95), .05, .05, steel);
      for (let r = 0; r <= top; r += 3) solid.beam(rail(r + .4, 0), rail(r + .4, .95), .045, .045, steel);
    }
    // The back, open below on columns.
    const deck = Math.max(low + 1, high - 3.2);
    solid.face([at(i, rear, deck), at(j, rear, deck), at(j, rear, high + 1.2), at(i, rear, high + 1.2)].reverse(), cladding);
    solid.face([at(i, rear, high + 1.2), at(i, rear, deck), at(j, rear, deck), at(j, rear, high + 1.2)].reverse(), cladding);
    solid.face([at(i, 0, first - .35), at(j, 0, first - .35), at(j, rear, high - .35), at(i, rear, high - .35)], concrete);
    if (detailed || i % 2 === 0) {
      solid.beam(at(i, rear - .3, low), at(i, rear - .3, roof ? high + 4.9 : high + 1), .42, .42, dark);
      solid.beam(at(i, rear * .45, low), at(i, rear * .45, first + top * .45 * rise - .4), .4, .4, concrete);
    }
    if (roof) {
      const tall = high + 4.6, lift = .055 * rear, edge = -1.2, over = rear + .8;
      solid.face([at(i, over, tall), at(j, over, tall), at(j, edge, tall + lift + .3), at(i, edge, tall + lift + .3)], sheet);
      solid.face([at(i, over, tall - .22), at(i, edge, tall + lift), at(j, edge, tall + lift), at(j, over, tall - .22)], sheet);
      solid.face([at(i, edge, tall + lift - .2), at(j, edge, tall + lift - .2), at(j, edge, tall + lift + .3), at(i, edge, tall + lift + .3)].reverse(), trim);
      solid.face([at(i, edge + .6, tall + lift - .06), at(j, edge + .6, tall + lift - .06), at(j, edge + .9, tall + lift - .06), at(i, edge + .9, tall + lift - .06)], paint('fff0d8', 'neon'));
      if (detailed) {
        // A lattice girder over every column, and purlins from one to the next.
        const under = (d: number) => tall + lift * (over - d) / (over - edge) - .3, depthAt = (d: number) => .28 + .75 * Math.max(0, (d - edge) / (over - edge)), cells = Math.max(4, Math.round((over - edge) / 2.2)), node = (k: number) => edge + .5 + (over - edge - 1) * k / cells;
        solid.beam(at(i, node(0), under(node(0))), at(i, node(cells), under(node(cells))), .12, .12, steel);
        solid.beam(at(i, node(0), under(node(0)) - depthAt(node(0))), at(i, node(cells), under(node(cells)) - depthAt(node(cells))), .12, .12, steel);
        for (let k = 0; k < cells; k++) { const [d, e] = [node(k), node(k + 1)], down = k % 2; solid.beam(at(i, d, under(d) - down * depthAt(d)), at(i, e, under(e) - (1 - down) * depthAt(e)), .07, .07, steel); }
        for (let k = 1; k < cells; k += 2) solid.beam(at(i, node(k), under(node(k)) + .1), at(j, node(k), under(node(k)) + .1), .08, .14, steel);
        solid.beam(at(i, rear - .3, high + 1.6), at(i, rear * .55, tall + lift * .4 - .3), .14, .14, steel);
      }
    }
    // Its two ends: a parapet along the steps, and the frame that carries them.
    for (const [k, turn] of [[i, i === 0], [j, j === n - 1]] as const) if (turn) {
      const y = (d: number) => first + Math.max(0, d / STEP - 1) * rise, side = [at(k, -1.7, first - .8), at(k, STEP, first - .8), at(k, rear, high - 1.1), at(k, rear, high + 1.2), at(k, STEP, first + 1), at(k, -1.7, first + 1)];
      solid.face(side, cladding);
      solid.face([...side].reverse(), cladding);
      if (!detailed) continue;
      const bays = Math.max(1, Math.round(rear / 3.4));
      for (let b = 0; b <= bays; b++) {
        const d = rear * b / bays, e = rear * (b + 1) / bays;
        solid.beam(at(k, d, low), at(k, d, y(d) - .6), .2, .2, steel);
        if (b === bays) break;
        solid.beam(at(k, d, low + .8), at(k, e, y(e) - .9), .1, .1, steel);
        if (y(d) - low > 3) solid.beam(at(k, d, y(d) - .9), at(k, e, low + .8), .1, .1, steel);
      }
    }
  }
}

/** The ground that stands take. `has` tells whether a place is under one of them, or within a metre of it. */
export function footprint(stands: readonly Stand[]) {
  const cells = new Map<number, Ring[]>(), key = (x: number, z: number) => Math.floor(x / 16) * 65536 + Math.floor(z / 16);
  const add = ({ front, back, rows }: Stand) => { for (let i = 0; i + 3 < front.length; i += 2) {
    const at = (k: number, d: number) => [front[k] + back[k] * d, front[k + 1] + back[k + 1] * d], deep = rows * STEP + 1.8;
    const ring = [...at(i, -2.7), ...at(i + 2, -2.7), ...at(i + 2, deep), ...at(i, deep)], xs = ring.filter((_, k) => k % 2 === 0), zs = ring.filter((_, k) => k % 2);
    for (let x = Math.floor(Math.min(...xs) / 16); x <= Math.max(...xs) / 16; x++) for (let z = Math.floor(Math.min(...zs) / 16); z <= Math.max(...zs) / 16; z++) {
      const list = cells.get(x * 65536 + z);
      if (list) list.push(ring); else cells.set(x * 65536 + z, [ring]);
    }
  } };
  stands.forEach(add);
  return { add, has: (x: number, z: number) => cells.get(key(x, z))?.some(ring => inside(ring, x, z)) ?? false };
}

/** The part of a stand between two of its points. */
const cutTo = <T extends Pick<Stand, 'front' | 'back' | 'ground'>>(stand: T, from: number, to: number): T =>
  ({ ...stand, front: stand.front.slice(2 * from, 2 * to + 2), back: stand.back.slice(2 * from, 2 * to + 2), ground: stand.ground.slice(from, to + 1) });

/** Down a slope a stand stands in level sections. `wanted`: height of the first row at each point. */
function sections(stand: Omit<Stand, 'first'>, wanted: readonly number[]): Stand[] {
  const out: Stand[] = [];
  for (let from = 0; from < wanted.length - 1;) {
    let to = from + 1, low = Math.min(wanted[from], wanted[to]), first = Math.max(wanted[from], wanted[to]);
    while (to + 1 < wanted.length && Math.max(first, wanted[to + 1]) - Math.min(low, wanted[to + 1]) < 2.6) { to++; low = Math.min(low, wanted[to]); first = Math.max(first, wanted[to]); }
    out.push({ ...cutTo(stand, from, to), first });
    from = to;
  }
  return out;
}

/** The stands the game plans beside the lap, opposite the pits and where the circuit has them, but not where the survey has one. */
export function plannedStands(track: BuiltTrack, ctx: SceneryContext, heightAt: Ground['heightAt'], surveyed: readonly Stand[]) {
  const { frame } = ctx, stands: Stand[] = [], ground = footprint(surveyed), seen = surveyed.flatMap(({ front }) => Array.from({ length: front.length / 2 }, (_, i) => [front[2 * i], front[2 * i + 1]]));
  const taken = (x: number, z: number) => seen.some(p => Math.hypot(p[0] - x, p[1] - z) < 24);
  const every = Math.max(2, Math.round(10 / track.spacing)), count = Math.floor(track.count / every), seated = [new Uint8Array(track.count), new Uint8Array(track.count)];
  for (const side of [-1, 1]) {
    const free = (k: number) => {
      const i = k * every % track.count;
      if (track.deck[i] || !standAt(ctx, i, side)) return false;
      const lateral = side * (frame.occupiedTo(i, side) + 9), x = track.px[i] + lateral * track.rx[i], z = track.pz[i] + lateral * track.rz[i];
      return frame.isClear(x, z, 7) && !taken(x, z) && !ctx.exclusions.some(e => Math.hypot(x - e.x, z - e.z) < 7 + e.r);
    };
    let start = 0;
    while (start < count && free(start)) start++;
    for (let k = 1, run: number[] = []; k <= count; k++) {
      const n = (start + k) % count;
      if (k < count && free(n)) { run.push(n * every % track.count); if (run.length < 14) continue; }
      if (run.length > 1) for (const { samples, parts } of alongLap(track, frame, run, side, heightAt, stands.length, ground)) {
        stands.push(...parts);
        for (const i of samples) for (let d = -every; d <= every; d++) seated[+(side > 0)][(i + d + track.count) % track.count] = 1;
      }
      run = run.length >= 14 && k < count ? [run[run.length - 1]] : [];
    }
  }
  return { stands, at: (i: number, side: number) => seated[+(side > 0)][i] > 0 };
}
function alongLap(track: BuiltTrack, frame: TrackFrame, run: number[], side: number, heightAt: Ground['heightAt'], n: number, taken: ReturnType<typeof footprint>) {
  const front: number[] = [], back: number[] = [], ground: number[] = [], wanted: number[] = [], reach = Math.max(...run.map(i => frame.occupiedTo(i, side))) + 3.4;
  // Bays of about ten metres, also where the front is longer than the lap, outside a corner.
  const order = run.flatMap((i, k) => {
    if (!k) return [i];
    const from = run[k - 1], samples = (i - from + track.count) % track.count, apart = (axis: 'x' | 'z') => track[`p${axis}`][i] - track[`p${axis}`][from] + side * reach * (track[`r${axis}`][i] - track[`r${axis}`][from]);
    const bays = Math.min(samples, Math.max(1, Math.round(Math.hypot(apart('x'), apart('z')) / 10)));
    return Array.from({ length: bays }, (_, b) => (from + Math.round(samples * (b + 1) / bays)) % track.count);
  });
  // The lap lies on the left of the way along the front.
  if (side < 0) order.reverse();
  for (const i of order) {
    const nx = side * track.rx[i], nz = side * track.rz[i], x = track.px[i] + nx * reach, z = track.pz[i] + nz * reach;
    front.push(x, z);
    back.push(nx, nz);
    ground.push(heightAt(x + nx * 6, z + nz * 6));
    wanted.push(track.py[i] + 1.7);
  }
  // Another part of the lap or another stand may lie where the rows would go: the stand ends there, and none is shorter than two bays.
  const rows = 17, deep = rows * STEP + .8, stand = { front, back, ground, rows, rise: .44, roof: n % 5 !== 3 }, out: { samples: number[]; parts: Stand[] }[] = [];
  const fits = (k: number) => [.1, .5, .9].every(t => [0, .2, .4, .6, .8, 1].every(share => {
    const [x, z] = [0, 1].map(axis => { const at = (p: number) => front[2 * p + axis] + back[2 * p + axis] * (share * (deep + 1.7) - 1.7); return at(k) + (at(k + 1) - at(k)) * t; });
    return frame.isClear(x, z, .5) && !taken.has(x, z);
  }));
  for (let k = 0, from = 0; k < order.length; k++) {
    if (k < order.length - 1 && fits(k)) { taken.add({ ...cutTo(stand, k, k + 1), first: 0 }); continue; }
    if (k - from > 1) out.push({ samples: order.slice(from, k + 1), parts: sections(cutTo(stand, from, k), wanted.slice(from, k + 1)) });
    from = k + 1;
  }
  return out;
}

/** A stand of the survey: rows rise from the side that looks at the lap. None for shapes that are no stand. `lapFrom`: the place on the lap nearest to one. */
export function surveyedStand(ring: Ring, height: number, lapFrom: (x: number, z: number) => readonly [number, number], heightAt: Ground['heightAt'], named: boolean): Stand[] {
  // The front: the chain of edges that face the lap.
  const n = ring.length / 2, faces = Array.from({ length: n }, (_, k) => {
    const [nx, nz, length] = outward(ring, 2 * k), j = (2 * k + 2) % ring.length, mx = (ring[2 * k] + ring[j]) / 2, mz = (ring[2 * k + 1] + ring[j + 1]) / 2, lap = lapFrom(mx, mz), d = Math.hypot(lap[0] - mx, lap[1] - mz) || 1;
    return { length, nx, nz, facing: (nx * (lap[0] - mx) + nz * (lap[1] - mz)) / d };
  });
  // Rows do not go round a sharp corner. Between two sides that see the lap, a stand that bends looks to the inside of its bend, also with
  // the wing that has another part of the lap at its back.
  const turn = (k: number) => { const a = faces[(k + n - 1) % n], b = faces[k % n]; return a.nx * b.nx + a.nz * b.nz > .5 ? a.nx * b.nz - a.nz * b.nx : -1; };
  const goesOn = (k: number) => turn(k) > -.05 || turn(k) > -1 && faces[(k + n - 1) % n].facing > .35 && faces[k % n].facing > .35;
  let best = [0, 0], most = 0, top = 0;
  for (let k = 0; k < n; k++) if (!goesOn(k)) {
    let c = 0, length = 0, sees = 0, bend = 0;
    do { const face = faces[(k + c) % n]; length += face.length; sees += face.length * face.facing; if (c) bend += turn(k + c); c++; } while (c < n && goesOn(k + c));
    const score = length * (bend > .5 ? 2 : 1);
    if (sees > .35 * length && score > top) { top = score; most = length; best = [k, c]; }
  }
  if (most < 7) return [];
  const area = areaOf(ring), depth = Math.min(34, area / most);
  if (depth < 3) return [];
  // From the corner where the front ends back to its start: the lap is then on the left.
  const corners = Array.from({ length: best[1] + 1 }, (_, c) => 2 * ((best[0] + c) % n)).reverse(), front: number[] = [], back: number[] = [], ground: number[] = [], wanted: number[] = [];
  for (let c = 0; c + 1 < corners.length; c++) {
    const [ax, az, bx, bz] = [ring[corners[c]], ring[corners[c] + 1], ring[corners[c + 1]], ring[corners[c + 1] + 1]], steps = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / 10));
    for (let k = c ? 1 : 0; k <= steps; k++) front.push(ax + (bx - ax) * k / steps, az + (bz - az) * k / steps);
  }
  const m = front.length / 2;
  for (let i = 0; i < m; i++) {
    const a = Math.max(0, i - 1), b = Math.min(m - 1, i + 1), dx = front[2 * b] - front[2 * a], dz = front[2 * b + 1] - front[2 * a + 1], l = Math.hypot(dx, dz) || 1;
    back.push(-dz / l, dx / l);
    const h = heightAt(front[2 * i], front[2 * i + 1]);
    ground.push(Math.min(h, heightAt(front[2 * i] - dz / l * depth, front[2 * i + 1] + dx / l * depth)));
    wanted.push(h + 1.2);
  }
  // The line starts 1.8 m inside the outline: the walk before the seats.
  for (let i = 0; i < m; i++) { front[2 * i] += back[2 * i] * 1.8; front[2 * i + 1] += back[2 * i + 1] * 1.8; }
  const rows = Math.max(3, Math.floor((depth - 2) / STEP)), roof = named && height > 9 && rows > 9, tall = Math.max(2.4, height - (roof ? 5.4 : 1.2));
  const rise = Math.max(.2, Math.min(.55, (tall - 1.2) / rows));
  return sections({ front, back, ground, rows, rise, roof, holds: n > 5 ? (x, z) => inside(ring, x, z) : undefined }, wanted);
}

/** A stadium: a ring of tiers under a roof around a pitch, with rounded corners whatever the survey says. Empty: everybody is at the race. */
export function drawStadium(solid: Solid, ring: Ring, height: number, low: number, look: { wall: string; roof: string; seats: string }) {
  const [cx, cz] = centreOf(ring), n = 56, size = Math.sqrt(areaOf(ring) / Math.PI), far = Array.from({ length: n }, (_, k) => {
    const c = Math.cos(-2 * Math.PI * k / n), s = Math.sin(-2 * Math.PI * k / n);
    let r = size * 2;
    while (r > size * .4 && !inside(ring, cx + c * r, cz + s * r)) r -= size * .02;
    return r;
  });
  const smooth = far.map((_, k) => [-2, -1, 0, 1, 2].reduce((sum, d) => sum + far[(k + d + n) % n], 0) / 5);
  const p = (k: number, metres: number, y: number): P3 => { const a = -2 * Math.PI * k / n, r = Math.max(size * .12, smooth[k % n] - metres); return [cx + Math.cos(a) * r, y, cz + Math.sin(a) * r]; };
  const loop = (metres: number, y: number) => Array.from({ length: n }, (_, k) => p(k, metres, y));
  const wall = paint(look.wall, 'cladding'), roof = paint(look.roof, 'sheet'), concrete = paint('b9b5ab', 'concrete'), top = low + height, lip = Math.min(34, size * .36), pit = Math.min(48, size * .5), lean = size * .06;
  // Galleries behind columns, then the bowl that leans out over them, then the roof with its lights along the inner edge.
  solid.lathe([loop(lean, low - 2), loop(lean, low + height * .1)], concrete);
  solid.lathe([loop(lean + 2, low + height * .1), loop(lean + 2, low + height * .3)], paint('3c4a52', 'pane'));
  solid.lathe([loop(lean, low + height * .3), loop(lean, low + height * .36)], concrete);
  solid.lathe([loop(lean + 2, low + height * .36), loop(lean + 2, low + height * .52)], paint('3c4a52', 'pane'));
  solid.lathe([loop(lean + 2, low + height * .52), loop(lean, low + height * .52), loop(0, top * .97 + low * .03)], wall);
  solid.lathe([loop(-1.5, top - .8), loop(-1.5, top), loop(lip, top + height * .13)], roof);
  solid.lathe([loop(lip, top + height * .13), loop(lip, top + height * .13 - 1)], paint('fff4e0', 'neon'));
  solid.lathe([loop(lip, top + height * .13 - 1), loop(-1.5, top - .8)], paint('9ba1a4', 'steel'));
  for (let k = 0; k < n; k += 2) {
    solid.beam(p(k, lean - .4, low - 1), p(k, lean - .4, low + height * .52), .9, .9, concrete);
    solid.beam(p(k, -1, top + .3), p(k, lip, top + height * .13 + .4), .5, .8, paint('eceeee', 'steel'));
  }
  const rake = (s: number) => pit + (lean + 3 - pit) * s, level = (s: number) => low + 1.5 + (height * .8 - 1.5) * s;
  solid.lathe([loop(rake(1), level(1)), loop(rake(0), level(0)), loop(rake(0), low - 1)], paint(look.seats, 'seats'));
  solid.level(loop(pit, 0).flatMap(([x, , z]) => [x, z]), [], low + .3, paint('4f7a38'));
}

/** Everybody in the stands of a town. */
export function seatsOf({ rows }: { rows: Float32Array }) {
  const seats: Seat[] = [], luck = new Rng(rows.length + 29);
  for (let i = 0; i < rows.length; i += ROW_FLOATS) {
    const [ax, az, bx, bz, y] = rows.subarray(i, i + ROW_FLOATS);
    fillRow(seats, { x: ax, y, z: az }, { x: bx, y, z: bz }, Math.atan2(bz - az, ax - bx), () => luck.next());
  }
  return seats;
}
