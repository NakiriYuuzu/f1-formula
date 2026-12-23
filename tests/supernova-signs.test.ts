import { expect, test } from 'bun:test';
import type { CarRenderState } from '../src/core/types';
import { getLayout } from '../src/data/tracks';
import { TrackFrame } from '../src/render/track/trackFrame';
import { BEHIND, furnish, GATE, LANE, OPENING } from '../src/supernova/circuit/furniture';
import { Batch, type Point } from '../src/supernova/circuit/geometry';
import { hoardings, inscribe, sheetOf, signsOf } from '../src/supernova/circuit/signs';
import { Recovery } from '../src/supernova/effects/recovery';
import { signedDeltaS } from '../src/track/loop';
import { barrierLimits, poseAt, projectToTrack } from '../src/track/project';

test('hoardings read from left to right on both sides of the road, and hang only where they may', () => {
  const signs = signsOf('spa', 2), open = (i: number) => i % 500 < 40 ? 0 : 1;
  for (const side of [1, -1] as const) {
    const boards = hoardings(signs, 3000, 2, side, .4, open), written = boards.filter(piece => piece && piece.u[0] !== piece.u[1]);
    expect(boards.every((piece, i) => !piece || open(i) > 0)).toBe(true);
    expect(boards.filter(Boolean).length / 3000).toBeWithin(.25, .5);
    expect(written.length).toBeGreaterThan(300);
    // Who looks at the right barrier has the way the cars go on his left.
    for (const { u: [from, to] } of written as NonNullable<typeof written[number]>[]) expect(Math.sign(to - from)).toBe(-side);
  }
});

test('the sheet has every word whole, with a bare edge around it', () => {
  for (const id of ['silverstone', 'spa', 'singapore', 'porto-lumen']) {
    const signs = signsOf(id, 2), { width, height, data } = sheetOf(signs), ink = (x: number, y: number) => data[2 * (y * width + x) + 1];
    expect(data.length).toBe(2 * width * height);
    for (const { u, v } of signs.words) {
      const [left, right] = u.map(at => Math.round(at * width)), [top, bottom] = v.map(at => Math.round(at * height));
      let dark = 0;
      for (let y = top; y < bottom; y++) {
        expect([ink(left, y), ink(right - 1, y)]).toEqual([0, 0]);
        for (let x = left; x < right; x++) if (ink(x, y) > 128) dark++;
      }
      expect(dark / (right - left) / (bottom - top)).toBeWithin(.08, .4);
    }
  }
});

test('faces that make up letters stay within the width given to them, first letter left', () => {
  const ink = new Batch('Ink', 0), at = (right: number, up: number): Point => [right, up, 0];
  inscribe(ink, 'LI', 1, at, 1.2);
  ink.flush();
  const { array } = ink.parts[0].geometry.getAttribute('position'), xs = [...array].filter((_, i) => i % 3 === 0), ys = [...array].filter((_, i) => i % 3 === 1);
  expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(1.21);
  // The foot of the L is on the left of the bare foot beside the I.
  const foot = xs.filter((_, i) => ys[i] < .02);
  expect(Math.min(...foot)).toBeCloseTo(Math.min(...xs), 1);
});

test('a recovery vehicle waits behind the barrier and leaves only through its opening, which blocks close until then', () => {
  const t = getLayout('spa'), f = new TrackFrame(t), { bays, blocks } = furnish(t, f, []), recovery = new Recovery(t, bays), bay = bays[3];
  const wall = (s: number) => { const { min, max } = barrierLimits(t, s, bay.side); return bay.side > 0 ? max : -min; };
  expect(projectToTrack(t, bay.x, bay.z).lateral * bay.side - wall(bay.s)).toBeCloseTo(BEHIND, 0);
  const closing = blocks.filter(({ corner }) => corner === GATE + 3), along = closing.map(({ s }) => signedDeltaS(t, bay.s, s)).sort((a, b) => a - b);
  expect(along[0] - .8).toBeLessThan(OPENING[0] + .1);
  expect(along.at(-1)! + .8).toBeGreaterThan(OPENING[1] - .1);
  const at = poseAt(t, bay.s + 180, bay.side * (t.halfWidth[0] + 5)), car = { carId: 4, ...at, speed: 0, surface: 'grass', visible: true, ghost: false } as unknown as CarRenderState;
  for (let time = 0; time <= 40; time += .25) recovery.update(time, { cars: [car], raceControl: { mode: 'sc', sectorFlags: [1, 1, 1] } });
  let crossed = 0;
  for (let time = 0; time < 30; time += .05) {
    const { x, z, yaw, gate } = recovery.trucks(time)[3];
    for (const u of [-1.1, 1.1]) for (let v = -2.4; v <= 2.4; v += .4) {
      const { s, lateral } = projectToTrack(t, x + u * Math.cos(yaw) + v * Math.sin(yaw), z - u * Math.sin(yaw) + v * Math.cos(yaw)), off = lateral * bay.side - wall(s);
      if (Math.abs(off) > .15 || signedDeltaS(t, bay.s, s) > 60) continue;
      crossed++;
      expect(signedDeltaS(t, bay.s, s)).toBeWithin(OPENING[0], OPENING[1]);
      expect(gate).toBe(1);
    }
  }
  expect(crossed).toBeGreaterThan(20);
  expect(LANE).toBeGreaterThan(1.2);
});
