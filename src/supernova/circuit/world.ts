import { Color, Mesh, type Group } from 'three';
import type { BuiltTrack } from '../../core/types';
import { Rng } from '../../render/core/canvas';
import type { SceneryContext } from '../../render/track/context';
import { buildLandmarks } from '../../render/track/landmarks';
import type { TrackFrame } from '../../render/track/trackFrame';
import { indexAtS, inRangeS, signedDeltaS, wrapS } from '../../track/loop';
import { PIT_BOX_ROW_HALF } from '../../track/pit';
import { poseAt } from '../../track/project';
import { fillRow, type Seat } from '../people/crowd';
import type { Part } from '../contract';
import { Batch, frame, type Laid, type Point } from './geometry';
import { OPENING, PAD, type Place } from './furniture';
import type { Ground } from './ground';
import { climateOf, TILES } from './landMaps';
import { buildQuays } from './quays';
import { PAINT, raceDetails, type Crew } from './racing';
import { kerbRise } from './route';
import { HOARDING, hoardings, inscribe, signsOf } from './signs';
import { siteOf } from './site';
import { APRON, tyreWalls, tyreWork } from './trackside';
import { tunnelShell } from './tunnel';
import { besideTrack, cutEdges } from './verge';

// Keep the shapes of the WebGL landmarks and tunnel tubes, not their materials. The land over a tunnel is ours: tunnel.ts.
function scenery(group: Group): Part[] {
  const parts: Part[] = [];
  group.updateMatrixWorld(true);
  group.traverse(node => {
    if (!(node instanceof Mesh) || node.material.name === 'tunnel-floor' || /^tunnel:(cover|portal)/.test(node.name)) return;
    const material = node.material;
    const lamp = /glow|light/.test(material.name);
    const glass = /windows|glass|towers/.test(node.name);
    const geometry = node.geometry.applyMatrix4(node.matrixWorld);
    // The WebGL edition paints the light in a tunnel onto its walls. Here they are concrete.
    const inner = material.name === 'tunnel-inner';
    parts.push({ name: `${group.name}-${parts.length}-${node.name}`, geometry,
      color: inner ? 0x7d776b : material.color.getHex(), roughness: glass ? .21 : material.roughness ?? .85, metalness: material.metalness,
      finish: lamp ? 'lamp' : glass ? 'glass' : inner ? 'barrier' : undefined });
  });
  return parts;
}

/**
 * The road is laid in strips side by side: two triangles over its whole width leave the lap's own height by up to 40 mm where a
 * steep road bends. Metres from the middle, on a road that reaches `half` metres to each side: those along its edges, under the
 * painted line, are the narrowest.
 */
const strips = (half: number) => [-half, ...[-1, -.6, -.2, .2, .6, 1].map(u => u * (half - .5)), half];

/** The kerbs of these circuits are not red and white (0): red and yellow 1, green and white 2. See kerb() in wgsl/road.wgsl. */
const KERB_PAINT: Record<string, number> = { spa: 1, jeddah: 2 };
/** Circuits with a hump behind the kerbs of their tightest corners, and its cross-section: metres from the inner edge, and up. */
const SAUSAGES = new Set(['monza', 'spielberg', 'singapore', 'suzuka', 'mexico-city', 'hungaroring', 'barcelona', 'madrid']);
const HUMP = [[0, 0], [.05, .05], [.14, .085], [.24, .085], [.33, .05], [.38, 0]] as const;
/** Weathered zinc, as wgsl/barriers.wgsl knows it from paint. */
const GALVANISED = 0xa9aeb0;

function pavement(t: BuiltTrack, f: TrackFrame, racing: boolean, height: Ground['heightAt'], bays: readonly Place[] = [], seats: readonly Seat[] = []): Part[] {
  const road = new Batch('Asphalt', 0x50545a, .86, 'asphalt');
  const pit = new Batch('Asphalt', 0x65686b, .82, 'asphalt');
  const edge = new Batch('Edge paint', 0xf2f1e6, .65, 'roadPaint');
  const apron = new Batch('Painted runoff', APRON[t.def.biome], .7, 'roadPaint');
  const stripes = [new Batch('Red kerbs', 0xdd2436, .65, 'kerb'), new Batch('White kerbs', 0xf7f5ed, .65, 'kerb')];
  const { verge: soil, tiles: [ground] } = climateOf(t.def);
  const verge = new Batch('Verges', new Color(...soil).getHex(), .97, ground === TILES.sand ? 'sand' : 'grass');
  const gravel = new Batch('Gravel traps', 0x837a6c, .96, 'gravelBed');
  const runoff = new Batch('Paved runoff', 0x575961, .86, 'asphalt');
  const wall = new Batch('Concrete barriers', 0xaeada8, .82, 'barrier');
  const wire = new Batch('Wire mesh', 0x505760, .51, 'meshFence', .55);
  const signs = signsOf(t.def.id, t.spacing), boards = new Map(signs.colours.map(colour => [colour, new Batch('Hoardings', colour, .45, 'hoarding')]));
  // Galvanised, and where the circuit does so, painted in stretches.
  const rails = [GALVANISED, ...signs.rails.flatMap(colour => [colour, GALVANISED])].map(colour => new Batch('Guard rails', colour, .5, 'guardRail'));
  const posts = new Batch('Rail posts', 0x9a9fa0, .7);
  const steel = new Batch('Fencing and bridge', 0x414c56, .43, undefined, .5);
  const at = (i: number, l: number, h = 0): Point => [t.px[i] + l * t.rx[i], t.py[i] + h, t.pz[i] + l * t.rz[i]];
  const hump = new Batch('Sausage kerbs', 0xd99a10, .6), humps = SAUSAGES.has(t.def.id) ? new Map<number, number>() : undefined;
  if (humps) for (const { apexS, minSpeed, direction } of t.corners) if (minSpeed < 36) for (let d = -4; d <= 4; d++) humps.set((indexAtS(t, apexS) + d + t.count) % t.count, direction);
  const work = tyreWork(t), cut = cutEdges(t);
  const tyres = tyreWalls(t, f, (i, side) => !(side === f.pitSign && f.inPit[i]));
  // Barriers reach down to the ground behind them, over a quay or a steep bank as a wall.
  const foot = (i: number, l: number) => t.deck[i] ? -.68
    : Math.min(-.6, ...[1.5, 3.5].map(d => { const [x, , z] = at(i, l + Math.sign(l) * d); return height(x, z) - t.py[i] - .5; }));
  // Where the barrier opens for a recovery vehicle, between samples i and i + 1.
  const opens = (i: number, side: number) => bays.some(bay => { const from = signedDeltaS(t, bay.s, t.s[i]); return bay.side === side && from > OPENING[0] - .7 && from + t.spacing < OPENING[1] + .7; });
  // Not where cars are stopped by tyres, nor beside the pit lane. In a town the walls are full of them.
  const along = (side: 1 | -1) => {
    const back = side > 0 ? tyres.set.right : tyres.set.left, wall = side > 0 ? f.barrierR : f.barrierL;
    return hoardings(signs, t.count, t.spacing, side, t.def.street ? .72 : .42, i => {
      const j = (i + 1) % t.count;
      return back[i] || back[j] || opens(i, side) || (side === f.pitSign && (f.inPit[i] || f.inPit[j])) ? 0 : 1 - side * wall[i] * t.curvature[i];
    });
  };
  // Before spectators stands a fence.
  const watched = [new Uint8Array(t.count), new Uint8Array(t.count)];
  for (let k = 0; k < seats.length; k += 23) {
    const { index, lateral } = f.nearest(seats[k].x, seats[k].z);
    if (Math.abs(lateral) < f.barrierAt(index, lateral) + 45) for (let d = -5; d <= 5; d++) watched[+(lateral > 0)][(index + d + t.count) % t.count] = 1;
  }
  const hung = { left: along(-1), right: along(1) };
  for (let i = 0; i < t.count; i++) {
    const j = (i + 1) % t.count;
    const a = t.halfWidth[i], b = t.halfWidth[j];
    const s = t.s[i], end = j === 0 ? t.length : t.s[j];
    // On the road: metres from the racing line, along the lap, from the middle. The two ends of a stretch are samples i and j.
    const lane = (k: number, l: number, h = 0): Laid => ({ p: at(k, l, h), u: l - t.racingLine[k], v: k === i ? s : end });
    const tar = (k: number, l: number): Laid => ({ ...lane(k, l), state: [l, t.halfWidth[k], work[k]] });
    const near = strips(a), far = strips(b);
    for (let k = 1; k < near.length; k++) road.lay(tar(i, near[k - 1]), tar(i, near[k]), tar(j, far[k]), tar(j, far[k - 1]));
    if (t.deck[i]) steel.quad(at(i, -a, -.55), at(j, -b, -.55), at(j, b, -.55), at(i, a, -.55));
    for (const side of [-1, 1]) {
      const kerb = side > 0 ? t.kerbRight : t.kerbLeft;
      const barrier = side > 0 ? f.barrierR : f.barrierL;
      const w = kerb[i], v = kerb[j];
      const strip = (m: Batch, p: Point, q: Point, r: Point, s: Point) => {
        if (side === 1) m.quad(p, q, r, s); else m.quad(q, p, s, r);
      };
      const lay = (m: Batch, p: Laid, q: Laid, r: Laid, s: Laid) => {
        if (side === 1) m.lay(p, q, r, s); else m.lay(q, p, s, r);
      };
      const beside = besideTrack(t, f, i, side, racing), pitSide = beside === 'pit';
      if (!pitSide || f.pitStraight[i] || i % 3 === 0) {
        lay(edge, lane(i, side * (a - .32), PAINT), lane(i, side * (a - .14), PAINT),
          lane(j, side * (b - .14), PAINT), lane(j, side * (b - .32), PAINT));
      }
      if (w || v) {
        const paint = stripes[(i >> 1) % 2];
        // Metres from the tarmac, the width of the kerb and what it is painted with.
        const beside = (k: number, u: number): Laid => {
          const wide = k === i ? w : v;
          return { p: at(k, side * (t.halfWidth[k] + wide * u), kerbRise(wide * u, wide)), u: wide * u, v: k === i ? s : end, state: [wide, KERB_PAINT[t.def.id] ?? 0, 0] };
        };
        const mid = beside(i, .35), next = beside(j, .35);
        const taper = (p: Laid, q: Laid, r: Laid, s: Laid) => {
          if (!w) side > 0 ? paint.lay(p, r, s) : paint.lay(p, s, r);
          else if (!v) side > 0 ? paint.lay(p, q, r) : paint.lay(q, p, r);
          else lay(paint, p, q, r, s);
        };
        taper(beside(i, 0), mid, next, beside(j, 0));
        taper(mid, beside(i, 1), beside(j, 1), next);
      }
      if (humps?.has(i) && humps.has(j) && w && v && side === humps.get(i)) {
        // The sausage behind the kerb of a tight apex.
        const over = (k: number, u: number): Point => { const [off, h] = HUMP[u]; return at(k, side * (t.halfWidth[k] + (k === i ? w : v) + .3 + off), h); };
        for (let u = 0; u + 1 < HUMP.length; u++) strip(hump, over(i, u), over(i, u + 1), over(j, u + 1), over(j, u));
      }
      const set = side > 0 ? tyres.set.right : tyres.set.left;
      const left = side * (barrier[i] + set[i]), right = side * (barrier[j] + set[j]);
      const surface = { pit, gravel, runoff, verge }[beside];
      // Behind a kerb on paved ground lies a painted band.
      const band = surface === runoff && w && v && Math.min(barrier[i] - a - w, barrier[j] - b - v) > 4 ? 1.6 : 0;
      if (band) lay(apron, lane(i, side * (a + w)), lane(i, side * (a + w + band)), lane(j, side * (b + v + band)), lane(j, side * (b + v)));
      const corners = [at(i, side * (a + w + band)), at(i, left), at(j, right), at(j, side * (b + v + band))] as const;
      if (surface === gravel || surface === verge) {
        // Metres from the tarmac or its kerb, and along the lap.
        const [near, out, next, back] = corners, reach = Math.abs(left) - a - w, onward = Math.abs(right) - b - v;
        if (surface === gravel) lay(gravel, { p: near, u: 0, v: s }, { p: out, u: reach, v: s }, { p: next, u: onward, v: end }, { p: back, u: 0, v: end });
        else {
          // How much cars wear it down, from the road to 3 m beside it, and -1 at the foot of the barrier, where no mower gets.
          const cuts = side > 0 ? cut.right : cut.left, row = (k: number, a: Point, b: Point, wide: number, v: number) =>
            [0, Math.min(3, wide / 2), Math.max(wide / 2, wide - .7), wide].map((u, n): Laid => ({ p: a.map((x, c) => x + (b[c] - x) * u / Math.max(wide, .01)) as Point, u, v, wear: [cuts[k], cuts[k], 0, -1][n] }));
          const here = row(i, near, out, reach, s), there = row(j, back, next, onward, end);
          for (let n = 1; n < 4; n++) lay(verge, here[n - 1], here[n], there[n], there[n - 1]);
        }
      } else strip(surface, ...corners);
      if (pitSide && Math.abs(signedDeltaS(t, t.pit.box, t.s[i] + t.spacing / 2)) < PIT_BOX_ROW_HALF) continue;
      const fence = (m: Batch, lo: number, hi: number) =>
        strip(m, at(i, left, lo), at(i, left, hi), at(j, right, hi), at(j, right, lo));
      // The same, and it knows its place: along the lap and above the road.
      const post = (k: number, h: number): Laid => ({ p: at(k, k === i ? left : right, h), u: k === i ? s : end, v: h });
      const upright = (m: Batch, lo: number, hi: number, next = lo) => lay(m, post(i, lo), post(i, hi), post(j, hi), post(j, next));
      upright(wall, foot(i, left), 0, foot(j, right));
      if (opens(i, side)) {
        // The last sheet at either end is bent back.
        for (const [k, way, l] of [[i, -1, left], [j, 1, right]] as const) if (!opens((i + way + t.count) % t.count, side)) {
          const tip = (h: number): Laid => ({ p: [t.px[k] + (l + side * .45) * t.rx[k] - way * .7 * t.tx[k], t.py[k] + h, t.pz[k] + (l + side * .45) * t.rz[k] - way * .7 * t.tz[k]], u: t.s[k] + .7, v: h });
          const root = (h: number): Laid => ({ p: at(k, l, h), u: t.s[k], v: h });
          rails[0].lay(root(0), root(1.13), tip(1.13), tip(0));
        }
        continue;
      }
      const fenced = t.def.street || f.inPit[i] || t.deck[i] || f.pitStraight[i] || watched[+(side > 0)][i];
      upright(t.def.street ? wall : rails[(i / 16 | 0) % rails.length], 0, 1.13);
      // Posts of folded steel, behind it.
      if (!t.def.street && i % 2 === 0) {
        const [root, flange] = [at(i, left + side * .02, -.4), at(i, left + side * .12, -.4)], along = [t.tx[i] * .06, 0, t.tz[i] * .06];
        const up = ([x, y, z]: Point): Point => [x, y + 1.46, z], onward = ([x, y, z]: Point): Point => [x + along[0], y, z + along[2]];
        strip(posts, root, flange, up(flange), up(root));
        strip(posts, flange, onward(flange), up(onward(flange)), up(flange));
      }
      const board = (side > 0 ? hung.right : hung.left)[i];
      if (board) {
        const { low, high, out } = HOARDING, { u, v } = board, sheet = boards.get(board.colour)!;
        const place = (k: number, off: number, h: number, up: number): Laid => ({ p: at(k, (k === i ? left : right) - side * off, h), u: u[k === i ? 0 : 1], v: v[up] });
        lay(sheet, place(i, out, low, 1), place(i, out, low + high, 0), place(j, out, low + high, 0), place(j, out, low, 1));
        lay(sheet, place(i, out, low + high, 0), place(i, 0, low + high, 0), place(j, 0, low + high, 0), place(j, out, low + high, 0));
      }
      if (fenced) {
        fence(steel, 1.13, 1.19);
        upright(wire, 1.19, 3.23);
        for (let k = 1; k <= 3; k++) fence(steel, 1.19 + k * .68, 1.19 + k * .68 + .024);
        if (i % 2 === 0) {
          const top = at(i, left, 3.25);
          steel.beam(at(i, left, 1.1), top, .08);
          steel.beam(top, at(i, left - side * .46, 3.67), .07);
        }
      }
    }
  }
  // Gravel for the vehicle to stand on and to drive out over.
  for (const bay of bays) for (let i = indexAtS(t, wrapS(t, bay.s - 5)), end = indexAtS(t, wrapS(t, bay.s + 18)); i !== end; i = (i + 1) % t.count) {
    const j = (i + 1) % t.count, wall = bay.side > 0 ? f.barrierR : f.barrierL;
    const on = (k: number, off: number): Laid => {
      const [x, , z] = at(k, bay.side * (wall[k] + off));
      return { p: [x, off ? height(x, z) + PAD : t.py[k] + .01, z], u: 6 + off, v: k === i ? t.s[i] : t.s[i] + t.spacing };
    };
    for (let k = 0; k < 4; k++) {
      const a = k * 1.35, b = a + 1.35;
      if (bay.side > 0) gravel.lay(on(i, a), on(i, b), on(j, b), on(j, a)); else gravel.lay(on(i, b), on(i, a), on(j, a), on(j, b));
    }
  }
  return [...tyres.parts, ...[road, edge, apron, ...stripes, verge, gravel, runoff, wall, ...rails, posts, ...boards.values(), steel, wire, pit].flatMap(m => {
    m.flush(m === pit ? 'Pit-lane' : undefined);
    return m.parts;
  })];
}

function surroundings(ctx: SceneryContext, ground: Ground, lamps: number[], racing: boolean, floodlit: boolean): Part[] {
  const { track: t, frame: f } = ctx, height = ground.heightAt;
  const metal = new Batch('Steel', 0x35404c, .43, undefined, .48);
  const glass = new Batch('Glazing', 0x335c79, .19, 'glass', .38);
  const { colours: [colour], name } = signsOf(t.def.id, t.spacing), fascia = new Batch('Fascia', colour);
  const white = new Batch('White', 0xeeeae2);
  const light = new Batch('Floodlights', 0xfff3d3, .2, 'lamp');
  // Of a floodlight. Dark while it is off: wgsl/mesh.wgsl lights it at night.
  const lens = new Batch('Lenses', 0x5d6266, .2, 'lamp');
  const all = [metal, glass, fascia, white, light, lens];
  function finish(name: string) { for (const m of all) m.flush(name); }
  const home = poseAt(t, 0, 0);
  const p = frame(home.x, home.z, home.yaw);
  const span = t.halfWidth[0] + 2;
  // Monaco's timing line cuts across the exit ramp. Anchor the post beyond it, not in the merge.
  const support = racing ? (f.pitStraight[0] ? Math.abs(t.pit.wallOffset) : f.barrierAt(0, f.pitSign)) : span;
  const centre = -f.pitSign * (support - span) / 2;
  // A truss on two legs, with a plain board along its middle.
  const ends = [centre - (span + support) / 2, centre + (span + support) / 2], [under, over] = [home.y + 6.16, home.y + 7.4];
  for (const u of ends) for (const du of [-.2, .2]) for (const v of [-.5, .5]) {
    metal.beam(p(u + du, home.y - .5, v), p(u + du, over, v), .11);
    if (du > 0) for (let k = 0; k < 6; k++) metal.beam(p(u - du, home.y + k * 1.03, v), p(u + du, home.y + (k + 1) * 1.03, v), .06);
    if (v > 0) for (let k = 0; k < 6; k++) metal.beam(p(u + du, home.y + k * 1.03, k % 2 ? v : -v), p(u + du, home.y + (k + 1) * 1.03, k % 2 ? -v : v), .06);
  }
  const bays = Math.round((ends[1] - ends[0]) / 1.3), bay = (k: number) => ends[0] + (ends[1] - ends[0]) * k / bays;
  for (const v of [-.5, .5]) {
    for (const y of [under, over]) metal.beam(p(ends[0], y, v), p(ends[1], y, v), .12);
    for (let k = 0; k < bays; k++) metal.beam(p(bay(k), k % 2 ? over : under, v), p(bay(k + 1), k % 2 ? under : over, v), .07);
  }
  for (let k = 0; k <= bays; k++) for (const y of [under, over]) metal.beam(p(bay(k), y, -.5), p(bay(k), y, .5), .07);
  fascia.box(...p(centre, home.y + 6.78, 0), span + support - .6, .74, 1.16, home.yaw);
  white.box(...p(centre, home.y + 6.38, 0), span + support - .6, .06, 1.18, home.yaw);
  // The name of the circuit over the line, for those who come and those who have passed.
  for (const way of [-1, 1]) inscribe(white, name, .46, (right, up) => p(way * right, home.y + 6.55 + up, way * .587), 2 * span - 1);
  for (let i = -2; i <= 2; i++) {
    metal.box(...p(i * .8, home.y + 5.6, 0), .72, .94, .46, home.yaw);
    light.box(...p(i * .8, home.y + 5.6, -.25), .4, .34, .08, home.yaw);
  }
  if (!racing) for (let i = 0; i < 40; i++) {
    const step = t.halfWidth[0] / 20;
    white.box(...p((i - 19.5) * step, home.y, i % 2 * .28), step, 2 * PAINT, .28, home.yaw);
  }
  finish('Timing-gantry');
  if (!racing) for (let i = 0; i < 22; i++) {
    const { x, y, z, yaw } = poseAt(t, -8 - 8 * i, (i % 2 ? 1 : -1) * 2.4);
    const q = frame(x, z, yaw);
    white.box(x, y, z, 2.9, 2 * PAINT, .15, yaw);
    for (const side of [-1, 1]) white.beam(q(side * 1.4, y, 0), q(side * 1.4, y, -.85), .1, 2 * PAINT);
    finish(`Grid-${i + 1}`);
  }
  const garages = (i: number, side: number, room = 6) => racing && side === f.pitSign && Math.abs(signedDeltaS(t, t.pit.box, t.s[i])) < PIT_BOX_ROW_HALF + room;
  const decks = [...t.deck.keys()].filter(i => t.deck[i]);
  /** Where a mast can stand beside sample i: its distance from the middle of the road, 0 if nowhere. */
  function mastAt(i: number, side: number) {
    const off = (side === 1 ? f.barrierR[i] : f.barrierL[i]) + (t.deck[i] ? .15 : .5), x = t.px[i] + side * off * t.rx[i], z = t.pz[i] + side * off * t.rz[i];
    if (ctx.tunnels.some(r => inRangeS(t, t.s[i], r.s0, r.s1))) return 0;
    // Close to a bridge above it, its head would hang beside the upper road.
    if (decks.some(j => t.py[j] - t.py[i] > 3 && Math.hypot(t.px[j] - x, t.pz[j] - z) < t.halfWidth[j] + 12)) return 0;
    return f.isClearOfOther(x, z, .5, i, 60) ? off : 0;
  }
  function mast(name: string, i: number, side: number, off: number) {
    const y = t.py[i], yaw = Math.atan2(t.tx[i], t.tz[i]);
    const at = frame(t.px[i], t.pz[i], yaw);
    const base = at(-side * off, y, 0), top = at(-side * off, y + 13, 0), bulb = at(-side * (off - 2.5), y + 12.4, 0);
    // It stands on the roof of the garages, and on a bridge it is bolted to the barrier.
    metal.beam([base[0], garages(i, side, 0) ? y + 8 : t.deck[i] ? y - .5 : Math.min(y, height(base[0], base[2])), base[2]], top, .24);
    metal.beam(top, bulb, .19);
    metal.box(...bulb, 1.9, .55, 4.5, yaw);
    bulb[1] -= .31;
    lens.box(...bulb, 1.65, .18, 4.16, yaw);
    lamps.push(...bulb);
    finish(name);
  }
  // The masts of the floodlights stand 21 samples apart, on both sides in turn. Where one has no room, or would stand too far off to
  // light the road, the next best place takes it, so that no part of the lap lies dark.
  if (floodlit) for (let slot = 0; slot < t.count; slot += 21) {
    const places = [0, 3, -3, 6, -6, 9, -9, 12, -12].flatMap(d => [1, -1].map(turn => {
      const i = (slot + d + t.count) % t.count, side = slot % 2 ? -turn : turn;
      return { i, side, off: garages(i, side) ? 0 : mastAt(i, side) };
    })).filter(({ off }) => off);
    const place = places.find(({ off }) => off < 26) ?? places[0];
    if (!place) continue;
    const { i, side, off } = place, name = `Mast-${slot / 21 + 1}`;
    mast(name, i, side, off);
    // From the far side of a wide road it does not reach the pit lane. Every second one has a partner there.
    if (!racing || slot % 2 || side === f.pitSign || !f.inPit[i] || off + Math.abs(f.pitLane[i]) < 26.5) continue;
    const beyond = mastAt(i, f.pitSign);
    if (beyond) mast(`${name}-pit`, i, f.pitSign, beyond);
  }
  for (let i = 0; i < t.count; i += 3) {
    if (t.deck[i] || ctx.tunnels.some(r => inRangeS(t, t.s[i], r.s0, r.s1))) continue;
    const side = i % 2 === 0 ? 1 : -1;
    const wall = side === 1 ? f.barrierR[i] : f.barrierL[i];
    const yaw = Math.atan2(t.tx[i], t.tz[i]);
    const at = frame(t.px[i], t.pz[i], yaw);
    const y = t.py[i];
    if (garages(i, side)) continue;
    if (f.garage[i] && side === t.pit.side) {
      if (racing) continue;
      const off = -side * (wall + 5);
      const length = t.spacing * 5.8;
      metal.box(...at(off, y + 1.7, 0), 9, 6, length, yaw);
      glass.box(...at(off, y + 6.25, 0), 9.4, 3.1, length, yaw);
      white.box(...at(off, y + 7.95, 0), 12, .4, length, yaw);
      fascia.box(...at(off + 5 * side, y + 4.62, 0), 1.5, .56, length, yaw);
      light.box(...at(off + 5 * side, y + 4.2, 0), .45, .18, length - 1, yaw);
      finish(`Pit-bay-${i}`);
    }
  }
  return all.flatMap(m => m.parts);
}

/**
 * `race`: the pit lane, boxes and trackside of a race; `practice`: the practice page's open circuit.
 * `seats` takes the places in the grandstands that are landmarks. The others belong to the town: city/stands.ts.
 * `floodlit`: masts stand along the lap, and `lamps` takes the places of their lenses. `crews`: whose name stands over which garage,
 * `bays`: where the barrier opens for a recovery vehicle.
 */
export function buildWorld(track: BuiltTrack, use: 'race' | 'practice', ground: Ground, lamps: number[] = [], seats: Seat[] = [], teamColors: string[] = [], floodlit = true, { crews, bays }: { crews?: readonly Crew[]; bays?: readonly Place[] } = {}): Part[] {
  const luck = new Rng(Math.round(track.length) + 29);
  const { ctx, plan } = siteOf(track, teamColors, (from, to, yaw) => fillRow(seats, from, to, yaw, () => luck.next()));
  const landmarks = buildLandmarks(ctx, plan, ground.heightAt);
  const racing = use === 'race';
  return [...scenery(landmarks), ...ctx.tunnels.flatMap(span => tunnelShell(ctx, ground, span)), ...buildQuays(ground),
    ...pavement(track, ctx.frame, racing, ground.heightAt, bays, seats), ...surroundings(ctx, ground, lamps, racing, floodlit), ...(racing ? raceDetails(ctx, crews) : [])];
}
