/**
 * The buildings around a circuit from src/geo as the renderer draws them (render/layers/town.ts): one record a wall, a mesh for roofs and
 * what stands on them or hangs on the walls, in cells. How a wall looks is up to wgsl/facade.wgsl, from the style, colour and seed in its record.
 * Plain arrays, made in the worker that lays the ground.
 */
import type { BuiltTrack } from '../../core/types';
import { SIZE, type Building } from '../../geo';
import { TUNNEL_HEIGHT } from '../../render/track/landmarks';
import { inRangeS } from '../../track/loop';
import { distances, groundOf } from '../circuit/ground';
import type { Land } from '../circuit/loadGround';
import { siteOf } from '../circuit/site';
import { clearWoods, lightWoods } from '../flora/planting';
import { areaOf, centreOf, cut, inset, inside, outward, reversed, simplified, type Ring } from './outline';
import { regionOf, STYLES, styleNames, type Region, type Style } from './regions';
import { LANDMARKS, type Site } from './landmarks';
import { drawDome, drawFlat, drawMansard, drawPitched, pitched } from './roofs';
import { paint, Solid, type P3 } from './solid';
import { covered, drawStadium, drawStand, plannedStands, ROW_WORDS, surveyedStand, type Stand } from './stands';
import { decksOf, drawDeck, lampsOf, lightGround, type Lamps } from './streets';

/** 32 bit words of a wall: ends (x, z, x, z), bottom and top as floats, then look and state, see WALL in wgsl/walls.wgsl. */
export const WALL_WORDS = 8;
/** What the last byte of a wall tells. */
export const FLAGS = { blank: 1, shops: 2, terraced: 4, door: 8, crowned: 16, podium: 32, plinth: 64 } as const;
/** Up to the first distance from the lap buildings have everything, up to the second roofs of their shape, and beyond they are blocks (m). */
export const NEAR = 260, MIDDLE = 1200;
/** Edge of the cells of the three zones (m). */
const CELLS = [160, 320, 640];
/** Balconies hang where they can be seen from the lap this near (m). */
const TERRACES = 190;
/** What stands inside a circuit: workshops, hospitality, offices. */
const PADDOCK: Region['low'] = [[.42, 'shed', 'd9dbda c3c8ca aab3b8 e6e6e2 8f9aa1'], [.4, 'ribbon', 'e4e4df d3d2cb eeeeea'], [.18, 'glass', '8fa3ad a9b3b6 7f929c']];

export interface Cell { x: number; y: number; z: number; radius: number; zone: number; walls: [first: number, count: number]; roofs: [first: number, count: number]; details: [first: number, count: number]; people: [first: number, count: number] }
export interface Town {
  walls: Uint32Array<ArrayBuffer>;
  /** Rows of spectators, see stands.ts. */
  people: Uint32Array<ArrayBuffer>;
  vertices: Uint32Array<ArrayBuffer>;
  indices: Uint32Array<ArrayBuffer>;
  cells: Cell[];
  lamps: Lamps;
}

const random = (seed: number, n: number) => { const v = Math.sin(seed * 12.9898 + n * 78.233) * 43758.5453; return v - Math.floor(v); };
const words = (list: string) => list.split(' ');
const pick = (list: string, r: number) => { const all = words(list); return all[Math.min(all.length - 1, Math.floor(r * all.length))]; };
const float = new Float32Array(1), bits = new Uint32Array(float.buffer);
const asBits = (v: number) => { float[0] = v; return bits[0]; };

export function layTown(track: BuiltTrack, { data, maps, woods }: Land): Town {
  const { scale, buildings, near } = data, ground = groundOf(data), { ctx } = siteOf(track), { frame, tunnels } = ctx, { id, street } = track.def;
  const region = regionOf(id, track.def.biome), solid = new Solid(), { gone = [], looks = [], draw: model } = LANDMARKS[id] ?? {};

  const buried = Uint8Array.from(track.s, s => +tunnels.some(t => inRangeS(track, s, t.s0, t.s1)));

  // How far every place is from the lap, on a grid of 24 m.
  const step = 24, across = Math.ceil(SIZE * near.step / step), marked = new Uint8Array(across * across);
  const node = (v: number, from: number) => Math.max(0, Math.min(across - 1, Math.round((v - from) / step)));
  for (let i = 0; i < track.count; i++) marked[node(track.pz[i], near.z0) * across + node(track.px[i], near.x0)] = 1;
  const apart = distances(marked, across, across), distance = (x: number, z: number) => apart[node(z, near.z0) * across + node(x, near.x0)] * step;

  // Landmarks and bridges keep their sites clear, but the hill over a tunnel is built on.
  const exclusions = ctx.exclusions.filter(({ x, z }) => { const at = tunnels.length ? frame.nearestWithin(x, z, 8) : undefined; return !(at && buried[at.index]); });

  // Over a tunnel the ground is the road in it. What stands there stands on its roof.
  const heightAt = (x: number, z: number) => {
    const h = ground.heightAt(x, z), at = tunnels.length ? frame.nearestWithin(x, z, 30) : undefined;
    return at && buried[at.index] ? Math.max(h, track.py[at.index] + TUNNEL_HEIGHT + 1.2) : h;
  };
  const decks = decksOf(data, ground, track, frame), { lamps, light, farLight } = lampsOf(data, ground, frame, distance, street ? 450 : 0, decks);
  lightGround(maps, [light, farLight]);
  lightWoods(woods, data, light);
  const lightAt = (x: number, z: number) => {
    const i = Math.round((x - near.x0) / near.step), j = Math.round((z - near.z0) / near.step);
    return i < 0 || j < 0 || i >= SIZE || j >= SIZE ? 0 : Math.min(1, light[j * SIZE + i]);
  };

  /** What the lap leaves of an outline: cut off along the barriers, or behind the stand on them. */
  let planned: ReturnType<typeof plannedStands> | undefined;
  function besideLap(outline: Ring, away: number): Ring | undefined {
    if (away > 130) return outline;
    let ring = outline;
    const whole = areaOf(ring);
    for (let pass = 0; pass < 10; pass++) {
      const [cx, cz] = centreOf(ring);
      let worst = .1, plane: [number, number, number] | undefined;
      for (let i = 0; i < ring.length; i += 2) {
        const j = (i + 2) % ring.length, dx = ring[j] - ring[i], dz = ring[j + 1] - ring[i + 1], steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 3));
        for (let k = 0; k < steps; k++) {
          const x = ring[i] + dx * k / steps, z = ring[i + 1] + dz * k / steps, at = frame.nearestWithin(x, z, 45);
          if (!at || buried[at.index]) continue;
          const n = at.index, reach = (side: number) => frame.occupiedTo(n, side) + (planned?.at(n, side) ? 18.5 : street ? 1.6 : 4), over = reach(Math.sign(at.lateral) || 1) - Math.abs(at.lateral);
          if (over <= worst) continue;
          worst = over;
          const side = Math.sign((cx - track.px[n]) * track.rx[n] + (cz - track.pz[n]) * track.rz[n]) || 1, nx = side * track.rx[n], nz = side * track.rz[n];
          plane = [nx, nz, nx * track.px[n] + nz * track.pz[n] + reach(side)];
        }
      }
      if (!plane) return ring;
      ring = simplified(cut(ring, ...plane), .05);
      if (ring.length < 6 || areaOf(ring) < Math.max(18, .22 * whole)) return;
    }
  }

  interface House { b: Building; ring: Ring; holes: Ring[]; x: number; z: number; area: number; away: number; zone: number; seed: number; low: number; bottom: number; top: number; cell: number }
  const houses: House[] = [], stands: { stand: Stand; zone: number; seed: number }[] = [], stadiums: House[] = [];
  // The stands of the survey first: the game's own fill in where there is none.
  for (const b of buildings) if (b.kind === 'stand') place(b);
  const seen = stands.flatMap(({ stand: { front } }) => Array.from({ length: front.length / 2 }, (_, i) => [front[2 * i], front[2 * i + 1]]));
  planned = plannedStands(track, ctx, ground.heightAt, (x, z) => seen.some(p => Math.hypot(p[0] - x, p[1] - z) < 24));
  for (const b of buildings) if (b.kind !== 'stand') place(b);
  clearWoods(woods, covered([...planned.stands, ...stands.map(({ stand }) => stand)]));

  function place(b: Building) {
    const { ring: outline, height: mapped, base, source, kind } = b;
    let x = 0, z = 0;
    for (let i = 0; i < outline.length; i += 2) { x += outline[i]; z += outline[i + 1]; }
    x *= 2 / outline.length / scale;
    z *= 2 / outline.length / scale;
    const away = distance(x, z), zone = away < NEAR ? 0 : away < MIDDLE ? 1 : 2;
    let ring = simplified(Array.from(outline, v => v / scale), [.12, .4, 1][zone]);
    if (areaOf(ring) < 0) ring = reversed(ring);
    const full = areaOf(ring);
    if (full < [6, 14, 45][zone] || (zone === 2 && mapped < 5 && full < 90) || (kind === 'roof' && zone)) return;
    if (gone.some(g => Math.hypot(x * scale - g.x, z * scale - g.z) < g.r && (!g.parts || base > 0) && (!g.tall || mapped > g.tall))) return;
    if (exclusions.some(e => Math.hypot(x - e.x, z - e.z) < e.r) || (away < 130 && exclusions.some(e => ring.some((_, i) => i % 2 === 0 && Math.hypot(ring[i] - e.x, ring[i + 1] - e.z) < e.r)))) return;
    const kept = besideLap(ring, away);
    if (!kept) return;
    if (kept !== ring) { ring = kept; [x, z] = centreOf(ring); }
    // No tower fills a block: where the map gives the height of one to its whole site, it stands in the middle.
    if (areaOf(ring) > 6000 && mapped > 120 && !base) ring = ring.map((v, i) => { const c = i % 2 ? z : x; return c + (v - c) * .5; });
    const area = areaOf(ring);
    // Models of whole blocks see hangars and stands as tall as hotels, and kiosks take the height of the towers around them.
    const guess = source === 'estimate' || source === 'model', most = guess && !street && away < 200 && kind !== 'apartments' && kind !== 'house' ? (kind === 'stand' ? 19 : area > 700 ? 12 : 7) : Infinity;
    const height = Math.min(most, source === 'estimate' ? Math.min(mapped, (area < 120 ? 2.2 : 5) * Math.sqrt(area)) : mapped);
    let low = Infinity, high = -Infinity;
    for (let i = 0; i < ring.length; i += 2) { const h = heightAt(ring[i], ring[i + 1]); low = Math.min(low, h); high = Math.max(high, h); }
    const holes = kept === ring && zone < 2 ? b.holes.map(hole => simplified(Array.from(hole, v => v / scale), .3)).filter(hole => Math.abs(areaOf(hole)) > 12).map(hole => areaOf(hole) > 0 ? reversed(hole) : hole) : [];
    // Over a tunnel a house stands on its roof, and what reaches beyond it on piers.
    let roof = -Infinity;
    if (tunnels.length && away < 130) for (let i = 0; i < ring.length; i += 2) {
      const j = (i + 2) % ring.length, steps = Math.ceil(Math.hypot(ring[j] - ring[i], ring[j + 1] - ring[i + 1]) / 3) || 1;
      for (let k = 0; k < steps; k++) {
        const at = frame.nearestWithin(ring[i] + (ring[j] - ring[i]) * k / steps, ring[i + 1] + (ring[j + 1] - ring[i + 1]) * k / steps, 30);
        if (at && buried[at.index] && Math.abs(at.lateral) < frame.occupiedTo(at.index, Math.sign(at.lateral) || 1) + 2) roof = Math.max(roof, track.py[at.index] + TUNNEL_HEIGHT + .9);
      }
    }
    const size = CELLS[zone], seed = Math.abs(Math.round(x * 7.3 + z * 17.9)) % 65521;
    if (kind === 'stand' && area < 9000) {
      const at = zone < 2 && area > .6 * full ? frame.nearestWithin(x, z, 420) : undefined;
      if (at) for (const stand of surveyedStand(ring, height, [track.px[at.index], track.pz[at.index]], heightAt, area > 500)) stands.push({ stand, zone, seed });
      return;
    }
    // A long building goes down a slope in steps.
    if (high - low > 6 && !base && !holes.length && roof < low) {
      let [ax, az, bx, bz, long] = [0, 0, 0, 0, 0];
      for (let i = 0; i < ring.length; i += 2) for (let j = 0; j < i; j += 2) { const l = Math.hypot(ring[i] - ring[j], ring[i + 1] - ring[j + 1]); if (l > long) [ax, az, bx, bz, long] = [ring[i], ring[i + 1], ring[j], ring[j + 1], l]; }
      if (area < long * long / 4) {
        const steps = Math.ceil((high - low) / 3), ux = (bx - ax) / long, uz = (bz - az) / long, from = ux * ax + uz * az;
        for (let k = 0; k < steps; k++) {
          const part = cut(cut(ring, ux, uz, from + long * k / steps), -ux, -uz, -from - long * (k + 1) / steps);
          if (part.length > 4) place({ ...b, ring: Float32Array.from(part, v => v * scale) });
        }
        return;
      }
    }
    (kind === 'stand' ? stadiums : houses).push({ b, ring, holes, x, z, area, away, zone, seed, low, bottom: base ? high + base : Math.max(low - 1, roof),
      top: Math.max((low + high) / 2 + height, high + Math.min(2.4, height)), cell: zone * 1e8 + Math.floor((z - near.z0) / size) * 1e4 + Math.floor((x - near.x0) / size) });
  }

  // Which houses share a wall.
  const blocks = new Map<number, number[]>(), block = (x: number, z: number) => Math.floor(x / 40) * 65536 + Math.floor(z / 40);
  houses.forEach(({ ring }, n) => {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < ring.length; i += 2) { x0 = Math.min(x0, ring[i]); x1 = Math.max(x1, ring[i]); z0 = Math.min(z0, ring[i + 1]); z1 = Math.max(z1, ring[i + 1]); }
    for (let i = Math.floor(x0 / 40); i <= x1 / 40; i++) for (let j = Math.floor(z0 / 40); j <= z1 / 40; j++) { const k = i * 65536 + j, list = blocks.get(k); if (list) list.push(n); else blocks.set(k, [n]); }
  });
  /** The top of the tallest other house at a place. */
  function neighbour(x: number, z: number, self: number) {
    let top = -Infinity;
    for (const n of blocks.get(block(x, z)) ?? []) if (n !== self && houses[n].top > top && houses[n].bottom <= houses[n].low && inside(houses[n].ring, x, z)) top = houses[n].top;
    return top;
  }

  // Models and guesses give a villa the height of its district. Towers on so small a site stand in rows, not alone.
  houses.forEach((house, n) => {
    const { b: { source }, ring, area, zone, low } = house;
    if (zone > 1 || area > 400 || (source !== 'model' && source !== 'estimate') || house.top - low < 1.1 * Math.sqrt(area) + 3) return;
    for (let i = 0; i < ring.length; i += 2) {
      const j = (i + 2) % ring.length, [nx, nz] = outward(ring, i);
      if (neighbour((ring[i] + ring[j]) / 2 + nx * .7, (ring[i + 1] + ring[j + 1]) / 2 + nz * .7, n) > low) return;
    }
    house.top = low + 1.1 * Math.sqrt(area) + 3;
  });

  // Parts of a building may hang with nothing drawn below or beside them: the survey lacks it, or the lap took it. The tall go down
  // to the ground, the rest go.
  const held = houses.map(({ b }) => b.kind === 'roof' || !b.base), rests = (x: number, z: number, bottom: number) =>
    blocks.get(block(x, z))?.some(n => held[n] && houses[n].bottom < bottom && houses[n].top > bottom - 4 && inside(houses[n].ring, x, z));
  for (const n of houses.map((_, n) => n).filter(n => !held[n]).sort((a, b) => houses[a].bottom - houses[b].bottom)) {
    const { b, ring, x, z, low, bottom, top } = houses[n];
    held[n] = !!rests(x, z, bottom);
    for (let i = 0; i < ring.length && !held[n]; i += 2) {
      const j = (i + 2) % ring.length, [nx, nz] = outward(ring, i), mx = (ring[i] + ring[j]) / 2, mz = (ring[i + 1] + ring[j + 1]) / 2;
      held[n] = [-1.5, .7].some(d => rests(mx + nx * d, mz + nz * d, bottom));
    }
    if (held[n] || top - bottom < b.base) continue;
    held[n] = true;
    Object.assign(houses[n], { b: { ...b, base: 0 }, bottom: low - 1 });
  }

  const order = houses.map((_, n) => n).filter(n => held[n]).sort((a, b) => houses[a].cell - houses[b].cell);
  const walls: number[] = [], people: number[] = [], indices: number[] = [], cells: Cell[] = [];
  let roofs: number[] = [], details: number[] = [];

  function styleOf({ b: { kind, base }, ring, area, away, seed, top, low }: House): { style: Style; colour: string; look: Region; flags: number } {
    const known = looks.find(({ x, z }) => inside(ring, x / scale, z / scale));
    if (known) return { style: known.style, colour: known.colour, look: known.mansard ? { ...region, mansard: 1 } : region, flags: 0 };
    // What hangs over a passage.
    if (base && kind !== 'roof') return { style: top - low > 38 ? 'glass' : 'ribbon', colour: pick('d9dbda e4e4df c3c8ca', random(seed, 2)), look: region, flags: 0 };
    const high = top - low, r = random(seed, 1), hue = random(seed, 2), of = (list: Region['low']) => {
      let sum = r;
      const [, style, colours] = list.find(([share]) => (sum -= share) < 0) ?? list[0];
      return { style, colour: pick(colours, hue), look: region, flags: 0 };
    };
    if (kind === 'roof') return { style: 'canopy', colour: pick('e4e2dc cfd3d4 b9bdbf 8f9497', hue), look: region, flags: FLAGS.blank };
    const plain = kind !== 'house' && kind !== 'apartments' && kind !== 'religious';
    // What stands inside the circuit serves the races.
    if (plain && !street && away < 170 && high < 40) return of(area > 700 ? PADDOCK : [...PADDOCK, ...region.low, ...region.low]);
    if (kind === 'industrial' || (plain && high < 16 && area > 1400 && (r < (region.sheds ?? .7) || (id === 'las-vegas' && kind === 'commercial')))) {
      return id === 'las-vegas' && kind === 'commercial' ? { ...of(region.low), flags: FLAGS.podium | FLAGS.shops }
        : { style: 'shed', colour: pick('c9cdce b4babd 8fa0ab d8d6cf a7a294 7d8a92 b8c0b4 e0dfda', hue), look: region, flags: 0 };
    }
    if (kind === 'outbuilding') return { ...of(region.low), flags: FLAGS.blank };
    if (kind === 'religious' || kind === 'civic') return { ...of(region.mid), style: r < .5 || kind === 'religious' ? 'stone' : region.mid[0][1] };
    if (high >= 38) return of(region.tall);
    if (high >= 10 || (area > 420 && kind !== 'house')) return of(region.mid);
    return of(region.low);
  }

  function build(n: number) {
    const house = houses[n], { b, ring, holes, x, z, area, away, zone, seed, low, bottom, top } = house;
    const { kind } = b, { style, colour, look, flags } = styleOf(house), height = top - Math.max(low, bottom);
    const r = (k: number) => random(seed, 10 + k), wall = paint(colour, style === 'brick' || style === 'rubble' ? 'masonry' : style === 'shed' ? 'cladding' : 'plain');
    const blind = look.blind && (style === 'plaster' || style === 'slab' || style === 'brick' || style === 'stone') && r(0) < .6 ? look.blind : colour;
    const joined: number[] = [];
    for (let i = 0; i < ring.length; i += 2) {
      const j = (i + 2) % ring.length, [nx, nz, length] = outward(ring, i), mx = (ring[i] + ring[j]) / 2 + nx * .7, mz = (ring[i + 1] + ring[j + 1]) / 2 + nz * .7;
      joined.push(length < 1 ? -Infinity : neighbour(mx, mz, n));
    }
    const roofPaint = (material: Region['cover']) => paint(pick(look.roofs, r(1)), ({ tiles: 'clay', slate: 'slate', shingle: 'shingle', sheet: 'sheet' } as const)[material], .85 + .3 * r(2));
    const flat = paint(pick(style === 'shed' ? 'b9bbb8 a3a6a5 cfcfc9 8f9391' : look.flat, r(1)), style === 'shed' ? 'sheet' : 'roofing', .85 + .3 * r(2)), rim = paint(colour, 'concrete', .92);
    solid.into = roofs;

    // The roof decides how high the walls are.
    let eaves = top;
    const own = looks.some(({ flat, x, z }) => flat && inside(ring, x / scale, z / scale)) ? 'flat' : b.roof, small = kind === 'house' || kind === 'outbuilding' || (area < 460 && height < 17), shaped = own === 'gabled' || own === 'hipped' || own === 'pyramidal';
    const mansard = style === 'stone' || style === 'plaster' ? look.mansard ?? 0 : 0;
    let slope = 0;
    if (kind === 'roof' || own === 'flat') slope = 0;
    else if (shaped || (own === 'unknown' && small && r(3) < look.pitched && area > 14)) slope = look.slope * (.88 + .24 * r(4));
    else if (style === 'shed' && area < 9000 && r(3) < .7) slope = .11;
    if (kind === 'religious' && look.pitched > .3) slope = Math.max(slope, .7);
    if (area < 45) slope = Math.min(slope, .45);
    let done = false;
    if (own === 'dome' && !holes.length) {
      const rise = Math.min(height * .8, Math.sqrt(area / Math.PI) * (height > 40 ? .75 : .45));
      eaves = top - rise;
      drawDome(solid, ring, eaves, rise, paint(colour, area > 3000 ? 'pane' : 'sheet'), zone ? 5 : 9);
      done = true;
    } else if (slope && !holes.length && b.base === 0) {
      const gabled = own === 'gabled' || (own !== 'hipped' && own !== 'pyramidal' && (style === 'shed' ? true : r(5) < look.gabled));
      const plan = zone === 2 ? simplified(ring, 1.5) : ring;
      let made: ReturnType<typeof pitched>;
      for (let attempt = 0; attempt < 3; attempt++) {
        made = pitched(plan, { slope, gabled, eaves: zone ? .3 : style === 'shed' ? .15 : .42, joined: edge => plan === ring && joined[edge / 2] > top - height * .5 });
        const rise = made ? Math.max(...made.map(roof => roof.rise)) : 0;
        if (rise <= Math.max(1.2, height * .48)) break;
        slope *= Math.max(1.2, height * .46) / rise;
      }
      if (made) {
        eaves = Math.max(top - Math.max(...made.map(roof => roof.rise)), Math.max(low, bottom) + Math.min(2.2, height * .5));
        drawPitched(solid, made, eaves, style === 'shed' ? paint(pick('aeb3b4 8f999d c6c8c4 7c858a 9a6a5c', r(1)), 'sheet') : roofPaint(look.cover), wall, zone ? undefined : paint(r(6) < .5 ? 'e9e5da' : '6b5a4c'));
        done = true;
      }
    }
    let deck = top;
    if (!done && mansard && height > 12 && height < 34 && area > 180 && r(3) < mansard && !holes.length && zone < 2) {
      const storey = 3.1, slate = paint(pick('565b61 4a4f55 6b6f72', r(1)), 'slate'), lead = paint('83888b', 'sheet');
      if (drawMansard(solid, ring, top - storey, storey, slate, lead, paint('e9e3d6'), paint('4d5a62', 'pane'), !zone)) { eaves = top - storey; deck = top + .6; done = true; }
    }
    if (!done) {
      const parapet = zone || kind === 'roof' || height < 4 ? 0 : style === 'glass' ? 1.4 : .55 + .5 * r(7);
      deck = drawFlat(solid, ring, holes, top, parapet, kind === 'roof' ? paint(colour, 'plain') : flat, rim);
    }
    if (bottom > low + 1) solid.level(ring, [], bottom, paint(colour, 'concrete', .8), -1);

    // Walls.
    const word = styleNames.indexOf(style) << 27 >>> 0, from = Math.max(low, bottom), rgb565 = (hex: string) => { const v = parseInt(hex, 16); return v >> 19 << 11 | (v >> 10 & 63) << 5 | v >> 3 & 31; };
    let front = -1, best = -Infinity;
    for (let i = 0; i < ring.length; i += 2) {
      const j = (i + 2) % ring.length, [nx, nz, length] = outward(ring, i), mx = (ring[i] + ring[j]) / 2, mz = (ring[i + 1] + ring[j + 1]) / 2;
      const score = length * .02 + lightAt(mx + nx * 9, mz + nz * 9) - 2 * +(joined[i / 2] > from + 2);
      if (score > best) { best = score; front = i; }
    }
    const bay = STYLES[style][0], floor = STYLES[style][1], storeys = Math.max(1, Math.round((eaves - from) / floor)), terraces = (style === 'slab' || style === 'plaster') && kind !== 'house' && storeys > 2 && height > 9 && r(8) < (style === 'slab' ? .8 : .45);
    const add = (outline: Ring, i: number, party: number) => {
      const j = (i + 2) % outline.length, [nx, nz, length] = outward(outline, i);
      if (party >= eaves - .3 || length < .05) return;
      // Above the roof of a lower neighbour a tower goes on with windows, a house shows a blind wall.
      const over = party > from + 2 && eaves - party > 9, foot = over ? party - .3 : bottom;
      const mx = (outline[i] + outline[j]) / 2, mz = (outline[i + 1] + outline[j + 1]) / 2, lit = lightAt(mx + nx * 7, mz + nz * 7), blank = (party > from + 2 && !over) || (length < 1.4 && style !== 'glass');
      let state = flags | (blank ? FLAGS.blank : 0);
      const open = !blank && !over && outline === ring && !b.base;
      if (open && height > 6.5 && length > 4 && style !== 'shed' && style !== 'rubble' && kind !== 'house' && (lit > .22 || away < 40) && (kind === 'commercial' || r(9) < .62)) state |= FLAGS.shops;
      if (open && i === front && !(state & FLAGS.shops)) state |= FLAGS.door;
      if ((style === 'stone' || style === 'plaster') && eaves === top && height > 9) state |= FLAGS.crowned;
      if (open && terraces && away < TERRACES && !zone) {
        // Only those that face the lap: the others hang behind the houses.
        const at = frame.nearestWithin(mx, mz, TERRACES + 30);
        if (at && (track.px[at.index] - mx) * nx + (track.pz[at.index] - mz) * nz > 0 && terrace(outline, i, eaves, from, storeys, bay, colour, r)) state |= FLAGS.terraced;
      }
      walls.push(asBits(outline[i]), asBits(outline[i + 1]), asBits(outline[j]), asBits(outline[j + 1]), asBits(foot), asBits(eaves), (word | seed * 13 % 2048 << 16 | rgb565(blank && party > from + 2 ? blind : colour)) >>> 0,
        (Math.round((from - foot) * 20) + 32768 | Math.round(lit * 255) << 16 | state << 24) >>> 0);
    };
    for (let i = 0; i < ring.length; i += 2) add(ring, i, joined[i / 2]);
    for (const hole of holes) for (let i = 0; i < hole.length; i += 2) add(hole, i, -Infinity);

    // What stands on the roof, and under one that has no walls.
    if (zone) return;
    solid.into = details;
    const [ux, uz, long] = longest(ring), yaw = Math.atan2(ux, uz);
    if (kind === 'roof' || (!b.base && bottom > low)) {
      const under = inset(ring, .5) ?? ring, look = paint('9a9d9e', kind === 'roof' ? 'steel' : 'concrete'), thick = kind === 'roof' ? .28 : .8;
      for (let i = 0; i < under.length && under.length <= 24; i += 2) {
        const y = heightAt(under[i], under[i + 1]);
        if (bottom - y > 1.5) solid.box(under[i], y - .3, under[i + 1], thick, bottom - y + .3, thick, yaw, look);
      }
      if (kind === 'roof') return;
    }
    if (!done && height > 9 && area > 110) plant(ring, holes, deck, yaw, long, area, height, seed, colour);
    if (small && slope && look.chimney && r(11) < look.chimney && done) {
      const side = r(12) < .5 ? .3 : -.3, h = Math.max(1.1, (top - eaves) * .55);
      const c: P3 = [x + ux * long * side, top - h, z + uz * long * side];
      if (inside(ring, c[0], c[2])) { solid.box(c[0], c[1], c[2], .62, h + .75, .95, yaw, paint(style === 'plaster' ? colour : '8a5a48', 'masonry')); solid.box(c[0], c[1] + h + .75, c[2], .34, .3, .6, yaw, paint('a0583f')); }
    }
    if (!done && look.tank && r(13) < look.tank && height < 30) {
      const count = area > 200 ? 2 : 1;
      for (let k = 0; k < count; k++) {
        const px = x + ux * (k * 1.7 - .8), pz = z + uz * (k * 1.7 - .8);
        if (inside(ring, px, pz)) solid.round(px, pz, [[.62, deck], [.64, deck + 1.05], [.5, deck + 1.32], [.2, deck + 1.45], [.001, deck + 1.47]], 10, paint(look.tankColour ?? 'e8e6e0'));
      }
    }
    if (kind === 'religious' && look.pitched > .3 && area > 120) {
      const at = (long / 2 - 2.6) * (r(12) < .5 ? 1 : -1), tx = x + ux * at, tz = z + uz * at, tall = top + 6 + height * .7, w = Math.min(5.4, Math.sqrt(area) * .34);
      const tower: Ring = [];
      for (const [p, q] of [[-1, -1], [-1, 1], [1, 1], [1, -1]]) tower.push(tx + (p * uz + q * ux) * w / 2, tz + (-p * ux + q * uz) * w / 2);
      const oriented = areaOf(tower) > 0 ? tower : reversed(tower), spire = pitched(oriented, { slope: look.cover === 'slate' ? 3 : 1, eaves: .25, gabled: false, joined: () => false });
      for (let i = 0; i < 8; i += 2) { const j = (i + 2) % 8; walls.push(asBits(oriented[i]), asBits(oriented[i + 1]), asBits(oriented[j]), asBits(oriented[j + 1]), asBits(low), asBits(tall), (styleNames.indexOf('stone') << 27 | seed % 2048 << 16 | rgb565(colour)) >>> 0, (FLAGS.blank << 24 | 32768) >>> 0); }
      if (spire) drawPitched(solid, spire, tall, roofPaint(look.cover), wall);
    }
  }
  function longest(ring: Ring): [number, number, number] {
    let best: [number, number, number] = [0, 1, 0];
    for (let i = 0; i < ring.length; i += 2) { const j = (i + 2) % ring.length, [, , length] = outward(ring, i); if (length > best[2]) best = [(ring[j] - ring[i]) / length, (ring[j + 1] - ring[i + 1]) / length, length]; }
    return best;
  }

  /** Lift houses, ventilators and masts. */
  function plant(ring: Ring, holes: readonly Ring[], y: number, yaw: number, long: number, area: number, height: number, seed: number, colour: string) {
    const [cx, cz] = centreOf(ring), c = Math.cos(yaw), s = Math.sin(yaw), grey = paint('a9aca9', 'cladding'), dark = paint('5f6466', 'steel'), body = paint(colour, 'concrete', .95);
    const wide = area / Math.max(long, 1), free = (x: number, z: number, r: number) => [[r, r], [-r, r], [r, -r], [-r, -r]].every(([a, b]) => inside(ring, x + a, z + b) && !holes.some(hole => inside(hole, x + a, z + b)));
    const w = Math.min(7, wide * .4), l = Math.min(12, long * .3);
    if (w > 1.6 && free(cx, cz, Math.min(w, l) * .6)) {
      solid.box(cx, y, cz, w, 2.9, l, yaw, body);
      if (height > 45) { solid.box(cx, y + 2.9, cz, w * .6, 2.2, l * .5, yaw, grey); if (random(seed, 40) < .6) { solid.round(cx, cz, [[.14, y + 5], [.05, y + 5 + height * .12]], 5, dark); solid.box(cx, y + 5 + height * .12, cz, .5, .5, .5, yaw, paint('ff2a14', 'lamp')); } }
    }
    const units = Math.min(14, Math.floor(area / 90));
    for (let k = 0; k < units; k++) {
      const u = (random(seed, 50 + k) - .5) * wide * .8, v = (random(seed, 70 + k) - .5) * long * .85, x = cx + u * c + v * s, z = cz - u * s + v * c;
      if ((Math.abs(u) < w / 2 + 1.4 && Math.abs(v) < l / 2 + 1.4) || !free(x, z, 1.3)) continue;
      const size = 1 + 1.4 * random(seed, 90 + k);
      solid.box(x, y + .18, z, size, .8 + .5 * random(seed, 110 + k), size * 1.25, yaw, k % 3 ? grey : dark);
    }
  }

  /** Balconies along a wall, over the windows the shader draws. */
  function terrace(ring: Ring, i: number, top: number, from: number, storeys: number, bay: number, colour: string, r: (k: number) => number) {
    const j = (i + 2) % ring.length, [nx, nz, length] = outward(ring, i), bays = Math.max(1, Math.round(length / bay)), wide = length / bays, storey = (top - from) / storeys;
    if (length < 5 || storey < 2.4) return false;
    const tx = (ring[j] - ring[i]) / length, tz = (ring[j + 1] - ring[i + 1]) / length, pattern = Math.floor(r(20) * 3), depth = 1 + .5 * r(21);
    const slab = paint(colour, 'plain', 1.02), glazed = r(22) < .45, rail = glazed ? paint('8fa3a6', 'pane') : paint(r(23) < .5 ? colour : 'dcd8ce', 'plain'), bar = paint('d8dadb', 'steel'), awning = paint(pick('c9b48a b5583f 5f7d6d d9d2c2 47617c', r(24)), 'canvas');
    solid.into = details;
    const spans: [number, number][] = pattern === 0 ? [[.25, length - .25]] : Array.from({ length: bays }, (_, b) => b).filter(b => pattern === 1 || (b + 1) % 2).map(b => [wide * b + .3, wide * (b + 1) - .3]);
    for (let floor = 1; floor < storeys; floor++) for (const [a, b] of spans) {
      const at = (u: number, y: number, out: number): P3 => [ring[i] + tx * u + nx * out, from + floor * storey + y, ring[i + 1] + tz * u + nz * out];
      solid.face([at(a, .04, 0), at(a, .04, depth), at(b, .04, depth), at(b, .04, 0)].reverse(), slab);
      solid.face([at(a, -.16, 0), at(a, -.16, depth), at(b, -.16, depth), at(b, -.16, 0)], slab);
      solid.face([at(a, -.16, depth), at(b, -.16, depth), at(b, .04, depth), at(a, .04, depth)], slab);
      solid.face([at(a, .04, depth), at(b, .04, depth), at(b, 1, depth), at(a, 1, depth)], rail);
      solid.face([at(a, -.16, 0), at(a, -.16, depth), at(a, 1, depth), at(a, 1, 0)], rail);
      solid.face([at(b, -.16, depth), at(b, -.16, 0), at(b, 1, 0), at(b, 1, depth)], rail);
      if (glazed) solid.beam(at(a, 1.03, depth), at(b, 1.03, depth), .05, .05, bar);
      if (random(floor * 31 + a * 7 + ring[i], 3) < .14 && b - a < 6) solid.face([at(a, 2.5, .05), at(a, 2, depth), at(b, 2, depth), at(b, 2.5, .05)].reverse(), awning);
    }
    return true;
  }

  function cell(zone: number, fill: () => void) {
    const first = walls.length / WALL_WORDS, vertex = solid.count, row = people.length / ROW_WORDS;
    roofs = [];
    details = [];
    solid.into = roofs;
    fill();
    cells.push(cellOf(zone, first, vertex, row));
  }
  for (let start = 0; start < order.length;) {
    const key = houses[order[start]].cell;
    let end = start;
    cell(houses[order[start]].zone, () => { for (; end < order.length && houses[order[end]].cell === key; end++) build(order[end]); });
    start = end;
  }
  const seatColours = ['1c4f8c', 'b8322c', '3d7a4a', 'd8d9d6', '2f3f55'], trims = ['0f3d66', 'b02a2e', 'e8e8e4', '20303c'];
  for (const [n, stand] of planned.stands.entries()) cell(0, () => drawStand(solid, people, stand, id, n * 17, { seats: seatColours[Math.round(track.length) % 5], trim: trims[Math.round(track.length) % 4] }));
  for (const { stand, zone, seed } of stands) cell(zone, () => drawStand(solid, people, stand, id, seed, { seats: seatColours[seed % 5], trim: trims[seed % 4] }, !zone));
  for (const { ring, zone, seed, low, top } of stadiums) cell(zone, () => drawStadium(solid, people, ring, top - low, low, id, seed, { wall: 'd4d5d2', roof: 'e6e7e4', seats: seatColours[seed % 5] }));
  if (model) {
    const site: Site = { solid, at: (x, z) => [x / scale, z / scale], heightAt, beside(share, right) {
      const i = Math.round(share * track.count) % track.count;
      return [track.px[i] + right * track.rx[i], track.pz[i] + right * track.rz[i], track.tx[i], track.tz[i]];
    } };
    cell(0, () => model(site));
  }
  // Bridges, each in a cell of its own.
  for (const deck of decks) {
    const away = distance(deck.line[0], deck.line[1]);
    cell(away < NEAR ? 0 : 1, () => drawDeck(solid, deck, ground.heightAt, away < 500));
  }
  function cellOf(zone: number, firstWall: number, firstVertex: number, firstRow: number): Cell {
    const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity], grow = (...p: number[]) => p.forEach((v, k) => { low[k] = Math.min(low[k], v); high[k] = Math.max(high[k], v); });
    for (let w = firstWall * WALL_WORDS; w < walls.length; w += WALL_WORDS) {
      const [ax, az, bx, bz, y0, y1] = [0, 1, 2, 3, 4, 5].map(k => { bits[0] = walls[w + k]; return float[0]; });
      grow(ax, y0, az);
      grow(bx, y1, bz);
    }
    solid.each(firstVertex, grow);
    const roofsAt: [number, number] = [indices.length, roofs.length];
    for (const i of roofs) indices.push(i);
    const detailsAt: [number, number] = [indices.length, details.length];
    for (const i of details) indices.push(i);
    const [x, y, z] = low.map((v, k) => (v + high[k]) / 2);
    return { x, y, z, radius: Math.hypot(high[0] - x, high[1] - y, high[2] - z), zone, walls: [firstWall, walls.length / WALL_WORDS - firstWall], roofs: roofsAt, details: detailsAt, people: [firstRow, people.length / ROW_WORDS - firstRow] };
  }
  return { walls: Uint32Array.from(walls), people: Uint32Array.from(people), vertices: solid.take(), indices: Uint32Array.from(indices), cells, lamps };
}
