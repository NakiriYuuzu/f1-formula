import { expect, test } from 'bun:test';
import { TrackFrame } from '../src/render/track/trackFrame';
import { buildLayout } from '../src/supernova/circuit/catalog';
import { tyreWalls, tyreWork } from '../src/supernova/circuit/trackside';
import { DiscHeat } from '../src/supernova/discs';
import { crossing, RoadMap } from '../src/supernova/render/roadMap';
import { sampleAt } from '../src/track/loop';
import { poseAt, projectToTrack } from '../src/track/project';

const spa = buildLayout('spa'), map = new RoadMap(spa);

test('the wet road mirrors things at the height of the road below them, over all hills of Spa', () => {
  let worst = 0, side = 0;
  for (let s = 0; s < spa.length; s += 37) for (const lateral of [-5, 0, 5, 14]) {
    const { x, y, z } = poseAt(spa, s, lateral);
    const error = Math.abs(map.mirrorHeight(x, z, { x, y, z }, false) - y);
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
  expect(map.mirrorHeight(far.x, far.z, { x, y, z }, false)).toBeCloseTo(y, 3);
  expect(map.mirrorHeight(x + 1e5, z, { x, y, z }, false)).toBeCloseTo(y, 3);
});

test('the road map knows the edge of the tarmac, and without a layout everything is tarmac', () => {
  for (let s = 0; s < spa.length; s += 211) {
    const { index } = projectToTrack(spa, poseAt(spa, s, 0).x, poseAt(spa, s, 0).z);
    const half = spa.halfWidth[index];
    for (const side of [-1, 1]) {
      const inside = poseAt(spa, s, side * (half - 2)), outside = poseAt(spa, s, side * (half + 2));
      expect(map.roadAt(inside.x, inside.z, false)[1]).toBeGreaterThan(1);
      expect(map.roadAt(outside.x, outside.z, false)[1]).toBeLessThan(-1);
    }
  }
  const level = new RoadMap();
  expect(level.mirrorHeight(40, -300, { x: 0, y: 0, z: 0 }, false)).toBe(0);
  for (const x of [-60, 0, 60]) for (const over of [false, true]) expect(level.roadAt(x, 20, over)).toEqual([0, 90]);
});

test('where Suzuka crosses over itself, a car sees the road it drives on: the bridge from on top, the lower road from beneath', () => {
  const t = buildLayout('suzuka'), roads = new RoadMap(t), { beneath, over } = crossing(t)!;
  let heights = 0;
  for (let i = 0; i < t.count; i++) for (const side of [-1, 0, 1]) {
    const car = poseAt(t, t.s[i], side * t.halfWidth[i]);
    // Everywhere on the lap, also on the bridge and below it.
    const [height, inside] = roads.roadAt(car.x, car.z, over[i] > 0);
    expect(Math.abs(height - car.y)).toBeLessThan(.1);
    expect(inside).toBeGreaterThan(-.2);
    if (beneath[i]) heights = Math.max(heights, roads.roadAt(car.x, car.z, true)[0] - car.y);
    // What stands beside the bridge is mirrored in it.
    if (t.deck[i] && side) expect(Math.abs(roads.roadAt(car.x + 3 * side * t.rx[i], car.z + 3 * side * t.rz[i], true)[0] - car.y)).toBeLessThan(.3);
    // The view changes from one road to the other where the map no longer counts around the bridge: FAR in roadMap.ts.
    if (over[i] !== over[(i + 1) % t.count]) for (const j of t.deck.keys()) if (t.deck[j]) expect(Math.hypot(t.px[j] - car.x, t.pz[j] - car.z)).toBeGreaterThan(690);
  }
  expect(heights).toBeGreaterThan(6);
  expect(crossing(spa)).toBeUndefined();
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
