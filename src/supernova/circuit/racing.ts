import { Color } from 'three';
import { GRID_LAYOUT, type SceneryContext } from '../../render/track/context';
import { PIT_BOX_COUNT, PIT_BOX_LATERAL, PIT_BOX_SPACING, PIT_LANE_HALF } from '../../render/track/trackFrame';
import { forwardDistance, indexAtS, sampleAt, signedDeltaS } from '../../track/loop';
import { pitLaneOffsetAt, pitWallRange } from '../../track/pit';
import { poseAt } from '../../track/project';
import type { Part } from '../contract';
import { Batch, type Point } from './geometry';
import { markerBoards } from './markers';
import { inscribe } from './signs';

/** How high paint lies on the tarmac (m): the tyres stand on that, and must not sink into it. */
export const PAINT = .004;

/** Who has which garage: the id and the short name of the team and the numbers of its cars. */
export interface Crew { team?: string; name: string; numbers: readonly number[] }

/** APXGP's console stands so much further in than the counters of the others (m): the wheels that come off roll home up to 2.8 m inside the door. */
export const SET_BACK = .6;

export function raceDetails(ctx: SceneryContext, crews: readonly Crew[] = []): Part[] {
  const { track: t, frame: f } = ctx;
  const { side, wallOffset, laneOffset, box } = t.pit;
  const white = new Batch('White paint', 0xfaf9f1, .61);
  const black = new Batch('Black paint', 0x15191d, .68);
  const yellow = new Batch('Safety yellow', 0xffc427, .57);
  const blue = new Batch('Lane blue', 0x168edd, .53);
  const sign = new Batch('Sign boards', 0x14171b, .5);
  const concrete = new Batch('Concrete', 0xb9bfc2, .89), wall = new Batch('Pit wall', 0xaeada8, .82, 'barrier');
  const steel = new Batch('Steel', 0x303a42, .44, undefined, .52);
  const glass = new Batch('Glazing', 0x284f65, .24, 'glass', .35);
  const light = new Batch('Work lights', 0xfff4de, .2, 'lamp');
  // The garage of APXGP. Its lamps are seen by day too.
  const traffic = new Batch('Traffic white', 0xdddcd5, .55, 'indoor'), joint = new Batch('Panel joints', 0x838686, .6, 'indoor'), pale = new Batch('Pale grey', 0xc4c4bd, .55, 'indoor'), ceiling = new Batch('Garage ceiling', 0xeef0f4, .6, 'indoor'), epoxy = new Batch('Garage floor', 0x989893, .55, 'indoor'), gold = new Batch('Gold trim', 0xc9a24b, .4, 'indoor', .3);
  const glow = new Batch('Garage lamps', 0xf4efe2, .4, 'line'), cyan = new Batch('Screen cyan', 0x1a8f9c, .3, 'line');
  // Lit pictures: timing in rows, a map, a curve.
  const lit = [new Batch('Screen text', 0x7d8a92, .3, 'line'), new Batch('Screen green', 0x15803c, .3, 'line'), new Batch('Screen yellow', 0x8f6c10, .3, 'line'), new Batch('Screen blue', 0x173f80, .3, 'line')];
  // The same colours on tarmac, where they wear.
  const worn = new Map([white, black, yellow, blue].map(m => [m, new Batch(`${m.name} on tarmac`, m.color, m.roughness, 'roadPaint')]));
  const all = [white, black, yellow, blue, sign, ...worn.values(), concrete, wall, steel, glass, light, traffic, joint, pale, ceiling, epoxy, gold, glow, cyan, ...lit];
  const teamPanels: Part[] = [];
  function finish(name: string) { for (const material of all) material.flush(name); }
  function point(s: number, lat: number, h: number): Point {
    const p = poseAt(t, s, lat);
    return [p.x, p.y + h, p.z];
  }
  // Paint follows the grade at both ends, including strips that straddle the lap seam.
  function paint(m: Batch, s0: number, s1: number, lat: number, width: number, endLat = lat, h = PAINT) {
    const w = width / 2;
    worn.get(m)!.quad(point(s0, lat - w, h), point(s0, lat + w, h), point(s1, endLat + w, h), point(s1, endLat - w, h));
  }
  function chequer(lat: number, width: number) {
    const count = 2 * Math.round(width / .7), cell = width / count;
    for (let i = 0; i < count; i++) {
      const mid = lat - width / 2 + (i + .5) * cell;
      paint(i % 2 ? white : black, -cell, 0, mid, cell);
      paint(i % 2 ? black : white, 0, cell, mid, cell);
    }
  }
  chequer(0, 2 * t.halfWidth[0]);
  const timingLane = pitLaneOffsetAt(t, 0);
  if (timingLane !== null) chequer(timingLane, 4);
  finish('Timing-line');
  for (let i = 0; i < 2 * PIT_BOX_COUNT; i++) {
    const s = -(GRID_LAYOUT.firstSlot + i * GRID_LAYOUT.spacing);
    const lat = (i % 2 ? -1 : 1) * side * GRID_LAYOUT.poleSide * GRID_LAYOUT.lateral;
    paint(white, s + 2.9, s + 3.12, lat, 2.4);
    for (const sign of [-1, 1]) paint(white, s + 1.6, s + 2.9, lat + sign * 1.1, .2);
    finish(`Grid-${i + 1}`);
  }

  const limits = pitWallRange(t);
  const length = forwardDistance(t, limits.start, limits.end);
  const segments = Math.ceil(length / t.spacing);
  for (let i = 0; i < segments; i++) {
    const s0 = limits.start + length * i / segments, s1 = limits.start + length * (i + 1) / segments;
    wall.beam(point(s0, wallOffset, .5), point(s1, wallOffset, .5), .45, 1.16);
    const cap = i < 2 || i >= segments - 2 ? yellow : blue;
    cap.beam(point(s0, wallOffset, 1.13), point(s1, wallOffset, 1.13), .47, .1);
    steel.beam(point(s0, wallOffset, 2.75), point(s1, wallOffset, 2.75), .07);
    if (i % 3 === 0 || i === segments - 1) steel.beam(point(s0, wallOffset, 1.18), point(s0, wallOffset, 2.75), .08);
  }
  finish('Pit-wall');
  for (let i = 0; i < t.count; i++) {
    const j = (i + 1) % t.count;
    if (!f.inPit[i] || !f.inPit[j]) continue;
    const s = t.s[i];
    const a = f.pitLane[i], b = f.pitLane[j];
    if (Math.abs(a) > t.halfWidth[i] + 2.5 && Math.abs(b) > t.halfWidth[j] + 2.5) {
      paint(white, s, s + t.spacing, a - side * 2.4, .18, b - side * 2.4);
    }
    if (!f.garage[i] || i % 3 === 0) paint(blue, s, s + t.spacing, a + side * 2.4, .26, b + side * 2.4);
    if (!f.pitStraight[i] && i % 12 === 0 && Math.abs(signedDeltaS(t, 0, s)) > 2) {
      for (const sign of [-1, 1]) paint(white, s, s + 1.6, a + sign * .77, .28, b);
    }
  }
  finish('Pit-lane');
  for (const [name, s] of Object.entries(limits)) {
    paint(yellow, s - .2, s + .2, laneOffset, 2 * PIT_LANE_HALF - .5, laneOffset, 2 * PAINT);
    finish(`Pit-limit-${name}`);
  }

  const barrier = side > 0 ? f.barrierR : f.barrierL;
  /** What a monitor shows, `wide` by `high` metres around its middle. `at` as in inscribe(). */
  function picture(seed: number, wide: number, high: number, at: (right: number, up: number) => Point) {
    const cell = (m: Batch, x: number, y: number, w: number, h: number) => m.quad(at(x, y), at(x, y + h), at(x + w, y + h), at(x + w, y));
    const rows = 8, line = high * .88 / rows, left = -wide * .46;
    if (seed % 3 === 2) for (let k = 0; k < 14; k++) {
      // Traces of speed over the lap.
      const h = (n: number) => high * (.22 * Math.sin(n * .9 + seed) + .14 * Math.sin(n * 2.3 + seed * 2)), x = left + k * wide * .92 / 14, w = wide * .92 / 14;
      for (const [m, off] of [[lit[1], .16], [lit[2], -.14]] as const) m.quad(at(x, h(k) + off * high), at(x, h(k) + off * high + .012), at(x + w, h(k + 1) + off * high + .012), at(x + w, h(k + 1) + off * high));
    } else for (let row = 0; row < rows; row++) {
      const y = high * .44 - (row + .8) * line, n = (row * 7 + seed * 5) % 11;
      cell(lit[(n + seed) % 5 === 0 ? 2 : 0], left, y, wide * .05, line * .5);
      cell(lit[0], left + wide * .09, y, wide * (.12 + .008 * n), line * .5);
      for (let k = 0; k < 3; k++) cell(lit[(n + k * 3) % 4 ? 0 : (n + k) % 2 ? 1 : 2], left + wide * (.36 + .2 * k), y, wide * .13, line * .5);
    }
  }
  /** Where a team watches the race from the pit wall: a roof on two cheeks, its monitors in a row under it. people/garage.ts puts the engineers below. */
  function stand(team: Batch, crew: Crew | undefined, s: number, seed: number) {
    const at = (along: number, out: number, h: number) => point(s + along, wallOffset + side * out, h), half = 2.95;
    for (const end of [-1, 1]) {
      // A cheek is narrow at its foot, so that there is room to walk behind it.
      const outline = [[.24, 0], [.24, 2.92], [1.12, 2.92], [1.12, 2.3], [.74, 1.75], [.7, 0]] as const;
      const corner = (x: number, k: number) => at(end * x, outline[k][0], outline[k][1]);
      for (const x of [half, half - .07]) for (let k = 1; k + 1 < outline.length; k++) sign.tri(corner(x, 0), corner(x, k), corner(x, k + 1));
      outline.forEach(([out, h], k) => { const [next, high] = outline[(k + 1) % outline.length]; team.quad(at(end * half, out, h), at(end * (half - .07), out, h), at(end * (half - .07), next, high), at(end * half, next, high)); });
      // Written on it towards the way cars come from, and the way they go.
      if (crew) inscribe(white, crew.name, .2, (right, up) => at(end * (half + .005), .68 - side * end * right, 2.5 + up), .8);
    }
    sign.beam(at(-half - .06, .66, 2.97), at(half + .06, .66, 2.97), 1.06, .08);
    for (const out of [.12, 1.2]) team.beam(at(-half - .06, out, 2.92), at(half + .06, out, 2.92), .05, .3);
    light.beam(at(-half + .2, .7, 2.915), at(half - .2, .7, 2.915), .07, .03);
    if (crew) for (const [out, turn] of [[1.23, 1], [.09, -1]] as const) inscribe(white, crew.name, .21, (right, up) => at(turn * side * right, out, 2.81 + up));
    steel.beam(at(-half, .3, 1.72), at(half, .3, 1.72), .06);
    for (let k = 0; k < 6; k++) {
      const x = (k - 2.5) * .92;
      black.beam(at(x - .43, .3, 2.12), at(x + .43, .3, 2.12), .06, .56);
      picture(seed + k, .8, .5, (right, up) => at(x + side * right, .335, 2.12 + up));
    }
  }
  const apron = (at: number, outward: number, h: number) => point(at, side * (sampleAt(t, barrier, at) + outward), h);
  /**
   * APXGP's garage, as the film builds it: all in traffic white, so that the black car and crew stand out, with lines and tiles of light, and
   * across it a console of drawers and screens under an arch of ribs, after Santiago Calatrava. people/garage.ts knows its counter, and
   * people/motion/stop.ts keeps the crew before it. `cabinet`: how far inside the door its middle runs.
   */
  function filmGarage(s: number, depth: number, cabinet: number, name: string) {
    const at = (along: number, inward: number, h: number) => apron(s + along, inward, h), half = PIT_BOX_SPACING / 2 - .125;
    // Behind the console the back wall runs straight from corner to corner.
    const rear = (along: number, before: number, h: number): Point => {
      const [p, q] = [-1, 1].map(end => apron(s + end * PIT_BOX_SPACING / 2, depth - .4 - before, h)), k = along / PIT_BOX_SPACING + .5;
      return [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k, p[2] + (q[2] - p[2]) * k];
    };
    const sheet = (m: Batch, on: (u: number, v: number) => Point, u0: number, v0: number, u1: number, v1: number) => m.quad(on(u0, v0), on(u1, v0), on(u1, v1), on(u0, v1));
    /** Panels with joints between them, a grey skirting, and tiles of light from `t0` to `t1`. */
    const panels = (m: Batch, on: (off: number) => (u: number, h: number) => Point, u0: number, u1: number, t0: number, t1: number) => {
      sheet(m, on(.02), u0, 0, u1, 4.14);
      sheet(joint, on(.024), u0, 0, u1, .5);
      sheet(gold, on(.026), u0, .5, u1, .525);
      for (const h of [1.7, 2.9]) sheet(joint, on(.024), u0, h - .006, u1, h + .006);
      const count = Math.round((u1 - u0) / 1.6);
      for (let k = 1; k < count; k++) { const u = u0 + (u1 - u0) * k / count; sheet(joint, on(.024), u - .006, .525, u + .006, 4.14); }
      const across = Math.round((t1 - t0) / .42);
      for (let k = 0; k < across; k++) for (let row = 0; row < 7; row++) { const u = t0 + (t1 - t0) * k / across, h = .78 + row * .3; sheet(glow, on(.03), u + .03, h, u + (t1 - t0) / across - .03, h + .25); }
    };
    for (const end of [-1, 1]) panels(traffic, off => (u, h) => at(end * (half - off), u, h), .2, depth - .4, depth - 3.2, depth - 1.5);
    panels(pale, off => (u, h) => rear(u, off, h), -half, half, 0, 0);
    // The ceiling: fins from the door to the back wall, and a line of light between each two.
    const top = (along: number, k: number, h: number): Point => { const p = at(along, .3, h), q = rear(along, 0, h); return [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k, p[2] + (q[2] - p[2]) * k]; };
    sheet(ceiling, (u, k) => top(u, k, 4.12), -half, 0, half, 1);
    for (let n = 0; n < 11; n++) {
      const u = (n - 5) * 1.14, deep = (k: number) => 4.12 - .1 - .3 * Math.sin(Math.PI * k);
      for (let k = 0; k < 8; k++) for (const side of [-.025, .025]) traffic.quad(top(u + side, k / 8, 4.12), top(u + side, (k + 1) / 8, 4.12), top(u + side, (k + 1) / 8, deep((k + 1) / 8)), top(u + side, k / 8, deep(k / 8)));
      for (let k = 0; k < 8; k++) traffic.quad(top(u - .025, k / 8, deep(k / 8)), top(u + .025, k / 8, deep(k / 8)), top(u + .025, (k + 1) / 8, deep((k + 1) / 8)), top(u - .025, (k + 1) / 8, deep((k + 1) / 8)));
      if (n < 10) sheet(glow, (x, k) => top(x, k, 4.1), u + .53, .04, u + .61, .96);
    }

    const SPAN = 5.5, rise = (x: number) => Math.max(0, 1 - (x / SPAN) ** 2) ** .6, low = (x: number) => 1.12 + 1.38 * rise(x);
    // The counter in six pieces of drawers.
    const wide = 2 * SPAN / 6, front = cabinet - .42;
    for (let k = 0; k < 6; k++) {
      const x0 = -SPAN + k * wide, x1 = x0 + wide, face = (off: number) => (u: number, h: number) => at(u, front - off, h);
      black.beam(at(x0, cabinet, .06), at(x1, cabinet, .06), .7, .12);
      traffic.beam(at(x0, cabinet, .59), at(x1, cabinet, .59), .82, .94);
      traffic.beam(at(x0, cabinet, 1.09), at(x1, cabinet, 1.09), .95, .064);
      sheet(gold, face(0), x0, 1.035, x1, 1.055);
      for (const u of [x0, (x0 + x1) / 2]) sheet(joint, face(0), u - .006, .12, u + .006, 1.03);
      for (let j = 0; j < 5; j++) for (const u of [x0, (x0 + x1) / 2]) { const h = .12 + j * .182; sheet(joint, face(.004), u, h + .17, u + wide / 2, h + .182); sheet(steel, face(.02), u + .1, h + .135, u + wide / 2 - .1, h + .15); }
    }
    // The arch over it: a wall for the screens that rises from the ends of the counter, and a hood that leans out over whoever works there.
    const wall = cabinet + .2, profile = (x: number): [number, number][] => { const r = rise(x), h = low(x); return [[wall, 1.12], [wall, h], [wall - .55 * r, h + .14 * r], [wall - .57 * r, h + .01 + .2 * r], [wall + .15, h + .01 + .32 * r], [wall + .27, 1.12 + .6 * (h - 1.12)], [wall + .27, 0]]; };
    const steps = 32, along = (k: number) => SPAN * Math.sin(Math.PI * (k / steps - .5));
    for (let k = 0; k < steps; k++) {
      const [x0, x1] = [along(k), along(k + 1)], [p, q] = [profile(x0), profile(x1)];
      for (let j = 0; j + 1 < p.length; j++) (j === 1 || j === 3 ? pale : traffic).quad(at(x0, ...p[j]), at(x1, ...q[j]), at(x1, ...q[j + 1]), at(x0, ...p[j + 1]));
      glow.quad(at(x0, wall - .03, low(x0) - .01), at(x1, wall - .03, low(x1) - .01), at(x1, wall - .03 - .1 * rise(x1), low(x1) + .012), at(x0, wall - .03 - .1 * rise(x0), low(x0) + .012));
      gold.quad(at(x0, p[2][0] - .012, p[2][1] - .004), at(x1, q[2][0] - .012, q[2][1] - .004), at(x1, q[2][0] - .012, q[2][1] + .02), at(x0, p[2][0] - .012, p[2][1] + .02));
    }
    // Its ribs spring from the wall under the hood, sweep out before and above it and carry a second, slender arch.
    const tip = (x: number): Point => { const r = rise(x); return at(1.03 * x, wall - .98 * r, low(x) + .02 + .5 * r); };
    for (let n = 0; n < 25; n++) {
      const x = (n - 12) * .42, r = rise(x), h = low(x), bent = (a: number[], b: number[], t: number) => [0, 1].map(i => (1 - t) ** 2 * a[i] + 2 * t * (1 - t) * b[i] + t * t * [wall - .98 * r, h + .02 + .5 * r][i]);
      const under = (t: number) => bent([wall - .01, h - .2 * r], [wall - .42 * r, h - .06 * r], t), over = (t: number) => bent([wall, h + .1 * r], [wall - .5 * r, h + .2 * r], t), thick = (t: number) => .028 - .012 * t;
      for (let k = 0; k < 6; k++) {
        const [t0, t1] = [k / 6, (k + 1) / 6], place = ([inward, up]: number[], t: number, o: number) => at(x * (1 + .03 * t) + o * thick(t), inward, up);
        for (const o of [-1, 1]) traffic.quad(place(under(t0), t0, o), place(under(t1), t1, o), place(over(t1), t1, o), place(over(t0), t0, o));
        for (const edge of [under, over]) traffic.quad(place(edge(t0), t0, -1), place(edge(t0), t0, 1), place(edge(t1), t1, 1), place(edge(t1), t1, -1));
      }
    }
    for (let k = 0; k < steps; k++) traffic.beam(tip(along(k)), tip(along(k + 1)), .05);
    // Curves in the middle, tables to both sides.
    for (const [n, x, h, w, high] of [[2, 0, 1.76, 1.9, .88], [0, -2.06, 1.7, 1.9, .76], [1, 2.06, 1.7, 1.9, .76], [3, -3.86, 1.49, 1.2, .48], [4, 3.86, 1.49, 1.2, .48]]) {
      const on = (right: number, up: number) => at(x - side * right, wall - .085, h + up);
      black.beam(at(x - w / 2, wall - .05, h), at(x + w / 2, wall - .05, h), .06, high);
      if (n > 1) picture(n < 3 ? 2 : 3 * n - 1, w - .08, high - .08, on);
      else for (let row = 0; row < 13; row++) for (let k = 0; k < 7; k++) {
        const u = -.89 + k * .256, v = .33 - row * .054, dice = (row * 5 + k * 3 + n * 4) % 11, wide = row ? .13 + .009 * dice : .236;
        (row ? dice < 4 ? cyan : dice < 6 ? lit[1] : dice === 6 ? lit[2] : lit[0] : cyan).quad(on(u, v), on(u, v + .03), on(u + wide, v + .03), on(u + wide, v));
      }
    }
    for (const x of [-2.2, .4, 2.7]) black.beam(at(x - .13, cabinet - .12, 1.13), at(x + .13, cabinet - .12, 1.13), .19, .014);
    for (const end of [-1, 1]) inscribe(black, name, .42, (right, up) => at(end * (half - .03), 1.75 + end * side * right, 2.12 + up));
  }
  for (let i = 0; i < PIT_BOX_COUNT; i++) {
    const s = box + (i - (PIT_BOX_COUNT - 1) / 2) * PIT_BOX_SPACING;
    const lat = laneOffset + side * PIT_BOX_LATERAL;
    paint(blue, s - 2.7, s + 2.7, lat, 2.3);
    for (const sign of [-1, 1]) {
      const line = s + sign * 2.85;
      paint(white, line - .1, line + .1, lat, 2.7);
      paint(white, s - 2.75, s + 2.75, lat + sign * 1.26, .16);
    }
    paint(yellow, s + 1.65, s + 1.8, lat, 2.3, lat, 2 * PAINT);
    finish(`Pit-box-${i + 1}`);

    // Leave each opening clear. The garage shoulders follow the outer wall, not a fixed road width.
    const k = indexAtS(t, s);
    const depth = Math.min(10, f.garageDepth[k]);
    const a = s - PIT_BOX_SPACING / 2, b = s + PIT_BOX_SPACING / 2;
    const bay = (m: Batch, offset: number, y: number, width: number, height: number) =>
      m.beam(apron(a, offset, y), apron(b, offset, y), width, height);
    const team = new Batch('Team trim', new Color(ctx.teamColors[i] ?? '#475261').getHex(), .39, 'paint'), crew = crews[i], film = crew?.team === 'apxgp';
    bay(film ? epoxy : concrete, depth / 2 - .25, -.14, depth + .5, .26);
    bay(film ? traffic : steel, depth - .2, 2, .4, 4.5);
    if (f.pitStraight[k]) stand(team, crew, s, i);
    bay(team, -.08, 3.67, .24, .38);
    bay(black, -.08, 3.38, .25, .18);
    if (film) bay(glow, .52, 3.21, .14, .09); else bay(light, .52, 3.21, .32, .09);
    if (depth > 2.4) {
      const cabinet = Math.min(3.1, depth - 1.2);
      if (film) filmGarage(s, depth, cabinet + SET_BACK, crew.name);
      else for (const k of [-1, 1]) {
        const station = s + k * 3.68;
        const shelf = (m: Batch, at: number, level: number, length: number, width: number, height: number) =>
          m.beam(apron(station - length / 2, at, level), apron(station + length / 2, at, level), width, height);
        // A counter to stand at: people/garage.ts knows its height.
        shelf(black, cabinet, .53, 3.65, .82, 1.06);
        shelf(team, cabinet - .42, .51, 3.52, .04, .9);
        for (let j = 1; j < 6; j++) shelf(steel, cabinet - .45, j * .158 + .065, 3.44, .045, .032);
        shelf(white, cabinet, 1.09, 3.8, .95, .064);
        shelf(steel, cabinet, 1.55, .16, .16, .87);
        shelf(black, cabinet, 2.1, 2.16, .13, 1.04);
        shelf(glass, cabinet - .078, 2.1, 1.99, .04, .89);
        picture(2 * i + (k + 1) / 2, 1.99, .89, (right, up) => apron(station - side * right, cabinet - .102, 2.1 + up));
        shelf(light, cabinet, 3.86, 5, .32, .06);
      }
      if (!film) {
        bay(team, depth - .48, 1.45, .1, .33);
        bay(light, depth - .54, 2.9, .1, .056);
      }
    }
    team.flush(`Pit-bay-${i + 1}`);
    teamPanels.push(...team.parts);
    concrete.beam(apron(a, .2, 2), apron(a, depth, 2), .24, 4.3);
    if (i === PIT_BOX_COUNT - 1) concrete.beam(apron(b, .2, 2), apron(b, depth, 2), .24, 4.3);
    bay(steel, depth / 2 - .8, 4.3, depth + 1.6, .32);
    bay(light, -.9, 4.08, .36, .12);
    bay(sign, -1.55, 4.54, .28, .62);
    bay(team, -1.55, 4.87, .3, .05);
    // Over the door the name of its team, and the number of each car over its half.
    if (crew) {
      const over = (along: number) => (right: number, up: number) => apron(s + along - side * right, -1.695, 4.35 + up);
      inscribe(white, crew.name, .38, over(0));
      crew.numbers.slice(0, 2).forEach((number, n) => inscribe(white, String(number), .38, over(n ? 4.1 : -4.1)));
    }
    bay(glass, depth / 2, 6.15, depth, 3.5);
    bay(steel, -.09, 6.82, .17, .095);
    bay(white, -.12, 5, .2, .18);
    for (let pane = 0; pane < 5; pane++) {
      const post = a + pane * PIT_BOX_SPACING / 5;
      steel.beam(apron(post, -.07, 4.7), apron(post, -.07, 7.96), pane ? .085 : .18);
      steel.beam(apron(post, -1.62, 7.93), apron(post, -.12, 7.48), .09);
    }
    for (const level of [8.52, 8.98, 9.26]) bay(steel, -.96, level, .056, .056);
    for (const post of [a, s]) steel.beam(apron(post, -.96, 8.16), apron(post, -.96, 9.26), .075);
    bay(white, depth / 2 - 1.2, 8, depth + 2.6, .34);
    finish(`Pit-bay-${i + 1}`);
  }

  const detections = new Set<number>();
  for (const [i, zone] of t.drsZones.entries()) {
    if (!detections.has(zone.detection)) {
      paint(white, zone.detection - .14, zone.detection + .14, 0, sampleAt(t, t.halfWidth, zone.detection) * 2 - .8);
      detections.add(zone.detection);
    }
    for (const sign of [-1, 1]) {
      const s = zone.activation + sign * .35;
      paint(white, s - .1, s + .1, 0, sampleAt(t, t.halfWidth, s) * 2 - .8);
    }
    finish(`DRS-lines-${i + 1}`);
  }
  return [...all.flatMap(m => m.parts), ...teamPanels, ...markerBoards(ctx)];
}
