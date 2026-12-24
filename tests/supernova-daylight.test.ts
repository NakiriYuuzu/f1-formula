import { expect, test } from 'bun:test';
import { cloudsOver, COVER, elevation, getsDark, heavens, siteOf, skyAt, startHour, type Sky } from '../src/supernova/daylight';
import type { WeatherKind } from '../src/core/types';
import { REAL_TRACK_DEFS } from '../src/data/tracks';
import { useSeasonTracks } from './seasonFixture';

useSeasonTracks();

const at = (circuit: string, hour: number, weather: WeatherKind = 'clear', rain = 0, wet = 0) =>
  skyAt(siteOf(circuit), hour, { cover: COVER[weather], rain, wet });
/** The last hour with the sun above the horizon. */
function sunset(circuit: string) {
  let hour = 12;
  while (elevation(heavens(siteOf(circuit), hour).sun) > -.27) hour += .01;
  return hour;
}
/** Share of light that crosses this many kilometres of air at the ground, without the part the gas itself takes. */
const passes = (sky: Sky, km: number) => Math.exp(-(sky.haze * 1.07 + sky.mist) * km);

test('the sun sets over a circuit when it does on race day', () => {
  // Local times from the almanac.
  expect(Math.abs(sunset('yas-marina') - (17 + 33 / 60))).toBeLessThan(.08);
  expect(Math.abs(sunset('las-vegas') - (16 + 32 / 60))).toBeLessThan(.08);
  expect(Math.abs(sunset('silverstone') - (21 + 26 / 60))).toBeLessThan(.08);
});

test('the sun stands in the south at noon in the north, in the north at noon in the south, and sets in the west', () => {
  // x is east, z is south.
  expect(heavens(siteOf('spa'), 13.7).sun[2]).toBeGreaterThan(.4);
  expect(heavens(siteOf('interlagos'), 12).sun[2]).toBeLessThan(0);
  expect(heavens(siteOf('melbourne'), 13).sun[2]).toBeLessThan(-.4);
  expect(heavens(siteOf('spa'), 20).sun[0]).toBeLessThan(-.8);
});

test('a session starts in the light its setting asks for', () => {
  for (const id of ['spa', 'yas-marina', 'las-vegas', 'melbourne', 'silverstone', 'singapore', 'an invented one']) {
    const height = (time: 'day' | 'dusk' | 'night') => elevation(heavens(siteOf(id), startHour(siteOf(id), time)).sun);
    expect(height('day')).toBeGreaterThan(20);
    expect(height('dusk')).toBeGreaterThan(4);
    expect(height('dusk')).toBeLessThan(5.5);
    expect(height('night')).toBeLessThan(-11);
  }
  expect(startHour(siteOf('las-vegas'), 'night')).toBe(22);
});

test('the circuits with floodlights are those that race into the night, and any other where the player does', () => {
  const real = REAL_TRACK_DEFS.map(({ id }) => id);
  expect(real.filter(id => getsDark(siteOf(id))).sort()).toEqual(['bahrain', 'jeddah', 'las-vegas', 'lusail', 'singapore', 'yas-marina']);
  for (const id of real) {
    const site = siteOf(id), dark = (time: 'day' | 'dusk' | 'night') => getsDark(site, startHour(site, time));
    expect({ id, dusk: dark('dusk'), night: dark('night') }).toEqual({ id, dusk: true, night: true });
    if (!getsDark(site)) expect(dark('day')).toBe(false);
  }
});

test('floodlights take over as the sun goes, without a jump in the light', () => {
  let before = at('yas-marina', 16);
  expect(before.night).toBeLessThan(.05);
  // Two seconds of a race at a time, through sunset into the night.
  for (let hour = 16; hour < 20; hour += 1 / 1800) {
    const sky = at('yas-marina', hour);
    expect(sky.night).toBeGreaterThanOrEqual(before.night);
    expect(sky.night - before.night).toBeLessThan(.004);
    expect(Math.abs(Math.log(sky.solar / before.solar))).toBeLessThan(.05);
    expect(Math.abs(sky.key - before.key)).toBeLessThan(.001);
    before = sky;
  }
  expect(before.night).toBeCloseTo(1, 4);
  expect(before.light).toBe(before.moon);
});

test('the moon takes over while neither it nor the sun lights anything, not even the clouds', () => {
  for (const id of ['yas-marina', 'spa', 'las-vegas', 'melbourne', 'singapore']) {
    let changes = 0, before = at(id, 15);
    for (let hour = 15; hour < 24; hour += 1 / 1800) {
      const sky = at(id, hour);
      const [x, y, z] = before.light, turn = x * sky.light[0] + y * sky.light[1] + z * sky.light[2];
      if (turn < Math.cos(Math.PI / 180)) {
        changes++;
        expect(before.lunar).toBe(0);
        // From 2.4 km up the horizon lies 1.57 degrees down, and half the sun is another quarter.
        expect(elevation(heavens(siteOf(id), hour).sun)).toBeLessThan(-1.85);
      }
      expect(sky.lunar - before.lunar).toBeLessThan(.002);
      before = sky;
    }
    expect(changes).toBe(1);
    expect(before.lunar).toBeGreaterThan(.33);
  }
});

test('a mountain 15 km away shows on a clear day, and rain closes the view in', () => {
  for (const id of ['spa', 'spielberg', 'monaco', 'suzuka', 'barcelona']) {
    expect(passes(at(id, 14), 15)).toBeGreaterThan(.25);
    expect(passes(at(id, 14, 'lightRain', .35, 1), 15)).toBeLessThan(.01);
    expect(passes(at(id, 14, 'heavyRain', 1, 1), 2)).toBeLessThan(.01);
  }
});

test('a closed deck hides the sun and is darker than a clear sky', () => {
  const clear = at('spa', 15), closed = at('spa', 15, 'heavyRain', 1, 1);
  expect([clear.overcast, clear.deck]).toEqual([0, 0]);
  expect(closed.overcast).toBe(1);
  expect(closed.solar).toBeLessThan(clear.solar);
});

test('no two circuits share their clouds, a race there always finds the same ones, and they tower in the afternoon', () => {
  const ids = REAL_TRACK_DEFS.map(({ id }) => id), over = (id: string, hour: number) => cloudsOver(siteOf(id), hour);
  expect(new Set(ids.map(id => over(id, 15).place.join())).size).toBe(new Set(ids.map(id => siteOf(id).join())).size);
  for (const id of ids) {
    expect(over(id, 15)).toEqual(over(id, 15));
    expect(over(id, 9).heaps).toBeLessThan(over(id, 15).heaps);
    for (const hour of [6, 9, 12, 15, 18, 21, 26]) {
      const { more, heaps, veil } = over(id, hour);
      expect(Math.abs(more)).toBeLessThanOrEqual(.14);
      expect(heaps).toBeWithin(.4, 1.001);
      expect(veil).toBeWithin(0, 1.001);
      // A clear day keeps its sky open, and no sky is without a cloud.
      expect(COVER.clear + more).toBeWithin(.15, .45);
    }
  }
});

test('the white balance is set for the afternoon sun and left there until a closed sky, which is bluer, or floodlights take over', () => {
  const at = (id: string, time: 'day' | 'dusk' | 'night', cover = .3) => skyAt(siteOf(id), startHour(siteOf(id), time), { cover, rain: 0, wet: 0 }).balance;
  const [red, green, blue] = at('silverstone', 'day');
  expect(red).toBeWithin(.92, .97);
  expect(green).toBe(1);
  expect(blue).toBeWithin(1.03, 1.1);
  for (const [k, v] of at('monaco', 'dusk').entries()) expect(v).toBeCloseTo([red, green, blue][k], 1);
  expect(at('bahrain', 'night')).toEqual([1, 1, 1]);
  const [red1, , blue1] = at('spa', 'day', 1);
  expect(red1 / blue1).toBeWithin(1.05, 1.15);
});
