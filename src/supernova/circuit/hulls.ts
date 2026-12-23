/**
 * Moored boats as plain meshes: a hull lofted over a few stations, and what stands on it. x to starboard, y up from the
 * waterline, z towards the bow, metres. No names, no flags. No DOM, no three.
 */
type Point = [number, number, number];
type Colour = [number, number, number];
/** Position, normal, colour and what the surface is: 0 paint, .75 a screen on deck, 1 the window of a room, 2 a lamp. */
export const HULL_FLOATS = 10;
export interface Hull { vertices: Float32Array<ArrayBuffer>; indices: Uint32Array<ArrayBuffer>; length: number; beam: number; height: number }

const WHITE: Colour = [.72, .72, .7], CREAM: Colour = [.6, .57, .5], TEAK: Colour = [.3, .185, .1], GLASS: Colour = [.012, .016, .02], BOOT: Colour = [.02, .03, .06], METAL: Colour = [.45, .46, .47], CLOTH: Colour = [.03, .055, .13], CUSHION: Colour = [.5, .48, .43], RUBBER: Colour = [.035, .036, .04];

class Yard {
  private readonly vertices: number[] = [];
  private readonly indices: number[] = [];
  /** A sheet through rows of points, seen with the rows running to the right and upwards. Smooth, or with an edge at every quad. */
  sheet(rows: Point[][], colour: Colour, smooth = true, kind = 0) {
    const columns = rows[0].length, face = (r: number, c: number): Point => {
      const [a, b, d, e] = [rows[r][c], rows[r][c + 1], rows[r + 1][c + 1], rows[r + 1][c]];
      const u = [d[0] - a[0], d[1] - a[1], d[2] - a[2]], v = [e[0] - b[0], e[1] - b[1], e[2] - b[2]];
      return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    };
    const put = (p: Point, n: Point) => { const l = Math.hypot(...n) || 1; this.vertices.push(...p, n[0] / l, n[1] / l, n[2] / l, ...colour, kind); };
    const first = this.vertices.length / HULL_FLOATS;
    if (!smooth) {
      for (let r = 0; r + 1 < rows.length; r++) for (let c = 0; c + 1 < columns; c++) {
        const n = face(r, c), k = this.vertices.length / HULL_FLOATS;
        for (const p of [rows[r][c], rows[r][c + 1], rows[r + 1][c + 1], rows[r + 1][c]]) put(p, n);
        this.indices.push(k, k + 1, k + 2, k, k + 2, k + 3);
      }
      return;
    }
    for (const [r, row] of rows.entries()) for (const [c, p] of row.entries()) {
      const n: Point = [0, 0, 0];
      for (const [i, j] of [[r - 1, c - 1], [r - 1, c], [r, c - 1], [r, c]]) if (i >= 0 && j >= 0 && i + 1 < rows.length && j + 1 < columns) for (const [axis, v] of face(i, j).entries()) n[axis] += v;
      put(p, n);
    }
    for (let r = 0; r + 1 < rows.length; r++) for (let c = 0; c + 1 < columns; c++) {
      const k = first + r * columns + c;
      this.indices.push(k, k + 1, k + columns + 1, k, k + columns + 1, k + columns);
    }
  }
  /** A block over a rectangle, its top moved and narrowed. */
  block([x, y, z]: Point, [w, h, l]: Point, colour: Colour, { shift = 0, narrow = 1, kind = 0 } = {}) {
    const ring = (v: number, s: number, dz: number): Point[] => [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(([a, b]) => [x + a * w / 2 * s, v, z + dz + b * l / 2 * s]);
    const low = ring(y, 1, 0).reverse(), high = ring(y + h, narrow, shift).reverse();
    this.sheet([low, high], colour, false, kind);
    this.sheet([[high[0], high[1]], [high[3], high[2]]], colour, false, kind);
  }
  done(length: number, beam: number): Hull {
    let height = 0;
    for (let v = 1; v < this.vertices.length; v += HULL_FLOATS) height = Math.max(height, this.vertices[v]);
    return { vertices: Float32Array.from(this.vertices), indices: Uint32Array.from(this.indices), length, beam, height };
  }
}

interface Lines { length: number; beam: number; freeboard: number; /** share of the length where the bow begins to close */ shoulder: number; /** how much the bow rises */ sheer: number; stations: number; paint: Colour; deck: Colour; stripe?: Colour }
/** The hull with its deck a little below the rail. Returns the width and height of the rail at a share of the length. */
function hull(yard: Yard, { length, beam, freeboard, shoulder, sheer, stations, paint, deck, stripe = BOOT }: Lines) {
  const half = (t: number) => beam / 2 * (t < shoulder ? .9 + .1 * Math.sin(Math.PI / 2 * t / shoulder) : 1 - ((t - shoulder) / (1 - shoulder)) ** 2.4);
  const rail = (t: number) => freeboard * (1 + sheer * t * t), z = (t: number) => (t - .5) * length;
  const ts = Array.from({ length: stations + 1 }, (_, i) => 1 - (1 - i / stations) ** 1.25);
  // From below the water up. The bow leans forward and flares out.
  const rows: [number, number][] = [[-.55, .55], [0, .8], [.1, .84], [.55, .93], [1, 1]];
  const side = (sign: number, [y, w]: [number, number], t: number): Point => {
    const close = Math.max(0, (t - shoulder) / (1 - shoulder)), above = Math.max(0, y);
    return [sign * half(t) * (w - .55 * close * (1 - w)), y < 0 ? y * freeboard * .6 : y * rail(t), z(t) - (1 - above) * close ** 2 * length * .055];
  };
  for (const sign of [1, -1]) {
    const line = sign > 0 ? ts : [...ts].reverse(), sheet = (from: number, to: number, colour: Colour) => yard.sheet(rows.slice(from, to + 1).map(row => line.map(t => side(-sign, row, t))), colour);
    sheet(0, 1, stripe);
    sheet(1, 2, stripe);
    sheet(2, 4, paint);
  }
  yard.sheet(rows.map(row => [side(-1, row, 0), side(1, row, 0)].reverse()), paint, false);
  const floor = (t: number) => rail(t) - .06 * freeboard;
  yard.sheet([-1, 1].map(sign => ts.map(t => [sign * .97 * half(t), floor(t), z(t)] as Point)), deck, false);
  return { half, rail, floor, z };
}

interface House { from: number; to: number; width: number; y: number; height: number; /** how far the front leans back (m) */ rake: number; back?: number; round?: number; glass?: [number, number]; roof?: number; colour?: Colour; steps?: number }
/** A deckhouse with a rounded front, a band of windows all around and a roof that sticks out behind. */
function house(yard: Yard, { from, to, width, y, height, rake, back = 0, round = .32, glass = [.34, .82], roof = .9, colour = WHITE, steps = 5 }: House) {
  const length = to - from, outline = (v: number): Point[] => {
    const inset = 1 - .1 * v, right: Point[] = [[width / 2 * inset, y + v * height, from + back * v]];
    for (let i = 0; i <= steps; i++) {
      const a = Math.PI / 2 * i / steps;
      right.push([width / 2 * inset * Math.cos(a) ** .6, y + v * height, to - round * length * (1 - Math.sin(a)) - rake * v]);
    }
    return [...right.map(([x, h, z]) => [-x, h, z] as Point), ...right.slice(0, -1).reverse()];
  };
  const band = (a: number, b: number, tone: Colour, kind = 0) => {
    yard.sheet([outline(a), outline(b)], tone, true, kind);
    const [low, high] = [outline(a), outline(b)], last = low.length - 1;
    yard.sheet([[low[last], low[0]], [high[last], high[0]]], tone, false, kind);
  };
  band(0, glass[0], colour);
  band(glass[0], glass[1], GLASS, 1);
  band(glass[1], 1, colour);
  // The roof is a slab over the outline, longer at the back.
  const top = outline(1), slab = (v: number, grow: number) => top.map(([x, h, z], i) => [x * grow, h + v, i === 0 || i === top.length - 1 ? from - roof : z + .12] as Point);
  const low = slab(0, 1.05), high = slab(.09 * height, 1.05), middle = high.length >> 1;
  yard.sheet([low, high], colour);
  yard.sheet([[low[low.length - 1], low[0]], [high[high.length - 1], high[0]]], colour, false);
  yard.sheet([high.slice(0, middle + 1), high.slice(middle).reverse()].map(row => row), colour, false);
  yard.sheet([low.slice(middle).reverse(), low.slice(0, middle + 1)], CREAM, false);
}
/** Posts and a rail along the deck. */
function railing(yard: Yard, { half, rail, z }: ReturnType<typeof hull>, from: number, to: number, count: number) {
  for (const sign of [-1, 1]) {
    let last: Point | undefined;
    for (let i = 0; i <= count; i++) {
      const t = from + (to - from) * i / count, p: Point = [sign * .95 * half(t), rail(t), z(t)];
      yard.block(p, [.05, .85, .05], METAL);
      if (last) for (const h of [.45, .85]) yard.sheet([[last, p], [last, p]].map((row, up) => (sign < 0 ? row : [...row].reverse()).map(([x, y, w]) => [x, y + h + .05 * up, w] as Point)), METAL, false);
      last = p;
    }
  }
}

function superyacht(detail: boolean): Hull {
  const yard = new Yard(), length = 46, beam = 8.8, lines = hull(yard, { length, beam, freeboard: 2.7, shoulder: .52, sheer: .62, stations: detail ? 14 : 6, paint: WHITE, deck: TEAK }), steps = detail ? 6 : 2, y = 2.55;
  // A dark row of cabin windows in the hull.
  if (detail) for (const sign of [-1, 1]) for (let i = 0; i < 9; i++) {
    const t = .26 + i * .042, x = sign * (lines.half(t) * .972 + .03), z = lines.z(t), h = 1.55;
    const pane: Point[][] = [[[x, h, z - .62], [x, h, z + .62]], [[x * 1.004, h + .5, z - .62], [x * 1.004, h + .5, z + .62]]];
    yard.sheet(sign > 0 ? pane.map(row => [...row].reverse()) : pane, GLASS, false, 1);
  }
  house(yard, { from: -12.5, to: 11.5, width: 7.5, y, height: 2.5, rake: 1.8, roof: 6.2, steps });
  house(yard, { from: -9, to: 7, width: 6.4, y: y + 2.72, height: 2.35, rake: 1.9, roof: 5.2, steps });
  house(yard, { from: -4.5, to: 2.8, width: 4.6, y: y + 5.3, height: 2, rake: 1.5, roof: 3.4, steps, glass: [.42, .8] });
  // Radar arch, domes and mast.
  yard.block([0, y + 7.4, -3.4], [3.2, .9, 1.5], WHITE, { shift: -.7, narrow: .62 });
  yard.block([0, y + 8.3, -4.1], [.34, 3.4, .5], WHITE, { shift: -.8, narrow: .4 });
  if (detail) {
    for (const x of [-1.15, 1.15]) yard.block([x, y + 8.2, -3.9], [.95, .85, .95], CREAM, { narrow: .62 });
    yard.block([0, y + 9.8, -4.5], [2.4, .1, .22], WHITE);
    // Sun beds, a table and the bathing platform.
    for (const z of [-17.4, -19.6]) for (const x of [-1.7, 1.7]) yard.block([x, 2.62, z], [2.6, .42, 1.6], CUSHION);
    yard.block([0, 5.35, -13.2], [3, .5, 1.5], CUSHION);
    yard.block([0, 3.9, 15.4], [2.6, .3, 3.2], CUSHION);
    railing(yard, lines, .55, .97, 9);
  }
  yard.block([0, .35, -23.6], [7.2, .22, 2], TEAK);
  // The lamps of the after decks.
  for (const [h, z] of [[y + 2.38, -15.4], [y + 4.95, -11.8]]) yard.block([0, h, z], [4.6, .05, .5], [.9, .72, .45], { kind: 2 });
  return yard.done(length, beam);
}
function cruiser(detail: boolean): Hull {
  const yard = new Yard(), length = 21, beam = 5.4, lines = hull(yard, { length, beam, freeboard: 1.75, shoulder: .45, sheer: .5, stations: detail ? 11 : 5, paint: WHITE, deck: detail ? TEAK : CREAM }), steps = detail ? 5 : 2;
  house(yard, { from: -5.4, to: 5.6, width: 4.3, y: 1.7, height: 1.85, rake: 2.6, roof: 2.8, steps, glass: [.3, .86] });
  // The flying bridge: a low coaming with a screen, seats and an arch.
  yard.block([0, 3.72, -1.6], [3.6, .55, 5.2], WHITE, { narrow: .93 });
  yard.block([0, 4.2, .9], [3, .5, .12], GLASS, { shift: -.35, narrow: .9, kind: .75 });
  yard.block([0, 4.22, -3.6], [3.5, 1.15, .7], WHITE, { shift: -.6, narrow: .86 });
  if (detail) {
    yard.block([0, 4.24, -.9], [2.2, .35, 1.3], CUSHION);
    yard.block([0, 5.36, -4.2], [1.1, .3, 1.1], CREAM, { narrow: .7 });
    yard.block([0, 1.85, -7.4], [3, .4, 1], CUSHION);
    yard.block([0, 2.05, 6.9], [1.9, .22, 2.2], CUSHION);
    for (const sign of [-1, 1]) for (const t of [.42, .52, .62]) yard.block([sign * (lines.half(t) * .955), 1.02, lines.z(t)], [.06, .28, 1.15], GLASS, { kind: 1 });
    railing(yard, lines, .5, .97, 7);
  }
  yard.block([0, .28, -10.9], [4.4, .16, 1.3], TEAK);
  yard.block([0, 3.46, -6.8], [2.6, .05, .4], [.9, .72, .45], { kind: 2 });
  return yard.done(length, beam);
}
function dayboat(detail: boolean): Hull {
  const yard = new Yard(), length = 8.2, beam = 2.7, lines = hull(yard, { length, beam, freeboard: .85, shoulder: .42, sheer: .42, stations: detail ? 9 : 4, paint: WHITE, deck: CREAM, stripe: CLOTH });
  yard.block([0, .8, .55], [1.5, .75, 1.7], WHITE, { shift: -.2, narrow: .8 });
  yard.block([0, 1.5, 1], [1.5, .5, .1], GLASS, { shift: -.3, narrow: .9, kind: .75 });
  yard.block([0, .8, -.9], [1.6, .55, .7], CUSHION);
  yard.block([0, .8, -2.7], [2, .4, .7], CUSHION);
  if (detail) {
    for (const x of [-.8, .8]) for (const z of [-1.2, .9]) yard.block([x, .85, z], [.06, 1.45, .06], METAL);
    yard.block([0, .82, 2.3], [1.2, .22, 1.2], CUSHION);
    railing(yard, lines, .62, .95, 4);
  }
  yard.block([0, 2.28, -.15], [1.95, .07, 2.6], CLOTH);
  for (const x of [-.42, .42]) yard.block([x, .15, -4.25], [.42, 1.15, .5], RUBBER, { narrow: .8, shift: .1 });
  return yard.done(length, beam);
}
function sailboat(detail: boolean): Hull {
  const yard = new Yard(), length = 13.4, beam = 4, lines = hull(yard, { length, beam, freeboard: 1.15, shoulder: .38, sheer: .22, stations: detail ? 11 : 5, paint: WHITE, deck: TEAK, stripe: CLOTH });
  house(yard, { from: -1.6, to: 3.6, width: 2.4, y: 1.1, height: .55, rake: .9, roof: 0, steps: detail ? 4 : 2, glass: [.3, .7] });
  yard.block([0, 1.1, 1.3], [.2, 17, .24], METAL, { narrow: .65 });
  yard.block([0, 2.3, -1.6], [.42, .4, 5], CLOTH, { narrow: .85 });
  yard.block([0, 1.6, -2.1], [2.3, .9, 1.3], CLOTH, { narrow: .75, shift: -.2 });
  if (detail) {
    for (const h of [7, 12]) yard.block([0, h, 1.3], [2.3 - h * .07, .07, .1], METAL);
    // Shrouds and stays.
    for (const [x, z, h] of [[1.75, .9, 17], [-1.75, .9, 17], [0, 6.5, 16.8], [0, -6.4, 17.6]]) {
      const a: Point = [x, 1.2, z], b: Point = [x * .06, h, 1.3], w = .035;
      yard.sheet([[[a[0] - w, a[1], a[2]], [a[0] + w, a[1], a[2]]], [[b[0] - w, b[1], b[2]], [b[0] + w, b[1], b[2]]]], METAL, false);
      yard.sheet([[[a[0], a[1], a[2] - w], [a[0], a[1], a[2] + w]], [[b[0], b[1], b[2] - w], [b[0], b[1], b[2] + w]]], METAL, false);
    }
    yard.block([0, 1.12, -4.6], [2, .3, 1.9], CREAM);
    railing(yard, lines, .55, .97, 5);
  }
  return yard.done(length, beam);
}
/** An open launch with a canopy for passengers. */
function launch(detail: boolean): Hull {
  const yard = new Yard(), length = 13, beam = 3.6;
  hull(yard, { length, beam, freeboard: 1.05, shoulder: .5, sheer: .6, stations: detail ? 9 : 5, paint: [.19, .035, .025], deck: TEAK, stripe: [.03, .05, .035] });
  house(yard, { from: 1.9, to: 3.9, width: 2.2, y: 1, height: 1.9, rake: .4, roof: .2, steps: 2, colour: CREAM });
  if (detail) for (const x of [-1.35, 1.35]) for (const z of [-5, -3.3, -1.6, .1]) yard.block([x, 1, z], [.07, 1.8, .07], TEAK);
  for (const x of [-.95, .95]) yard.block([x, 1, -2.4], [.5, .42, 5.4], TEAK);
  yard.block([0, 2.8, -1.8], [3.2, .12, 7.6], [.16, .05, .03], { narrow: .94 });
  for (const x of [-1.5, 1.5]) yard.block([x, 2.66, -1.8], [.07, .09, 7], [.95, .62, .3], { kind: 2 });
  return yard.done(length, beam);
}

/** Every kind of boat, close by and from afar. */
export const HULLS = { superyacht, cruiser, dayboat, sailboat, launch } as const;
export type BoatKind = keyof typeof HULLS;
/** Length and beam (m), for whoever finds them a berth. */
export const SIZES: Record<BoatKind, [length: number, beam: number]> = { superyacht: [46, 8.8], cruiser: [21, 5.4], dayboat: [8.2, 2.7], sailboat: [13.4, 4], launch: [13, 3.6] };
