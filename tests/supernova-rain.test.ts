import { expect, test } from 'bun:test';
import { PlaneGeometry, Vector4 } from 'three';
import { FILM_GRID } from '../src/data/filmGrid';
import { buildCar } from '../src/supernova/car';
import { carTop, TOP } from '../src/supernova/effects/carTop';
import { DROPS, DROP_FLOATS, PANES, WetGlass } from '../src/supernova/effects/glass';
import type { Part } from '../src/supernova/contract';
import { shelterRoad } from '../src/supernova/circuit/shelter';
import { finishes, pack, VERTEX_FLOATS } from '../src/supernova/mesh';
import { fallen, rainfall } from '../src/supernova/render/layers/weather';
import { shelterClip } from '../src/supernova/render/shadows';

test('the rain keeps falling evenly hours into a race, and stands still for an eye that goes along with it', () => {
  const wind = [1.9, 1.2], at = fallen(7200, [900, 40, -1300], wind), later = fallen(7200.01, [900 + .019, 40 - .06, -1300 + .012], wind);
  at.drift.forEach((v, i) => expect(later.drift[i]).toBeCloseTo(v, 6));
  // An eye that falls at 6 m/s keeps up with drops of 1.5 mm. Smaller ones rise past it, larger ones overtake it.
  expect(later.falls[1]).toBeCloseTo(at.falls[1], 6);
  expect(later.falls[0]).toBeGreaterThan(at.falls[0]);
  expect(later.falls[2]).toBeLessThan(at.falls[2]);
  expect([...at.drift, ...at.falls].every(v => v >= 0 && v < 14)).toBe(true);
});

test('heavier rain has more drops, and more large ones among them', () => {
  const rains = [0, .1, .42, .7, .92].map(rainfall);
  expect(rains[0].share).toBe(0);
  for (let i = 1; i < rains.length; i++) {
    expect(rains[i].share).toBeGreaterThan(rains[i - 1].share);
    expect(rains[i].fineness).toBeLessThan(rains[i - 1].fineness);
  }
  expect(rains.at(-1)!.share).toBeCloseTo(1, 1);
});

test('what keeps the rain off is looked at from straight above, north up', () => {
  const seen = (x: number, y: number, z: number) => new Vector4(x, y, z, 1).applyMatrix4(shelterClip(100, -50, 130)).toArray();
  expect(seen(100, 130, -50)).toEqual([0, 0, 0, 1]);
  expect(seen(180, -70, -130)).toEqual([1, 1, 1, 1]);
});

test('rain lands on the upper side of a car: wings, halo and tyres, and nowhere beside it', () => {
  const tops = carTop(pack(buildCar(FILM_GRID.teams[0], false, 'mid')));
  const at = (x: number, z: number) => tops[Math.floor(((z - TOP.middle) / TOP.length + .5) * TOP.along) * TOP.across + Math.floor((x / TOP.width + .5) * TOP.across)];
  expect(at(0, -2.2)).toBeWithin(.7, 1); // rear wing
  expect(at(.6, 2.6)).toBeWithin(.07, .35); // front wing
  expect(at(0, .7)).toBeWithin(.6, .95); // halo
  expect(at(.8, 1.8)).toBeWithin(.6, .75); // front tyre
  expect(at(.9, .5)).toBe(0); // the road between the wheels
  expect(Math.max(...tops)).toBeLessThan(1.3);
});

const weather = { rain: .8, speed: 0, aspect: 16 / 9 };
/** The drops on a glass that has been driven through the rain for some seconds at 60 frames a second. */
function driven(glass: WetGlass, from: number, to: number, speed: number) {
  for (let i = Math.round(from * 60); i <= to * 60; i++) glass.update({ ...weather, speed, time: i / 60 }, false);
  return glass.drops.filter(drop => !drop.bead);
}

test('the same race puts the same drops on the glass, whatever the frame rate, and other ones in each view', () => {
  const drops = (seed: number, rate: number) => {
    const glass = new WetGlass('tcam', seed), list = new Float32Array(DROPS * DROP_FLOATS);
    for (let i = 0; i <= 8 * rate; i++) glass.update({ ...weather, speed: 40, time: 100 + i / rate }, i === 0);
    return list.slice(0, glass.write(list, 108) * DROP_FLOATS);
  };
  expect(drops(0, 60).length).toBeGreaterThan(20 * DROP_FLOATS);
  expect(drops(0, 60)).toEqual(drops(0, 60));
  expect(drops(0, 30)).toEqual(drops(0, 60));
  expect(drops(1, 60)).not.toEqual(drops(0, 60));
});

test('drops sit on the glass of a standing car and stream off a fast one', () => {
  const still = driven(new WetGlass('tcam', 0), 50, 62, 0), fast = driven(new WetGlass('tcam', 0), 50, 62, 75);
  expect(still.filter(({ vx, vy }) => !vx && !vy).length).toBeGreaterThan(.8 * still.length);
  const { half } = PANES.tcam, away = fast.filter(({ r, x, y }) => r > .6 && Math.hypot(x, y) > .5 * half);
  // Outwards, all of them.
  expect(away.length).toBeGreaterThan(0);
  expect(away.every(({ x, y, vx, vy, age }) => !age || x * vx + y * vy > 0)).toBe(true);
  expect(fast.length).toBeLessThan(DROPS);
});

test('a tear-off clears the visor', () => {
  const visor = new WetGlass('visor', 0), { wiped } = PANES.visor;
  const before = driven(visor, 3 * wiped - 6, 3 * wiped - .05, 20).length, after = driven(visor, 3 * wiped, 3 * wiped + .3, 20).length;
  expect(before).toBeGreaterThan(25);
  expect(after).toBeLessThan(.4 * before);
});

test('a dry glass dries, a jump in the race starts with drops that have been there for a while', () => {
  const glass = new WetGlass('visor', 0);
  glass.update({ ...weather, time: 500 }, true);
  expect(glass.drops.length).toBeGreaterThan(15);
  for (let i = 0; i < 40 * 60; i++) glass.update({ ...weather, rain: 0, speed: 70, time: 500 + i / 60 }, false);
  expect(glass.drops.length).toBe(0);
});

test('the road under a roof is told so for good, whatever the weather; under a lamp or a fence it is not', () => {
  const slab = (finish: Part['finish'], wide: number, long: number, x: number, y: number, z: number, pieces = 1): Part =>
    ({ geometry: new PlaneGeometry(wide, long, pieces, pieces).rotateX(-Math.PI / 2).translate(x, y, z), finish, name: finish!, color: 0x888888, roughness: .9 });
  const mesh = pack([
    slab('asphalt', 12, 200, 0, 0, 0, 40), slab('asphalt', 12, 40, 0, 6, 60, 8),
    slab('facade', 20, 40, 0, 5, -40), slab('lamp', 1, 1, 0, 8, 20), slab('meshFence', 20, 20, 0, 5, 0), slab('barrier', 20, 10, 0, 1, 20),
  ], true);
  shelterRoad(mesh);
  const at = (z: number, y = 0) => {
    const { vertices } = mesh, shares: number[] = [];
    for (let v = 0; v < vertices.length; v += VERTEX_FLOATS) if (vertices[v + 11] === finishes.asphalt && Math.hypot(vertices[v + 1] - y, vertices[v + 2] - z) < .01) shares.push(vertices[v + 13]);
    expect(shares.length).toBeGreaterThan(5);
    return Math.max(...shares);
  };
  expect(at(-40)).toBe(1);
  expect(at(-20)).toBe(0); // at its edge the wind brings the rain in
  expect(at(-15)).toBe(0);
  expect(at(0)).toBe(0);
  expect(at(20)).toBe(0);
  // A road under a bridge, and the road on it.
  expect(at(60)).toBe(1);
  expect(at(60, 6)).toBe(0);
});
