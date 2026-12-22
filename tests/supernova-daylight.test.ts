import { expect, test } from 'bun:test';
import { COVER, elevation, heavens, siteOf, skyAt, startHour, type Sky } from '../src/supernova/daylight';
import type { WeatherKind } from '../src/core/types';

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
