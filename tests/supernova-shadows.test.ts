import { expect, test } from 'bun:test';
import { Vector3, Vector4 } from 'three';
import { buildLayout } from '../src/supernova/circuit/catalog';
import { buildWorld } from '../src/supernova/circuit/world';
import { Floodlights, FLOODLIGHTS_WGSL, lampClip } from '../src/supernova/lamps';
import { boxClip, SunCascades, type SunSight } from '../src/supernova/render/cascades';
import { LIGHTS } from '../src/supernova/render/frame';

const REACH = [15, 60, 240], SIZE = 2048;
const height = (degrees: number, heading = 0) => {
  const e = degrees * Math.PI / 180;
  return new Vector3(Math.cos(e) * Math.cos(heading), Math.sin(e), Math.cos(e) * Math.sin(heading));
};
/** A chase camera 7 m behind the car. */
function chase(x: number, z: number, sun = height(40, .6), yaw = .7): SunSight {
  const ahead = new Vector3(Math.sin(yaw), 0, Math.cos(yaw)), focus = new Vector3(x, 0, z);
  return { sun, ahead, focus, eye: focus.clone().addScaledVector(ahead, -7).setY(2), halfHeight: 4 };
}

test('every box keeps to whole texels while the car moves, also past the tether of its anchor', () => {
  for (const size of [1024, 1536, SIZE, 3072]) {
    const cascades = new SunCascades(REACH, size);
    const corners = (i: number) => {
      const { boxes, view } = cascades.fit(0, true, chase(900 + 1.13 * i, -400 + .9 * i));
      return boxes.map(box => new Vector3().applyMatrix4(boxClip(box, view)));
    };
    const first = corners(0);
    for (let i = 1; i < 200; i++) corners(i).forEach((corner, box) => {
      const moved = corner.sub(first[box]).multiplyScalar(size / 2);
      expect(Math.abs(moved.x - Math.round(moved.x))).toBeLessThan(.02);
      expect(Math.abs(moved.y - Math.round(moved.y))).toBeLessThan(.02);
    });
    expect(corners(200)[2].distanceTo(first[2])).toBeGreaterThan(.1);
  }
});

test('each box holds the car or the ground ahead of it and what shades them, at noon as at sunset', () => {
  for (const degrees of [85, 60, 28, 10, 3.5]) {
    const sun = height(degrees, 2), sight = chase(500, 500, sun);
    const { boxes, view } = new SunCascades(REACH, SIZE).fit(0, true, sight);
    boxes.forEach((box, i) => {
      const middle = sight.eye.clone().setY(0).addScaledVector(sight.ahead, .8 * REACH[i]), clip = boxClip(box, view);
      for (const ground of i ? [middle, sight.focus] : [sight.focus]) {
        // On the ground, and the top of a stand 25 m high whose shadow falls there.
        for (const p of [ground.clone(), ground.clone().addScaledVector(sun, 25 / sun.y)]) {
          p.applyMatrix4(clip);
          expect(Math.max(Math.abs(p.x), Math.abs(p.y))).toBeLessThan(1);
          expect(p.z).toBeGreaterThan(0);
          expect(p.z).toBeLessThan(1);
        }
      }
      if (i) expect(box.reach / boxes[i - 1].reach).toBe(4);
    });
  }
});

test('a camera high above the track gets larger boxes', () => {
  const near = chase(0, 0), high = { ...near, eye: new Vector3(80, 245, -140), halfHeight: 170 };
  const [a, b] = [near, high].map(sight => new SunCascades(REACH, SIZE).fit(0, true, sight).boxes[0].reach);
  expect(a).toBe(15);
  expect(b).toBe(120);
});

test('views of a split screen share the largest box while their cars are close together', () => {
  const cascades = new SunCascades(REACH, SIZE);
  const first = cascades.fit(0, true, chase(0, 0)), second = cascades.fit(1, false, chase(20, 30)), third = cascades.fit(2, false, chase(400, 0));
  expect([first.shared, second.shared, third.shared]).toEqual([false, true, false]);
  expect(second.boxes[2]).toBe(first.boxes[2]);
  expect(second.view.equals(first.view)).toBe(true);
  expect(second.boxes[0]).not.toEqual(first.boxes[0]);
  // The next frame draws it again.
  expect(cascades.fit(0, true, chase(0, 0)).shared).toBe(false);
});

const constant = (name: string) => +new RegExp(`${name} = f32\\((.+?)\\)`).exec(FLOODLIGHTS_WGSL)![1];
const [ALONG, BEHIND, ACROSS, CELL, NEAR, FAR] = ['BEAM_ALONG', 'BEAM_BEHIND', 'BEAM_ACROSS', 'LAMP_CELL', 'LAMP_NEAR', 'LAMP_FAR'].map(constant);

test('a floodlight looks across the road, and its shadow map shows the window the shader looks up', () => {
  const lamp = new Floodlights([10, 12, -5]).lamps[0];
  expect(Math.hypot(lamp.aimX, lamp.aimZ)).toBeCloseTo(1, 9);
  const clip = lampClip(lamp);
  for (const [along, across, below] of [[0, 0, 12], [4, 2, 12], [-3, -.5, 9], [1, 1, 3]]) {
    const p = new Vector4(lamp.x + below * (across * lamp.aimX - along * lamp.aimZ), lamp.y - below,
      lamp.z + below * (across * lamp.aimZ + along * lamp.aimX), 1).applyMatrix4(clip);
    // As lampVisibility() in wgsl/lamps.wgsl does it.
    expect(p.x / p.w * .5 + .5).toBeCloseTo((along + ALONG) / (2 * ALONG), 9);
    expect(.5 - p.y / p.w * .5).toBeCloseTo(1 - (across + BEHIND) / (BEHIND + ACROSS), 9);
    expect(p.z / p.w).toBeCloseTo(FAR / (FAR - NEAR) * (1 - NEAR / below), 9);
  }
});

test('the table of floodlights names every lamp whose beam reaches a place on the road', () => {
  const layout = buildLayout('las-vegas'), positions: number[] = [];
  buildWorld(layout, 'race', positions);
  const lights = new Floodlights(positions, layout), data = lights.pack(), words = new Uint32Array(data.buffer);
  const [left, top] = data, [width, depth] = words.subarray(2), cells = data.length - width * depth;
  expect(lights.lamps.length).toBeGreaterThan(30);
  let lit = 0;
  for (let i = 0; i < layout.count; i++) for (const side of [-1, 0, 1]) {
    const x = layout.px[i] + side * layout.halfWidth[i] * layout.rx[i], y = layout.py[i], z = layout.pz[i] + side * layout.halfWidth[i] * layout.rz[i];
    const word = words[cells + Math.floor((z - top) / CELL) * width + Math.floor((x - left) / CELL)];
    const listed = [0, 8, 16, 24].map(shift => word >>> shift & 255);
    const reaching = lights.lamps.flatMap((lamp, index) => {
      const dx = x - lamp.x, dz = z - lamp.z, below = lamp.y - y;
      const along = (dz * lamp.aimX - dx * lamp.aimZ) / below, across = (dx * lamp.aimX + dz * lamp.aimZ) / below;
      return Math.abs(along) < ALONG && across > -BEHIND && across < ACROSS ? [index] : [];
    });
    if (reaching.length <= 4) for (const index of reaching) expect(listed).toContain(index);
    lit += +(reaching.length > 0);
  }
  // Next to no metre of the lap is dark.
  expect(lit / (3 * layout.count)).toBeGreaterThan(.97);
});

test('glow and shadow of a floodlight fade before another lamp takes its place', () => {
  const lights = new Floodlights(Array.from({ length: 40 }, (_, i) => [i * 90, 12, i % 2 * 20]).flat());
  let before = new Map<number, number>();
  for (let x = 500; x < 900; x++) {
    const glowing = lights.glowing(x, 10), casting = lights.casting(x, 10, 2);
    expect(glowing.length).toBeLessThanOrEqual(LIGHTS);
    const now = new Map(casting.map(({ index, strength }) => [index, strength]));
    // Over one metre.
    if (x > 500) for (const index of new Set([...before.keys(), ...now.keys()])) expect(Math.abs((before.get(index) ?? 0) - (now.get(index) ?? 0))).toBeLessThan(.15);
    before = now;
  }
  expect(lights.casting(500, 10, 0)).toEqual([]);
});
