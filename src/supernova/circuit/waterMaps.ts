/**
 * What the GPU draws the water from (render/layers/water.ts): the sheet it is, and maps of how far the shore is, how deep the
 * water, how far the wind blows over it and where it flows. Made once per circuit with the ground. No DOM, no three.
 */
import { smoothstep } from '../../core/math';
import type { Biome } from '../../core/types';
import { SIZE } from '../../geo';
import type { Field, GroundData } from './ground';
import { mipsOf, padded, picture, RING, type Picture } from './landMaps';
import { BODIES, SHORE_REACH, type Shores } from './water';

type Colour = [number, number, number];
/** One kind of water: what it takes from light per metre, what deep water throws back of it, and how the bed falls from the shore. */
export interface Tone { loss: Colour; deep: Colour; fall: number; deepest: number }
const blue: Tone = { loss: [.55, .2, .17], deep: [.005, .022, .032], fall: .9, deepest: 28 };
const reef: Tone = { loss: [.4, .075, .055], deep: [.004, .036, .055], fall: .055, deepest: 12 };
const shelf: Tone = { loss: [.85, .6, .75], deep: [.036, .046, .036], fall: .02, deepest: 9 };
const estuary: Tone = { loss: [.75, .48, .6], deep: [.015, .029, .023], fall: .28, deepest: 9 };
const lake: Tone = { loss: [2.3, 1.8, 2.2], deep: [.015, .021, .015], fall: .22, deepest: 4 };
const stream: Tone = { loss: [1.5, 1, 1.15], deep: [.012, .022, .019], fall: .3, deepest: 6 };
const silty: Tone = { loss: [2.2, 1.9, 2.5], deep: [.042, .044, .026], fall: .2, deepest: 3 };
/** Of the sea and of the water inland. */
const TONES: Record<Biome, [Tone, Tone]> = { temperate: [shelf, lake], autumn: [shelf, lake], tropical: [reef, silty], coastal: [blue, lake], desert: [reef, stream], city: [blue, stream] };
const LOCAL: Record<string, [Tone, Tone]> = {
  zandvoort: [shelf, lake], singapore: [estuary, estuary], baku: [estuary, lake], 'yas-marina': [reef, lake], jeddah: [{ ...reef, fall: .14, deepest: 28 }, stream], miami: [reef, estuary],
  montreal: [estuary, stream], melbourne: [shelf, silty], sochi: [blue, lake], estoril: [blue, lake],
};
export const tonesOf = (id: string, biome: Biome) => LOCAL[id] ?? TONES[biome];

/** The wind over all water, towards east and south: as it drives the clouds. */
export const WIND = [.85, .526] as const;
/** The maps hold up to so many metres of depth and doublings of fetch. */
export const DEEPEST = 30, FETCHES = 18;
/** Water under a quay (m). */
const BERTH = 4.5;
/** The fastest current of the flow map (m/s). */
export const FASTEST = 2.5;

export interface WaterMaps {
  /** Beside the lap: distance from the shore, depth, fetch, kind of water (thirds: 0 a swimming pool, 1 a stream, 2 inland, 3 the sea). */
  beside: Picture;
  /** The same for the near and the far ring, then the current: east and south in red and green. */
  rings: Picture[];
  /** Triangles at the level of the water, a little wider than it: the ground cuts them off at the shore. */
  vertices: Float32Array<ArrayBuffer>;
  indices: Uint32Array<ArrayBuffer>;
  /** What to draw of them together: first index, count, centre and radius. */
  pieces: { first: number; count: number; x: number; y: number; z: number; radius: number }[];
}

/** Over how much water the wind has blown when it reaches a node (m), also slantwise: waves bend around the end of a mole. */
function fetches(wet: (k: number) => boolean, step: number, beyond: (i: number, j: number) => number) {
  const out = new Float32Array(SIZE * SIZE), angle = Math.atan2(WIND[1], WIND[0]);
  let weights = 0;
  for (const turn of [-.9, -.45, 0, .45, .9]) {
    const x = Math.cos(angle + turn), z = Math.sin(angle + turn), weight = Math.cos(turn) ** 2, along = Math.abs(x) > Math.abs(z);
    const drift = along ? z / Math.abs(x) : x / Math.abs(z), length = step * Math.hypot(1, drift), forward = (along ? x : z) > 0;
    weights += weight;
    let last = new Float32Array(SIZE), line = new Float32Array(SIZE);
    for (let n = 0; n < SIZE; n++) {
      const row = forward ? n : SIZE - 1 - n;
      for (let m = 0; m < SIZE; m++) {
        const k = along ? m * SIZE + row : row * SIZE + m, from = m - drift, a = Math.floor(from), t = from - a;
        const known = n > 0 && a >= 0 && a + 1 < SIZE;
        line[m] = !wet(k) ? 0 : length + (known ? last[a] * (1 - t) + last[a + 1] * t : along ? beyond(row, m) : beyond(m, row));
        out[k] += weight * line[m];
      }
      [last, line] = [line, last];
    }
  }
  for (let k = 0; k < out.length; k++) out[k] /= weights;
  return out;
}

function sheet({ corridor, near, far, shores }: GroundData) {
  const vertices: number[] = [], indices: number[] = [], pieces: WaterMaps['pieces'] = [];
  /** Squares of `size` cells, halved where the shore passes or the water slopes, over the nodes [i0, i1) x [j0, j1). */
  function lay(field: Field, { shore, level }: Shores, size: number, margin: number, flat: number, inside: (i: number, j: number) => boolean) {
    const { x0, z0, step, width, depth } = field;
    function square(i: number, j: number, s: number) {
      let low = Infinity, high = -Infinity;
      for (let b = j; b <= j + s; b++) for (let k = b * width + i, end = k + s; k <= end; k++) { const d = shore[k]; if (d < low) low = d; if (d > high) high = d; }
      if (low > margin) return;
      const corners = [[i, j], [i, j + s], [i + s, j + s], [i + s, j]].map(([a, b]) => level[b * width + a]);
      if (s > 1) {
        let even = high < 0;
        if (even) {
          const [nw, sw, se, ne] = corners;
          for (let b = 0; even && b <= s; b += Math.max(1, s >> 3)) for (let a = 0; even && a <= s; a += Math.max(1, s >> 3)) {
            const p = a / s, q = b / s, between = (nw * (1 - p) + ne * p) * (1 - q) + (sw * (1 - p) + se * p) * q;
            even = Math.abs(level[(j + b) * width + i + a] - between) < flat;
          }
        }
        if (!even) { const h = s / 2; for (const [a, b] of [[0, 0], [h, 0], [0, h], [h, h]]) square(i + a, j + b, h); return; }
      }
      const known = corners.filter(l => !Number.isNaN(l)), first = vertices.length / 3;
      if (!known.length) return;
      const mean = known.reduce((a, b) => a + b) / known.length;
      for (const [n, [a, b]] of [[0, 0], [0, s], [s, s], [s, 0]].entries()) vertices.push(x0 + (i + a) * step, Number.isNaN(corners[n]) ? mean : corners[n], z0 + (j + b) * step);
      indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
    }
    for (let j = 0; j + size < depth; j += size) for (let i = 0; i + size < width; i += size) {
      if (!inside(i, j)) continue;
      const first = indices.length, from = vertices.length;
      square(i, j, size);
      if (indices.length === first) continue;
      let low = Infinity, high = -Infinity;
      for (let v = from + 1; v < vertices.length; v += 3) { low = Math.min(low, vertices[v]); high = Math.max(high, vertices[v]); }
      pieces.push({ first, count: indices.length - first, x: x0 + (i + size / 2) * step, y: (low + high) / 2, z: z0 + (j + size / 2) * step, radius: Math.hypot(size * step * Math.SQRT1_2, (high - low) / 2) });
    }
  }
  const i0 = Math.round((corridor.x0 - near.x0) / near.step), j0 = Math.round((corridor.z0 - near.z0) / near.step), w = (corridor.width - 1) / 4, d = (corridor.depth - 1) / 4;
  const start = (SIZE - 1) * 7 / 16, end = (SIZE - 1) * 9 / 16;
  lay(corridor, shores.corridor, 128, 4 / 2.5 * corridor.step, .01, () => true);
  lay(near, shores.near, 32, 1.2 * near.step, .02, (i, j) => i < i0 || j < j0 || i >= i0 + w || j >= j0 + d);
  lay(far, shores.far, 16, far.step, .3, (i, j) => i < start || j < start || i >= end || j >= end);
  return { vertices: Float32Array.from(vertices), indices: Uint32Array.from(indices), pieces };
}

/** Direction of the current on the near ring: down the slope that ran out of the steps of the reaches. */
function currents({ shores: { near: { level, body, shore } }, near: { step, x0, z0 }, streams }: GroundData) {
  const out = new Uint8Array(4 * SIZE * SIZE).fill(128), river = (k: number) => body[k] === BODIES.river && shore[k] < step;
  for (let j = 3; j < SIZE - 3; j++) for (let i = 3; i < SIZE - 3; i++) {
    const k = j * SIZE + i;
    if (!river(k)) continue;
    let x = 0, z = 0;
    for (let b = -3; b <= 3; b++) for (let a = -3; a <= 3; a++) {
      const n = k + b * SIZE + a;
      if (river(n)) { x -= a * (level[n] - level[k]); z -= b * (level[n] - level[k]); }
    }
    const steep = Math.hypot(x, z);
    if (steep < 1e-3) continue;
    const speed = (.5 + .9 * smoothstep(0, .6, steep)) * (.35 + .65 * smoothstep(0, 20, -shore[k]));
    out[4 * k] = Math.round(127.5 + 127.5 * speed / FASTEST * x / steep);
    out[4 * k + 1] = Math.round(127.5 + 127.5 * speed / FASTEST * z / steep);
  }
  for (const { line } of streams) for (let n = 1; n < line.length; n++) {
    const [ax, ay, az] = line[n - 1], [bx, by, bz] = line[n], length = Math.hypot(bx - ax, bz - az) || 1, speed = .7 + 1.3 * smoothstep(0, .06, (ay - by) / length);
    for (const i of [0, 1]) for (const j of [0, 1]) {
      const k = 4 * ((Math.floor((az - z0) / step) + j) * SIZE + Math.floor((ax - x0) / step) + i);
      out[k] = Math.round(127.5 + 127.5 * speed / FASTEST * (bx - ax) / length);
      out[k + 1] = Math.round(127.5 + 127.5 * speed / FASTEST * (bz - az) / length);
    }
  }
  return out;
}

export function mapWater(ground: GroundData, tones: readonly [Tone, Tone]): WaterMaps {
  const { corridor, near, far, shores } = ground, half = SIZE >> 1;
  const distant = fetches(k => shores.far.shore[k] < 0, far.step, () => 40000);
  // Around the near ring lies the far one.
  const around = (i: number, j: number) => distant[Math.round(half + (j - half) / 8) * SIZE + Math.round(half + (i - half) / 8)];
  const close = fetches(k => shores.near.shore[k] < 0, near.step, around);
  const encode = ({ shore, body }: Shores, reach: number, fetch: (k: number) => number, into: Uint8Array, walled?: Uint8Array) => {
    for (let k = 0; k < shore.length; k++) {
      const d = Math.max(0, -shore[k]), kind = body[k], salt = kind === BODIES.sea, { fall, deepest } = tones[salt ? 0 : 1];
      const beach = kind === BODIES.pool ? 1.6 * smoothstep(0, .6, d) : kind === BODIES.stream ? .3 + .2 * d : deepest * (1 - Math.exp(-d * fall / deepest));
      // Boats lie at a quay.
      const berth = walled && kind !== BODIES.pool ? BERTH * (1 - smoothstep(6, 160, walled[k])) * smoothstep(.3, 1, (Math.abs(shore[k]) + 3) / (walled[k] + 3)) : 0;
      const depth = Math.min(DEEPEST, beach + berth);
      into[4 * k] = Math.round(127.5 + 127.5 * Math.max(-1, Math.min(1, shore[k] / reach)));
      into[4 * k + 1] = Math.round(255 * Math.sqrt(Math.min(1, depth / DEEPEST)));
      // Gusts come from everywhere, and boats leave their wakes.
      into[4 * k + 2] = Math.round(255 * Math.min(1, Math.log2(1 + Math.max(salt ? 220 : 90, fetch(k))) / FETCHES));
      into[4 * k + 3] = kind === BODIES.pool ? 0 : kind === BODIES.stream ? 85 : salt ? 255 : 170;
    }
    return into;
  };
  const square = (values: Uint8Array<ArrayBuffer>) => picture(padded(values, SIZE, SIZE, RING, RING, 4), RING, RING, mipsOf(RING));
  const ring = (s: Shores, reach: number, fetch: Float32Array) => square(encode(s, reach, k => fetch[k], new Uint8Array(4 * SIZE * SIZE)) as Uint8Array<ArrayBuffer>);
  const { width, depth } = corridor, i0 = (corridor.x0 - near.x0) / near.step, j0 = (corridor.z0 - near.z0) / near.step;
  const beside = encode(shores.corridor, SHORE_REACH[0], k => {
    const u = i0 + k % width / 4, v = j0 + Math.floor(k / width) / 4, i = Math.min(SIZE - 2, Math.floor(u)), j = Math.min(SIZE - 2, Math.floor(v)), n = j * SIZE + i, p = u - i, q = v - j;
    return (close[n] * (1 - p) + close[n + 1] * p) * (1 - q) + (close[n + SIZE] * (1 - p) + close[n + SIZE + 1] * p) * q;
  }, new Uint8Array(4 * width * depth), ground.walled) as Uint8Array<ArrayBuffer>;
  return {
    beside: picture(padded(beside, width, depth, width + 3, depth + 3, 4), width + 3, depth + 3, mipsOf(Math.min(width, depth))),
    rings: [ring(shores.near, SHORE_REACH[0], close), ring(shores.far, SHORE_REACH[1], distant), square(currents(ground))],
    ...sheet(ground),
  };
}
