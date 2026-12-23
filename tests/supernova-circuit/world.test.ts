import { expect, test } from 'bun:test';
import { Mesh, MeshBasicMaterial, Raycaster, Vector3 } from 'three';
import { REAL_TRACK_DEFS } from '../../src/data/tracks';
import { TrackFrame } from '../../src/render/track/trackFrame';
import { signedDeltaS } from '../../src/track/loop';
import { PIT_BOX_ROW_HALF } from '../../src/track/pit';
import { poseAt, projectToTrack } from '../../src/track/project';
import { kerbUnder } from '../../src/track/road';
import { buildLayout, circuits } from '../../src/supernova/circuit/catalog';
import { contact } from '../../src/supernova/circuit/route';
import { buildWorld } from '../../src/supernova/circuit/world';
import { WALL_WORDS } from '../../src/supernova/city';
import { ROW_FLOATS } from '../../src/supernova/city/stands';
import type { Models } from '../../src/supernova/mesh';
import { groundFor } from './land';
import { Simulation } from '../../src/supernova/simulation';
import { SceneData } from '../../src/supernova/pose';

const neutral = { steer: 0, throttle: 0, brake: 0 };

test('the extra layouts include the 2023 calendar and later venues, without altering the legacy registry', () => {
  const ids = new Set(circuits.map(c => c.id));
  expect(circuits).toHaveLength(40);
  expect(ids.size).toBe(40);
  expect(circuits.filter(c => !c.classic)).toHaveLength(22);
  expect(REAL_TRACK_DEFS).toHaveLength(13);
  for (const id of [...REAL_TRACK_DEFS.map(t => t.id), 'melbourne', 'jeddah', 'miami', 'montreal', 'imola',
    'barcelona', 'spielberg', 'hungaroring', 'zandvoort', 'madrid', 'baku', 'mexico-city', 'lusail']) {
    expect(ids.has(id)).toBe(true);
    expect(circuits.find(c => c.id === id)?.classic).toBe(['sepang', 'shanghai', 'imola', 'madrid'].includes(id));
  }
  expect(() => buildLayout('missing')).toThrow('未知賽道');
});

test('practice scenery keeps both Madrid footbridges, and leaves lakes, towers and the Suzuka wheel to the survey and the town', async () => {
  const parts = async (id: string) => {
    const track = buildLayout(id);
    return buildWorld(track, 'practice', await groundFor(track)).map(p => p.name);
  };
  const madrid = await parts('madrid'), suzuka = await parts('suzuka');
  expect(madrid.filter(n => n.endsWith('-footbridge'))).toHaveLength(2);
  for (const name of [...madrid, ...suzuka]) expect(name).not.toMatch(/water|skyline|ferris-wheel/);
}, 30000);

test('the practice page gets houses, stands with people, street lamps and the Suzuka wheel', async () => {
  const worker = new Worker(new URL('../../src/supernova/assets.worker.ts', import.meta.url).href);
  const { track, layout, land } = await new Promise<Models>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<Models | { error: string }>) => 'error' in data ? reject(Error(data.error)) : resolve(data);
    worker.onerror = event => reject(Error(event.message));
    worker.postMessage({ id: 'suzuka', includeCars: false, base: new URL('../../public/', import.meta.url).href });
  }).finally(() => worker.terminate());
  expect(track.indices.length).toBeGreaterThan(0);
  const { walls, rows, lamps, vertices } = land!.town!;
  expect(walls.length / WALL_WORDS).toBeGreaterThan(5000);
  expect(rows.length / ROW_FLOATS).toBeGreaterThan(500);
  expect(lamps.near.length / 4).toBeGreaterThan(50);
  // The wheel stands by the final corner, higher than all else there.
  const at = new Float32Array(vertices.buffer), i = Math.round(.942 * layout!.count), x = layout!.px[i] - 89 * layout!.rx[i], z = layout!.pz[i] - 89 * layout!.rz[i];
  const near = Array.from({ length: at.length / 5 }, (_, v) => 5 * v).filter(v => Math.hypot(at[v] - x, at[v + 2] - z) < 30).map(v => at[v + 1]);
  expect(Math.max(...near) - Math.min(...near)).toBeGreaterThan(45);
}, 60000);

test('the tarmac lies where the lap has it, also where a steep road bends', async () => {
  for (const [id, from, to] of [['monaco', 1280, 1440], ['spa', 100, 400]] as const) {
    const track = buildLayout(id), p = buildWorld(track, 'practice', await groundFor(track)).find(part => part.name === 'Asphalt')!.geometry.toNonIndexed().getAttribute('position');
    let worst = 0, seen = 0;
    for (let i = 0; i < p.count; i += 3) {
      const [x, y, z] = [0, 1, 2].map(axis => (p.array[3 * i + axis] + p.array[3 * i + 3 + axis] + p.array[3 * i + 6 + axis]) / 3), hit = projectToTrack(track, x, z);
      if (hit.s < from || hit.s > to) continue;
      seen++;
      worst = Math.max(worst, Math.abs(hit.height - y));
    }
    expect(seen).toBeGreaterThan(500);
    expect(worst).toBeLessThan(.01);
  }
});

test('a kerb stands under a tyre as it is laid: in a hairpin, and where it begins and ends', async () => {
  const track = buildLayout('spielberg'), parts = buildWorld(track, 'practice', await groundFor(track)).filter(part => part.name.endsWith('kerbs'));
  let worst = 0, seen = 0;
  for (const { geometry } of parts) {
    const p = geometry.toNonIndexed().getAttribute('position');
    for (let i = 0; i < p.count; i += 3) {
      const [x, y, z] = [0, 1, 2].map(axis => (p.array[3 * i + axis] + p.array[3 * i + 3 + axis] + p.array[3 * i + 6 + axis]) / 3);
      const hit = projectToTrack(track, x, z, undefined, y), { rise } = kerbUnder(track, hit, hit.heading, 1e-3);
      seen++;
      worst = Math.max(worst, Math.abs(hit.height + rise - y));
    }
  }
  expect(seen).toBeGreaterThan(500);
  // (it was up to 18 mm where a kerb begins, and 5 in the hairpin)
  expect(worst).toBeLessThan(.006);
});

for (const { id } of circuits) {
  test(`${id}: closed course, elevation and an unassisted dry and wet lap`, () => {
    const track = buildLayout(id);
    expect(track.length).toBeGreaterThan(3200);
    expect(track.length).toBeLessThan(7100);
    expect(poseAt(track, track.length, 0)).toEqual(poseAt(track, 0, 0));
    expect(Math.max(...track.py) - Math.min(...track.py)).toBeGreaterThan(.5);
    const sim = new Simulation(track);
    const route = sim.route!;
    expect(route.project(sim.cars[0]).s).toBe(0);
    for (const s of [.01, track.length - .01]) expect(route.project(route.spawn(s, 0, 0)).s).toBeCloseTo(s, 6);
    sim.assisted = false;
    for (const wet of [false, true]) {
      sim.reset();
      sim.wet = wet;
      let distance = 0, previous = 0, minGap = Infinity, maxHeightError = 0;
      for (let step = 0; step < 1600 && distance < track.length; step++) {
        sim.advance(.25, neutral);
        const car = sim.cars[0];
        const p = projectToTrack(track, car.x, car.z, undefined, car.y);
        const delta = signedDeltaS(track, previous, p.s);
        if (!(delta > 0 && delta < 24)) throw Error(`Discontinuous progress at ${p.s}: ${delta}`);
        distance += delta;
        previous = p.s;
        minGap = Math.min(minGap, p.halfWidth - Math.abs(p.lateral));
        maxHeightError = Math.max(maxHeightError, Math.abs(car.y - p.height));
      }
      expect(distance).toBeGreaterThanOrEqual(track.length);
      expect(minGap).toBeGreaterThan(1);
      expect(maxHeightError).toBeLessThan(.08);
    }
  });
}

test('Baku concrete walls stay outside both roadways along the shared boulevard', async () => {
  const t = buildLayout('baku');
  const walls = buildWorld(t, 'practice', await groundFor(t)).find(p => p.name === 'Concrete barriers')!;
  const pos = walls.geometry.attributes.position;
  let clearance = Infinity;
  for (let i = 0; i < pos.count; i++) {
    const p = projectToTrack(t, pos.getX(i), pos.getZ(i));
    clearance = Math.min(clearance, Math.abs(p.lateral) - p.halfWidth);
  }
  expect(clearance).toBeGreaterThan(.5);
});

test('no lighting mast on the lower road pierces the Suzuka bridge, and those above it are its own', async () => {
  const t = buildLayout('suzuka');
  const frame = new TrackFrame(t);
  const masts = Map.groupBy(buildWorld(t, 'practice', await groundFor(t)).filter(p => p.assembly?.startsWith('Mast-')), p => p.assembly!);
  expect(masts.size).toBeGreaterThan(0);
  let own = 0;
  for (const [name, parts] of masts) {
    let below = 0, above = 0, over = Infinity;
    for (const { geometry: { attributes: { position: pos } } } of parts) for (let i = 0; i < pos.count; i++) {
      const underside = frame.deckUnderside(pos.getX(i), pos.getZ(i), .55, 0);
      if (underside === Infinity) continue;
      if (pos.getY(i) < underside) below++; else { above++; over = underside; }
    }
    if (below && above) throw Error(name);
    // The upper road's masts are 13 m high. One of the lower road ends less than 7 m above it.
    if (above) { own++; expect(Math.max(...parts.map(({ geometry }) => { geometry.computeBoundingBox(); return geometry.boundingBox!.max.y; })) - over).toBeGreaterThan(12); }
  }
  expect(own).toBeGreaterThan(0);
});

test('a circuit without floodlights has no masts beside the lap', async () => {
  const t = buildLayout('monza'), lamps: number[] = [], parts = buildWorld(t, 'race', await groundFor(t), lamps, [], [], false);
  expect(parts.filter(p => p.assembly?.startsWith('Mast-'))).toEqual([]);
  expect(lamps).toEqual([]);
});

test('the lighting masts of the pit lane stand on the garage roofs, and beside them on the ground', async () => {
  const t = buildLayout('monza');
  const masts = Map.groupBy(buildWorld(t, 'race', await groundFor(t)).filter(p => /^Mast-.*-pit$/.test(p.assembly ?? '')), p => p.assembly!);
  let onRoof = 0;
  for (const parts of masts.values()) {
    let [x, foot, z] = [0, Infinity, 0];
    for (const { geometry: { attributes: { position: pos } } } of parts) for (let i = 0; i < pos.count; i++) if (pos.getY(i) < foot) [x, foot, z] = [pos.getX(i), pos.getY(i), pos.getZ(i)];
    const { s, height } = projectToTrack(t, x, z), roofed = Math.abs(signedDeltaS(t, t.pit.box, s)) < PIT_BOX_ROW_HALF;
    if (roofed) { onRoof++; expect(foot - height).toBeCloseTo(8, 0); } else expect(foot).toBeLessThan(height + .1);
  }
  expect(onRoof).toBeGreaterThan(0);
  expect(masts.size).toBeGreaterThan(onRoof);
});

test('Suzuka contact stays on the correct level on both sides of the crossover', () => {
  const t = buildLayout('suzuka');
  const upper = Math.round((t.deck.indexOf(1) + t.deck.lastIndexOf(1)) / 2);
  const x = t.px[upper], z = t.pz[upper];
  const lower = projectToTrack(t, x, z);
  const top = contact(t, x, z, true, upper);
  const bottom = contact(t, x, z, true, lower.index);
  expect(top.kind).toBe('asphalt');
  expect(bottom.kind).toBe('asphalt');
  expect(top.height - bottom.height).toBeGreaterThan(5);
  expect(top.height).toBeCloseTo(t.py[upper], 5);
  expect(bottom.height).toBeCloseTo(lower.height, 5);
});

test('the Spa road, kerb, mirror plane and starting suspension agree with the elevation profile', async () => {
  const t = buildLayout('spa');
  const parts = buildWorld(t, 'practice', await groundFor(t));
  const road = parts.filter(p => p.finish === 'asphalt' || p.finish === 'kerb').map(p => new Mesh(p.geometry, new MeshBasicMaterial()));
  for (const mesh of road) {
    const n = mesh.geometry.attributes.normal;
    for (let i = 0; i < n.count; i++) {
      if (!(n.getX(i) ** 2 + n.getY(i) ** 2 + n.getZ(i) ** 2 > .99)) throw Error('Degenerate road or kerb taper');
    }
  }
  const sim = new Simulation(t);
  const data = new SceneData(new Float32Array(), t);
  const down = new Vector3(0, -1, 0);
  expect(Math.max(...t.py) - Math.min(...t.py)).toBeGreaterThan(100);
  let kerbs = 0;
  for (let k = 0; k < t.count; k += 31) {
    const s = t.s[k];
    const w = t.kerbRight[k];
    const lateral = w > .2 ? t.halfWidth[k] + w * .35 : 0;
    const { x, y, z } = poseAt(t, s, lateral);
    const hit = new Raycaster(new Vector3(x, y + 1, z), down).intersectObjects(road)[0];
    const surface = contact(t, x, z, true, k);
    expect(hit.point.y).toBeCloseTo(surface.height, 3);
    if (w > .2) {
      expect(surface.kind).toBe('kerb');
      expect(surface.water).toBeCloseTo(.0008, 6);
      kerbs++;
    }
    const car = sim.route!.spawn(s, 0, 15);
    data.update([car], { camera: 'chase', team: 0, wet: true, night: false, time: 0, dt: 0 }, 1280, 720);
    expect(data.ground.distanceToPoint(new Vector3(car.x, y, car.z))).toBeCloseTo(0, 4);
    expect(data.frame.every(Number.isFinite)).toBe(true);
  }
  expect(kerbs).toBeGreaterThan(5);
});

test('the wet Spa pack brakes before the first hairpin rather than bunching into the leader', () => {
  const track = buildLayout('spa');
  const sim = new Simulation(track);
  sim.reset(22);
  sim.wet = true;
  let gap = Infinity;
  for (let k = 0; k < 170; k++) {
    sim.advance(.1, neutral);
    const positions = sim.cars.map(car => sim.route!.project(car).s);
    for (let i = 1; i < positions.length; i++) gap = Math.min(gap, signedDeltaS(track, positions[i - 1], positions[i]));
  }
  expect(gap).toBeGreaterThan(6);
});
