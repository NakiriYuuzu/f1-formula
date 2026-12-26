import { expect, test } from 'bun:test';
import { Matrix4, Vector3 } from 'three';
import { mirrored } from '../src/supernova/render/behind';
import { bindings } from '../src/supernova/render/bindings';
import { CASCADES, FRAME, FRAME_FLOATS, FRAME_WGSL, LAMP_MAPS, setFrame } from '../src/supernova/render/frame';
import { perSize } from '../src/supernova/render/perSize';
import { shared } from '../src/supernova/render/shared';
import { LAYERS } from '../src/supernova/render/layers';
import { byPart, CAR_PARTS } from '../src/supernova/render/layers/cars';
import { atmosphere } from '../src/supernova/render/layers/atmosphere';
import { PRESETS } from '../src/core/graphics';
import { Pace } from '../src/supernova/render/pace';
import { renderTier } from '../src/supernova/render/quality';
import { VERTEX_FLOATS, finishes } from '../src/supernova/mesh';
import { batchTrack } from '../src/supernova/trackBatches';

test('Frame offsets follow the WGSL uniform rules, and the struct names every field', () => {
  // A vec3f starts on 16 bytes and the scalar after it fills the gap; matrices and arrays start on 16 bytes.
  expect(FRAME.unproject).toBe(32);
  expect([FRAME.eye, FRAME.time, FRAME.sun, FRAME.night]).toEqual([48, 51, 52, 55]);
  expect([FRAME.size, FRAME.wet, FRAME.dt, FRAME.cars]).toEqual([56, 58, 59, 60]);
  expect([FRAME.cars, FRAME.near, FRAME.sunDepth, FRAME.cascades]).toEqual([60, 61, 62, 64]);
  expect([FRAME.lamps, FRAME.lampShadows, FRAME.lampStrength, FRAME.roadPlane]).toEqual([76, 108, 112, 116]);
  for (const field of ['eye', 'sun', 'probe', 'cascades', 'lamps', 'roadPlane', 'land'] as const) expect(FRAME[field] % 4).toBe(0);
  expect(FRAME_FLOATS % 4).toBe(0);
  for (const name of Object.keys(FRAME)) expect(FRAME_WGSL).toContain(`  ${name}: `);
  const data = new Float32Array(FRAME_FLOATS);
  setFrame(data, { sun: [1, 2, 3], night: 4 });
  expect([...data.subarray(FRAME.sun, FRAME.sun + 5)]).toEqual([1, 2, 3, 4, 0]);
});

test('a bindings table numbers its layout and its WGSL alike, and rejects an unknown type', () => {
  const made: unknown[] = [];
  const device = {
    createBindGroupLayout: (d: GPUBindGroupLayoutDescriptor) => { made.push(...d.entries); return {}; },
    createBindGroup: (d: GPUBindGroupDescriptor) => d,
  } as unknown as GPUDevice;
  const own = bindings(device, 2, 'own', { height: 'texture_2d<f32>', depth: 'texture_depth_multisampled_2d', trees: 'read array<Tree>',
    seen: 'read_write array<u32>', output: 'texture_storage_3d<rgba16float, write>', wind: 'uniform Wind',
    distances: 'unfilterable texture_2d<f32>', nearest: 'nearest sampler' });
  expect(own.wgsl.split('\n')).toEqual([
    '@group(2) @binding(0) var height: texture_2d<f32>;',
    '@group(2) @binding(1) var depth: texture_depth_multisampled_2d;',
    '@group(2) @binding(2) var<storage, read> trees: array<Tree>;',
    '@group(2) @binding(3) var<storage, read_write> seen: array<u32>;',
    '@group(2) @binding(4) var output: texture_storage_3d<rgba16float, write>;',
    '@group(2) @binding(5) var<uniform> wind: Wind;',
    '@group(2) @binding(6) var distances: texture_2d<f32>;',
    '@group(2) @binding(7) var nearest: sampler;',
  ]);
  expect(made).toMatchObject([
    { binding: 0, texture: { viewDimension: '2d' } }, { binding: 1, texture: { sampleType: 'depth', multisampled: true } },
    { binding: 2, visibility: 7, buffer: { type: 'read-only-storage' } }, { binding: 3, visibility: 6, buffer: { type: 'storage' } },
    { binding: 4, storageTexture: { format: 'rgba16float', viewDimension: '3d' } }, { binding: 5, buffer: { type: 'uniform' } },
    { binding: 6, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } }, { binding: 7, sampler: { type: 'non-filtering' } },
  ]);
  const resource = {} as GPUTextureView;
  const group = own.bind({ height: resource, depth: resource, trees: resource, seen: resource, output: resource, wind: resource, distances: resource, nearest: resource });
  expect((group as unknown as GPUBindGroupDescriptor).entries).toHaveLength(8);
  expect(() => bindings(device, 2, 'wrong', { height: 'texture_2d<i32>' })).toThrow('texture_2d<i32>');
});

test('track batches keep every triangle once and never mix solid, road, ground and cut-out finishes', () => {
  const kinds = [finishes.asphalt, finishes.meshFence, finishes.barrier, finishes.sand, finishes.meshFence, finishes.grass, finishes.roadPaint];
  const vertices = new Float32Array(kinds.length * 3 * VERTEX_FLOATS);
  kinds.forEach((kind, i) => { for (let v = 3 * i; v < 3 * i + 3; v++) vertices.set([v, 0, i < 4 ? 0 : 900], v * VERTEX_FLOATS), vertices[v * VERTEX_FLOATS + 11] = kind; });
  const mesh = batchTrack({ vertices, indices: Uint32Array.from({ length: kinds.length * 3 }, (_, i) => i) });
  expect([...mesh.indices].sort((a, b) => a - b)).toEqual(Array.from({ length: kinds.length * 3 }, (_, i) => i));
  const drawn = mesh.batches.map(({ group, start, count }) => ({ group,
    kinds: [...new Set(Array.from(mesh.indices.subarray(start, start + count), v => vertices[v * VERTEX_FLOATS + 11]))] }));
  expect(drawn).toEqual([
    { group: 'road', kinds: [finishes.asphalt] }, { group: 'fence', kinds: [finishes.meshFence] }, { group: 'solid', kinds: [finishes.barrier] },
    { group: 'ground', kinds: [finishes.sand] }, { group: 'fence', kinds: [finishes.meshFence] }, { group: 'ground', kinds: [finishes.grass] },
    { group: 'road', kinds: [finishes.roadPaint] },
  ]);
});

test('a car close by is drawn finish by finish: every triangle once, each by the shader that knows it', () => {
  // Metalness, finish and joint of each triangle. Joints 2 to 5 turn, 6 to 9 only steer.
  const kinds = [[.12, finishes.carbon, 1], [0, finishes.rubber, 2], [.12, finishes.carbon, 3], [.12, finishes.frontWing, 1], [.6, finishes.frontWing, 1],
    [.6, finishes.paint, 1], [.12, finishes.paint, 7], [.8, finishes.brake, 5], [.9, 0, 1], [0, finishes.rainLight, 1]];
  const vertices = new Float32Array(kinds.length * 3 * VERTEX_FLOATS);
  kinds.forEach((kind, i) => { for (let v = 3 * i; v < 3 * i + 3; v++) vertices.set(kind, v * VERTEX_FLOATS + 10); });
  const { mesh, starts } = byPart({ vertices, indices: Uint32Array.from({ length: kinds.length * 3 }, (_, i) => i) });
  const order = [...mesh.indices].filter((_, i) => i % 3 === 0).map(i => i / 3);
  expect(CAR_PARTS.map((part, i) => [part, order.slice(starts[i] / 3, starts[i + 1] / 3)])).toEqual([
    ['carPaint', [5]], ['carCarbon', [0, 3, 6]], ['carWing', [4]], ['carTyre', [1]], ['carWheel', [2, 7]], ['carBody', [8, 9]]]);
  expect([...mesh.indices]).toEqual(order.flatMap(i => [3 * i, 3 * i + 1, 3 * i + 2]));
});

test('graphics settings choose the tier; every item switches on its own', () => {
  const tiers = PRESETS.map(quality => renderTier({ quality, graphics: {} }));
  expect(tiers.every(tier => tier.samples === 4 && tier.shadowSize > 0)).toBe(true);
  expect(tiers.map(tier => tier.shadowReach.length)).toEqual([2, 3, 3, 3, 3]);
  expect(renderTier({ quality: 'ultra', graphics: { sunShadows: 'off', lampShadows: 'off', antialias: 'off' } }))
    .toEqual({ ...tiers[3], shadowSize: 0, shadowReach: [22, 110], shadowTaps: 8, lampShadows: 0, lampShadowSize: 512, samples: 1 });
  // What the shaders and the frame block have room for.
  for (const { shadowReach, lampShadows, maxPixels } of tiers) {
    expect(shadowReach.length).toBeLessThanOrEqual(CASCADES);
    expect(lampShadows).toBeLessThanOrEqual(LAMP_MAPS);
    expect(maxPixels).toBeLessThanOrEqual(3840 * 2160);
  }
});

/**
 * A screen, a browser that asks for no picture before the game has done with the last one, nor while three are unfinished, and a
 * GPU that draws one after another: how many refreshes lay between two pictures, how long (ms) one waited in line, and how often
 * the size changed.
 */
function screen(hz: number, limits: ConstructorParameters<typeof Pace>[0], timed = true) {
  const pace = new Pace(limits), line: { done: number; cost: number }[] = [];
  let n = 0, t = 0, free = 0, shown = NaN, ready = 0;
  return {
    pace,
    /**
     * `fixed` ms of a picture and `pixels` ms at full size, `slack` times as long for a GPU that has had nothing to do for a
     * refresh; the game takes `game` of a refresh, and 1.2 for a share of `long`
     */
    run(seconds: number, fixed: number, pixels: number, long = 0, { rate = hz, game = .3, slack = 1 } = {}) {
      const at: number[] = [], waited: number[] = [], sizes: number[] = [];
      for (const end = n + Math.round(seconds * rate); n < end; n++) {
        t += 1000 / rate;
        if (t < ready || line.filter(({ done }) => done > t).length >= 3 || !pace.due(t)) continue;
        while (line.length && line[0].done <= t) {
          const { cost } = line.shift()!;
          if (timed) pace.timed(cost);
        }
        if (!timed) pace.untimed((t - shown) / 1000);
        const slower = t - shown > 1500 / rate ? slack : 1;
        shown = t;
        ready = t + ((n * .61803) % 1 < long ? 1.2 : game) * 1000 / rate;
        pace.handed(ready);
        at.push(n);
        waited.push(Math.max(0, free - t));
        if (sizes.at(-1) !== pace.scale) sizes.push(pace.scale);
        const cost = slower * (fixed + pixels * pace.scale ** 2);
        free = Math.max(free, t) + cost;
        line.push({ done: free, cost });
      }
      const gaps = at.slice(1).map((v, i) => v - at[i]);
      return { gaps: [...new Set(gaps)].sort(), waited: Math.max(...waited), pictures: at.length, all: gaps, resized: sizes.length - 1 };
    },
  };
}
const FOLLOWS = { minScale: .6, frameRate: Infinity };
/** For how many pictures at a time every refresh got one, with a second of every other one in between. */
const tries = (gaps: number[]) => gaps.join('').split(/2{60,}/).filter((run) => run.includes('1')).map((run) => run.length);

test('every refresh of the screen gets a picture, from the first on, as large as the time between two allows', () => {
  for (const hz of [60, 120, 144, 240]) {
    const { pace, run } = screen(hz, FOLLOWS), time = 1000 / hz;
    expect(run(5, .1 * time, .4 * time)).toMatchObject({ gaps: [1], waited: 0, pictures: 5 * hz });
    expect(pace.scale).toBe(1);
    // too much at full size: smaller pictures, and none waits in line for the one before
    run(5, .2 * time, time);
    expect(run(5, .2 * time, time)).toMatchObject({ gaps: [1], waited: 0, pictures: 5 * hz });
    expect(pace.scale).toBeGreaterThan(.65);
    expect(pace.scale).toBeLessThan(.85);
    // and back when the load is gone
    run(10, .1 * time, .3 * time);
    expect(pace.scale).toBe(1);
  }
});

test('after a heavy spell the pictures grow again, though most of the GPU time does not depend on their size', () => {
  // an M2 Pro at Monza, and there behind the whole field
  const { pace, run } = screen(120, FOLLOWS);
  run(5, 4.4, 2.7);
  expect(pace.scale).toBe(1);
  run(10, 5.6, 4);
  expect(pace.scale).toBeLessThan(.65);
  expect(run(10, 4.4, 2.7)).toMatchObject({ gaps: [1], waited: 0 });
  expect(pace.scale).toBeGreaterThan(.7);
});

test('a load that comes and goes within seconds does not take the size with it', () => {
  for (const seconds of [1, 2.5, 5]) {
    const { pace, run } = screen(120, FOLLOWS);
    const swing = () => { run(seconds, 5.6, 3.4); return run(seconds, 4.1, 2.6).resized; };
    for (let i = 0; i < 4; i++) swing();
    const { scale } = pace;
    for (let i = 0; i < 10; i++) expect(swing()).toBe(0);
    expect(pace.scale).toBe(scale);
    // but when it has gone they are larger within ten
    run(10, 4.1, 2.6);
    expect(pace.scale).toBeGreaterThan(scale + .1);
  }
});

test('a GPU that needs nearly two refreshes from the first picture on does not pass for a slower screen', () => {
  // (no smaller size allowed, or none that would help)
  for (const [hz, minScale] of [[120, 1], [120, .6], [144, 1]] as const) {
    for (const share of [1.81, 1.86, 1.92, 1.96]) {
      const { run } = screen(hz, { minScale, frameRate: Infinity }), pixels = .1, fixed = share * 1000 / hz - pixels;
      run(5, fixed, pixels);
      const { gaps, waited } = run(10, fixed, pixels);
      expect({ hz, minScale, share, gaps, waited }).toEqual({ hz, minScale, share, gaps: [2], waited: 0 });
    }
  }
  // on a screen that really is slower it is looked at once
  const { run } = screen(60, { minScale: 1, frameRate: Infinity });
  expect(run(60, 1, 15).pictures).toBeWithin(60 * 60 - 8, 60 * 60);
});

test('a GPU that turns slower while it draws every second refresh does not keep it at that', () => {
  const { run } = screen(120, FOLLOWS), slack = 2;
  run(5, 4.4, 2.7, 0, { slack });
  run(9, 4.4, 2.7, .3, { slack });
  expect(run(5, 4.4, 2.7, .3, { slack }).gaps).toEqual([2]);
  run(17, 4.4, 2.7, 0, { slack });
  expect(run(45, 4.4, 2.7, 0, { slack }).gaps).toEqual([1]);
  // after a load that was too much for it, from the first picture on or later, all the less
  for (const slack of [1, 1.5, 2]) {
    for (const light of [0, 20]) {
      for (const heavy of [2, 10, 40]) {
        const { pace, run } = screen(120, FOLLOWS);
        run(light, 4.4, 2.7, 0, { slack });
        run(heavy, 7, 5, 0, { slack });
        run(35, 4.4, 2.7, 0, { slack });
        expect({ slack, light, heavy, gaps: run(60, 4.4, 2.7, 0, { slack }).gaps, large: pace.scale > .7 }).toEqual({ slack, light, heavy, gaps: [1], large: true });
      }
    }
  }
});

test('on another screen it follows that one', () => {
  const { pace, run } = screen(120, FOLLOWS);
  run(5, 1, 9);
  expect(pace.scale).toBeLessThan(.9);
  run(5, 1, 9, 0, { rate: 60 });
  expect(run(5, 1, 9, 0, { rate: 60 })).toMatchObject({ gaps: [1], waited: 0 });
  expect(pace.scale).toBe(1);
  run(5, 1, 9);
  expect(run(5, 1, 9)).toMatchObject({ gaps: [1], waited: 0 });
});

test('a GPU that cannot keep up with the screen draws every second refresh, not most of them', () => {
  const { pace, run } = screen(120, FOLLOWS);
  run(5, 4, 16);
  expect(run(9, 4, 16)).toMatchObject({ gaps: [2], waited: 0, pictures: 540 });
  expect(pace.scale).toBeGreaterThan(.6);
  // whether it can by now it tries ever more rarely, for half a second
  for (const [fixed, pixels, slack] of [[4, 16, 1], [7, 5, 1.2], [6.5, 8.7, 1.5]]) {
    const { run } = screen(120, FOLLOWS);
    run(5, fixed, pixels, 0, { slack });
    const lengths = tries(run(600, fixed, pixels, 0, { slack }).all);
    expect(lengths.length).toBeWithin(4, 7);
    expect(Math.max(...lengths)).toBeLessThan(60);
  }
  // (it need not be far from keeping up)
  const nearly = screen(120, { minScale: 1, frameRate: Infinity });
  nearly.run(2.5, 1, 7.6);
  expect(nearly.run(5, 1, 7.6)).toMatchObject({ gaps: [2], waited: 0 });
  // easier again, it gets all of them, after a while so that it does not go to and fro
  run(30, 1, 3);
  expect(run(5, 1, 3)).toMatchObject({ gaps: [1], waited: 0, pictures: 600 });
  // a moment that is too much is not enough for that
  const moment = screen(120, { minScale: 1, frameRate: Infinity });
  moment.run(5, 1, 3);
  moment.run(.5, 1, 9);
  moment.run(.1, 1, 3);
  expect(moment.run(5, 1, 3).pictures).toBe(600);
  // at 60 a second half of them would be too few
  const slow = screen(60, FOLLOWS);
  slow.run(10, 2, 6, .3);
  slow.run(10, 8, 40);
  expect(slow.pace.scale).toBe(.6);
  expect(slow.run(5, 8, 40).pictures).toBeGreaterThan(180);
});

test('a short spell in which the rest of the game is late changes nothing, in a long one every second refresh gets a picture until it is over', () => {
  const { run } = screen(120, FOLLOWS);
  run(5, 1, 3);
  for (let i = 0; i < 5; i++) {
    run(3, 1, 3, .3);
    expect(run(5, 1, 3).gaps).toEqual([1]);
  }
  // nor does one late picture in ten, however long
  expect(run(60, 1, 3, .1).pictures).toBeGreaterThan(.85 * 60 * 120);
  for (let i = 0; i < 4; i++) {
    run(9, 1, 3, .3);
    expect(run(5, 1, 3, .3).gaps).toEqual([2]);
    // (as soon after the fourth as after the first)
    run(17, 1, 3);
    expect(run(45, 1, 3).gaps).toEqual([1]);
  }
  // nor does a long one make it wary of short ones
  run(9, 1, 3, .3);
  run(17, 1, 3);
  for (let i = 0; i < 20; i++) {
    run(2, 1, 3, .3);
    expect(run(18, 1, 3).gaps).toEqual([1]);
  }
});

test('a game that needs longer than a refresh gets a picture at every second one, and none changes in size for it', () => {
  for (const hz of [120, 144]) {
    const { pace, run } = screen(hz, FOLLOWS), time = 1000 / hz;
    run(3, .1 * time, time);
    expect(pace.scale).toBeLessThan(.85);
    run(20, .1 * time, time, 0, { game: 1.1 });
    expect(run(240, .1 * time, time, 0, { game: 1.1 })).toMatchObject({ gaps: [2], resized: 0 });
    expect(pace.scale).toBe(1);
  }
  // now shorter, now longer: at 60 a second half of them would be too few
  const { run } = screen(60, FOLLOWS);
  run(20, 2, 18);
  for (let i = 0; i < 12; i++) expect(run(10, 2, 18, 0, { game: i % 2 ? .8 : 1.1 }).resized).toBe(0);
});

test('a GPU that is all but full is let be when the size cannot get any smaller', () => {
  for (const [hz, frameRate] of [[120, 120], [120, Infinity], [144, Infinity]] as const) {
    const { pace, run } = screen(hz, { minScale: .6, frameRate }), time = 1000 / hz;
    run(10, .54 * time, time);
    expect(pace.scale).toBe(.6);
    expect(run(60, .54 * time, time)).toMatchObject({ gaps: [1], waited: 0 });
  }
});

test('a pace that does not hold is tried again ever more rarely', () => {
  const { run } = screen(120, FOLLOWS);
  run(20, 1, 3, .3);
  // minutes in which it was
  const tries = Array.from({ length: 15 }, () => run(60, 1, 3, .3).all.filter((gap) => gap === 1).length > 0);
  expect(tries.slice(0, 2)).toContain(true);
  expect(tries.filter(Boolean).length).toBeWithin(3, 8);
  expect(tries.slice(4).filter(Boolean).length).toBeLessThan(4);
});

test('the player gets as many pictures as he asks for, or more; they are smaller only when that is not enough', () => {
  for (const hz of [50, 60, 75, 90, 100, 120, 144, 165, 240]) {
    for (const frameRate of [30, 60, 120]) {
      const { pace, run } = screen(hz, { minScale: .6, frameRate });
      run(5, .1, .5);
      expect({ hz, frameRate, gaps: run(5, .1, .5).gaps, scale: pace.scale }).toEqual({ hz, frameRate, gaps: [1], scale: 1 });
    }
  }
  // screen, what he asks for, ms of a picture, refreshes from one to the next, and whether they have their full size
  for (const [hz, frameRate, ms, gap, full] of [
    [120, 60, 7.3, 1, true], [120, 60, 11, 2, true], [120, 30, 22, 3, true], [120, 30, 26, 4, true], [144, 60, 10, 2, true], [240, 120, 6, 2, true], [120, 60, 18, 2, false], [90, 60, 11, 1, false], [75, 60, 13, 1, false],
  ] as const) {
    const { pace, run } = screen(hz, { minScale: .6, frameRate });
    run(10, 1, ms - 1);
    expect({ hz, frameRate, gaps: run(5, 1, ms - 1).gaps, full: pace.scale === 1 }).toEqual({ hz, frameRate, gaps: [gap], full });
  }
  // (nor does it try for more of them at the price of their size)
  const steady = screen(120, { minScale: .6, frameRate: 60 });
  steady.run(10, 1, 7.6);
  expect(steady.run(60, 1, 7.6)).toMatchObject({ gaps: [2], resized: 0 });
  // chosen in the middle of a race, too
  const { pace, run } = screen(120, FOLLOWS);
  run(5, 1, 9);
  expect(pace.scale).toBeLessThan(.85);
  pace.follow({ minScale: .6, frameRate: 60 });
  run(10, 1, 9);
  expect(run(5, 1, 9).gaps).toEqual([2]);
  expect(pace.scale).toBe(1);
  pace.follow({ minScale: .6, frameRate: 30 });
  run(10, 1, 25);
  expect(run(5, 1, 25).gaps).toEqual([4]);
  pace.follow(FOLLOWS);
  run(10, 1, 25);
  expect(run(5, 1, 25).gaps).toEqual([2]);
  // and all of them again when the GPU has the time for a while
  run(5, 1, 10);
  run(17, 1, 3);
  expect(run(5, 1, 3).gaps).toEqual([1]);
  // a load that goes up and down does not take it to and fro
  for (let i = 0; i < 20; i++) expect(run(10, 1, i % 2 ? 4 : 6.4).gaps).toEqual([1]);
  // nor does a GPU busy from the first picture on pass for a faster screen
  const slow = screen(50, { minScale: .6, frameRate: 30 });
  slow.run(10, 1, 23);
  expect(slow.run(5, 1, 23).pictures).toBeGreaterThanOrEqual(150);
});

test('pictures from before a change of the size do not count for the next one', () => {
  const pace = new Pace(FOLLOWS);
  let t = 0;
  const run = (pictures: number, ms: number) => { for (let i = 0; i < pictures; i++) { pace.due(t += 1000 / 60); pace.timed(ms); } };
  for (let i = 0; i < 100 && pace.scale === 1; i++) run(1, 17);
  const { scale } = pace;
  expect(scale).toBeWithin(.65, .9);
  // (the GPU tells the time of a picture some pictures later)
  run(6, 17);
  run(200, 14.4);
  expect(pace.scale).toBe(scale);
});

test('or the full size however long it takes', () => {
  const { pace, run } = screen(120, FOLLOWS);
  run(5, 2, 12);
  expect(pace.scale).toBeLessThan(1);
  pace.follow({ minScale: .6, frameRate: 0 });
  expect(pace.scale).toBe(1);
  run(20, 5, 40);
  expect(pace.scale).toBe(1);
});

test('without a GPU timer the times between the pictures tell', () => {
  const sixty = screen(60, FOLLOWS, false);
  sixty.run(30, 2, 20);
  expect(sixty.pace.scale).toBeWithin(.65, .95);
  expect(sixty.run(5, 2, 20).pictures).toBeGreaterThan(265);
  // 30 a second are enough, so they stay large
  const thirty = screen(60, { minScale: .6, frameRate: 30 }, false);
  thirty.run(15, 2, 20);
  expect(thirty.pace.scale).toBe(1);
  expect(thirty.run(5, 2, 20).gaps).toEqual([2]);
  const fast = screen(120, FOLLOWS, false);
  fast.run(12, 1, 9);
  expect(fast.run(2, 1, 9).gaps).toEqual([2]);
});

test('a view size is kept while a frame uses it, and freed one frame later', () => {
  const freed: string[] = [];
  const sized = perSize((width, height) => ({ dispose() { freed.push(`${width}x${height}`); } }));
  const full = sized.get({ first: true, width: 8, height: 4 });
  expect(sized.get({ first: false, width: 8, height: 4 })).toBe(full);
  const half = sized.get({ first: true, width: 4, height: 4 });
  expect(freed).toEqual([]);
  expect(sized.get({ first: true, width: 4, height: 4 })).toBe(half);
  expect(freed).toEqual(['8x4']);
  sized.dispose();
  expect(freed).toEqual(['8x4', '4x4']);
});

test('what the graphics settings do not change is made once for the renderer that draws and the one that follows it, and freed with the last', () => {
  const said: string[] = [], device = {} as GPUDevice, circuit = { name: 'spa' };
  const create = shared((_, { name }: { name: string }) => { said.push(`make ${name}`); return { draw: () => name, dispose() { said.push(`free ${name}`); } }; });
  const first = create(device, circuit), second = create(device, circuit), other = create(device, { name: 'monza' });
  first.dispose();
  expect([second.draw(), other.draw()]).toEqual(['spa', 'monza']);
  expect(said).toEqual(['make spa', 'make monza']);
  second.dispose();
  expect(said).toEqual(['make spa', 'make monza', 'free spa']);
  // The next race on the same models begins anew.
  create(device, circuit);
  expect(said.at(-1)).toBe('make spa');
});

test('the haze is drawn before the layers that bring their own: over the wire fence it would count a second time', () => {
  expect(LAYERS[0]).toBe(atmosphere);
});

test('the driver sees in each mirror what is behind him on that side: outside out, up up, by the frame that draws a scene turned over', () => {
  const chassis = new Matrix4().makeRotationY(.7).setPosition(1200, 40, -800), level = -260, tyre = { left: new Vector3(.8, .7, -1.95), right: new Vector3(-.8, .7, -1.95) };
  for (const side of [0, 1]) {
    const { sees, fields: { clip, unproject, eye } } = mirrored(chassis.elements, side, level), to = new Matrix4().fromArray(clip), outside = side ? -1 : 1;
    // As turnedOver() and projectWorld() have it.
    const picture = (x: number, y: number, z: number) => {
      const at = new Vector3(x, y, z).applyMatrix4(chassis), [px, py, , w] = [at.x - eye[0], 2 * level - at.y - eye[1], at.z - eye[2]].reduce((sum, v, k) => sum.map((s, i) => s + v * to.elements[4 * k + i]), [0, 0, 0, 0]);
      return { x: px / w, y: py / w, w, seen: sees(at, 0) };
    };
    const beside = picture(outside * 5, .7, -40), farther = picture(outside * 9, .7, -40), higher = picture(outside * 5, 2, -40), own = side ? tyre.right : tyre.left;
    expect(beside).toMatchObject({ seen: true }); expect(farther.seen).toBe(true);
    expect(Math.sign(farther.x - beside.x)).toBe(-outside); expect(higher.y).toBeGreaterThan(beside.y);
    expect(Math.abs(picture(own.x, own.y, own.z).x)).toBeLessThan(.6);
    expect(picture(outside * 5, .7, 30).seen).toBe(false);
    // A pixel's ray leads back to what it shows.
    const ray = new Vector3(...[0, 1, 2].map(k => unproject[k] * beside.x + unproject[4 + k] * beside.y + unproject[8 + k])), at = new Vector3(outside * 5, .7, -40).applyMatrix4(chassis);
    expect(ray.normalize().distanceTo(new Vector3(at.x - eye[0], 2 * level - at.y - eye[1], at.z - eye[2]).normalize())).toBeLessThan(1e-6);
    let some = 0;
    for (let i = 0; i < 400; i++) {
      const p = picture(outside * (i * .377 % 40 - 12), i * .11 % 9, -3 - i * .73 % 90);
      if (Math.max(Math.abs(p.x), Math.abs(p.y)) < 1) some++;
      expect(p.seen).toBe(Math.max(Math.abs(p.x), Math.abs(p.y)) < 1);
    }
    expect(some).toBeGreaterThan(10);
  }
});
