import { expect, test } from 'bun:test';
import { Quaternion, Vector3 } from 'three';
import { gunzip } from '../../src/geo/codec';
import { BONES } from '../../src/supernova/people/bones';
import { LAYERS } from '../../src/supernova/people/folds';
import { CLOTH, DETAIL, FOLD, PARTS, readPeople, type PartName } from '../../src/supernova/people/format';
import { CELLS, letters } from '../../src/supernova/people/letters';
import { MATERIALS, SHEETS } from '../../src/supernova/people/materials';
import { PALETTE_FLOATS, writePalette } from '../../src/supernova/people/palette';
import { CROWD, drive } from '../../src/supernova/people/poses';
import { Standing } from '../../src/supernova/people/motion/standing';
import { cheering } from '../../src/supernova/people/motion/stands';
import { grip } from '../../src/supernova/people/hands';
import { HELD, PALM } from '../../src/supernova/people/person';
import { plant, reach, turn } from '../../src/supernova/people/rig';
import { createFigure, JOINT_FLOATS, JOINTS, REST, type Figure, type Joint } from '../../src/supernova/people/skeleton';
import { skinned, unpack, type Unpacked } from '../../tools/people/skin';

const people = readPeople(await gunzip(new Uint8Array(await Bun.file('public/supernova/people/people.bin').arrayBuffer())));
const vertices = Array.from({ length: people.vertices }, (_, i) => unpack(people.words, i));
const rest = (joint: Joint) => REST[JOINTS.indexOf(joint)];
const range = (part: PartName, level: number) => { const { first, count } = people.parts[part][level]; return people.index.subarray(first, first + count); };
const paletteOf = (figure: Figure) => { const out = new Float32Array(PALETTE_FLOATS); writePalette(figure, out, 0); return out; };
const apart = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const v = (x: number, y: number, z: number) => new Vector3(x, y, z);

/** As far as a mechanic, a driver or a spectator is ever bent. */
const EXTREMES: Record<string, (f: Figure) => void> = {
  crouch(f) {
    f.set([0, .42, -.12], 0); turn(f, 'pelvis', .35); turn(f, 'spine', .3); turn(f, 'chest', .25); turn(f, 'neck', -.25); turn(f, 'head', -.2);
    for (const s of ['L', 'R'] as const) { const x = s === 'L' ? 1 : -1; turn(f, `clavicle${s}`); reach(f, 'arm', s, v(.16 * x, .4, .52), v(x, -.6, -.2)); reach(f, 'leg', s, v(.16 * x, .085, .02), v(.45 * x, .4, 1)); plant(f, s); grip(f, s, 1); }
  },
  kneel(f) {
    f.set([0, .56, 0], 0); turn(f, 'pelvis', .1); turn(f, 'spine', .15); turn(f, 'chest', .15); turn(f, 'neck'); turn(f, 'head');
    for (const s of ['L', 'R'] as const) { const x = s === 'L' ? 1 : -1; turn(f, `clavicle${s}`); reach(f, 'arm', s, v(.14 * x, .62, .5), v(x, -.6, -.2)); grip(f, s, 1); }
    reach(f, 'leg', 'L', v(.13, .085, .34), v(.1, .4, 1)); plant(f, 'L'); reach(f, 'leg', 'R', v(-.13, .12, -.4), v(-.05, -1, .6)); plant(f, 'R', 0, 1.25);
  },
  overhead(f) {
    f.set([0, .925, 0], 0); turn(f, 'pelvis'); turn(f, 'spine'); turn(f, 'chest'); turn(f, 'neck'); turn(f, 'head', -.3);
    for (const s of ['L', 'R'] as const) { const x = s === 'L' ? 1 : -1; turn(f, `clavicle${s}`, 0, 0, .35 * x); reach(f, 'arm', s, v(.2 * x, 2.02, .06), v(x, .2, -.5)); reach(f, 'leg', s, v(.1 * x, .085, 0), v(0, 0, 1)); plant(f, s); grip(f, s, 0); }
  },
  'full lock'(f) { drive(f, 1.9, .16); }, 'other lock'(f) { drive(f, -1.9, -.16); },
  'hands up'(f) { drive(f, 0, 0, { up: 1 }); }, cheering(f) { cheering(f, { stir: 2, turn: .6 }, true, 1.7, .9); },
  ...Object.fromEntries(Object.entries(CROWD).map(([name, pose]) => [name, (f: Figure) => pose(f, 1.7)])),
  ...Object.fromEntries((['desk', 'radio', 'watch'] as const).map(work => [work, (f: Figure) => new Standing(work, .3).pose(1.7, f)])),
};
const pose = (name: string) => { const f = createFigure(); EXTREMES[name](f); return f; };

test('every part has its four levels, a mechanic has 12 000, 3 000, 600 and 240 triangles, and all of them point at vertices, materials and sheets that exist', () => {
  for (const part of PARTS) for (const level of [0, 1, 2, 3]) {
    const triangles = range(part, level).length / 3, [least, most] = level < 3 ? [DETAIL[part][level] * .9, DETAIL[part][level]] : [DETAIL[part][2] * .3, DETAIL[part][2] * .46];
    expect(triangles, `${part} ${level}`).toBeGreaterThan(least);
    expect(triangles, `${part} ${level}`).toBeLessThanOrEqual(most);
    for (const i of range(part, level)) if (i >= people.vertices) throw Error(`${part} ${level}: vertex ${i}`);
  }
  const sum = (level: number) => (['overalls', 'gloves', 'helmet'] as const).reduce((all, part) => all + range(part, level).length / 3, 0);
  expect([sum(0), sum(1), sum(2)].map(n => Math.round(n / 100) * 100)).toEqual([12000, 3000, 600]);
  expect(Math.round(sum(3) / 10) * 10).toBe(240);
  for (const { material, sheet } of vertices) { expect(material).toBeLessThan(MATERIALS.length); expect(sheet < SHEETS.length || sheet === 15).toBe(true); }
});

test('the weights of every vertex sum to 1 over bones that exist, the heaviest first', () => {
  for (const { weights, bones } of vertices) {
    expect(Math.round(weights.reduce((a, b) => a + b, 0) * 255)).toBe(255);
    for (const bone of bones) expect(bone).toBeLessThan(BONES.length);
    expect(weights[0]).toBeGreaterThan(.24);
    for (let i = 1; i < 4; i++) expect(weights[i]).toBeLessThanOrEqual(weights[i - 1] + 2 / 255);
  }
});

test('the figure at rest is the model itself', () => {
  const palette = paletteOf(createFigure());
  for (const vertex of vertices) expect(apart(skinned(vertex, palette, rest).p, vertex.p)).toBeLessThan(1e-5);
});

test('no vertex is left behind in the deepest poses: every edge stays near its length', () => {
  // A driver has no legs to see, and nobody else sits like one.
  const worn = (name: string): PartName[] => name.endsWith('lock') || name === 'hands up' ? ['racer', 'gloves', 'yoke'] : ['overalls', 'gloves', 'racer', 'tee', 'jacket', 'lady', 'poncho'];
  const worst: Record<string, number> = {};
  for (const name of Object.keys(EXTREMES)) {
    const palette = paletteOf(pose(name)), placed = new Map<number, number[]>(), at = (i: number) => { let p = placed.get(i); if (!p) placed.set(i, p = skinned(vertices[i], palette, rest).p); return p; };
    for (const part of worn(name)) {
      const list = range(part, 0);
      for (let t = 0; t < list.length; t += 3) for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) {
        const [i, j] = [list[t + a], list[t + b]], longer = apart(at(i), at(j)) - apart(vertices[i].p, vertices[j].p);
        if (longer > (worst[name] ?? 0)) worst[name] = longer;
      }
    }
  }
  if (process.env.MEASURE) console.log('longest stretch of an edge (m)', worst);
  // The cloth under an arm that is stretched straight up gives the most. Before its weights were spread over the armpit it was 28 cm.
  expect(Math.max(...Object.values(worst))).toBeLessThan(.15);
});

test('overalls hang in folds of their own in each of the four poses, and the cloth goes with the pose without a jump', () => {
  const cloth = CLOTH.flatMap(part => [...new Set(range(part, 0))]), draped = new Map(cloth.map(i => [i, unpack(people.words, i, people)]));
  const suit = [...draped.values()].filter(({ material }) => material === MATERIALS.indexOf('suit'));
  for (const { folds } of draped.values()) for (const shift of folds!) for (const x of shift) expect(Math.abs(x)).toBeLessThanOrEqual(FOLD * 1.002);
  // Between two poses the cloth of the suit moves by millimetres in the mean, by centimetres where the joints are.
  for (let k = 1; k < LAYERS.length; k++) {
    const moves = suit.map(({ folds }) => apart(folds![k], folds![0])).sort((a, b) => a - b);
    expect(moves[moves.length >> 1], LAYERS[k].name).toBeGreaterThan(.002);
    expect(moves[Math.floor(moves.length * .95)], LAYERS[k].name).toBeGreaterThan(.012);
  }
  // An arm that swings from hanging to over the head in steps of a degree and a half.
  const figure = createFigure(), before = new Map<number, number[]>();
  let jump = 0;
  for (let step = 0; step <= 120; step++) {
    const k = step / 120;
    turn(figure, 'pelvis'); turn(figure, 'spine'); turn(figure, 'chest');
    reach(figure, 'arm', 'L', v(.3, .85 + 1.05 * k, .1 + .5 * Math.sin(Math.PI * k)), v(1, -.4, -.4));
    const palette = paletteOf(figure);
    for (const [i, vertex] of draped) if (i % 9 === 0 && vertex.p[0] > .15 && vertex.p[1] > 1.1) {
      const own = skinned({ ...vertex, weights: vertex.weights }, palette, rest).p, bare = skinned({ ...vertex, folds: undefined }, palette, rest).p, shift = own.map((x, j) => x - bare[j]), last = before.get(i);
      if (last) jump = Math.max(jump, Math.abs(Math.hypot(...shift) - Math.hypot(...last)));
      before.set(i, shift);
    }
  }
  expect(jump).toBeLessThan(.012);
}, 60000);

test('a kit has its letters in one cell and its number below them, and nothing runs into the next cell', () => {
  const size = 64 * CELLS, cell = size / CELLS, ink = letters([{ name: 'APX', number: '7' }, {}, { name: 'RBR' }], size), sum = (x: number, y: number, w: number, h: number) => { let all = 0; for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) all += ink[j * size + i]; return all; };
  expect(sum(0, 0, cell, cell / 2)).toBeGreaterThan(0);
  expect(sum(0, cell / 2, cell, cell / 2)).toBeGreaterThan(0);
  expect(sum(cell, 0, cell, cell)).toBe(0);
  expect(sum(2 * cell, cell / 2, cell, cell / 2)).toBe(0);
  expect(sum(0, cell, size, size - cell)).toBe(0);
});

const ringless: Unpacked = { ...vertices[0], heavy: [0, 0, 0], weights: [1, 0, 0, 0], crease: 0 };
test('a bent elbow and knee keep their thickness and neither half passes through the other', () => {
  const thickness = (list: Unpacked[], palette: Float32Array, bone: string, along: number[]) => list.map(vertex => {
    // how far from the axis of the upper bone, at rest and bent, for what belongs to that bone alone
    const o = rest(bone as Joint), d = vertex.p.map((x, k) => x - o[k]), l = d.reduce((s, x, k) => s + x * along[k], 0), before = Math.hypot(...d.map((x, k) => x - along[k] * l));
    const joint = JOINTS.indexOf(bone as Joint), q = new Quaternion().fromArray(palette, joint * 8), p = skinned(vertex, palette, rest).p;
    const origin = skinned({ ...vertex, p: [...o], heavy: [0, 0, 0], bones: [joint, 0, 0, 0], weights: [1, 0, 0, 0], crease: 0 }, palette, rest).p, axis = new Vector3(...along).applyQuaternion(q).toArray();
    const e = p.map((x, k) => x - origin[k]), m = e.reduce((s, x, k) => s + x * axis[k], 0);
    return { before, after: Math.hypot(...e.map((x, k) => x - axis[k] * m)), along: l, bent: m };
  });
  const own = (part: PartName) => [...new Set(range(part, 0))].map(i => vertices[i]);
  for (const [part, bone, length, name, crease] of [['overalls', 'thighL', .44, 'crouch', 3], ['overalls', 'upperArmL', .29, 'folded', 1], ['tee', 'thighR', .44, 'sit', 4]] as const) {
    const along = bone.startsWith('thigh') ? [0, -1, 0] : [Math.SQRT1_2, -Math.SQRT1_2, 0], palette = paletteOf(pose(name));
    // The last 6 cm before the joint, where a mean of matrices would pinch.
    const ring = thickness(own(part).filter(vertex => vertex.crease === crease), palette, bone, along).filter(({ along: l, before }) => l > length - .06 && l < length - .005 && before > .03);
    expect(ring.length).toBeGreaterThan(15);
    const kept = ring.map(({ before, after }) => after / before).sort((a, b) => a - b);
    if (process.env.MEASURE) console.log(part, bone, name, 'thickness kept: least', kept[0].toFixed(2), 'median', kept[kept.length >> 1].toFixed(2));
    expect(kept[kept.length >> 1]).toBeGreaterThan(.85);
    // On the inside both halves end at the plane between them.
    const lower = bone.replace('thigh', 'shin').replace('upperArm', 'foreArm') as Joint, turnOf = (joint: string) => new Quaternion().fromArray(palette, JOINTS.indexOf(joint as Joint) * 8);
    const knee = skinned({ ...ringless, p: [...rest(lower)], bones: [JOINTS.indexOf(lower), 0, 0, 0] }, palette, rest).p;
    const plane = new Vector3(...along).applyQuaternion(turnOf(bone)).add(new Vector3(...along).applyQuaternion(turnOf(lower))).normalize();
    for (const vertex of own(part)) if (vertex.crease % 4 === crease % 4 && vertex.crease) {
      const p = skinned(vertex, palette, rest).p, over = plane.dot(new Vector3(p[0] - knee[0], p[1] - knee[1], p[2] - knee[2]));
      expect(vertex.crease > 4 ? -over : over).toBeLessThan(1e-4);
    }
  }
});

test('a forearm twisted by 150 degrees does not close like a sweet wrapper', () => {
  const f = createFigure(), hand = JOINTS.indexOf('handL'), axis = new Vector3(Math.SQRT1_2, -Math.SQRT1_2, 0);
  const twisted = new Quaternion().setFromAxisAngle(axis, 150 * Math.PI / 180);
  for (let j = 0; j < JOINTS.length; j++) if (/^(hand|thumb|index|fingers|middle|ring).*L$/.test(JOINTS[j])) {
    const [x, y, z] = REST[j].map((c, k) => c - REST[hand][k]), at = new Vector3(x, y, z).applyQuaternion(twisted);
    f.set([REST[hand][0] + at.x, REST[hand][1] + at.y, REST[hand][2] + at.z], j * JOINT_FLOATS); f.set(twisted.toArray(), j * JOINT_FLOATS + 4);
  }
  const palette = paletteOf(f), elbow = rest('foreArmL'), radius = (p: number[]) => { const d = p.map((x, k) => x - elbow[k]), l = d[0] * axis.x + d[1] * axis.y; return Math.hypot(d[0] - axis.x * l, d[1] - axis.y * l, d[2]); };
  const kept: number[] = [];
  for (const i of new Set(range('overalls', 0))) {
    const vertex = vertices[i], d = vertex.p.map((x, k) => x - elbow[k]), l = d[0] * axis.x + d[1] * axis.y;
    if (vertex.p[0] > .2 && l > .04 && l < .25) kept.push(radius(skinned(vertex, palette, rest).p) / radius(vertex.p));
  }
  expect(kept.length).toBeGreaterThan(100);
  if (process.env.MEASURE) console.log('twisted forearm keeps', Math.min(...kept).toFixed(2));
  expect(Math.min(...kept)).toBeGreaterThan(.8);
});

test('a level that has slid all the way is the next level, triangle for triangle, so nothing jumps when they change', () => {
  const far: Partial<Record<PartName, number>> = {}, name = (a: number, b: number, c: number) => { const least = Math.min(a, b, c); return (a === least ? [a, b, c] : b === least ? [b, c, a] : [c, a, b]).join(); };
  for (const part of PARTS) for (const [level, key] of [[0, 'to'], [1, 'next']] as const) {
    const fine = range(part, level), coarse = range(part, level + 1), slid = new Set<string>(), wanted = new Set<string>();
    for (let t = 0; t < fine.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map(k => vertices[fine[t + k]][key]);
      if (a !== b && b !== c && c !== a) slid.add(name(a, b, c));
      for (let k = 0; k < 3; k++) far[part] = Math.max(far[part] ?? 0, apart(vertices[fine[t + k]].p, vertices[vertices[fine[t + k]][key]].p));
    }
    for (let t = 0; t < coarse.length; t += 3) wanted.add(name(coarse[t], coarse[t + 1], coarse[t + 2]));
    const lost = [...wanted].filter(t => !slid.has(t)).length, extra = [...slid].filter(t => !wanted.has(t)).length;
    expect([part, level, lost, extra]).toEqual([part, level, 0, 0]);
  }
  if (process.env.MEASURE) console.log('longest slide between levels (m)', far);
});

test('a fist lies on a bar of 35 mm: nothing goes far into it, and palm, thumb and every finger touch', () => {
  const figure = createFigure(), nearest: Record<string, number> = {}, bar = .0175;
  for (const side of ['L', 'R'] as const) grip(figure, side, 1);
  const palette = paletteOf(figure);
  for (const part of ['gloves', 'hands'] as const) for (const i of new Set(range(part, 0))) {
    const vertex = vertices[i], side = vertex.p[0] > 0 ? 'L' : 'R', from = new Vector3(...skinned(vertex, palette, rest).p).sub(new Vector3(...PALM[side])), along = from.dot(HELD[side]);
    if (Math.abs(along) > .07) continue;
    const name = BONES[vertex.bones[0]].name.replace(/(Tip|End|Mid)?[LR]$/, ''), key = `${part} ${side} ${name}`;
    nearest[key] = Math.min(nearest[key] ?? 1, from.addScaledVector(HELD[side], -along).length() - bar);
  }
  for (const [key, gap] of Object.entries(nearest)) {
    expect(gap, key).toBeGreaterThan(-.008);
    if (/hand$|thumb$|index$|middle$|ring$|little$/.test(key)) expect(gap, key).toBeLessThan(.008);
  }
});

test('a boot is whole: hidden by the trousers when they stand, and not torn or squashed when the heel is up', () => {
  const all = range('overalls', 0), of = (name: 'boot' | 'suit') => [...new Set(all)].map(i => vertices[i]).filter(vertex => vertex.material === MATERIALS.indexOf(name)), cloth = of('suit').filter(vertex => vertex.p[1] < .3);
  for (const vertex of of('boot')) if (vertex.p[1] > .13) {
    const near = cloth.reduce((a, b) => apart(a.p, vertex.p) < apart(b.p, vertex.p) ? a : b);
    expect(near.n.reduce((s, x, k) => s + x * (vertex.p[k] - near.p[k]), 0)).toBeLessThan(.001);
  }
  // The right heel is up when they kneel; behind the ball of the foot nothing bends.
  const palette = paletteOf(pose('kneel')), stretch: number[] = [];
  for (let t = 0; t < all.length; t += 3) for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) {
    const [p, q] = [vertices[all[t + a]], vertices[all[t + b]]], long = apart(p.p, q.p);
    if (p.material !== MATERIALS.indexOf('boot') || p.p[0] > 0 || Math.max(p.p[2], q.p[2]) > .07 || Math.max(p.p[1], q.p[1]) > .09 || long < .004) continue;
    stretch.push(apart(skinned(p, palette, rest).p, skinned(q, palette, rest).p) / long);
  }
  if (process.env.MEASURE) console.log('boot edges when kneeling', stretch.length, Math.min(...stretch).toFixed(2), Math.max(...stretch).toFixed(2));
  expect(stretch.length).toBeGreaterThan(200);
  expect(Math.min(...stretch)).toBeGreaterThan(.8);
  expect(Math.max(...stretch)).toBeLessThan(1.25);
});
