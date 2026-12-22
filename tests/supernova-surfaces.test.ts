import { expect, test } from 'bun:test';
import { TrackFrame } from '../src/render/track/trackFrame';
import { buildLayout } from '../src/supernova/circuit/catalog';
import { tyreWalls, tyreWork } from '../src/supernova/circuit/trackside';
import { DiscHeat } from '../src/supernova/discs';
import { RoadMap } from '../src/supernova/render/roadMap';
import { sampleAt } from '../src/track/loop';
import { poseAt, projectToTrack } from '../src/track/project';

const spa = buildLayout('spa'), map = new RoadMap(spa);
const texel = (x: number, z: number) => {
  // As a linear sampler reads it in wgsl/car.wgsl: corner and scale put the middle of texel 0 at half a texel.
  const u = (x - map.place[0]) * map.place[2] * map.width - .5, v = (z - map.place[1]) * map.place[3] * map.depth - .5;
  const i = Math.floor(u), j = Math.floor(v), s = u - i, t = v - j, at = j * map.width + i;
  return (1 - t) * ((1 - s) * map.edge[at] + s * map.edge[at + 1]) + t * ((1 - s) * map.edge[at + map.width] + s * map.edge[at + map.width + 1]);
};

test('the wet road mirrors things at the height of the road below them, over all hills of Spa', () => {
  let worst = 0, side = 0;
  for (let s = 0; s < spa.length; s += 37) for (const lateral of [-5, 0, 5, 14]) {
    const { x, y, z } = poseAt(spa, s, lateral);
    const error = Math.abs(map.mirrorHeight(x, z, { x, y, z }) - y);
    if (Math.abs(lateral) < 6) worst = Math.max(worst, error); else side = Math.max(side, error);
  }
  expect(worst).toBeLessThan(.12);
  // Beside the road in a steep bend the nearest road is not the one straight across.
  expect(side).toBeLessThan(.8);
});

test('far from the followed car the mirror lies at the height of the car', () => {
  const { x, y, z } = poseAt(spa, 0, 0);
  const far = poseAt(spa, spa.length / 2, 0);
  expect(Math.hypot(far.x - x, far.z - z)).toBeGreaterThan(700);
  expect(map.mirrorHeight(far.x, far.z, { x, y, z })).toBeCloseTo(y, 3);
  expect(map.mirrorHeight(x + 1e5, z, { x, y, z })).toBeCloseTo(y, 3);
});

test('the road map knows the edge of the tarmac, and without a layout everything is tarmac', () => {
  for (let s = 0; s < spa.length; s += 211) {
    const { index } = projectToTrack(spa, poseAt(spa, s, 0).x, poseAt(spa, s, 0).z);
    const half = spa.halfWidth[index];
    for (const side of [-1, 1]) {
      const inside = poseAt(spa, s, side * (half - 2)), outside = poseAt(spa, s, side * (half + 2));
      expect(texel(inside.x, inside.z)).toBeGreaterThan(1);
      expect(texel(outside.x, outside.z)).toBeLessThan(-1);
    }
  }
  const level = new RoadMap();
  expect(level.mirrorHeight(40, -300, { x: 0, y: 0, z: 0 })).toBe(0);
  expect(level.edge.every(edge => edge > 10)).toBe(true);
});

test('brake discs heat with pedal and speed, cool on the straight, and the physics has the last word', () => {
  const discs = new DiscHeat(), run = (seconds: number, speed: number, brake: number) => {
    let last = discs.step(7, { speed, brake }, 0, false);
    for (let i = 0; i < seconds * 60; i++) last = discs.step(7, { speed, brake }, 1 / 60, false);
    return last;
  };
  const cruising = run(20, 80, 0), braking = run(2, 65, 1), after = run(8, 70, 0);
  expect(cruising[0]).toBeLessThan(420);
  expect(braking[0]).toBeGreaterThan(700);
  expect(braking[0]).toBe(braking[1]);
  expect(braking[2]).toBeLessThan(braking[0]);
  expect(after[0]).toBeLessThan(braking[0] - 150);
  // Standing on the pedal for ever does not melt them, and a jump of the clock does not keep their heat.
  expect(run(60, 90, 1)[0]).toBeLessThanOrEqual(1080);
  expect(discs.step(7, { speed: 80, brake: 0 }, 0, true)[0]).toBeLessThan(420);
  const told = [610, 640, 450, 460];
  expect(discs.step(7, { speed: 80, brake: 1, wheels: told.map(discTemp => ({ discTemp })) }, 1 / 60, false)).toEqual(told as [number, number, number, number]);
});

for (const id of ['spa', 'silverstone', 'monza', 'monaco']) {
  test(`${id}: tyre stacks stand behind the wall that stops the cars, at slow corners, and rubber lies where cars brake`, () => {
    const t = buildLayout(id), f = new TrackFrame(t);
    const { set, parts } = tyreWalls(t, f, () => true);
    if (t.def.street) expect(parts).toHaveLength(0);
    else {
      const [{ geometry, finish }] = parts, position = geometry.getAttribute('position'), normal = geometry.getAttribute('normal');
      expect(finish).toBe('tyreWall');
      let nearest = Infinity;
      for (let i = 0; i < position.count; i += 7) {
        const p = projectToTrack(t, position.getX(i), position.getZ(i));
        nearest = Math.min(nearest, Math.abs(p.lateral) - sampleAt(t, p.lateral > 0 ? f.barrierR : f.barrierL, p.s));
        expect(Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i))).toBeCloseTo(1, 4);
      }
      expect(nearest).toBeGreaterThan(-.12);
      const covered = [...set.left, ...set.right].filter(back => back > 0).length;
      expect(covered).toBeGreaterThan(20);
      expect(covered).toBeLessThan(t.count * .5);
    }
    const work = tyreWork(t), before = t.corners.map(({ startS }) => work[Math.floor(startS / t.spacing) % t.count]);
    expect(Math.max(...before)).toBeGreaterThan(.6);
    expect(work.every(w => w >= 0 && w <= 1)).toBe(true);
  });
}
