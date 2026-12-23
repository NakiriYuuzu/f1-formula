import { Color } from 'three';
import { GRID_LAYOUT, type SceneryContext } from '../../render/track/context';
import { PIT_BOX_COUNT, PIT_BOX_LATERAL, PIT_BOX_SPACING, PIT_LANE_HALF } from '../../render/track/trackFrame';
import { forwardDistance, indexAtS, sampleAt, signedDeltaS } from '../../track/loop';
import { pitLaneOffsetAt, pitWallRange } from '../../track/pit';
import { poseAt } from '../../track/project';
import type { Part } from '../contract';
import { Batch, type Point } from './geometry';
import { markerBoards } from './markers';

/** How high paint lies on the tarmac (m): the tyres stand on that, and must not sink into it. */
export const PAINT = .004;

export function raceDetails(ctx: SceneryContext): Part[] {
  const { track: t, frame: f } = ctx;
  const { side, wallOffset, laneOffset, box } = t.pit;
  const white = new Batch('White paint', 0xfaf9f1, .61);
  const black = new Batch('Black paint', 0x15191d, .68);
  const yellow = new Batch('Safety yellow', 0xffc427, .57);
  const blue = new Batch('Lane blue', 0x168edd, .53);
  const concrete = new Batch('Concrete', 0xb9bfc2, .89);
  const steel = new Batch('Steel', 0x303a42, .44, undefined, .52);
  const glass = new Batch('Glazing', 0x284f65, .24, 'glass', .35);
  const light = new Batch('Work lights', 0xfff4de, .2, 'lamp');
  // The same colours on tarmac, where they wear.
  const worn = new Map([white, black, yellow, blue].map(m => [m, new Batch(`${m.name} on tarmac`, m.color, m.roughness, 'roadPaint')]));
  const all = [white, black, yellow, blue, ...worn.values(), concrete, steel, glass, light];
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
    concrete.beam(point(s0, wallOffset, .5), point(s1, wallOffset, .5), .45, 1.16);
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
    const team = new Batch('Team trim', new Color(ctx.teamColors[i] ?? '#475261').getHex(), .39, 'paint');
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
        for (let j = 0; j < 4; j++) shelf(j ? blue : white, cabinet - .11, 2.35 - j * .16, 1.66 - j * .28, .03, .05);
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
    bay(i % 2 ? blue : white, -1.55, 4.54, .28, .59);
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
