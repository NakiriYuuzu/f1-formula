import { Color, Float32BufferAttribute, Mesh, type Group } from 'three';
import type { BuiltTrack } from '../../core/types';
import { Rng } from '../../render/core/canvas';
import type { SceneryContext } from '../../render/track/context';
import { buildLandmarks } from '../../render/track/landmarks';
import type { TrackFrame } from '../../render/track/trackFrame';
import { inRangeS, signedDeltaS } from '../../track/loop';
import { PIT_BOX_ROW_HALF } from '../../track/pit';
import { poseAt } from '../../track/project';
import type { Part } from '../contract';
import { buildCity } from './city';
import { Batch, frame, type Point } from './geometry';
import { CANOPY_FROM, type Ground } from './ground';
import { CLIMATES, TILES } from './landMaps';
import { raceDetails } from './racing';
import { kerbRise } from './route';
import { siteOf, standAt } from './site';
import { tunnelShell } from './tunnel';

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
    parts.push({ name: `${group.name}-${parts.length}-${node.name}`, geometry,
      color: material.color.getHex(), roughness: glass ? .21 : material.roughness ?? .85, metalness: material.metalness,
      finish: lamp ? 'lamp' : glass ? 'glass' : undefined });
  });
  return parts;
}

function pavement(t: BuiltTrack, f: TrackFrame, racing: boolean, height: Ground['heightAt']): Part[] {
  const road = new Batch('Asphalt', 0x50545a, .86, 'asphalt');
  const pit = new Batch('Asphalt', 0x65686b, .82, 'asphalt');
  const roadUV: number[] = [];
  const edge = new Batch('Edge paint', 0xf2f1e6, .65);
  const stripes = [new Batch('Red kerbs', 0xdd2436, .65, 'kerb'), new Batch('White kerbs', 0xf7f5ed, .65, 'kerb')];
  const { verge: soil, tiles: [ground] } = CLIMATES[t.def.biome];
  const verge = new Batch('Verges', new Color(...soil).getHex(), .97, ground === TILES.sand ? 'sand' : 'grass');
  const gravel = new Batch('Gravel traps', 0xa79f8f, .96, 'gravel');
  const besideUV = new Map([[verge, [] as number[]], [gravel, []]]); // metres from the tarmac, metres along the lap
  const runoff = new Batch('Paved runoff', 0x575961, .86, 'asphalt');
  const wall = new Batch('Concrete barriers', 0xa7aeb4, .82, 'barrier');
  const wire = new Batch('Wire mesh', 0x505760, .51, 'meshFence', .55);
  const rail = new Batch('Guard rails', 0xb1bcc0, .34, undefined, .6);
  const accent = new Batch('Barrier panels', t.def.biome === 'desert' ? 0xa63440 : 0x0a5360, .51);
  const steel = new Batch('Fencing and bridge', 0x414c56, .43, undefined, .5);
  const at = (i: number, l: number, h = 0): Point => [t.px[i] + l * t.rx[i], t.py[i] + h, t.pz[i] + l * t.rz[i]];
  // Barriers reach down to the ground behind them, over a quay or a steep bank as a wall.
  const foot = (i: number, l: number) => t.deck[i] ? -.68
    : Math.min(-.6, ...[1.5, 3.5].map(d => { const [x, , z] = at(i, l + Math.sign(l) * d); return height(x, z) - t.py[i] - .5; }));
  for (let i = 0; i < t.count; i++) {
    const j = (i + 1) % t.count;
    const a = t.halfWidth[i], b = t.halfWidth[j];
    road.quad(at(i, -a), at(i, a), at(j, b), at(j, -b));
    const s = t.s[i], end = j === 0 ? t.length : t.s[j];
    roadUV.push(-a - t.racingLine[i], s, a - t.racingLine[i], s, b - t.racingLine[j], end, -b - t.racingLine[j], end);
    if (t.deck[i]) steel.quad(at(i, -a, -.55), at(j, -b, -.55), at(j, b, -.55), at(i, a, -.55));
    for (const side of [-1, 1]) {
      const kerb = side > 0 ? t.kerbRight : t.kerbLeft;
      const surf = side > 0 ? t.runoffSurfaceRight : t.runoffSurfaceLeft;
      const barrier = side > 0 ? f.barrierR : f.barrierL;
      const w = kerb[i], v = kerb[j];
      const strip = (m: Batch, p: Point, q: Point, r: Point, s: Point) => {
        if (side === 1) m.quad(p, q, r, s); else m.quad(q, p, s, r);
      };
      const pitSide = racing && side === f.pitSign && (f.inPit[i] || f.inPit[j]);
      if (!pitSide || f.pitStraight[i] || i % 3 === 0) {
        strip(edge, at(i, side * (a - .32), .009), at(i, side * (a - .14), .009),
          at(j, side * (b - .14), .009), at(j, side * (b - .32), .009));
      }
      if (w || v) {
        const paint = stripes[(i >> 1) % 2];
        const mid = at(i, side * (a + w * .35), kerbRise(w * .35, w));
        const next = at(j, side * (b + v * .35), kerbRise(v * .35, v));
        const taper = (p: Point, q: Point, r: Point, s: Point) => {
          if (!w) side > 0 ? paint.tri(p, r, s) : paint.tri(p, s, r);
          else if (!v) side > 0 ? paint.tri(p, q, r) : paint.tri(q, p, r);
          else strip(paint, p, q, r, s);
        };
        taper(at(i, side * a), mid, next, at(j, side * b));
        taper(mid, at(i, side * (a + w)), at(j, side * (b + v)), next);
      }
      const left = side * barrier[i], right = side * barrier[j];
      const surface = surf[i] === 1 ? gravel : surf[i] === 2 || t.def.street || t.deck[i] ? runoff : verge;
      strip(pitSide ? pit : surface, at(i, side * (a + w)), at(i, left), at(j, right), at(j, side * (b + v)));
      if (!pitSide) {
        const near = [0, s], out = [barrier[i] - a - w, s], next = [barrier[j] - b - v, end], back = [0, end];
        besideUV.get(surface)?.push(...(side === 1 ? [near, out, next, back] : [out, near, back, next]).flat());
      }
      if (pitSide && Math.abs(signedDeltaS(t, t.pit.box, t.s[i] + t.spacing / 2)) < PIT_BOX_ROW_HALF) continue;
      const fence = (m: Batch, lo: number, hi: number, next = lo) =>
        strip(m, at(i, left, lo), at(i, left, hi), at(j, right, hi), at(j, right, next));
      const down = foot(i, left), next = foot(j, right), exposed = Math.min(down, next) < -1;
      if (exposed) fence(wall, down, -.05, next);
      fence(t.def.street ? wall : rail, exposed ? -.05 : down, .78, exposed ? -.05 : next);
      fence(i % 48 < 36 ? accent : wall, .78, 1.13);
      fence(steel, 1.13, 1.19);
      if (t.def.street || f.inPit[i] || t.deck[i] || f.pitStraight[i]) {
        fence(wire, 1.19, 3.23);
        for (let k = 1; k <= 3; k++) fence(steel, 1.19 + k * .68, 1.19 + k * .68 + .024);
        if (i % 3 === 0) {
          const post = at(i, left, 3.25);
          steel.beam(at(i, left, 1.1), post, .08);
          steel.beam(post, at(i, left - side * .46, 3.67), .07);
        }
      }
    }
  }
  return [road, edge, ...stripes, verge, gravel, runoff, wall, rail, accent, steel, wire, pit].flatMap(m => {
    m.flush(m === pit ? 'Pit-lane' : undefined);
    const uv = m === road ? roadUV : besideUV.get(m);
    if (uv?.length) m.parts[0].geometry.setAttribute('roadUV', new Float32BufferAttribute(uv, 2));
    return m.parts;
  });
}

function surroundings(ctx: SceneryContext, ground: Ground, lamps: number[], racing: boolean): Part[] {
  const { track: t, frame: f, biome, seed } = ctx, height = ground.heightAt;
  const metal = new Batch('Steel', 0x35404c, .43, undefined, .48);
  const glass = new Batch('Glazing', 0x335c79, .19, 'glass', .38);
  const fascia = new Batch('Fascia', biome === 'desert' ? 0xa92744 : 0x036776);
  const white = new Batch('White', 0xeeeae2);
  const light = new Batch('Floodlights', 0xfff3d3, .2, 'lamp');
  const detail = new Rng(seed + 17);
  const crowd = [0xc33526, 0x233245, 0xef9128, 0xd6d6ce, 0x345885].map(c => new Batch('Spectators', c, .9, 'spectator'));
  const leaf = new Batch('Canopy', biome === 'autumn' ? 0xa85d28 : 0x405d2c, .96, 'leaves');
  const all = [metal, glass, fascia, white, light, leaf, ...crowd];
  function oak(x: number, y: number, z: number, size: number) {
    const angle = detail.range(0, Math.PI);
    for (let i = 0; i < 3; i++) {
      const a = angle + i * Math.PI / 3;
      const dx = size * .48 * Math.cos(a), dz = size * .48 * Math.sin(a);
      leaf.quad([x - dx, y, z - dz], [x + dx, y, z + dz], [x + dx, y + size, z + dz], [x - dx, y + size, z - dz]);
    }
  }
  function finish(name: string) { for (const m of all) m.flush(name); }
  const home = poseAt(t, 0, 0);
  const p = frame(home.x, home.z, home.yaw);
  const span = t.halfWidth[0] + 2;
  // Monaco's timing line cuts across the exit ramp. Anchor the post beyond it, not in the merge.
  const support = racing ? (f.pitStraight[0] ? Math.abs(t.pit.wallOffset) : f.barrierAt(0, f.pitSign)) : span;
  const centre = -f.pitSign * (support - span) / 2;
  for (const sign of [-1, 1]) {
    const u = sign * (sign === -f.pitSign ? support : span);
    metal.beam(p(u, home.y - .5, 0), p(u, home.y + 7.2, 0), .4);
  }
  fascia.box(...p(centre, home.y + 6.7, 0), span + support + .5, 1.4, 1.1, home.yaw);
  white.box(...p(centre, home.y + 7.38, 0), span + support + .6, .14, 1.2, home.yaw);
  for (let i = -2; i <= 2; i++) {
    metal.box(...p(i * .8, home.y + 5.6, 0), .72, .94, .46, home.yaw);
    light.box(...p(i * .8, home.y + 5.6, -.25), .4, .34, .08, home.yaw);
  }
  if (!racing) for (let i = 0; i < 40; i++) {
    const step = t.halfWidth[0] / 20;
    white.box(...p((i - 19.5) * step, home.y + .012, i % 2 * .28), step, .012, .28, home.yaw);
  }
  finish('Timing-gantry');
  if (!racing) for (let i = 0; i < 22; i++) {
    const { x, y, z, yaw } = poseAt(t, -8 - 8 * i, (i % 2 ? 1 : -1) * 2.4);
    const q = frame(x, z, yaw);
    white.box(x, y + .015, z, 2.9, .015, .15, yaw);
    for (const side of [-1, 1]) white.beam(q(side * 1.4, y + .015, 0), q(side * 1.4, y + .015, -.85), .1, .015);
    finish(`Grid-${i + 1}`);
  }
  for (let i = 0; i < t.count; i += 3) {
    if (t.deck[i] || ctx.tunnels.some(r => inRangeS(t, t.s[i], r.s0, r.s1))) continue;
    const side = i % 2 === 0 ? 1 : -1;
    const wall = side === 1 ? f.barrierR[i] : f.barrierL[i];
    const yaw = Math.atan2(t.tx[i], t.tz[i]);
    const at = frame(t.px[i], t.pz[i], yaw);
    const y = t.py[i];
    if (racing && side === f.pitSign && Math.abs(signedDeltaS(t, t.pit.box, t.s[i])) < PIT_BOX_ROW_HALF + 6) continue;
    if (i % 21 === 0) {
      const base = at(-side * (wall + .5), y, 0);
      if (!f.isClearOfOther(base[0], base[2], .5, i, 60)) continue;
      const top = at(-side * (wall + .5), y + 13, 0);
      const bulb = at(-side * (wall - 2), y + 12.4, 0);
      metal.beam([base[0], Math.min(y, height(base[0], base[2])), base[2]], top, .24);
      metal.beam(top, bulb, .19);
      metal.box(...bulb, 1.9, .55, 4.5, yaw);
      bulb[1] -= .31;
      light.box(...bulb, 1.65, .18, 4.16, yaw);
      lamps.push(...bulb);
      finish(`Mast-${i / 21 + 1}`);
    }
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
      continue;
    }
    if (!standAt(ctx, i, side)) continue;
    const dist = f.occupiedTo(i, side) + 9;
    const [x, , z] = at(-side * dist, 0, 0);
    if (!f.isClear(x, z, 7) || ctx.exclusions.some(e => Math.hypot(x - e.x, z - e.z) < 7 + e.r)) continue;
    const h = height(x, z);
    const w = 5.9 * t.spacing;
    for (let row = 0; row < 9; row++) {
      const u = -side * (dist - 4 + row);
      const level = y + 1 + row * .64;
      metal.box(...at(u, level - .42, 0), 1.02, .85, w, yaw);
      fascia.box(...at(u, level + .14, 0), .52, .28, w, yaw);
      for (let v = -w / 2 + .35; v < w / 2 - .25; v += .61) {
        if (detail.range(0, 1) < .14) continue;
        const head = level + detail.range(.81, 1.07);
        const shirt = crowd[detail.int(0, crowd.length - 1)];
        shirt.quad(at(u, level + .2, v - .29), at(u, level + .2, v + .29), at(u, head + .26, v + .29), at(u, head + .26, v - .29));
      }
    }
    for (const k of [-1, 1]) {
      const rear = -side * (dist + 4), v = k * w * .46;
      metal.beam(at(rear, h, v), at(rear, y + 11, v), .26);
      metal.beam(at(rear, y + 8, v), at(-side * (dist - 5), y + 10.8, v), .17);
    }
    white.box(...at(-side * dist, y + 11, 0), 13, .4, w, yaw);
    for (const u of [-5.9, 0, 5.9]) metal.box(...at(-side * (dist + u), y + 10.66, 0), .16, .3, w, yaw);
    for (let v = -w * .5; v < w * .5; v += 3.4) {
      metal.beam(at(-side * (dist + 6), y + 10.23, v), at(-side * (dist - 6), y + 10.65, v), .11, .24);
    }
    for (const dy of [1.45, 1.98]) metal.box(...at(-side * (dist - 4.67), y + dy, 0), .06, .064, w, yaw);
    finish(`Stand-${i}`);
  }
  // The first rows of the woods. Behind them the ground itself is drawn as high as the trees.
  const spacing = 12, reach = CANOPY_FROM[1];
  for (let z = t.bounds.minZ - reach; z < t.bounds.maxZ + reach; z += spacing) for (let x = t.bounds.minX - reach; x < t.bounds.maxX + reach; x += spacing) {
    const u = x + detail.range(-.5, .5) * spacing, v = z + detail.range(-.5, .5) * spacing, tall = ground.canopyAt(u, v);
    if (tall < 3 || !f.nearestWithin(u, v, reach + 20) || !f.isClear(u, v, 5) || ctx.exclusions.some(e => Math.hypot(u - e.x, v - e.z) < e.r)) continue;
    oak(u, height(u, v) - .5, v, Math.max(5, tall * detail.range(.9, 1.3)));
  }
  leaf.flush('Woodland');
  return all.flatMap(m => m.parts);
}

/** `race`: the pit lane, boxes and trackside of a race; `practice`: the practice page's open circuit. */
export function buildWorld(track: BuiltTrack, use: 'race' | 'practice', ground: Ground, lamps: number[] = [], teamColors: string[] = []): Part[] {
  const { ctx, plan } = siteOf(track, teamColors);
  const landmarks = buildLandmarks(ctx, plan, ground.heightAt);
  const racing = use === 'race';
  return [...scenery(landmarks), ...ctx.tunnels.flatMap(span => tunnelShell(ctx, ground, span)), ...buildCity(ctx, ground),
    ...pavement(track, ctx.frame, racing, ground.heightAt), ...surroundings(ctx, ground, lamps, racing), ...(racing ? raceDetails(ctx) : [])];
}
