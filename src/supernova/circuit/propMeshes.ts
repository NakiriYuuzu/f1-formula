/** The meshes of what stands beside the lap and can be moved, broken or waved. Each about its own origin on the ground, the front to -Z. */
import { BufferAttribute, BufferGeometry, SphereGeometry } from 'three';
import { buildRigGeometry, SEGMENTS } from '../../render/track/pitCrewRig';
import { loft, plate, rod, tube, turn, type Finish } from '../car/geometry';
import type { Part } from '../contract';
import { FOAM, FOAM_PIECES } from '../effects/wreckage';
import { pack, type Mesh } from '../mesh';
import { BLOCK, type Board } from './furniture';
import { Batch, type Point } from './geometry';
import { glyphs } from './markers';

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
  const text = String(metres), cell = .082, span = (4 * text.length - 1) * cell;
  [...text].forEach((digit, i) => glyphs[digit].forEach((mask, line) => {
    for (let k = 0; k < 3; k++) {
      if (!(mask & 4 >> k)) continue;
      const left = span / 2 - (4 * i + k) * cell, top = low + height / 2 + 2.5 * cell * 1.75 - line * cell * 1.75, middle: [number, number] = [left - cell / 2, top - cell * .87];
      const col = Math.min(2, Math.max(0, Math.floor((middle[0] / width + .5) * 3)));
      if (col !== column || middle[1] - low > height / 2 !== upper) continue;
      const z = -thick / 2 - .003, right = left - cell, bottom = top - cell * 1.75;
      ink.quad([left, bottom, z], [left, top, z], [right, top, z], [right, bottom, z]);
    }
  }));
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

function vehicle(): { truck: Part[]; boom: Part[] } {
  const orange = 0xe8920c;
  const body = new Batch('Bodywork', orange, .42), dark = new Batch('Frame', 0x23272c, .6), glass = new Batch('Glass', 0x25323c, .1, 'glass', .5), light = new Batch('Beacon', 0xff8a08, .3, 'lamp'), steel = new Batch('Steel', 0x9aa2a8, .4, undefined, .6);
  dark.box(0, .78, 0, 1.15, .42, 4.5);
  body.beam([-.62, 1.12, -1.9], [-.62, 1.12, .3], .92, .62);
  body.beam([.55, 1.02, -2], [.55, 1.02, -.7], .8, .55);
  body.beam([-.62, 1.5, -1.8], [-.62, 1.42, -.9], .8, .2);
  // cab, narrower to the roof
  const cab: [number, number, number, number][] = [[.08, .98, -.62, .92], [.08, 1.02, -.62, .94], [.13, .97, -.5, .72], [.16, .94, -.42, .5]], levels = [.75, 1.45, 2.05, 2.32];
  for (let k = 0; k < 3; k++) for (let side = 0; side < 4; side++) {
    const corner = (level: number, i: number): Point => { const [x0, x1, z0, z1] = cab[level]; return [i === 1 || i === 2 ? x1 : x0, levels[level], i > 1 ? z1 : z0]; };
    (k === 1 ? glass : body).quad(corner(k, side), corner(k + 1, side), corner(k + 1, (side + 1) % 4), corner(k, (side + 1) % 4));
  }
  body.box(.55, 2.35, .04, .84, .09, 1);
  for (const [x, z] of [[.12, -.55], [.98, -.55], [.12, .85], [.98, .85]]) body.beam([x, 1.4, z], [x + (x > .5 ? -.05 : .06), 2.34, z > 0 ? .5 : -.4], .06);
  light.taper(.35, -.2, 2.4, 2.58, .08, .06, 10);
  light.taper(.75, -.2, 2.4, 2.58, .08, .06, 10);
  for (const x of [-.85, .85]) dark.box(x, 1.05, 1.95, .5, .14, .75);
  for (const x of [-.4, .4]) { steel.box(x, .62, 2.35, .12, .3, .5); dark.box(x, .62, -2.3, .16, .25, .3); }
  const parts = rows([body, dark, glass, light, steel]);
  for (const x of [-.78, .78]) for (const z of [-1.45, 1.45]) {
    const out = Math.sign(x);
    parts.push(part('tyre', turn([[.17, .27], [.19, .4], [.17, .5], [.1, .54], [-.1, .54], [-.17, .5], [-.19, .4], [-.17, .27]].map(([a, r]): [number, number] => [a, r]), 28).translate(x, .54, z), { color: 0x17181a, roughness: .92 }),
      part('rim', turn([[.09, .02], [.09, .12], [.03, .2], [.15, .28]].map(([a, r]): [number, number] => [a, r]), 20).scale(out, 1, 1).translate(x, .54, z), { color: 0xd9d4c4, roughness: .5 }));
  }
  const arms = new Batch('Boom', orange, .42), inner = new Batch('Inner boom', 0xc9ced2, .35, undefined, .5), hook = new Batch('Hook', 0x1b1e22, .6);
  // about its hinge at the back, along +Z
  arms.beam([0, 0, 0], [0, 0, 3.4], .3, .36);
  inner.beam([0, 0, 3.3], [0, 0, 5.2], .2, .25);
  hook.box(0, -.12, 5.15, .34, .3, .24);
  return { truck: parts, boom: rows([arms, inner, hook]) };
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
