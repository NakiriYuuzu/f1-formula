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

/** Who has which garage: the short name of the team and the numbers of its cars. */
export interface Crew { name: string; numbers: readonly number[] }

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
  // Lit pictures: timing in rows, a map, a curve.
  const lit = [new Batch('Screen text', 0x7d8a92, .3, 'line'), new Batch('Screen green', 0x15803c, .3, 'line'), new Batch('Screen yellow', 0x8f6c10, .3, 'line'), new Batch('Screen blue', 0x173f80, .3, 'line')];
  // The same colours on tarmac, where they wear.
  const worn = new Map([white, black, yellow, blue].map(m => [m, new Batch(`${m.name} on tarmac`, m.color, m.roughness, 'roadPaint')]));
  const all = [white, black, yellow, blue, sign, ...worn.values(), concrete, wall, steel, glass, light, ...lit];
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
    const apron = (at: number, outward: number, h: number) => point(at, side * (sampleAt(t, barrier, at) + outward), h);
    const bay = (m: Batch, offset: number, y: number, width: number, height: number) =>
      m.beam(apron(a, offset, y), apron(b, offset, y), width, height);
    bay(concrete, depth / 2 - .25, -.14, depth + .5, .26);
    bay(steel, depth - .2, 2, .4, 4.5);
    const team = new Batch('Team trim', new Color(ctx.teamColors[i] ?? '#475261').getHex(), .39, 'paint'), crew = crews[i];
    if (f.pitStraight[k]) stand(team, crew, s, i);
    bay(team, -.08, 3.67, .24, .38);
    bay(black, -.08, 3.38, .25, .18);
    bay(light, .52, 3.21, .32, .09);
    if (depth > 2.4) {
      const cabinet = Math.min(3.1, depth - 1.2);
      for (const k of [-1, 1]) {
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
      bay(team, depth - .48, 1.45, .1, .33);
      bay(light, depth - .54, 2.9, .1, .056);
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
