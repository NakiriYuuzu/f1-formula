/** The meshes of what stands beside the lap and can be moved, broken or waved. Each about its own origin on the ground, the front to -Z. */
import { BufferAttribute, BufferGeometry, SphereGeometry } from 'three';
import { buildRigGeometry, SEGMENTS } from '../../render/track/pitCrewRig';
import { loft, plate, rod, tube, turn, type Finish } from '../car/geometry';
import type { Part } from '../contract';
import { FOAM, FOAM_PIECES } from '../effects/wreckage';
import { pack, type Mesh } from '../mesh';
import { BLOCK, type Board } from './furniture';
import { Batch, type Point } from './geometry';
import { strokesOf } from '../glyphs';

const part = (name: string, geometry: BufferGeometry, finish: Finish, piece?: number): Part => ({ name, geometry, ...finish, piece });
const rows = (batches: Batch[]) => batches.flatMap(batch => { batch.flush(); return batch.parts; });
/** Takes the tint of its instance. */
const tinted = { color: 0xffffff, roughness: .55, finish: 'crew' } as const;

/** A quad with a place on it from the lower left corner, seen from -Z. */
function face(width: number, height: number, columns = 1, lines = 1): BufferGeometry {
  const position: number[] = [], normal: number[] = [], uv: number[] = [], index: number[] = [];
  for (let j = 0; j <= lines; j++) for (let i = 0; i <= columns; i++) {
    const u = i / columns, v = j / lines;
    position.push(width * (.5 - u), height * v, 0);
    normal.push(0, 0, -1);
    uv.push(u, v);
    if (i < columns && j < lines) { const a = j * (columns + 1) + i, b = a + columns + 1; index.push(a, b, a + 1, a + 1, b, b + 1); }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(normal), 3));
  geometry.setAttribute('roadUV', new BufferAttribute(new Float32Array(uv), 2));
  geometry.setIndex(index);
  return geometry;
}

// ── markers of foam ──
/** Where the board tears: x of the two upright cracks and y of the level one, in steps from edge to edge. */
const crack = (n: number, k: number) => .035 * (((n * 37 + k * 23) % 11) / 5 - 1);
/** One of six chunks, about its own middle when `loose`. */
function chunk(metres: Board['metres'], piece: number, loose: boolean): Part[] {
  const [width, height, thick] = FOAM, column = (piece - 1) % 3, upper = piece > 3, low = .3;
  const x = (line: number, v: number) => (line - 1.5) * width / 3 + (line % 3 ? crack(line, Math.round(v * 8)) : 0);
  const y = (u: number) => height / 2 + crack(9, Math.round(u * 12));
  const outline: [number, number][] = [];
  const steps = 4;
  for (let k = 0; k <= steps; k++) { const v = (upper ? .5 : 0) + k / steps / 2; outline.push([x(column, v), upper && k === 0 ? y(column / 3) : !upper && k === steps ? y(column / 3) : v * height]); }
  for (let k = 1; k < steps; k++) { const u = (column + k / steps) / 3; outline.push([(u - .5) * width, upper ? height : y(u)]); }
  for (let k = steps; k >= 0; k--) { const v = (upper ? .5 : 0) + k / steps / 2; outline.push([x(column + 1, v), upper && k === 0 ? y((column + 1) / 3) : !upper && k === steps ? y((column + 1) / 3) : v * height]); }
  for (let k = steps - 1; k > 0; k--) { const u = (column + k / steps) / 3; outline.push([(u - .5) * width, upper ? y(u) : 0]); }
  // plate() lies in the plane of z and y; the board faces along z.
  const slab = plate(0, thick, outline).rotateY(-Math.PI / 2).translate(0, low, 0);
  const ink = new Batch('Ink', 0x14181f, .75);
  // Its number on both sides, in short dashes, each on the chunk that it breaks away with.
  const { strokes, width: long } = strokesOf(String(metres), 5.6), size = .62 / 6, pen = .068;
  for (const [x0, y0, x1, y1] of strokes) {
    const count = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * size / .05)), length = Math.hypot(x1 - x0, y1 - y0) || 1, ux = (x1 - x0) / length, uy = (y0 - y1) / length;
    for (let k = 0; k < count; k++) {
      const place = (along: number, side: number): [number, number] => { const u = along / count; return [(x0 + (x1 - x0) * u - long / 2) * size - side * uy * pen / 2, low + height / 2 + (3 - y0 - (y1 - y0) * u) * size + side * ux * pen / 2]; };
      const over = .4 * pen / size / length * count, corners = [place(k ? k : -over, 1), place(k ? k : -over, -1), place(k + 1 < count ? k + 1 : count + over, -1), place(k + 1 < count ? k + 1 : count + over, 1)];
      const [middle, tall] = place(k + .5, 0);
      for (const face of [-1, 1]) {
        if (Math.min(2, Math.max(0, Math.floor((face * middle / width + .5) * 3))) !== column || tall - low > height / 2 !== upper) continue;
        const [a, b, c, d] = corners.map(([x, y]): Point => [face * x, y, face * (thick / 2 + .003)]);
        ink.quad(a, b, c, d);
      }
    }
  }
  const parts = [part('foam', slab, { color: 0xf3f2ec, roughness: .93 }), ...rows([ink])];
  if (!upper && column !== 1) parts.push(part('foot', plate(0, .1, [[-.05, 0], [-.05, .34], [.05, .34], [.05, 0]]).rotateY(-Math.PI / 2).translate((column - 1) * width * .3, 0, .09), { color: 0xd8d6cd, roughness: .95 }));
  if (loose) for (const { geometry } of parts) geometry.translate(-(column - 1) * width / 3, -low - height * (upper ? .75 : .25), 0);
  return parts;
}

// ── people ──
function head(): Part[] {
  const ball = (r: number, y: number, z: number, scale: Point, color: number, from = 0, to = Math.PI) =>
    part('head', new SphereGeometry(r, 14, 10, 0, 2 * Math.PI, from, to).scale(...scale).translate(0, y, z), { color, roughness: .8 });
  return [
    ball(.098, 0, .005, [.86, 1.16, 1.02], 0xb98a6b), ball(.108, .022, -.004, [.9, 1.08, 1.06], 0xe56a16, 0, 1.45),
    part('peak', plate(0, .13, [[.085, .045], [.185, .03], [.185, .036], [.085, .056]]), { color: 0xe56a16, roughness: .8 }),
    ...[-1, 1].map(side => ball(.044, -.005, 0, [.6, 1.1, .9], 0x20242a).geometry.translate(side * .098, 0, 0)).map(geometry => part('ear', geometry, { color: 0x20242a, roughness: .6 })),
  ];
}

/** The light panel: its housing, and the lamps as a face of their own. */
export const PANEL = { width: 1.3, height: .92 } as const;

/** A telescopic handler with its boom beside the cab. Forward is +Z, the cab on the left. */
function vehicle(): { truck: Part[]; boom: Part[] } {
  const orange: Finish = { color: 0xe8830a, roughness: .38, finish: 'paint' }, black: Finish = { color: 0x1c1f23, roughness: .7 };
  const dark = new Batch('Frame', 0x23272c, .6), glass = new Batch('Glass', 0x0d1418, .1, 'glass', .85), light = new Batch('Beacon', 0xff7d05, .3, 'lamp'), steel = new Batch('Steel', 0x9aa2a8, .4, undefined, .6), stripe = new Batch('Stripes', 0xf2c011, .5), red = new Batch('Tail lights', 0x8c0d0a, .3);
  /** A box along z with rounded edges: left, right, bottom and top at each station. */
  const hull = (name: string, finish: Finish, r: number, ...stations: [z: number, x0: number, x1: number, y0: number, y1: number][]) =>
    part(name, loft(stations.map(([z, x0, x1, y0, y1]) => ({ z, poly: [[x0, y0, r], [x0, y1, r], [x1, y1, r], [x1, y0, r]] })), { along: 1, around: 4 }), finish);
  const parts = [
    hull('chassis', black, .05, [-2.3, -.46, .46, .5, .86], [-1.9, -.56, .56, .46, 1], [1.9, -.56, .56, .46, 1], [2.3, -.44, .44, .5, .84]),
    // the engine under its hood on the right, the counterweight behind
    hull('hood', orange, .1, [-1.95, -1.06, -.36, .84, 1.36], [-1.75, -1.12, -.34, .8, 1.52], [-.4, -1.12, -.34, .8, 1.46], [.4, -1.1, -.36, .84, 1.24], [.5, -1.06, -.4, .9, 1.16]),
    hull('counterweight', orange, .12, [-2.42, -1, 1, .66, 1.18], [-2.26, -1.1, 1.1, .56, 1.34], [-1.86, -1.1, 1.1, .56, 1.34]),
    hull('tank', black, .08, [-.62, .52, 1.08, .52, .8], [.62, .52, 1.08, .52, .8]),
    // cab: lower part, pillars and roof
    hull('cab', orange, .07, [-.72, .24, 1.08, .78, 1.36], [-.6, .22, 1.12, .74, 1.4], [.74, .22, 1.12, .74, 1.34], [.94, .3, 1.06, .8, 1.16]),
    hull('roof', orange, .07, [-.6, .26, 1.08, 2.34, 2.42], [-.5, .22, 1.12, 2.32, 2.45], [.42, .22, 1.12, 2.32, 2.45], [.56, .28, 1.06, 2.33, 2.4]),
  ];
  const low = { x0: .27, x1: 1.07, z0: -.6, z1: .8 }, high = { x0: .29, x1: 1.05, z0: -.5, z1: .4 };
  const corner = ({ x0, x1, z0, z1 }: typeof low, y: number, i: number): Point => [i === 1 || i === 2 ? x1 : x0, y, i > 1 ? z1 : z0];
  for (let side = 0; side < 4; side++) {
    const next = (side + 1) % 4;
    glass.quad(corner(low, 1.34, side), corner(high, 2.36, side), corner(high, 2.36, next), corner(low, 1.34, next));
    parts.push(part('pillar', rod(corner(low, 1.32, side), corner(high, 2.38, side), .034, .03, 6), black));
  }
  parts.push(part('door-post', rod([1.09, 1.34, -.02], [1.07, 2.36, -.06], .026, .026, 6), black));
  // grab rail, mirrors, steps, work lamps and beacons
  parts.push(part('rail', tube([[1.13, 1.0, .62], [1.2, 1.1, .64], [1.2, 1.8, .52], [1.1, 1.92, .5]], .014, { steps: 4, sides: 6 }), { color: 0xb9bfc3, roughness: .35, metalness: .7 }));
  dark.box(1.3, 1.86, .72, .06, .3, .2);
  dark.beam([1.08, 1.98, .56], [1.3, 1.98, .7], .03);
  for (const y of [.42, .62]) dark.box(1.02, y, .1, .24, .04, .42);
  for (const x of [.36, .98]) steel.box(x, 2.5, .48, .16, .1, .08);
  light.taper(.42, -.34, 2.44, 2.62, .075, .06, 12);
  light.taper(.92, -.34, 2.44, 2.62, .075, .06, 12);
  for (let k = 0; k < 6; k++) stripe.box(-.9 + k * .36, .74, -2.44, .16, .16, .02);
  for (const x of [-1, 1]) red.box(x * .95, 1.08, -2.42, .16, .1, .06);
  for (let k = 0; k < 6; k++) dark.box(-1.125, 1.02 + k * .055, -1.05, .02, .022, .9);
  // stabilisers at the front, folded up
  for (const x of [-.72, .72]) { dark.beam([x, .78, 1.9], [x, .5, 2.52], .16, .12); steel.box(x, .4, 2.56, .36, .07, .34); }
  for (const x of [-.86, .86]) for (const z of [-1.45, 1.45]) {
    const out = Math.sign(x), wheel = (profile: [number, number][], steps: number) => turn(profile, steps).scale(out, 1, 1).translate(x, .56, z);
    parts.push(part('tyre', wheel([[.14, .28], [.2, .33], [.215, .44], [.19, .53], [.13, .56], [-.13, .56], [-.19, .53], [-.215, .44], [-.2, .33], [-.14, .28]], 30), { color: 0x151618, roughness: .93 }),
      part('rim', wheel([[.12, .02], [.125, .1], [.075, .13], [.05, .21], [.15, .28], [.17, .31]], 24), { color: 0xd8d2bf, roughness: .45 }));
    // lugs of the tread
    for (let k = 0; k < 22; k++) {
      const a = k * Math.PI / 11, y = .56 + .565 * Math.cos(a), at = z + .565 * Math.sin(a);
      for (const half of [-1, 1]) dark.beam([x + half * .015, y, at], [x + half * .19, .56 + .55 * Math.cos(a + .14), z + .55 * Math.sin(a + .14)], .05, .06);
    }
    parts.push(hull('mudguard', black, .04, [z - .5, x - .22, x + .22, 1.0, 1.05], [z - .3, x - .24, x + .24, 1.17, 1.22], [z + .3, x - .24, x + .24, 1.17, 1.22], [z + .5, x - .22, x + .22, 1.0, 1.05]));
  }
  const boom: Part[] = [];
  /** A square tube about the boom's axis, which lies `up` over its hinge. */
  const beam = (name: string, finish: Finish, wide: number, high: number, from: number, to: number, up = 0) =>
    boom.push(part(name, loft([from, to].map(z => ({ z, poly: [[-wide / 2, up - high / 2, .05], [-wide / 2, up + high / 2, .05], [wide / 2, up + high / 2, .05], [wide / 2, up - high / 2, .05]] })), { along: 1, around: 4 }), finish));
  beam('outer', orange, .32, .4, -.18, 3.3);
  beam('collar', black, .37, .45, 3.16, 3.34);
  beam('middle', { color: 0xd8dcde, roughness: .3, metalness: .4 }, .25, .32, 3.3, 4.4);
  beam('inner', { color: 0xc2c7ca, roughness: .3, metalness: .5 }, .19, .25, 4.35, 5.12);
  const hook = new Batch('Hook', 0x1b1e22, .6), yellow = new Batch('Hook marks', 0xf2c011, .5);
  hook.beam([0, .1, 5.1], [0, -.18, 5.2], .2, .14);
  yellow.box(0, -.2, 5.2, .15, .1, .12);
  hook.box(0, -.27, 5.2, .06, .1, .08);
  // the ram that lifts it, and hoses along the top
  boom.push(part('ram', rod([0, -.5, .5], [0, -.2, 1.9], .065, .065, 10), black), part('piston', rod([0, -.24, 1.7], [0, -.16, 2.1], .035, .035, 8), { color: 0xd5dadd, roughness: .15, metalness: .9 }),
    part('hoses', rod([.12, .22, .1], [.12, .22, 3.2], .018, .018, 6), black));
  return { truck: [...parts, ...rows([dark, glass, light, steel, stripe, red])], boom: [...boom, ...rows([hook, yellow])] };
}

/** The five columns over the line. The grid looks at -Z: the two lower lamps of a column light red one column after the other. */
export function startLights(): Part[] {
  const housing = new Batch('Start light housing', 0x14171a, .55), clamp = new Batch('Start light clamps', 0x59636b, .45, undefined, .5), parts: Part[] = [];
  for (let i = 0; i < 5; i++) {
    const x = (2 - i) * .86;
    housing.box(x, 5.28, 0, .74, 1.62, .5);
    clamp.box(x, 6.1, 0, .3, .1, .62);
    for (let row = 0; row < 4; row++) {
      const y = 4.72 + .375 * row, red = row < 2, off = red ? 0x3a0406 : row === 2 ? 0x2c1c04 : 0x062411;
      parts.push({ ...part('lamp', rod([x, y, -.24], [x, y, -.285], .145, .115, 20), { color: off, roughness: .22, ...red && { finish: 'start' } }), ...red && { startLight: i + 1 } },
        part('visor', turn([[0, .165], [.24, .165], [.24, .178], [0, .178]], 14, -Math.PI * .5, Math.PI).rotateY(Math.PI / 2).translate(x, y, -.24), { color: 0x14171a, roughness: .7 }));
    }
  }
  return [...rows([housing, clamp]), ...parts];
}

export type PropName = typeof SEGMENTS[number] | 'pole' | 'cloth' | 'board' | 'panel' | 'mast' | 'stand' | 'block' | 'truck' | 'boom' | `marker${Board['metres']}` | `foam${Board['metres']}-${number}`;

export function propMeshes(): Map<PropName, Mesh> {
  const out = new Map<PropName, Mesh>();
  const add = (name: PropName, parts: Part[]) => { out.set(name, pack(parts)); for (const { geometry } of parts) geometry.dispose(); };
  const rig = buildRigGeometry('high', true);
  for (const name of SEGMENTS) add(name, name === 'head' ? head() : [part(name, rig[name], { ...tinted, roughness: .8 })]);
  rig.head.dispose();
  for (const metres of [50, 100, 150] as const) {
    const pieces = Array.from({ length: FOAM_PIECES }, (_, i) => i + 1);
    add(`marker${metres}`, pieces.flatMap(piece => chunk(metres, piece, false)));
    for (const piece of pieces) add(`foam${metres}-${piece}`, chunk(metres, piece, true));
  }

  add('pole', [part('pole', rod([0, 0, 0], [0, 1.32, 0], .013, .011, 6), { color: 0xe7e2d2, roughness: .5 }), part('grip', rod([0, 0, 0], [0, .34, 0], .017, .017, 6), { color: 0x24262b, roughness: .8 })]);
  add('cloth', [part('cloth', face(-.95, .74, 14, 9).translate(.475, 0, 0), { color: 0xffffff, roughness: .8, finish: 'cloth' })]);
  const board = new Batch('Back', 0xd9dcdc, .6);
  board.box(0, 0, .012, .96, .68, .018);
  add('board', [...rows([board]), part('letters', face(.92, .64).translate(0, -.32, 0), { color: 0xffffff, roughness: .5, finish: 'panel' })]);

  const { width, height } = PANEL, housing = new Batch('Housing', 0x15181b, .55), frame = new Batch('Mast', 0x8b9398, .42, undefined, .55);
  housing.box(0, 0, .075, width + .1, height + .1, .13);
  housing.box(0, height / 2 + .1, -.07, width + .14, .03, .34);
  for (const side of [-1, 1]) housing.box(side * (width / 2 + .06), .05, -.05, .02, height, .2);
  frame.box(0, 0, .19, .2, .5, .12);
  add('panel', [...rows([housing, frame]), part('lamps', face(width, height).translate(0, -height / 2, -.003), { color: 0xffffff, roughness: .4, finish: 'panel' })]);
  // One metre of mast, stretched to what is needed.
  add('mast', [part('mast', rod([0, 0, 0], [0, 1, 0], .055, .05, 10), { color: 0x8b9398, roughness: .42, metalness: .55 })]);

  // A small raised stand behind the barrier: -Z looks at the road.
  const deck = new Batch('Deck', 0x5c6164, .85), rail = new Batch('Rails', 0xe2651a, .5), box = new Batch('Extinguishers', 0xc01a16, .35), kit = new Batch('Kit', 0x2b2f34, .8);
  deck.box(0, .43, .15, 3.2, .09, 1.5);
  for (const x of [-1.5, 1.5]) for (const z of [-.5, .8]) rail.beam([x, -1.6, z], [x, z > 0 ? 1.45 : .43, z], .055);
  for (const y of [.95, 1.42]) { rail.beam([-1.5, y, .8], [1.5, y, .8], .045); for (const x of [-1.5, 1.5]) rail.beam([x, y, .8], [x, y, .1], .045); }
  kit.box(1.12, .62, .55, .55, .3, .35);
  box.taper(-1.2, .62, .47, .98, .09, .09, 12);
  box.taper(-.96, .62, .47, .98, .09, .09, 12);
  add('stand', [...rows([deck, rail, box, kit]), part('hose', tube([[-1.2, 1.02, .62], [-1.26, .98, .5], [-1.3, .7, .5]], .012, { steps: 4, sides: 5 }), { color: 0x111315, roughness: .7 })]);

  // A soft block: rounded, with the grooves that its straps lie in.
  const { long, deep, high } = BLOCK, sides = [-1, -.94, -.5, -.46, -.4, -.36, .36, .4, .46, .5, .94, 1];
  add('block', [part('block', loft(sides.map((z, i) => {
    const inset = i === 0 || i === 11 ? .05 : i === 3 || i === 4 || i === 7 || i === 8 ? .028 : 0;
    const a = deep / 2 - inset, h = high - inset;
    return { z: z * long / 2, poly: [[-a, .02 + inset, .3], [-a, h, .3], [a, h, .3], [a, .02 + inset, .3]] };
  }), { along: 1, around: 3 }), tinted),
  ...[-.43, .43].map(z => part('strap', loft([z - .035, z + .035].map(at => ({ z: at * long / 2, poly: [[-deep / 2 + .008, .03, .3], [-deep / 2 + .008, high - .008, .3], [deep / 2 - .008, high - .008, .3], [deep / 2 - .008, .03, .3]] })), { along: 1, around: 3 }), { color: 0x1c1e21, roughness: .8 }))]);

  const { truck, boom } = vehicle();
  add('truck', truck);
  add('boom', boom);
  return out;
}
