/**
 * Makes the people of the game from the CC0 assets of MakeHuman and shapes built here: public/supernova/people/people.bin.
 *   bun run tools/people/build.ts <folder with the assets> [out]
 * README.md says which files the folder needs. sheets.py makes the pictures.
 */
import { writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { BONES } from '../../src/supernova/people/bones';
import { DETAIL, GRID, PARTS, STRIDE, type PartName } from '../../src/supernova/people/format';
import { MATERIALS } from '../../src/supernova/people/materials';
import { REST, JOINTS, type Joint } from '../../src/supernova/people/skeleton';
import { add, bone, len, mul, sub, unit } from './body';
import type { V3 } from './makehuman';
import { empty, garment, join, lead, loft, normals, outwards, person, skin, smooth, type Model, type Piece } from './pieces';
import { shade } from './shade';
import { simplify } from './simplify';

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
const SHELL = [
  [-.134, .086, .09, .08], [-.12, .103, .126, .101], [-.08, .1165, .149, .124], [-.03, .1225, .147, .139], [.01, .124, .14, .145],
  [.05, .12, .129, .14], [.085, .1045, .108, .121], [.112, .078, .08, .09], [.129, .044, .046, .052], [.135, .004, .004, .004],
];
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
  const rows = between(22, 0, 1).map(t => -.134 + .269 * (1 - Math.cos(Math.PI * t)) / 2);
  const hull = outwards(loft(model, rows.map(y => around(40, a => onShell(a, y))), 'shell', 'head', { caps: [false, true] }), fromHelmet);
  const lip = outwards(loft(model, [around(32, a => onShell(a, -.134)), around(32, a => add(onShell(a, -.134, -.012), [0, .004, 0])), around(32, a => add(onShell(a, -.12, -.03), [0, .03, 0]))], 'gasket', 'head'), p => [p[0] * 3, p[1] + .1, p[2] * 3]);
  // the visor bows down at the sides to its hinges
  const low = (a: number) => -.056 + .02 * (a / 1.4) ** 2, high = (a: number) => .052 - .018 * (a / 1.4) ** 2, wide = 1.42;
  const band = (from: (a: number) => number, to: (a: number) => number, n: number, lift: number, mat: 'visor' | 'gasket', w = wide) =>
    outwards(loft(model, between(n, 0, 1).map(t => between(26, -w, w).map(a => onShell(a, from(a) + (to(a) - from(a)) * t, lift))), mat, 'head', { open: true }), fromHelmet);
  const visor = band(low, high, 8, .0042, 'visor');
  const seals = [band(a => low(a) - .007, a => low(a) + .001, 1, .0046, 'gasket'), band(a => high(a) - .001, a => high(a) + .008, 1, .0046, 'gasket')];
  const hinge = [1, -1].map(s => {
    const middle = onShell(s * 1.47, -.006, .004), out: V3 = [s * .995, 0, .1];
    const disc = (r: number, up: number) => around(14, a => add(middle, [-.1 * s * r * Math.cos(a) + out[0] * up, r * Math.sin(a), r * Math.cos(a) + out[2] * up]));
    return outwards(loft(model, [disc(.025, -.004), disc(.024, .004), disc(.02, .0065)], 'plastic', 'head', { caps: [false, true] }), () => [0, middle[1], middle[2]]);
  });
  const slot = (a0: number, a1: number, y0: number, y1: number) => outwards(loft(model, [y0, y1].map(y => between(6, a0, a1).map(a => onShell(a, y, .0012))), 'gasket', 'head', { open: true }), fromHelmet);
  const vents = [slot(-.3, .3, -.101, -.089), slot(.18, .42, .093, .101), slot(-.42, -.18, .093, .101), slot(Math.PI - .45, Math.PI + .45, -.07, -.06)];
  // the radio sits in a cap on each side, below the hinge
  const cups = [1, -1].map(s => {
    const ring = (r: number, lift: number) => around(12, k => onShell(s * (1.72 + r * Math.cos(k) / .125), -.066 + r * 1.15 * Math.sin(k), lift));
    return outwards(loft(model, [ring(.033, -.002), ring(.032, .008), ring(.025, .012)], 'plastic', 'head', { caps: [false, true] }), () => [0, HELMET[1] - .066, 0]);
  });
  return join(hull, lip, visor, ...seals, ...hinge, ...vents, ...cups);
}
const hood = (model: Model) => skin(model, undefined, p => p[1] > 1.425 && p[1] < 1.6 && Math.abs(p[0]) < .1 ? 'hood' : undefined, () => .005);

/** Radio on the belt and its lead up to the helmet. */
function radio(model: Model): Piece {
  const back = reach(skin(model, undefined, p => !isArm(p) && p[1] > .9 && p[1] < 1.5 ? 'suit' : undefined), 0, -.02), at = (x: number, y: number, out: number): V3 => {
    const a = Math.atan2(x, -.13), r = back(a, y) + out;
    return [r * Math.sin(a), y, -.02 + r * Math.cos(a)];
  };
  const box = (y: number, out: number, k: number): V3[] => [[-1, 0], [-.94, 1], [.94, 1], [1, 0]].flatMap(([u, v]) => [add(at(-.062 + u * .034 * k, y, out + v * .026 * k), [0, 0, 0])]);
  const pack = outwards(loft(model, [box(1.0, .018, .9), box(1.004, .018, 1), box(1.098, .018, 1), box(1.102, .018, .9)], 'plastic', 'body', { caps: true }), () => [-.03, 1.05, -.05]);
  const wire = lead(model, [at(-.05, 1.1, .03), at(-.035, 1.18, .028), at(-.03, 1.3, .03), at(-.05, 1.42, .034), [-.085, 1.505, -.095], onShell(-1.95, -.1, .006)], .0042, 'lead',
    p => p[1] > 1.55 ? [['head', 1]] : p[1] > 1.47 ? [['chest', .5], ['neck', .5]] : p[1] > 1.24 ? [['chest', 1]] : p[1] > 1.12 ? [['spine', 1]] : [['pelvis', 1]]);
  return join(pack, wire);
}

/** Pads over the knees, held by two straps. */
function pads(model: Model, suit: Piece): Piece {
  const out: Piece[] = [];
  for (const s of [1, -1]) {
    const leg = reach(suit, s * .095, .005, p => p[0] * s > .005 && p[1] > .3 && p[1] < .7), at = (a: number, y: number, lift: number): V3 => { const r = Math.max(.05, leg(a, y, .35, .03)) + lift; return [s * .095 + r * Math.sin(a), y, .005 + r * Math.cos(a)]; };
    const rows = between(8, .395, .59), wide = 1.12;
    const cup = loft(model, rows.map((y, i) => between(10, -wide, wide).map((a, k) => { const e = Math.min(i, 8 - i) / 1.5, f = Math.min(k, 10 - k) / 1.5; return at(a * (1 - .16 * Math.max(0, 1 - e)), y, .001 + .013 * Math.min(1, e) * Math.min(1, f)); })), 'pad', 'body', { open: true });
    out.push(outwards(cup, p => [s * .095, p[1], .005]));
    for (const y of [.43, .555]) out.push(outwards(loft(model, [y - .013, y + .013].map(h => between(12, wide - .1, 2 * Math.PI - wide + .1).map(a => at(a, h, .003))), 'brace', 'body', { open: true }), p => [s * .095, p[1], .005]));
  }
  return join(...out);
}

/** Stand-up collar over the open neck of the shirt the overalls are made from, and the front behind it closed. */
function collar(model: Model): Piece {
  const ring = (t: number, lift: number) => around(28, a => {
    const front = (1 + Math.cos(a)) / 2, y = 1.482 - .03 * front ** 2 + t * (.046 - .008 * front), r = (.083 - .013 * t) + lift;
    return [r * 1.02 * Math.sin(a), y, -.024 + r * (.98 + .1 * front) * Math.cos(a)];
  });
  const hold = (p: V3): [Parameters<typeof bone>[0], number][] => { const n = smooth(1.46, 1.53, p[1]) * .6; return [['chest', 1 - n], ['neck', n]]; };
  const band = outwards(loft(model, [ring(-.35, .012), ring(0, .003), ring(.5, .002), ring(.94, 0), ring(1, -.003), ring(.94, -.006), ring(.3, -.007)], 'collar', hold), p => [0, p[1], -.02]);
  const front = skin(model, undefined, p => p[1] > 1.27 && p[1] < 1.475 && Math.abs(p[0]) < .11 && p[2] > -.01 ? 'suit' : undefined, p => .009 + .006 * smooth(1.4, 1.46, p[1]));
  return join(band, front);
}

// ---------- things on a head ----------
function headgear(model: Model) {
  const skull = reach(skin(model, undefined, p => p[1] > 1.58 ? 'skin' : undefined), 0, -.012, p => Math.abs(p[0]) < .079);
  const scalp = (a: number, y: number, lift: number): V3 => { const r = skull(a, y, .35, .022) + lift; return [r * Math.sin(a), y, -.012 + r * Math.cos(a)]; };
  const top = 1.786, line = (a: number) => 1.708 + .012 * Math.cos(a);
  const dome = (lift: number, n = 7) => between(n, 0, 1).map(t => around(24, a => {
    const y0 = line(a), h = Math.sin(t * Math.PI / 2), r = skull(a, y0, .35, .022) + lift, k = Math.cos(t * Math.PI / 2) ** .62;
    return [r * k * Math.sin(a), y0 + (top + lift * .8 + .006 - y0) * h, -.012 + r * k * Math.cos(a)];
  }));
  const middle: V3 = [0, 1.7, -.012];
  const crown = outwards(loft(model, dome(.011), 'cap', 'head', { caps: [false, true] }), () => middle);
  const peak = (t: number, up: number) => between(12, -1.05, 1.05).map(a => {
    const q = scalp(a, 1.718, .009), out = t * .074 * Math.cos(a * .82) ** .6;
    return [q[0] * (1 - .12 * t), q[1] - .008 - .02 * t - .014 * t * (a / 1.05) ** 2 + up - .1 * q[0] ** 2 * 6 * t, q[2] + out] as V3;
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

/** Clear film over head, arms and body, for people who sit or stand with their hands in front of them. */
function poncho(model: Model): Piece {
  const body = [[1.5, .1, .1, -.02], [1.475, .15, .118, -.02], [1.44, .215, .135, -.018], [1.38, .262, .155, -.01], [1.25, .3, .195, .01], [1.1, .325, .23, .025], [.95, .34, .25, .03], [.8, .352, .262, .03], [.7, .36, .27, .03]];
  const rings = body.map(([y, w, d, z], r) => around(30, a => { const fold = 1 + .035 * r / 8 * Math.sin(a * 9 + r * .4); return [w * fold * Math.sin(a), y - .02 * Math.cos(a * 2) * (r > 5 ? 1 : 0), z + d * fold * Math.cos(a)]; }));
  const cape = outwards(loft(model, rings, 'poncho', p => { const c = smooth(1.1, 1.3, p[1]), s = smooth(.9, 1.08, p[1]) * (1 - c); return [['chest', c], ['spine', s], ['pelvis', Math.max(0, 1 - c - s)]].filter(([, w]) => +w > .01) as [Parameters<typeof bone>[0], number][]; }), p => [0, p[1], 0]);
  const skull: [number, number, number, number, number][] = [[1.5, .1, .105, .1, -.02], [1.56, .098, .1, .105, -.012], [1.64, .102, .088, .112, -.01], [1.72, .1, .09, .11, -.01], [1.78, .076, .072, .085, -.012], [1.81, .036, .035, .04, -.012]];
  const cover = outwards(loft(model, skull.map(([y, w, f, b, z]) => between(20, 1.0, 2 * Math.PI - 1.0).map(a => [w * Math.sin(a), y + .012 * Math.cos(a), z + (Math.cos(a) > 0 ? f : b) * Math.cos(a)] as V3)), 'poncho', p => p[1] > 1.55 ? [['head', 1]] : [['neck', .5], ['chest', .5]], { open: true }), p => [0, p[1], -.01]);
  return join(cape, cover);
}
/** Held in the right hand: at rest its stick runs through the palm towards the thumb. */
function umbrella(model: Model): Piece {
  const at = (r: number, a: number, up: number): V3 => [-.602 + r * Math.cos(a), .972 + r * Math.sin(a), -.012 + up];
  const n = 24, rows = [[0.002, .86], [.12, .85], [.27, .815], [.41, .752], [.52, .665]];
  const top = outwards(loft(model, rows.map(([r, up]) => Array.from({ length: n }, (_, i) => { const rib = i % 3 === 0 ? 1 : .955; return at(r * (r > .3 ? rib : 1), 2 * Math.PI * i / n, up); })), 'umbrella', 'handR'), () => at(0, 0, .4));
  return join(top, lead(model, [at(0, 0, -.14), at(0, 0, .3), at(0, 0, .88)], .006, 'metal', 'handR', 6, 2), lead(model, [at(0, 0, -.16), at(0, 0, -.05), at(0, 0, .04)], .013, 'plastic', 'handR', 8, 2));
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
export function assemble(root: string): Record<PartName, Piece> {
  const male = person(root, [['caucasian-male-young', .5], ['asian-male-young', .25], ['african-male-young', .25], ['universal-male-young-maxmuscle-averageweight', .25]], [['universal-male-young-averagemuscle-maxweight', .85]]);
  const female = person(root, [['caucasian-female-young', .8]], [['universal-female-young-averagemuscle-maxweight', .75]]);
  const shoes = (model: Model, mat: 'boot' | 'shoe') => ground(garment(model, root, 'shoes04', 'shoe', () => mat));
  const neck = (p: V3) => Math.hypot(p[0], p[2] + .02) < .098 && p[1] > 1.435;
  const suit = garment(male, root, 'male_casualsuit01', 'overalls', p => neck(p) ? undefined : 'suit');
  const overalls = join(suit, collar(male), shoes(male, 'boot'));
  const gloves = skin(male, undefined, p => down(p) > .497 && isArm(p) ? 'glove' : undefined, p => .0022 + .0105 * smooth(.556, .53, down(p)));
  const bare = (model: Model, from: number) => skin(model, model === male ? 'face' : 'lady face', p => isArm(p) && down(p) > from ? 'skin' : undefined);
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
  const face = (model: Model) => join(skin(model, model === male ? 'face' : 'lady face', p => p[1] > 1.4 && Math.abs(p[0]) < .125 ? 'skin' : undefined), eyes(model));
  const tee = garment(male, root, 'male_casualsuit06', 'tee', (_, [, v]) => v > .585 ? 'shirt' : 'trousers');
  const inner = (u: number, v: number) => (u > .57 && u < .71 && v > .69) || (u > .83 && v > .43 && v < .77) || (u < .17 && v > .78 && v < .92) || (u > .6 && u < .82 && v > .36 && v < .435);
  const coat = garment(male, root, 'male_casualsuit05', 'jacket', (_, [u, v]) => u < .545 && v < .46 ? 'jeans' : inner(u, v) ? 'shirt' : 'jacket');
  const lady = garment(female, root, 'female_casualsuit01', 'lady', (_, [u, v]) => v > .6 || (u > .72 && v < .45) ? 'shirt' : 'jeans');
  const hair = (name: string, model: Model) => { const h = garment(model, root, name, 'hair', () => 'hair'); h.w = h.w.map(() => [[bone('head'), 1]]); return h; };
  const { cap, headset } = headgear(male);
  return {
    overalls, gloves, helmet: join(helmet(male), hood(male), radio(male), pads(male, suit)),
    head: face(male), hands: bare(male, .5), tee: join(tee, bare(male, .1), shoes(male, 'shoe')), jacket: join(coat, bare(male, .5), shoes(male, 'shoe')),
    ladyHead: face(female), lady: join(lady, bare(female, .06), shoes(female, 'shoe')),
    hairShort: hair('short02', male), hairCrop: hair('short04', male), hairBob: hair('bob01', female), hairTail: hair('ponytail01', female),
    cap, headset, poncho: poncho(male), umbrella: umbrella(male), bag: bag(male),
  };
}

/** Which half of a bending limb a vertex belongs to: 1 to 4 left elbow, right elbow, left knee, right knee; + 4 beyond the joint. 0: none. */
function crease(p: V3, w: [number, number][]) {
  const has = (...names: string[]) => w.reduce((s, [b, share]) => s + (names.includes(BONES[b].name) ? share : 0), 0);
  for (const [i, s] of (['L', 'R'] as const).entries()) {
    if (has(`upperArmRoot${s}`, `upperArm${s}`, `foreArm${s}`, `foreArmEnd${s}`) > .7) { const d = down(p) - .29; if (Math.abs(d) < .2) return 1 + i + (d > 0 ? 4 : 0); }
    if (has(`thighRoot${s}`, `thigh${s}`, `shin${s}`) > .7) { const d = .49 - p[1]; if (Math.abs(d) < .3) return 3 + i + (d > 0 ? 4 : 0); }
  }
  return 0;
}
const clamp = (x: number, a = -1, b = 1) => Math.min(b, Math.max(a, x));

if (import.meta.main) {
  const [root, out = 'public/supernova/people/people.bin'] = process.argv.slice(2);
  const parts = assemble(root), vertices: number[] = [], indices: number[] = [], table: Record<string, { first: number; count: number }[]> = {}, sizes: Record<string, number[]> = {};
  const others: Partial<Record<PartName, PartName[]>> = { overalls: ['gloves', 'helmet'], gloves: ['overalls'], helmet: ['overalls'], tee: ['head'], jacket: ['head'], lady: ['ladyHead'], head: ['tee'], ladyHead: ['lady'], hairShort: ['head'], hairCrop: ['head'], hairBob: ['ladyHead'], hairTail: ['ladyHead'], cap: ['head'], headset: ['head'], bag: ['tee'] };
  for (const name of PARTS) {
    const piece = parts[name], [close, middle, far] = DETAIL[name], n = piece.p.length / 3;
    const pictures = Array.from({ length: n }, (_, v) => piece.mat[v] + 32 * piece.sheet[v] + 512 * Math.round(piece.uv[2 * v] * 8191) + 512 * 8192 * Math.round(piece.uv[2 * v + 1] * 8191));
    const a = simplify(piece, piece.idx, pictures, close), b = simplify(piece, a.idx, pictures, middle), c = simplify(piece, b.idx, piece.mat, far);
    const open = shade(join(piece, ...(others[name] ?? []).map(o => parts[o])), n);
    const used = [...new Set([...a.idx, ...b.idx, ...c.idx])].sort((x, y) => x - y), first = vertices.length / STRIDE, own = new Map(used.map((v, i) => [v, first + i]));
    for (const v of used) {
      const p: V3 = [piece.p[3 * v], piece.p[3 * v + 1], piece.p[3 * v + 2]], w = piece.w[v], q = p.map((x, k) => Math.round(clamp((x - GRID.middle[k]) / GRID.half) * 32767) & 0xffff);
      const [x, y, z] = [piece.n[3 * v], piece.n[3 * v + 1], piece.n[3 * v + 2]], l = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1, fold = (s: number, t: number) => (1 - Math.abs(t)) * (s < 0 ? -1 : 1);
      const [ox, oy] = z < 0 ? [fold(x / l, y / l), fold(y / l, x / l)] : [x / l, y / l], s16 = (f: number) => Math.round(clamp(f) * 32767) & 0xffff;
      const heavy = [0, 1, 2].map(k => Math.round(clamp(piece.d[3 * v + k] / GRID.heavy) * 127) & 0xff);
      const shares = w.map(([, s]) => Math.round(s * 255)); shares[0] += 255 - shares.reduce((s, x) => s + x, 0);
      const to = b.gone[v], next = c.gone[to];
      vertices.push(q[0] | q[1] << 16, q[2] | piece.mat[v] << 16 | piece.sheet[v] << 24, heavy[0] | heavy[1] << 8 | heavy[2] << 16 | Math.round(255 * open[v]) << 24, s16(ox) | s16(oy) << 16,
        Math.round(clamp(piece.uv[2 * v], 0, 1) * 65535) | Math.round(clamp(piece.uv[2 * v + 1], 0, 1) * 65535) << 16,
        w.reduce((s, [b], i) => s | b << 6 * i, 0) | crease(p, w) << 24, shares.reduce((s, x, i) => s | x << 8 * i, 0), own.get(to)! | own.get(next)! << 16);
    }
    table[name] = [a, b, c].map(({ idx }) => { const start = indices.length; for (const i of idx) indices.push(own.get(i)!); return { first: start, count: idx.length }; });
    sizes[name] = [piece.idx.length / 3, ...table[name].map(t => t.count / 3), used.length];
  }
  if (vertices.length / STRIDE > 65536) throw Error('Too many vertices for 16 bits');
  if (indices.length % 2) indices.push(0);
  const head = new TextEncoder().encode(JSON.stringify({ vertices: vertices.length / STRIDE, indices: indices.length, parts: table })), pad = -head.length & 3;
  const bytes = new Uint8Array(4 + head.length + pad + vertices.length * 4 + indices.length * 2);
  new DataView(bytes.buffer).setUint32(0, head.length + pad, true);
  bytes.set(head, 4); bytes.fill(32, 4 + head.length, 4 + head.length + pad);
  bytes.set(new Uint8Array(Int32Array.from(vertices, x => x | 0).buffer), 4 + head.length + pad);
  bytes.set(new Uint8Array(Uint16Array.from(indices).buffer), 4 + head.length + pad + vertices.length * 4);
  const packed = gzipSync(bytes, { level: 9 });
  writeFileSync(out, packed);
  console.table(Object.fromEntries(Object.entries(sizes).map(([name, [all, a, b, c, v]]) => [name, { source: all, close: a, middle: b, far: c, vertices: v }])));
  console.log(`${vertices.length / STRIDE} vertices, ${indices.length / 3} triangles, ${(packed.length / 1024).toFixed(0)} KB, materials ${MATERIALS.length}, bones ${BONES.length}`);
}
void empty; void len; void mul; void rest;
