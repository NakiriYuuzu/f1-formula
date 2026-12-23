/**
 * Makes the people of the game from the CC0 assets of MakeHuman and shapes built here: public/supernova/people/people.bin.
 *   bun run tools/people/build.ts <folder with the assets> [out]
 * The folder holds the base mesh with its rig and targets, the clothes and the hair named in assemble(), as MakeHuman lays them out; see CREDITS.txt. weave.ts must have draped the
 * overalls there before; sheets.py makes the pictures.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { deserialize } from 'node:v8';
import { gzipSync } from 'node:zlib';
import { Vector3 } from 'three';
import { BONES } from '../../src/supernova/people/bones';
import { CLOTH, DETAIL, FOLD, GRID, PARTS, STRIDE, TINY, type PartName } from '../../src/supernova/people/format';
import { MATERIALS, SHEETS } from '../../src/supernova/people/materials';
import { ASLANT, HELD, PALM } from '../../src/supernova/people/person';
import { REST, JOINTS, type Joint } from '../../src/supernova/people/skeleton';
import { add, bone, len, mul, sub, unit } from './body';
import { neckline } from './cloth';
import { readAlpha, type V3 } from './makehuman';
import { empty, garment, join, lead, loft, normals, outwards, person, relax, round, skin, smooth, tuck, type Model, type Piece } from './pieces';
import { shade } from './shade';
import { ordered, simplify } from './simplify';

const rest = (name: Joint): V3 => [...REST[JOINTS.indexOf(name)]] as V3;
/** Metres down the arm from the shoulder joint. */
const down = (p: V3) => (Math.abs(p[0]) - .185) * Math.SQRT1_2 + (1.425 - p[1]) * Math.SQRT1_2;
const isArm = (p: V3) => Math.abs(p[0]) > .2;

/** Presses the shoe down on y = 0 below the ankle. */
function ground(piece: Piece, keep = .085): Piece {
  let low = Infinity;
  for (let i = 1; i < piece.p.length; i += 3) low = Math.min(low, piece.p[i]);
  const k = keep / (keep - low);
  for (let i = 1; i < piece.p.length; i += 3) { if (piece.p[i] < keep) piece.p[i] = keep + (piece.p[i] - keep) * k; if (piece.p[i] < keep) piece.d[i] *= .2; }
  return normals(piece);
}

/** How far a surface reaches from an upright axis, by angle (0 is ahead, positive to the left) and height. */
function reach(piece: Piece, cx: number, cz: number, wanted: (p: V3) => boolean = () => true) {
  const list: [number, number, number][] = [];
  for (let i = 0; i < piece.p.length; i += 3) {
    const p: V3 = [piece.p[i], piece.p[i + 1], piece.p[i + 2]];
    if (wanted(p)) list.push([Math.atan2(p[0] - cx, p[2] - cz), p[1], Math.hypot(p[0] - cx, p[2] - cz)]);
  }
  return (a: number, y: number, da = .3, dy = .02) => {
    let far = 0, sum = 0, weight = 0;
    for (const [b, h, r] of list) {
      const x = Math.abs(((a - b + 9 * Math.PI) % (2 * Math.PI)) - Math.PI) / da, z = Math.abs(h - y) / dy;
      if (x < 1 && z < 1) { const w = (1 - x) * (1 - z); far = Math.max(far, r * (w > .3 ? 1 : 0)); sum += w * r; weight += w; }
    }
    return weight ? Math.max(far, sum / weight) : 0;
  };
}

// ---------- the helmet of a mechanic ----------
const HELMET: V3 = [0, 1.681, .006];
/** Height, half the width, and how far it reaches ahead and back (m). As high as 1.3 times its width, the chin bar ahead of the brow: photographs of crews from the front give 1.25 to 1.36. */
const SHELL = [
  [-.158, .066, .104, .062], [-.147, .081, .137, .078], [-.112, .0975, .159, .1], [-.07, .1075, .157, .12], [-.03, .1125, .146, .135], [.01, .114, .137, .142],
  [.05, .1105, .126, .138], [.085, .097, .106, .12], [.113, .073, .079, .09], [.131, .042, .046, .052], [.138, .004, .004, .004],
], CHIN = SHELL[0][0], CROWN = SHELL[SHELL.length - 1][0];
function shell(y: number) {
  let i = 0;
  while (i < SHELL.length - 2 && y > SHELL[i + 1][0]) i++;
  const [a, b] = [SHELL[i], SHELL[i + 1]], o = SHELL[Math.max(0, i - 1)], e = SHELL[Math.min(SHELL.length - 1, i + 2)], t = Math.min(1, Math.max(0, (y - a[0]) / (b[0] - a[0])));
  return [1, 2, 3].map(k => {
    const m0 = (b[k] - o[k]) / (b[0] - o[0]) * (b[0] - a[0]), m1 = (e[k] - a[k]) / (e[0] - a[0]) * (b[0] - a[0]);
    return (2 * t ** 3 - 3 * t * t + 1) * a[k] + (t ** 3 - 2 * t * t + t) * m0 + (-2 * t ** 3 + 3 * t * t) * b[k] + (t ** 3 - t * t) * m1;
  });
}
const onShell = (a: number, y: number, lift = 0): V3 => {
  const [w, front, back] = shell(y), c = Math.cos(a), s = Math.sin(a), up = lift * smooth(.06, .13, y);
  return [HELMET[0] + (w + lift - up) * Math.sign(s) * Math.abs(s) ** .94, HELMET[1] + y + up, HELMET[2] + ((c > 0 ? front : back) + lift - up) * Math.sign(c) * Math.abs(c) ** .94];
};
const around = (n: number, f: (a: number) => V3): V3[] => Array.from({ length: n }, (_, i) => f(2 * Math.PI * i / n));
const between = (n: number, a: number, b: number) => Array.from({ length: n + 1 }, (_, i) => a + (b - a) * i / n);
const fromHelmet = (p: V3): V3 => [HELMET[0], Math.min(p[1], HELMET[1] + .02), HELMET[2]];

function helmet(model: Model): Piece {
  // the visor bows down at the sides to its hinges
  const low = (a: number) => -.056 + .02 * (a / 1.4) ** 2, high = (a: number) => .052 - .018 * (a / 1.4) ** 2, wide = 1.42;
  // No shell behind it: with fewer triangles that would come through.
  const rows = between(28, 0, 1).map(t => CHIN + (CROWN - CHIN) * (1 - Math.cos(Math.PI * t)) / 2), face = (a: number, y: number) => Math.abs(a) < wide - .08 && y > low(a) + .006 && y < high(a) - .006;
  const turned = (c: number) => { const a = 2 * Math.PI * c / 44; return a > Math.PI ? a - 2 * Math.PI : a; };
  const hull = outwards(loft(model, rows.map(y => around(44, a => onShell(a, y))), (r, c) => [r, r + 1].every(i => [c, c + 1].every(k => face(turned(k), rows[i]))) ? undefined : 'shell', 'head', { caps: [false, true] }), fromHelmet);
  const lip = outwards(loft(model, [around(36, a => onShell(a, CHIN + .006, .0022)), around(36, a => onShell(a, CHIN, .0022)), around(36, a => add(onShell(a, CHIN, -.006), [0, -.002, 0])), around(36, a => add(onShell(a, CHIN, -.014), [0, .006, 0]))], 'gasket', 'head'), p => [p[0] * 3, p[1] + .1, p[2] * 3]);
  const band = (from: (a: number) => number, to: (a: number) => number, n: number, lift: number, mat: 'visor' | 'gasket', w = wide) =>
    outwards(loft(model, between(n, 0, 1).map(t => between(26, -w, w).map(a => onShell(a, from(a) + (to(a) - from(a)) * t, lift))), mat, 'head', { open: true }), fromHelmet);
  const visor = band(low, high, 8, .0042, 'visor');
  const seals = [band(a => low(a) - .007, a => low(a) + .001, 1, .0046, 'gasket'), band(a => high(a) - .001, a => high(a) + .008, 1, .0046, 'gasket')];
  const hinge = [1, -1].map(s => {
    const middle = onShell(s * 1.47, -.006, .004), out: V3 = [s * .995, 0, .1];
    const disc = (r: number, up: number) => around(22, a => add(middle, [-.1 * s * r * Math.cos(a) + out[0] * up, r * Math.sin(a), r * Math.cos(a) + out[2] * up]));
    return outwards(loft(model, [disc(.021, -.004), disc(.02, .002), disc(.016, .0035)], 'plastic', 'head', { caps: [false, true] }), () => [0, middle[1], middle[2]]);
  });
  const slot = (a0: number, a1: number, y0: number, y1: number) => outwards(loft(model, [y0, y1].map(y => between(6, a0, a1).map(a => onShell(a, y, .0012))), 'gasket', 'head', { open: true }), fromHelmet);
  const vents = [slot(-.22, .22, -.118, -.1), slot(.34, .6, -.112, -.098), slot(-.6, -.34, -.112, -.098), slot(.16, .44, .092, .101), slot(-.44, -.16, .092, .101), slot(Math.PI - .4, Math.PI + .4, -.082, -.071), slot(Math.PI - .3, Math.PI + .3, .07, .078)];
  // the radio sits in a swelling on each side, below the hinge
  const cups = [1, -1].map(s => {
    const ring = (r: number, lift: number) => around(22, k => onShell(s * (1.75 + r * Math.cos(k) / .125), -.07 + r * 1.1 * Math.sin(k), lift));
    return outwards(loft(model, [ring(.04, -.001), ring(.036, .002), ring(.03, .0048), ring(.02, .0062), ring(.008, .0068)], 'shell', 'head', { caps: [false, true] }), () => [0, HELMET[1] - .07, 0]);
  });
  return join(hull, lip, visor, ...seals, ...hinge, ...vents, ...cups);
}
const hood = (model: Model) => { const { above } = neck(model); return skin(model, undefined, p => p[1] < 1.6 && Math.abs(p[0]) < .1 && above(p) > -.004 ? 'hood' : undefined, () => .005); };

/** Radio on the belt and its lead up to the helmet. */
function radio(model: Model, suit: Piece): Piece {
  const back = reach(suit, 0, -.02, p => !isArm(p) && p[1] > .9 && p[1] < 1.5), at = (x: number, y: number, out: number): V3 => {
    const a = Math.atan2(x, -.13), r = back(a, y) + out;
    return [r * Math.sin(a), y, -.02 + r * Math.cos(a)];
  };
  const box = (y: number, out: number, k: number): V3[] => [[-1, 0], [-.94, 1], [.94, 1], [1, 0]].flatMap(([u, v]) => [add(at(-.062 + u * .034 * k, y, out + v * .026 * k), [0, 0, 0])]);
  const pack = outwards(loft(model, [box(1.0, .01, .9), box(1.004, .01, 1), box(1.098, .01, 1), box(1.102, .01, .9)], 'plastic', 'body', { caps: true }), () => [-.03, 1.05, -.05]);
  const wire = lead(model, [at(-.05, 1.1, .012), at(-.035, 1.18, .006), at(-.03, 1.3, .006), at(-.05, 1.4, .008), [-.07, 1.5, -.125], onShell(-1.95, -.1, .006)], .0042, 'lead',
    p => p[1] > 1.55 ? [['head', 1]] : p[1] > 1.47 ? [['chest', .5], ['neck', .5]] : p[1] > 1.24 ? [['chest', 1]] : p[1] > 1.12 ? [['spine', 1]] : [['pelvis', 1]]);
  return join(pack, wire);
}

/** The buckle of the belt, which is part of the overalls. */
function buckle(model: Model, suit: Piece): Piece {
  const front = reach(suit, 0, 0, p => !isArm(p) && p[1] > .9 && p[1] < 1.1), z = front(0, 1, .2, .03);
  const ring = (w: number, h: number, up: number): V3[] => ([[-1, -.7], [-.8, -1], [.8, -1], [1, -.7], [1, .7], [.8, 1], [-.8, 1], [-1, .7]] as const).map(([u, v]) => [u * w, 1 + v * h, z + up - 1.2 * (u * w) ** 2]);
  return outwards(loft(model, [ring(.024, .017, -.006), ring(.024, .017, .003), ring(.021, .014, .006)], 'plastic', 'body', { caps: [false, true] }), () => [0, 1, z - .05]);
}

/** The overalls as weave.ts has draped them: one piece, sewn along the seams of its pictures. */
function draped(root: string, cuff: number, wanted: (middle: V3) => boolean = () => true): Piece {
  const g = deserialize(readFileSync(`${root}/overalls.bin`)) as { tri: Uint32Array; cloth: Float64Array; normals: Float64Array; heavy: V3[]; weights: [number, number][][]; shifts: Float64Array[]; corner: Uint32Array; vertex: number[]; uv: number[] };
  const out = { ...empty(), f: [] as number[] }, own = new Map<number, number>(), three = (a: ArrayLike<number>, v: number): V3 => [a[3 * v], a[3 * v + 1], a[3 * v + 2]];
  for (let i = 0; i < g.corner.length; i += 3) {
    const c = [g.corner[i], g.corner[i + 1], g.corner[i + 2]];
    if (!wanted(mul(c.reduce((s, k) => add(s, three(g.cloth, g.vertex[k])), [0, 0, 0] as V3), 1 / 3))) continue;
    for (const k of c) {
      if (!own.has(k)) {
        const v = g.vertex[k];
        own.set(k, out.p.length / 3);
        out.p.push(...three(g.cloth, v)); out.n.push(...three(g.normals, v)); out.d.push(...g.heavy[v]); out.w.push(g.weights[v]); out.uv.push(g.uv[2 * k], 1 - g.uv[2 * k + 1]); out.mat.push(MATERIALS.indexOf('suit')); out.sheet.push(SHEETS.indexOf('fold standing'));
        // Under the cuff of a glove it lies flat.
        const at = three(g.cloth, v), free = isArm(at) ? smooth(cuff + .008, cuff - .03, down(at)) : 1, tucked = .007 * (isArm(at) ? smooth(cuff - .002, cuff + .01, down(at)) : 0);
        for (let k = 0; k < 3; k++) out.p[out.p.length - 3 + k] -= tucked * g.normals[3 * v + k];
        for (const shift of g.shifts) out.f.push(...mul(three(shift, v), free));
      }
      out.idx.push(own.get(k)!);
    }
  }
  return out;
}

/** The yoke that holds a driver's head: a carbon collar behind the neck with two legs down the chest, and the belts that hold it. */
function restraint(model: Model, suit: Piece) {
  const front = reach(suit, 0, -.02, p => !isArm(p) && p[1] > 1.02 && p[1] < 1.47);
  const on = (x: number, y: number, lift: number): V3 => { const a = Math.atan2(x, .14), r = front(a, Math.min(y, 1.42), .3, .025) + lift; return [r * Math.sin(a), y, -.02 + r * Math.cos(a)]; };
  const band = (path: V3[], w: number, t: number, mat: 'gasket' | 'belt') => outwards(loft(model, path.map((q, i) => {
    const a = path[Math.max(0, i - 1)], b = path[Math.min(path.length - 1, i + 1)], way = unit(sub(b, a)), side: V3 = [1, 0, 0], up: V3 = unit([0, -way[2], way[1]]), n = up[1] * (q[1] - 1.38) + up[2] * (q[2] + .02) < 0 ? mul(up, -1) : up;
    return ([[-1, 0], [-.85, 1], [.85, 1], [1, 0]] as const).map(([u, v]) => add(add(q, mul(side, u * w / 2)), mul(n, v * t)));
  }), mat, 'body', { caps: true }), p => add(p, mul(unit([0, p[1] - 1.3, p[2] + .02]), -.04)));
  const over = (s: number, x: number, lift: number): V3[] => [[s * x, 1.44, -.135 - lift], [s * x, 1.487 + lift, -.095], [s * x, 1.505 + lift, -.035], [s * x, 1.487 + lift, .03], ...between(6, 1.445, 1.3).map(y => on(s * x, y, .006 + lift))];
  const legs = [1, -1].map(s => band(over(s, .088, .002), .062, .012, 'gasket'));
  const back = outwards(loft(model, between(5, 0, 1).map(t => between(16, -1, 1).map(u => { const a = Math.PI + u * 1.75, r = .098 + .02 * t; return [r * Math.sin(a), 1.475 + (.085 - .045 * u * u) * t, -.022 + r * 1.06 * Math.cos(a)] as V3; })), 'gasket', p => [['chest', 1]], { open: true }), p => [0, p[1], -.02]);
  const straps = [1, -1].map(s => band([...over(s, .088, .016), ...between(4, 1.27, 1.13).map((y, i) => on(s * (.086 - .016 * i), y, .012))], .046, .003, 'belt'));
  const buckle = outwards(loft(model, [0, .012, .016].map((d, i) => around(14, a => add(on(0, 1.12, .012 + d), [(i > 1 ? .024 : .031) * Math.cos(a), (i > 1 ? .024 : .031) * Math.sin(a), 0]))), 'metal', 'body', { caps: [false, true] }), () => [0, 1.12, .05]);
  return { yoke: join(...legs, back), belts: join(...straps, buckle) };
}

/** Around the neck, which leans ahead: how thick it is by angle and height, and where it leaves the shoulders. */
function neck(model: Model) {
  const flesh = skin(model, undefined, p => p[1] > 1.36 && p[1] < 1.64 && Math.abs(p[0]) < .17 ? 'skin' : undefined), lean = (y: number) => .026 + .33 * (y - 1.5);
  for (let i = 0; i < flesh.p.length; i += 3) flesh.p[i + 2] -= lean(flesh.p[i + 1]);
  const thick = reach(flesh, 0, 0, p => p[2] < .075), at = (a: number, y: number, lift: number): V3 => { const r = Math.min(.1, thick(a, y, .35, .018)) + lift; return [r * Math.sin(a), y, lean(y) + r * Math.cos(a)]; };
  const base = neckline;
  return { at, base, above: (p: V3) => p[1] - base(Math.atan2(p[0], p[2] - lean(p[1]))) };
}
/** Stand-up collar. The flap that closes over its front is drawn on. */
function collar(model: Model): Piece {
  const { at, base } = neck(model), rise = (a: number) => 1 - .3 * (1 + Math.cos(a)) / 2, wide = (a: number, y: number) => Math.hypot(at(a, y, 0)[0], at(a, y, 0)[2] - .026 - .33 * (y - 1.5));
  // Around the neck as a band of stiff cloth lies: wider than it, and round.
  const foot = (a: number) => { let sum = 0; for (let k = -3; k <= 3; k++) sum += Math.min(.094, Math.max(.071, wide(a + k * .16, base(a + k * .16)))); return sum / 7; };
  const on = (a: number, up: number, lift: number): V3 => { const y = base(a) + up * rise(a), r = foot(a) - .22 * Math.max(0, up) + lift; return [r * Math.sin(a), y, .026 + .33 * (y - 1.5) + r * Math.cos(a)]; };
  const ring = (up: number, lift: number) => around(40, a => on(a, up, lift));
  const hold = (p: V3): [Parameters<typeof bone>[0], number][] => { const n = smooth(1.46, 1.55, p[1]) * .6; return [['chest', 1 - n], ['neck', n]]; };
  return outwards(loft(model, [ring(-.03, .006), ring(-.012, .0125), ring(.004, .0135), ring(.03, .0135), ring(.041, .0125), ring(.044, .0095), ring(.04, .006), ring(.004, .004)], 'collar', hold), p => [0, p[1], -.01]);
}

// ---------- things on a head ----------
function headgear(model: Model) {
  const skull = reach(skin(model, undefined, p => p[1] > 1.58 ? 'skin' : undefined), 0, -.012, p => Math.abs(p[0]) < .079);
  const scalp = (a: number, y: number, lift: number): V3 => { const r = skull(a, y, .35, .022) + lift; return [r * Math.sin(a), y, -.012 + r * Math.cos(a)]; };
  const top = 1.786, line = (a: number) => 1.706 + .004 * Math.cos(a);
  const dome = (lift: number, n = 7) => between(n, 0, 1).map(t => around(24, a => {
    const y0 = line(a), h = Math.sin(t * Math.PI / 2), r = skull(a, y0, .35, .022) + lift, k = Math.cos(t * Math.PI / 2) ** .7;
    return [r * k * Math.sin(a), y0 + (top + lift * .8 + .006 - y0) * h, -.012 + r * k * Math.cos(a)];
  }));
  const middle: V3 = [0, 1.7, -.012];
  const crown = outwards(loft(model, dome(.011), 'cap', 'head', { caps: [false, true] }), () => middle);
  const peak = (t: number, up: number) => between(12, -1.05, 1.05).map(a => {
    const q = scalp(a, 1.718, .0095), out = t * .084 * Math.cos(a * .82) ** .6;
    return [q[0] * (1 - .12 * t), q[1] - .004 - .017 * t - .014 * t * (a / 1.05) ** 2 + up - .1 * q[0] ** 2 * 6 * t, q[2] + out] as V3;
  });
  const brim = outwards(loft(model, [peak(0, .002), peak(.5, .002), peak(1, .001), peak(1, -.002), peak(.5, -.0015), peak(0, -.002)], 'cap', 'head', { open: true }), p => [p[0], 1.695, p[2] - .02]);
  const cup = (s: number, r: number, x0: number, x1: number, mat: 'plastic' | 'foam', square = 1) => {
    const ring = (k: number, x: number) => around(16, a => [s * x, 1.668 + r * k * 1.22 * Math.sin(a), -.008 + r * k * square * Math.cos(a)] as V3);
    return outwards(loft(model, [ring(.92, x0), ring(1, x0 + .004), ring(1, x1 - .008), ring(.82, x1)], mat, 'head', { caps: [false, true] }), () => [s * (x0 + x1) / 2, 1.668, -.008]);
  };
  const cups = [1, -1].flatMap(s => [cup(s, .034, .074, .09, 'foam'), cup(s, .036, .088, .115, 'plastic')]);
  const arch = between(18, -1, 1).map(t => { const a = t * Math.PI / 2 * 1.02; return [.1 * Math.sin(a), 1.69 + .117 * Math.cos(a), -.012] as V3; });
  const over = outwards(loft(model, arch.map((q, i) => { const n = unit(sub(q, [0, 1.69, -.012])); return ([[-1, 0], [-1, 1], [1, 1], [1, 0]] as const).map(([z, u]) => add([q[0], q[1], q[2] + z * .011], n, u * .005)); }), 'plastic', 'head', { caps: true }), () => [0, 1.69, -.012]);
  const boom = lead(model, [[.102, 1.65, .01], [.098, 1.63, .05], [.066, 1.612, .092], [.035, 1.608, .106]], .0028, 'plastic', 'head', 5, 4);
  const mic = outwards(loft(model, between(3, 0, 1).map(t => around(8, a => { const r = .0085 * Math.sin(Math.PI * (.15 + .7 * t)); return [.036 - .024 * t, 1.608 + r * Math.cos(a), .106 + .004 * t + r * Math.sin(a)]; })), 'foam', 'head', { caps: true }), () => [.024, 1.608, .108]);
  return { cap: join(crown, brim), headset: join(...cups, over, boom, mic) };
}

/** Thin film over head, arms and body. Wide everywhere, so that it falls over whatever is under it. */
function poncho(model: Model): Piece {
  const wide = (p: V3) => isArm(p) && p[1] < 1.36 ? .03 + .05 * smooth(.1, .42, down(p)) : .036 + .04 * smooth(1.25, .95, p[1]) + .008 * Math.sin(Math.atan2(p[0], p[2]) * 9) * smooth(1.3, .95, p[1]);
  const cape = relax(skin(model, undefined, p => p[1] < 1.52 && (isArm(p) ? down(p) < .42 : p[1] > .92) ? 'poncho' : undefined, wide), p => Math.max(loose(p), .8 * smooth(1.1, .95, p[1])));
  const skull: [number, number, number, number, number][] = [[1.44, .125, .13, .125, -.02], [1.5, .108, .112, .11, -.02], [1.56, .1, .102, .108, -.012], [1.64, .104, .092, .115, -.01], [1.72, .102, .094, .114, -.01], [1.785, .078, .075, .088, -.012], [1.815, .036, .035, .04, -.012]];
  const cover = outwards(loft(model, skull.map(([y, w, f, b, z], i) => between(20, i ? .78 : .3, 2 * Math.PI - (i ? .78 : .3)).map(a => [w * Math.sin(a), y + .012 * Math.cos(a), z + (Math.cos(a) > 0 ? f : b) * Math.cos(a)] as V3)), 'poncho', p => p[1] > 1.55 ? [['head', 1]] : [['neck', .5], ['chest', .5]], { open: true }), p => [0, p[1], -.01]);
  return join(cape, cover);
}
/** Held in the right hand: at rest its stick runs through the palm towards the thumb. */
function umbrella(model: Model): Piece {
  const at = (r: number, a: number, up: number): V3 => { const p = new Vector3(r * Math.cos(a), r * Math.sin(a), up).applyQuaternion(ASLANT.R); return [PALM.R[0] + p.x, PALM.R[1] + p.y, PALM.R[2] + p.z]; };
  const n = 24, rows = [[0.002, .86], [.12, .85], [.27, .815], [.41, .752], [.52, .665]];
  const top = outwards(loft(model, rows.map(([r, up]) => Array.from({ length: n }, (_, i) => { const rib = i % 3 === 0 ? 1 : .955; return at(r * (r > .3 ? rib : 1), 2 * Math.PI * i / n, up); })), 'umbrella', 'handR'), () => at(0, 0, .4));
  return join(top, lead(model, [at(0, 0, -.14), at(0, 0, .3), at(0, 0, .88)], .006, 'metal', 'handR', 6, 2), lead(model, [at(0, 0, -.16), at(0, 0, -.05), at(0, 0, .04)], .013, 'plastic', 'handR', 8, 2));
}
/** In the right hand as things are held (HELD): along the hand's grip, across it, and out of the palm. */
function inHand() {
  const h: V3 = [HELD.R.x, HELD.R.y, HELD.R.z], palm: V3 = unit(sub([Math.SQRT1_2, -Math.SQRT1_2, 0], mul(h, (h[0] - h[1]) * Math.SQRT1_2))), across: V3 = [palm[1] * h[2] - palm[2] * h[1], palm[2] * h[0] - palm[0] * h[2], palm[0] * h[1] - palm[1] * h[0]];
  return (along: number, side: number, out: number): V3 => add(add(add([...PALM.R] as V3, h, along), across, side), palm, out);
}
function phone(model: Model): Piece {
  const at = inHand(), rim = (out: number, k: number) => ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([a, b]) => at(.035 + a * .078 * k, b * .037 * k, out)), middle = at(.035, 0, .008);
  return join(outwards(loft(model, [rim(.004, 1), rim(.012, 1)], 'plastic', 'handR', { caps: true }), () => middle), outwards(loft(model, [rim(.0125, .94), rim(.0126, .5)], 'screen', 'handR', { caps: [false, true] }), () => middle));
}
/** A small flag on a stick. */
function flag(model: Model): Piece {
  const at = inHand(), cloth = between(7, 0, 1).map(t => between(4, 0, 1).map(s => at(.27 + .3 * s - .05 * t * t, .004 + .42 * t, .035 * t * Math.sin(t * 9 + s * 1.5))));
  return join(loft(model, cloth, 'flag', 'handR', { open: true, uv: true }), lead(model, [at(-.1, 0, 0), at(.2, 0, 0), at(.58, 0, 0)], .005, 'plastic', 'handR', 5, 2));
}
/** Knitted, once around the neck, one end down the chest. */
function scarf(model: Model): Piece {
  const { at, base } = neck(model), body = reach(skin(model, undefined, p => !isArm(p) && p[1] > 1.1 && p[1] < 1.47 ? 'suit' : undefined), 0, -.02);
  const hold = (p: V3): [Parameters<typeof bone>[0], number][] => { const n = smooth(1.44, 1.55, p[1]) * .6; return [['chest', 1 - n], ['neck', n]]; };
  const wide = (a: number) => { const y = base(a) + .02, q = at(a, y, 0); return Math.min(.1, Math.max(.07, Math.hypot(q[0], q[2] - .026 - .33 * (y - 1.5)))); };
  const ring = (up: number, lift: number) => around(28, a => { const y = base(a) + up + .006 * Math.sin(a * 5), r = wide(a) + lift + .004 * Math.sin(a * 7 + 1); return [r * Math.sin(a), y, .026 + .33 * (y - 1.5) + r * Math.cos(a)]; });
  const loop = outwards(loft(model, [ring(-.012, .012), ring(-.004, .032), ring(.022, .041), ring(.048, .034), ring(.058, .016), ring(.03, .006)], 'knit', hold), p => [0, p[1], .0]);
  const end = between(8, 0, 1).map(t => { const y = 1.475 - .27 * t, a = .28 + .12 * t, w = .038 + .012 * t; return ([[-1, .012], [-.9, .026], [.9, .026], [1, .012]] as const).map(([u, lift]): V3 => { const b = a + u * w / .15, r = body(b, Math.min(y, 1.44), .3, .025) + lift + .01 * (1 - t); return [r * Math.sin(b), y, -.02 + r * Math.cos(b)]; }); });
  return join(loop, outwards(loft(model, end, 'knit', hold, { caps: true }), p => [0, p[1], -.1]));
}
function bag(model: Model): Piece {
  const back = reach(skin(model, undefined, p => !isArm(p) && p[1] > .98 && p[1] < 1.5 ? 'suit' : undefined), 0, -.02), ring = (y: number, w: number, d: number): V3[] => {
    const z = -.02 - back(Math.PI, y, .5) - .012;
    return ([[-1, 0], [-1.02, .55], [-.8, .95], [0, 1.06], [.8, .95], [1.02, .55], [1, 0], [0, -.02]] as const).map(([u, v]) => [u * w, y, z - v * d]);
  };
  const sack = outwards(loft(model, [ring(1.03, .12, .07), ring(1.045, .138, .11), ring(1.15, .143, .135), ring(1.3, .138, .125), ring(1.4, .12, .095), ring(1.435, .085, .05)], 'bag', p => [['chest', smooth(1.05, 1.3, p[1]) * .7 + .3], ['spine', .7 - smooth(1.05, 1.3, p[1]) * .7]].filter(([, w]) => +w > .01) as [Parameters<typeof bone>[0], number][], { caps: true }), () => [0, 1.22, -.24]);
  const straps = [1, -1].map(s => {
    const path: V3[] = between(12, 0, 1).map(t => { const y = 1.42 + .055 * Math.sin(Math.PI * Math.min(1, t * 1.55)) - .34 * Math.max(0, t - .35) / .65, z0 = -.15 + .27 * smooth(0, .55, t); const a = Math.atan2(s * .105, z0 + .02), r = Math.max(.1, back(a, Math.min(y, 1.4), .4, .03)); return t < .5 ? [s * .1, y + .012, z0] : [r * Math.sin(a) * 1.02, y, -.02 + (r + .014) * Math.cos(a)]; });
    return loft(model, path.map(q => [add(q, [-.018, 0, 0]), add(q, [.018, 0, 0])]), 'bag', 'body', { open: true, flip: s > 0 });
  });
  return join(sack, ...straps);
}

// ---------- everybody ----------
/** Under the arms and between the legs. */
const loose = (p: V3) => .9 * Math.max(1 - smooth(.09, .21, Math.hypot(Math.abs(p[0]) - .19, p[1] - 1.31, (p[2] + .02) * .6)), 1 - smooth(.07, .19, Math.hypot(p[0] * .8, p[1] - .82, (p[2] - .02) * .6)));
function assemble(root: string): Record<PartName, Piece> {
  const male = person(root, [['caucasian-male-young', .5], ['asian-male-young', .25], ['african-male-young', .25], ['universal-male-young-maxmuscle-averageweight', .25]], [['universal-male-young-averagemuscle-maxweight', .85]]);
  const female = person(root, [['caucasian-female-young', .8]], [['universal-female-young-averagemuscle-maxweight', .75]]);
  /** Ankle boots, their shaft under the trousers; the sole bends over the whole ball of the foot. */
  const shoes = (model: Model, mat: 'boot' | 'shoe', cloth: Piece) => {
    const both = ground(garment(model, root, 'shoes04', 'shoe', ([, y]) => mat === 'shoe' || y < .15 ? mat : undefined));
    both.w = both.w.map((w, v) => {
      const side = both.p[3 * v] > 0 ? 'L' : 'R', foot = bone(`foot${side}`), toe = bone(`toe${side}`), all = w.reduce((s, [b, share]) => s + (b === foot || b === toe ? share : 0), 0), ahead = all * smooth(.075, .175, both.p[3 * v + 2]);
      return [...w.filter(([b]) => b !== foot && b !== toe), [foot, all - ahead] as [number, number], [toe, ahead] as [number, number]].filter(([, share]) => share > 0);
    });
    // The sock closes the gap between them.
    return join(tuck(both, cloth, .006), mat === 'boot' ? skin(model, undefined, p => p[1] > .05 && p[1] < .14 && p[2] < .045 ? 'hood' : undefined, () => .002) : empty());
  };
  /** Its places in the picture say where the seams run: how far the skin there faces out of the palm (.5 is the side of a finger), and how far down the arm it is. */
  /** Cuts a glove straight off at its cuff. */
  const straight = (hand: Piece, from: number) => {
    // What is cut off lies in the edge and moves as one with it.
    const lengths = hand.mat.map((_, v) => down([hand.p[3 * v], hand.p[3 * v + 1], 0])), edge = [1, -1].map(side => { const sum = new Map<number, number>(); let n = 0; lengths.forEach((l, v) => { if (hand.p[3 * v] * side > 0 && l > from && l < from + .02) { n++; for (const [bone, w] of hand.w[v]) sum.set(bone, (sum.get(bone) ?? 0) + w); } }); return [...sum].map(([bone, w]): [number, number] => [bone, w / n]).sort((a, b) => b[1] - a[1]).slice(0, 4); });
    // Further on, too, a ring around the arm moves as one, or the hem would run in a zigzag when the wrist bends.
    const own = hand.w.slice(), ring = (v: number) => {
      const sum = new Map<number, number>(), alone = smooth(from + .035, from + .06, lengths[v]);
      let n = 0;
      lengths.forEach((l, o) => { const near = Math.abs(l - lengths[v]) < .008 && hand.p[3 * o] * hand.p[3 * v] > 0 ? 1 - Math.abs(l - lengths[v]) / .008 : 0; if (near) { n += near; for (const [bone, w] of own[o]) sum.set(bone, (sum.get(bone) ?? 0) + near * w); } });
      const all = new Map([...sum].map(([bone, w]) => [bone, w / n * (1 - alone)]));
      for (const [bone, w] of own[v]) all.set(bone, (all.get(bone) ?? 0) + w * alone);
      const most = [...all].sort((a, b) => b[1] - a[1]).slice(0, 4), whole = most.reduce((s, [, w]) => s + w, 0);
      return most.map(([bone, w]): [number, number] => [bone, w / whole]);
    };
    lengths.forEach((l, v) => {
      const short = from - l;
      if (short > -.008) hand.w[v] = edge[hand.p[3 * v] > 0 ? 0 : 1];
      else if (short > -.06) hand.w[v] = ring(v);
      if (short > 0) { hand.p[3 * v] += Math.sign(hand.p[3 * v]) * Math.SQRT1_2 * short; hand.p[3 * v + 1] -= Math.SQRT1_2 * short; }
    });
    // A cuff is a round tube, not the shape of the arm in it: an oval through its edge.
    for (const side of [1, -1]) {
      const out: V3 = [side * Math.SQRT1_2, Math.SQRT1_2, 0], own = lengths.map((_, v) => v).filter(v => hand.p[3 * v] * side > 0 && lengths[v] < from + .06), rim = own.filter(v => lengths[v] < from + .015);
      const u = (v: number) => hand.p[3 * v] * out[0] + hand.p[3 * v + 1] * out[1], z = (v: number) => hand.p[3 * v + 2], ends = (f: (v: number) => number) => { const all = rim.map(f), low = Math.min(...all), high = Math.max(...all); return [(low + high) / 2, (high - low) / 2]; };
      const [u0, wide] = ends(u), [z0, high] = ends(z);
      for (const v of own) {
        const a = u(v) - u0, b = z(v) - z0, r = Math.hypot(a / wide, b / high), round = 1 + (1 / Math.max(r, .5) - 1) * smooth(from + .055, from + .02, lengths[v]);
        for (let k = 0; k < 2; k++) hand.p[3 * v + k] += out[k] * a * (round - 1);
        hand.p[3 * v + 2] += b * (round - 1);
      }
    }
    // What lay beyond the edge has no area left, but its normals would crease the hem.
    hand.idx = hand.idx.flatMap((_, i, all) => i % 3 || [0, 1, 2].every(k => lengths[all[i + k]] <= from) ? [] : [all[i], all[i + 1], all[i + 2]]);
    return normals(hand);
  };
  const glove = (from: number, cuff: number, wrist: number) => {
    const hand = round(skin(male, undefined, p => down(p) > from - .02 && isArm(p) ? 'glove' : undefined, p => .0024 + cuff * smooth(wrist + .022, wrist, down(p))));
    relax(hand, p => .85 * smooth(.055, .025, Math.abs(down(p) - .55)), 90);
    for (let v = 0; v < hand.mat.length; v++) { const s = Math.sign(hand.p[3 * v]); hand.uv[2 * v] = .5 - .5 * (s * hand.n[3 * v] + hand.n[3 * v + 1]) * Math.SQRT1_2; hand.uv[2 * v + 1] = (down([hand.p[3 * v], hand.p[3 * v + 1], 0]) - .45) / .35; }
    return straight(hand, from);
  };
  // A mechanic's closes over the knitted cuff, a driver's reaches up the sleeve.
  const gloves = glove(.512, .0125, .55), gauntlets = straight(round(glove(.478, .0165, .553)), .478);
  // What of the thumbs lies towards the driver, whose hands never leave the rim, is made like the back of the hand, with a seam around their root.
  const isThumb = [bone('thumbL'), bone('thumbTipL'), bone('thumbMidL'), bone('thumbR'), bone('thumbTipR'), bone('thumbMidR')];
  for (let v = 0; v < gauntlets.mat.length; v++) {
    const own = smooth(.35, .65, gauntlets.w[v].reduce((sum, [b, w]) => sum + (isThumb.includes(b) ? w : 0), 0)), s = Math.sign(gauntlets.p[3 * v]);
    const seen = -.63 * s * gauntlets.n[3 * v] - .54 * gauntlets.n[3 * v + 1] + .56 * gauntlets.n[3 * v + 2];
    gauntlets.uv[2 * v] += own * (.5 - .5 * seen - gauntlets.uv[2 * v]);
  }
  const suit = draped(root, .512), overalls = join(suit, collar(male), shoes(male, 'boot', suit), buckle(male, suit));
  const { yoke, belts } = restraint(male, suit);
  const racer = join(draped(root, .478, p => isArm(p) || p[1] > .98), collar(male), belts);
  // Thinner where the sleeve lies over it.
  const bare = (model: Model, from: number) => skin(model, model === male ? 'face' : 'lady face', p => isArm(p) && down(p) > from ? 'skin' : undefined, p => -.007 * smooth(from + .055, from + .02, down(p)));
  const eyes = (model: Model) => {
    const both = ['l', 'r'].map(s => {
      const eye = skin(model, undefined, () => 'eye', undefined, [`helper-${s}-eye`]), n = eye.p.length / 3, middle: V3 = [0, 0, 0];
      let front = -Infinity, big = 0;
      for (let v = 0; v < n; v++) for (let k = 0; k < 3; k++) middle[k] += eye.p[3 * v + k] / n;
      for (let v = 0; v < n; v++) { front = Math.max(front, eye.p[3 * v + 2]); big = Math.max(big, Math.abs(eye.p[3 * v] - middle[0])); }
      for (let v = 0; v < n; v++) { eye.uv[2 * v] = .5 + .5 * (eye.p[3 * v] - middle[0]) / big; eye.uv[2 * v + 1] = .5 + .5 * (eye.p[3 * v + 1] - middle[1]) / big; }
      return eye;
    });
    return join(...both);
  };
  const face = (model: Model) => join(skin(model, model === male ? 'face' : 'lady face', p => p[1] > (model === male ? 1.4 : 1.43 + .012 * smooth(.02, .06, p[2])) + .06 * smooth(0, -.04, p[2]) && Math.abs(p[0]) < (p[1] > 1.52 ? .125 : model === male ? .082 : .1) ? 'skin' : undefined, p => -(.005 + .012 * smooth(0, -.04, p[2])) * smooth(1.5, 1.46, p[1])), eyes(model));
  const tee = relax(garment(male, root, 'male_casualsuit06', 'tee', (_, [, v]) => v > .585 ? 'shirt' : 'trousers'), loose);
  const inner = (u: number, v: number) => (u > .57 && u < .71 && v > .69) || (u > .83 && v > .43 && v < .77) || (u < .17 && v > .78 && v < .92) || (u > .6 && u < .82 && v > .36 && v < .435);
  const coat = relax(garment(male, root, 'male_casualsuit05', 'jacket', (p, [u, v]) => p[1] < .84 || (u < .545 && v < .46) ? 'jeans' : inner(u, v) ? 'shirt' : 'jacket'), loose);
  const lady = relax(garment(female, root, 'female_casualsuit01', 'lady', (_, [u, v]) => v > .6 || (u > .72 && v < .45) ? 'shirt' : 'jeans'), loose);
  // The outline of the cropped hair is in the picture of its maker only.
  const cropped = readAlpha(`${root}/sys/hair/short04/short04_diffuse.png`);
  const hair = (name: string, model: Model) => { const h = garment(model, root, name, 'hair', (_, [u, v]) => name === 'short04' && cropped(u, 1 - v) < .5 ? undefined : 'hair'); h.w = h.w.map(() => [[bone('head'), 1]]); return h; };
  const { cap, headset } = headgear(male);
  return {
    overalls, gloves, gauntlets, helmet: join(helmet(male), hood(male), radio(male, suit)), racer, yoke: join(yoke, hood(male)),
    head: tuck(face(male), tee, .009), hands: bare(male, .5), tee: join(tee, bare(male, .135), shoes(male, 'shoe', tee)), jacket: join(coat, bare(male, .5), shoes(male, 'shoe', coat)),
    ladyHead: tuck(face(female), lady, .009), lady: join(lady, bare(female, .125), shoes(female, 'shoe', lady)),
    hairShort: hair('short02', male), hairCrop: hair('short04', male), hairBob: hair('bob01', female), hairTail: hair('ponytail01', female),
    cap, headset, poncho: poncho(male), umbrella: umbrella(male), bag: bag(male), scarf: scarf(male), phone: phone(male), flag: flag(male),
  };
}

/** Which half of a bending limb a vertex belongs to: 1 to 4 left elbow, right elbow, left knee, right knee; + 4 beyond the joint. 0: none. */
function crease(p: V3, w: [number, number][], cloth: boolean) {
  const has = (...names: string[]) => w.reduce((s, [b, share]) => s + (names.includes(BONES[b].name) ? share : 0), 0);
  for (const [i, s] of (['L', 'R'] as const).entries()) {
    if (has(`upperArmRoot${s}`, `upperArm${s}`, `foreArm${s}`, `foreArmEnd${s}`) > .7) { const d = down(p) - .29; if (Math.abs(d) < .2 && !(cloth && p[2] < -.03)) return 1 + i + (d > 0 ? 4 : 0); }
    if (has(`thighRoot${s}`, `thigh${s}`, `shin${s}`) > .7) { const d = .49 - p[1]; if (Math.abs(d) < .3 && !(cloth && p[2] > .03)) return 3 + i + (d > 0 ? 4 : 0); }
  }
  return 0;
}
const clamp = (x: number, a = -1, b = 1) => Math.min(b, Math.max(a, x));

if (import.meta.main) {
  const [root, out = 'public/supernova/people/people.bin'] = process.argv.slice(2);
  const parts = assemble(root), vertices: number[] = [], indices: number[] = [], table: Record<string, { first: number; count: number }[]> = {}, sizes: Record<string, number[]> = {}, lists: Record<string, number[][]> = {}, folds: number[] = [], FOLDED = SHEETS.indexOf('fold standing');
  const others: Partial<Record<PartName, PartName[]>> = { overalls: ['gloves', 'helmet'], gloves: ['overalls'], gauntlets: ['racer'], racer: ['yoke', 'gauntlets'], yoke: ['racer'], helmet: ['overalls'], tee: ['head'], jacket: ['head'], lady: ['ladyHead'], head: ['tee'], ladyHead: ['lady'], hairShort: ['head'], hairCrop: ['head'], hairBob: ['ladyHead'], hairTail: ['ladyHead'], cap: ['head'], headset: ['head'], bag: ['tee'] };
  for (const name of PARTS) {
    const piece = parts[name], [close, middle, far] = DETAIL[name], n = piece.p.length / 3;
    const pictures = Array.from({ length: n }, (_, v) => piece.mat[v] + 32 * piece.sheet[v] + 512 * Math.round(piece.uv[2 * v] * 8191) + 512 * 8192 * Math.round(piece.uv[2 * v + 1] * 8191));
    // What counts is how the cloth lies on somebody, not how smooth it was cut.
    const { f } = piece, lying = f ? { ...piece, p: piece.p.map((x, i) => { const v = Math.floor(i / 3), k = i % 3; return x + .5 * (f[12 * v + k] + f[12 * v + 3 + k]); }) } : piece;
    const a = simplify(lying, piece.idx, pictures, close), b = simplify(lying, a.idx, pictures, middle), c = simplify(lying, b.idx, piece.mat, far), d = simplify(lying, c.idx, piece.mat, far * TINY);
    const open = shade(join(piece, ...(others[name] ?? []).map(o => parts[o])), n);
    const order = [a, b, c, d].map(({ idx }) => ordered(idx)), used = [...new Set(order.flat())], first = vertices.length / STRIDE, own = new Map(used.map((v, i) => [v, first + i]));
    for (const v of used) {
      const p: V3 = [piece.p[3 * v], piece.p[3 * v + 1], piece.p[3 * v + 2]], w = [...piece.w[v]].sort((a, b) => b[1] - a[1]), q = p.map((x, k) => Math.round(clamp((x - GRID.middle[k]) / GRID.half) * 32767) & 0xffff);
      const [x, y, z] = [piece.n[3 * v], piece.n[3 * v + 1], piece.n[3 * v + 2]], l = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1, fold = (s: number, t: number) => (1 - Math.abs(t)) * (s < 0 ? -1 : 1);
      const [ox, oy] = z < 0 ? [fold(x / l, y / l), fold(y / l, x / l)] : [x / l, y / l], s16 = (f: number) => Math.round(clamp(f) * 32767) & 0xffff;
      const heavy = [0, 1, 2].map(k => Math.round(clamp(piece.d[3 * v + k] / GRID.heavy) * 127) & 0xff);
      const shares = w.map(([, s]) => Math.round(s * 255)); shares[0] += 255 - shares.reduce((s, x) => s + x, 0);
      const to = b.gone[v], next = c.gone[to];
      vertices.push(q[0] | q[1] << 16, q[2] | piece.mat[v] << 16 | piece.sheet[v] << 24, heavy[0] | heavy[1] << 8 | heavy[2] << 16 | Math.round(255 * open[v]) << 24, s16(ox) | s16(oy) << 16,
        Math.round(clamp(piece.uv[2 * v], 0, 1) * 65535) | Math.round(clamp(piece.uv[2 * v + 1], 0, 1) * 65535) << 16,
        w.reduce((s, [b], i) => s | b << 6 * i, 0) | crease(p, w, piece.sheet[v] === FOLDED) << 24, shares.reduce((s, x, i) => s | x << 8 * i, 0), own.get(to)! | own.get(next)! << 16);
      if (f) folds.push(...[0, 1, 2, 3].map(k => [0, 1, 2].reduce((s, c) => s | Math.round((clamp(f[12 * v + 3 * k + c] / FOLD) * .5 + .5) * 1023) << 10 * c, 0)), 0, 0, 0, 0);
    }
    lists[name] = order.map(idx => idx.map(i => own.get(i)!));
    sizes[name] = [piece.idx.length / 3, ...lists[name].map(t => t.length / 3), used.length];
  }
  // Level by level, what is worn together beside each other: one draw for all of it.
  const together: PartName[] = ['overalls', 'gloves', 'helmet', 'racer', 'gauntlets', 'yoke', 'tee', 'head', 'hairShort', 'hairCrop', 'cap', 'jacket', 'lady', 'ladyHead', 'hairTail', 'hairBob'], order = [...together, ...PARTS.filter(name => !together.includes(name))];
  for (const name of PARTS) table[name] = [];
  for (const level of [0, 1, 2, 3]) for (const name of order) { table[name].push({ first: indices.length, count: lists[name][level].length }); for (const i of lists[name][level]) indices.push(i); }
  // The parts of cloth stand first: how each of their vertices lies in the four poses comes after all vertices, in the same order.
  if (CLOTH.some((name, i) => PARTS[i] !== name)) throw Error('Cloth must stand first');
  const count = vertices.length / STRIDE; vertices.push(...folds);
  if (count > 65536) throw Error('Too many vertices for 16 bits');
  if (indices.length % 2) indices.push(0);
  const head = new TextEncoder().encode(JSON.stringify({ vertices: count, folds: folds.length / STRIDE, indices: indices.length, parts: table })), pad = -head.length & 3;
  const bytes = new Uint8Array(4 + head.length + pad + vertices.length * 4 + indices.length * 2);
  new DataView(bytes.buffer).setUint32(0, head.length + pad, true);
  bytes.set(head, 4); bytes.fill(32, 4 + head.length, 4 + head.length + pad);
  bytes.set(new Uint8Array(Int32Array.from(vertices, x => x | 0).buffer), 4 + head.length + pad);
  bytes.set(new Uint8Array(Uint16Array.from(indices).buffer), 4 + head.length + pad + vertices.length * 4);
  const packed = gzipSync(bytes, { level: 9 });
  writeFileSync(out, packed);
  console.table(Object.fromEntries(Object.entries(sizes).map(([name, [all, a, b, c, d, v]]) => [name, { source: all, close: a, middle: b, far: c, tiny: d, vertices: v }])));
  console.log(`${count} vertices, ${Math.floor(indices.length / 3)} triangles, ${(packed.length / 1024).toFixed(0)} KB, materials ${MATERIALS.length}, bones ${BONES.length}`);
}

