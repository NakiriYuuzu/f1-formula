import { Color, Mesh, type Group } from 'three';
import type { BuiltTrack } from '../../core/types';
import { Rng } from '../../render/core/canvas';
import { Disposer } from '../../render/core/disposer';
import { qualityProfile } from '../../render/core/quality';
import { GROUND_STYLES } from '../../render/core/surfaceTextures';
import type { SceneryContext } from '../../render/track/context';
import { layoutFeatures } from '../../render/track/features';
import { planLandmarks, buildLandmarks } from '../../render/track/landmarks';
import { buildTerrain } from '../../render/track/terrain';
import { TrackFrame } from '../../render/track/trackFrame';
import { inRangeS, signedDeltaS } from '../../track/loop';
import { PIT_BOX_ROW_HALF } from '../../track/pit';
import { poseAt } from '../../track/project';
import type { Part } from '../contract';
import { Batch, frame, type Laid, type Point } from './geometry';
import { PAINT, raceDetails } from './racing';
import { kerbRise } from './route';
import { sites } from './sites';
import { APRON, tyreWalls, tyreWork } from './trackside';
import { buildCity, type City } from './city';
import earth from './earth.json';
import woodland from './woodland.json';

// Preserve the original terrain edits, tunnel profiles and site-specific structures, not their WebGL materials.
function scenery(group: Group, ground: number): Part[] {
  const parts: Part[] = [];
  group.updateMatrixWorld(true);
  group.traverse(node => {
    if (!(node instanceof Mesh) || node.material.name === 'tunnel-floor') return;
    const material = node.material;
    const grass = node.name === 'terrain';
    const color = grass ? new Color(ground).multiply(material.color) : material.color;
    const lamp = /glow|light/.test(material.name);
    const glass = /windows|glass|towers/.test(node.name);
    const geometry = node.geometry.applyMatrix4(node.matrixWorld);
    parts.push({ name: `${group.name}-${parts.length}-${node.name}`, geometry,
      color: color.getHex(), roughness: glass ? .21 : material.roughness ?? .85, metalness: material.metalness,
      finish: grass ? 'terrain' : lamp ? 'lamp' : glass ? 'glass' : undefined });
  });
  return parts;
}

/**
 * The road is laid in strips side by side: two triangles over its whole width leave the lap's own height by up to 40 mm where a
 * steep road bends. Metres from the middle, on a road that reaches `half` metres to each side: those along its edges, under the
 * painted line, are the narrowest.
 */
const strips = (half: number) => [-half, ...[-1, -.6, -.2, .2, .6, 1].map(u => u * (half - .5)), half];

function pavement(t: BuiltTrack, f: TrackFrame, ground: number, racing: boolean): Part[] {
  const road = new Batch('Asphalt', 0x50545a, .86, 'asphalt');
  const pit = new Batch('Asphalt', 0x65686b, .82, 'asphalt');
  const edge = new Batch('Edge paint', 0xf2f1e6, .65, 'roadPaint');
  const apron = new Batch('Painted runoff', APRON[t.def.biome], .7, 'roadPaint');
  const stripes = [new Batch('Red kerbs', 0xdd2436, .65, 'kerb'), new Batch('White kerbs', 0xf7f5ed, .65, 'kerb')];
  const verge = new Batch('Verges', ground, .97, 'grass');
  const gravel = new Batch('Gravel traps', 0xb9a280, .96);
  const runoff = new Batch('Paved runoff', 0x575961, .86, 'asphalt');
  const wall = new Batch('Concrete barriers', 0xaeada8, .82, 'barrier');
  const wire = new Batch('Wire mesh', 0x505760, .51, 'meshFence', .55);
  const rail = new Batch('Guard rails', 0xb1bcc0, .34, 'guardRail', .6);
  const accent = new Batch('Barrier panels', t.def.biome === 'desert' ? 0xa63440 : 0x0a5360, .51, 'barrier');
  const steel = new Batch('Fencing and bridge', 0x414c56, .43, undefined, .5);
  const at = (i: number, l: number, h = 0): Point => [t.px[i] + l * t.rx[i], t.py[i] + h, t.pz[i] + l * t.rz[i]];
  const work = tyreWork(t);
  const tyres = tyreWalls(t, f, (i, side) => !(side === f.pitSign && f.inPit[i]));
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
      const surf = side > 0 ? t.runoffSurfaceRight : t.runoffSurfaceLeft;
      const barrier = side > 0 ? f.barrierR : f.barrierL;
      const w = kerb[i], v = kerb[j];
      const strip = (m: Batch, p: Point, q: Point, r: Point, s: Point) => {
        if (side === 1) m.quad(p, q, r, s); else m.quad(q, p, s, r);
      };
      const lay = (m: Batch, p: Laid, q: Laid, r: Laid, s: Laid) => {
        if (side === 1) m.lay(p, q, r, s); else m.lay(q, p, s, r);
      };
      const pitSide = racing && side === f.pitSign && (f.inPit[i] || f.inPit[j]);
      if (!pitSide || f.pitStraight[i] || i % 3 === 0) {
        lay(edge, lane(i, side * (a - .32), PAINT), lane(i, side * (a - .14), PAINT),
          lane(j, side * (b - .14), PAINT), lane(j, side * (b - .32), PAINT));
      }
      if (w || v) {
        const paint = stripes[(i >> 1) % 2];
        // Metres from the tarmac and the width of the kerb.
        const beside = (k: number, u: number): Laid => {
          const wide = k === i ? w : v;
          return { p: at(k, side * (t.halfWidth[k] + wide * u), kerbRise(wide * u, wide)), u: wide * u, v: k === i ? s : end, state: [wide, 0, 0] };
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
      const set = side > 0 ? tyres.set.right : tyres.set.left;
      const left = side * (barrier[i] + set[i]), right = side * (barrier[j] + set[j]);
      const surface = surf[i] === 1 ? gravel : surf[i] === 2 || t.def.street || t.deck[i] ? runoff : verge;
      // Behind a kerb on paved ground lies a painted band.
      const band = surface === runoff && !pitSide && w && v && Math.min(barrier[i] - a - w, barrier[j] - b - v) > 4 ? 1.6 : 0;
      if (band) lay(apron, lane(i, side * (a + w)), lane(i, side * (a + w + band)), lane(j, side * (b + v + band)), lane(j, side * (b + v)));
      strip(pitSide ? pit : surface, at(i, side * (a + w + band)), at(i, left), at(j, right), at(j, side * (b + v + band)));
      if (pitSide && Math.abs(signedDeltaS(t, t.pit.box, t.s[i] + t.spacing / 2)) < PIT_BOX_ROW_HALF) continue;
      const fence = (m: Batch, lo: number, hi: number) =>
        strip(m, at(i, left, lo), at(i, left, hi), at(j, right, hi), at(j, right, lo));
      // The same, and it knows its place: along the lap and above the road.
      const post = (k: number, h: number): Laid => ({ p: at(k, k === i ? left : right, h), u: k === i ? s : end, v: h });
      const upright = (m: Batch, lo: number, hi: number) => lay(m, post(i, lo), post(i, hi), post(j, hi), post(j, lo));
      upright(wall, t.deck[i] ? -.68 : -1.8, 0);
      const panel = i % 96 < 36;
      upright(t.def.street ? wall : rail, 0, panel ? .78 : 1.13);
      if (panel) upright(accent, .78, 1.13);
      fence(steel, 1.13, 1.19);
      if (t.def.street || f.inPit[i] || t.deck[i] || f.pitStraight[i]) {
        upright(wire, 1.19, 3.23);
        for (let k = 1; k <= 3; k++) fence(steel, 1.19 + k * .68, 1.19 + k * .68 + .024);
        if (i % 3 === 0) {
          const top = at(i, left, 3.25);
          steel.beam(at(i, left, 1.1), top, .08);
          steel.beam(top, at(i, left - side * .46, 3.67), .07);
        }
      }
    }
  }
  return [...tyres.parts, ...[road, edge, apron, ...stripes, verge, gravel, runoff, wall, rail, accent, steel, wire, pit].flatMap(m => {
    m.flush(m === pit ? 'Pit-lane' : undefined);
    return m.parts;
  })];
}

function surroundings(ctx: SceneryContext, height: (x: number, z: number) => number, lamps: number[], racing: boolean, city?: City): Part[] {
  const { track: t, frame: f, biome, seed } = ctx;
  const rng = new Rng(seed);
  const metal = new Batch('Steel', 0x35404c, .43, undefined, .48);
  const glass = new Batch('Glazing', 0x335c79, .19, 'glass', .38);
  const fascia = new Batch('Fascia', biome === 'desert' ? 0xa92744 : 0x036776);
  const white = new Batch('White', 0xeeeae2);
  const light = new Batch('Floodlights', 0xfff3d3, .2, 'lamp');
  const detail = new Rng(seed + 17);
  const crowd = [0xc33526, 0x233245, 0xef9128, 0xd6d6ce, 0x345885].map(c => new Batch('Spectators', c, .9, 'spectator'));
  const leaf = new Batch('Canopy', biome === 'autumn' ? 0xa85d28 : 0x405d2c, .96, 'leaves');
  const all = [metal, glass, fascia, white, light, leaf, ...crowd];
  const map = earth[t.def.id as keyof typeof earth];
  const scale = map ? t.length / map.length : 1;
  function oak(x: number, y: number, z: number, size: number) {
    if (city) {
      const u = Math.floor(256 + (x / scale - map.x) / 8);
      const v = Math.floor(256 + (z / scale - map.z) / 8);
      if (city.occupied[v * 512 + u]) return;
    }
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
    light.box(...bulb, 1.65, .18, 4.16, yaw);
    lamps.push(...bulb);
    finish(name);
  }
  // The masts of the floodlights stand 21 samples apart, on both sides in turn. Where one has no room, or would stand too far off to
  // light the road, the next best place takes it, so that no part of the lap lies dark.
  for (let slot = 0; slot < t.count; slot += 21) {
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
      continue;
    }
    const stand = (side !== t.pit.side && f.pitStraight[i]) || ctx.featureStands.some(a => {
      const delta = Math.abs(a.k - i);
      return side === a.side && Math.min(delta, t.count - delta) * t.spacing < a.length / 2;
    });
    const dist = f.occupiedTo(i, side) + (stand ? 9 : rng.range(14, 65));
    const [x, , z] = at(-side * dist, 0, 0);
    const radius = stand ? 7 : biome === 'city' ? 10 : 4;
    if (!f.isClear(x, z, radius) || ctx.exclusions.some(e => Math.hypot(x - e.x, z - e.z) < radius + e.r)) continue;
    const h = height(x, z);
    if (stand) {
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
    } else if (biome === 'city') {
      if (city) continue;
      const levels = rng.int(3, 15);
      glass.box(x, h + 1.9 * levels, z, 14, 3.8 * levels, 15, yaw);
      for (let j = 1; j <= levels; j++) white.box(x, h + j * 3.8, z, 14.9, .31, 15.9, yaw);
      finish(`Building-${i}`);
    } else if (biome !== 'desert' || i % 30 === 0) {
      const size = rng.range(5, 14);
      oak(x, h - .35, z, size);
      finish(`Tree-${i}`);
    }
  }
  if (Object.hasOwn(woodland, t.def.id)) {
    const id = t.def.id as keyof typeof woodland;
    const mask = woodland[id];
    for (let cell = 0; cell < 128 * 128; cell++) {
      if (!(parseInt(mask[cell >> 2], 16) & (8 >> (cell % 4)))) continue;
      const cx = (map.x + (cell % 128 - 63.5) * 32) * scale;
      const cz = (map.z + ((cell >> 7) - 63.5) * 32) * scale;
      if (cx < t.bounds.minX - 320 || cx > t.bounds.maxX + 320 || cz < t.bounds.minZ - 320 || cz > t.bounds.maxZ + 320) continue;
      for (let i = 0; i < 4; i++) {
        const x = cx + detail.range(-16, 16), z = cz + detail.range(-16, 16);
        if (!f.isClear(x, z, 20) || ctx.exclusions.some(e => Math.hypot(x - e.x, z - e.z) < e.r + 9)) continue;
        oak(x, height(x, z) - .8, z, detail.range(10, 21));
      }
    }
    leaf.flush('Woodland');
  }
  return all.flatMap(m => m.parts);
}

/** `race`: the pit lane, boxes and trackside of a race; `practice`: the practice page's open circuit. */
export function buildWorld(track: BuiltTrack, use: 'race' | 'practice', lamps: number[] = [], city?: City, teamColors: string[] = []): Part[] {
  const { biome, street, timeOfDay } = track.def;
  const ctx: SceneryContext = {
    track, frame: new TrackFrame(track), biome, street, timeOfDay, geometryOnly: true,
    quality: qualityProfile('medium'), disposer: new Disposer(), anisotropy: 1, seed: Math.round(track.length),
    exclusions: [], lampMaterials: [], lampBase: [], lampSites: [], terrainEdits: [], featureStands: [],
    tunnels: [], pitWing: false, teamColors,
  };
  const features = layoutFeatures(track, sites[track.def.id]);
  const plan = planLandmarks(ctx, city ? features.filter(f => f.kind !== 'landmark' ||
    (f.name !== 'lake' && f.name !== 'skyline' && f.name !== 'hillside-houses')) : features);
  const terrain = buildTerrain(ctx);
  const landmarks = buildLandmarks(ctx, plan, terrain.heightAtXZ);
  const ground = new Color(GROUND_STYLES[biome].base).getHex();
  const racing = use === 'race';
  return [...scenery(terrain.group, ground), ...scenery(landmarks, ground),
    ...buildCity(ctx, terrain.heightAtXZ, city?.buildings ?? []), ...pavement(track, ctx.frame, ground, racing),
    ...surroundings(ctx, terrain.heightAtXZ, lamps, racing, city),
    ...(racing ? raceDetails(ctx) : [])];
}
