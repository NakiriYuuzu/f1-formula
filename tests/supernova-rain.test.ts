import { expect, test } from 'bun:test';
import { PlaneGeometry, Vector4 } from 'three';
import { FILM_GRID } from '../src/data/filmGrid';
import { buildCar } from '../src/supernova/car';
import { carTop, TOP } from '../src/supernova/effects/carTop';
import { DROPS, DROP_FLOATS, openingOf, PANES, VIEW, WetGlass, type Glass } from '../src/supernova/effects/glass';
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

const weather = { rain: .8, speed: 0, yaw: 0, aspect: 16 / 9 };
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
  const half = VIEW * PANES.tcam.distance, away = fast.filter(({ r, x, y }) => r > .6 && Math.hypot(x, y) > .5 * half);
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

/** The share of the middle ninth of a picture 16:9 that drops hide, three times a second. As in wgsl/lens.wgsl, a point of the glass is a disc as wide as the opening. */
function hidden(glass: Glass, speed: number, turning: number, seconds = 30) {
  const { distance } = PANES[glass], half = distance * Math.tan(35 * Math.PI / 180), opening = openingOf(glass, 1 / Math.tan(34 * Math.PI / 180)) / 2;
  const list = new Float32Array(DROPS * DROP_FLOATS), pane = new WetGlass(glass, 1), shares: number[] = [];
  for (let i = 0; i < seconds * 60; i++) {
    pane.update({ ...weather, speed, yaw: turning * i / 60, time: 60 + i / 60 }, i === 0);
    if (i % 20) continue;
    const count = pane.write(list, 60 + i / 60);
    let sum = 0;
    for (let k = 0; k < 256; k++) {
      const x = ((k % 16 + .5) / 8 - 1) * half * 16 / 27, y = ((Math.floor(k / 16) + .5) / 8 - 1) * half / 3;
      let clear = 1;
      for (let j = 0; j < count * DROP_FLOATS; j += DROP_FLOATS) {
        const r = list[j + 2], far = Math.sqrt((x - list[j]) ** 2 + (y - list[j + 1]) ** 2);
        if (far >= r + opening) continue;
        const t = Math.max(0, far - Math.abs(r - opening)) / (2 * Math.min(r, opening));
        clear *= 1 - Math.min(1, (r / opening) ** 2) * (1 - t * t * (3 - 2 * t)) * list[j + 3];
      }
      sum += 1 - clear;
    }
    shares.push(sum / 256);
  }
  return { mean: shares.reduce((a, b) => a + b) / shares.length, most: Math.max(...shares) };
}
test('the driver sees where he goes: drops hide 2 % of the middle ninth of the view on average, 1 % at speed, and never 6 %', () => {
  for (const [speed, turning, mean] of [[0, 0, .02], [15, 0, .02], [30, .6, .02], [50, 0, .01], [80, 0, .01]]) {
    const share = hidden('visor', speed, turning);
    expect(share.mean).toBeWithin(.0005, mean);
    expect(share.most).toBeLessThan(.06);
  }
});

test('drops come, merge and go over several pictures, they never pop', () => {
  const pane = new WetGlass('visor', 2), known = new Map<number, { x: number; y: number; r: number }>(), smallest = .2 * PANES.visor.opening;
  let seen = 0;
  for (let i = 0; i < 90 * 60; i++) {
    // Standing, pulling away and through corners, past three tear-offs.
    pane.update({ ...weather, speed: Math.max(0, 70 * Math.sin(i / 700)), yaw: Math.sin(i / 200), time: 20 + (i + .5) / 60 }, i === 0);
    const now = new Map(pane.drops.filter(drop => !drop.bead).map(({ id, x, y, r }) => [id, { x, y, r }]));
    if (i) for (const [id, { x, y, r }] of known) {
      const drop = now.get(id), half = VIEW * PANES.visor.distance;
      // Those that are gone were very small by then, or have left the glass.
      if (!drop) { expect(r < smallest || Math.abs(y) > half - 2 || Math.abs(x) > half * 16 / 9 - 2).toBe(true); continue; }
      expect(drop.r).toBeGreaterThan(.6 * r);
      expect(drop.r).toBeLessThan(1.3 * r);
      expect(Math.hypot(drop.x - x, drop.y - y)).toBeLessThan(3.5);
      seen++;
    }
    known.clear();
    now.forEach((drop, id) => known.set(id, drop));
  }
  expect(seen).toBeGreaterThan(10_000);
});

test('a corner throws the drops outwards', () => {
  const sideways = (turning: number) => {
    const pane = new WetGlass('visor', 0);
    let sum = 0;
    for (let i = 0; i < 20 * 60; i++) {
      pane.update({ ...weather, speed: 45, yaw: turning * i / 60, time: 62 + i / 60 }, i === 0);
      if (i > 60) sum += pane.drops.reduce((all, { vx }) => all + vx, 0);
    }
    return sum;
  };
  const straight = sideways(0);
  expect(sideways(.7)).toBeGreaterThan(straight);
  expect(sideways(-.7)).toBeLessThan(straight);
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
    slab('barrier', 20, 40, 0, 5, -40), slab('lamp', 1, 1, 0, 8, 20), slab('meshFence', 20, 20, 0, 5, 0), slab('barrier', 20, 10, 0, 1, 20),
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
