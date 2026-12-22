import { expect, test } from 'bun:test';
import { COVER, siteOf, skyAt, startHour } from '../src/supernova/daylight';
import { createPanoramas, STRIPS } from '../src/supernova/render/panoramas';

const spa = siteOf('spa');
const sky = (cover: number, hour = 15) => skyAt(spa, hour, { cover, rain: 0, wet: 0 });
/** The cover the viewer sees: that of both panoramas by their share. */
function shownCover({ painted }: ReturnType<typeof createPanoramas>, turnover: number) {
  const [a, b = a] = painted;
  return a.cover * (1 - turnover) + b.cover * turnover;
}

test('a change of weather drifts in at any frame rate and replay speed: no frame paints the whole sky', () => {
  for (const [fps, speed] of [[60, 1], [30, 1], [20, 1], [60, 2], [60, 4], [30, 4], [144, 1]]) {
    const clouds = createPanoramas(), step = speed / fps;
    let cover = COVER.clear, last = 0, before = COVER.clear;
    clouds.next(sky(cover), 0, 0, false);
    for (let time = step; time < 150; time += step) {
      cover += (COVER.lightRain - cover) * (1 - Math.exp(-step / 25)); // as in racing.ts
      const { stroke, turnover } = clouds.next(sky(cover, 15 + time / 3600), time, step, false);
      expect(stroke?.columns ?? 0).toBeLessThanOrEqual(8 / STRIPS);
      expect(Math.abs(turnover - last)).toBeLessThanOrEqual(step / 2.5 + 1e-5);
      const seen = shownCover(clouds, turnover);
      expect(cover - seen).toBeLessThan(.21);
      expect(Math.abs(seen - before)).toBeLessThan(.021);
      [last, before] = [turnover, seen];
    }
    expect(before).toBeCloseTo(COVER.lightRain, 1);
  }
});

test('nor does the moon when it takes over from the sun', () => {
  const site = siteOf('yas-marina'), clouds = createPanoramas(), lights = new Set<string>();
  const at = (time: number) => skyAt(site, 17.6 + time / 3600, { cover: COVER.clear, rain: 0, wet: 0 });
  clouds.next(at(0), 0, 0, false);
  for (let time = 1 / 30; time < 400; time += 1 / 30) {
    const now = at(time);
    lights.add(now.light === now.moon ? 'moon' : 'sun');
    expect(clouds.next(now, time, 1 / 30, false).stroke?.columns ?? 0).toBeLessThan(.1);
  }
  expect([...lights]).toEqual(['sun', 'moon']);
});

test('dragging the replay bar keeps the clouds until the light or the weather is another', () => {
  const clouds = createPanoramas();
  let whole = 0;
  const seek = (time: number, cover = COVER.clear) => {
    const frame = clouds.next(sky(cover, 15 + time / 3600), time, 0, true);
    if (frame.stroke?.columns === 1) whole++;
    return frame;
  };
  clouds.next(sky(COVER.clear), 0, 0, false);
  // Ten minutes in two seconds of dragging, and back. The clouds stay where they are.
  for (let i = 0; i < 120; i++) expect(seek(5 * i).ages[0]).toBe(0);
  for (let i = 120; i > 0; i--) seek(5 * i);
  expect(whole).toBe(0);
  // Two hours, in which the sun moves on by 30 degrees.
  for (let i = 0; i < 120; i++) seek(60 * i);
  expect(whole).toBeGreaterThan(3);
  expect(whole).toBeLessThan(12);
  // Into the rain and out of it.
  whole = 0;
  seek(7200, COVER.heavyRain);
  seek(7205, COVER.heavyRain);
  expect(whole).toBe(1);
  seek(7210);
  expect(whole).toBe(2);
});

test('a seek into a half finished change shows the newer clouds, and drops a panorama begun for another moment', () => {
  const clouds = createPanoramas();
  clouds.next(sky(.3), 0, 0, false);
  let time = 0, frame = clouds.next(sky(.36), time, 1 / 60, false);
  expect(frame.stroke).toEqual({ map: 1, first: 0, columns: 1 / STRIPS });
  frame = clouds.next(sky(.3), 100, 0, true);
  expect([frame.stroke, frame.turnover]).toEqual([undefined, 0]);
  time = 100;
  const play = () => clouds.next(sky(.36), time += 1 / 60, 1 / 60, false);
  while (frame.turnover < .5) frame = play();
  frame = clouds.next(sky(.36), 300, 0, true);
  expect([frame.stroke, frame.fresh, frame.turnover]).toEqual([undefined, true, 1]);
});

test('switching the showroom between day and night, or dry and wet, paints the new sky at once', () => {
  const clouds = createPanoramas(), day = startHour(spa, 'day'), night = startHour(spa, 'night');
  const columns = (cover: number, hour: number) => clouds.next(sky(cover, hour), 4, 0, false).stroke?.columns;
  expect(columns(COVER.clear, day)).toBe(1);
  expect(columns(COVER.clear, day)).toBeUndefined();
  expect(columns(COVER.clear, night)).toBe(1);
  expect(columns(COVER.lightRain, night)).toBe(1);
  expect(columns(COVER.lightRain, night)).toBeUndefined();
});
