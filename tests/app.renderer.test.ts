/**
 * Which renderer draws a race (supernova/raceView.ts): the WebGPU view, or null (App then uses WebGL) without an adapter
 * or a device and when the device is lost or the scene fails while the race loads.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { RaceViewOptions } from '../src/app/sceneCars';
import type { BuiltTrack, RenderFrame } from '../src/core/types';
import { webgpuRaceView } from '../src/supernova/raceView';

const track = { def: { name: '測試賽道' } } as BuiltTrack;
const options = { settings: { quality: 'high', graphics: {} } } as RaceViewOptions;

type Racing = typeof import('../src/supernova/racing');
type Scene = Awaited<ReturnType<Racing['createRaceScene']>>;

let onPage: unknown[];
let disposed: number;
let saved: Record<'document' | 'window' | 'navigator', PropertyDescriptor | undefined>;
let quiet: { mockRestore(): void }[];

const stage = { after: (el: unknown) => onPage.push(el) } as unknown as HTMLCanvasElement;
const scene = (): Scene => ({ render() {}, getCameraPosition: () => ({ x: 0, y: 0, z: 0 }), setRacingLine() {}, dispose: () => { disposed++; } });
const racing = (createRaceScene: () => Promise<Scene>) => async () => ({ createRaceScene }) as unknown as Racing;

function device() {
  const { promise: lost, resolve } = Promise.withResolvers<{ reason: string; message: string }>();
  return { lost, addEventListener() {}, destroy() {}, lose: () => resolve({ reason: 'unknown', message: 'test' }) };
}

function gpu(requestAdapter: (() => Promise<unknown>) | undefined) {
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: requestAdapter ? { gpu: { requestAdapter } } : {} });
}

beforeEach(() => {
  onPage = [];
  disposed = 0;
  saved = Object.fromEntries(['document', 'window', 'navigator'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)])) as typeof saved;
  const createElement = () => {
    const el = { setAttribute() {}, remove: () => { onPage = onPage.filter((x) => x !== el); } };
    return el;
  };
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { addEventListener() {} } });
  quiet = [spyOn(console, 'warn').mockImplementation(() => undefined), spyOn(console, 'error').mockImplementation(() => undefined)];
});

afterEach(() => {
  for (const q of quiet) q.mockRestore();
  for (const [k, d] of Object.entries(saved)) {
    if (d) Object.defineProperty(globalThis, k, d);
    else Reflect.deleteProperty(globalThis, k);
  }
});

describe('the WebGPU race view', () => {
  test('draws on its own canvas while the race runs', async () => {
    gpu(async () => ({ features: new Set(), requestDevice: async () => device() }));
    const view = await webgpuRaceView(stage, racing(async () => scene()))(track, options);
    expect(onPage).toHaveLength(1);
    view!.dispose();
    expect(onPage).toHaveLength(0);
    expect(disposed).toBe(1);
  });

  test('a race that stays slow asks for a lower quality tier, one that runs at 60 fps does not', async () => {
    gpu(async () => ({ features: new Set(), requestDevice: async () => device() }));
    for (const [frameMs, asked] of [[16.6, 0], [30, 1], [150, 1]] as const) {
      let starved = 0;
      let drawn = 0;
      const drawing = { ...scene(), render: () => { drawn++; } };
      const view = (await webgpuRaceView(stage, racing(async () => drawing))(track, { ...options, onStarved: () => starved++ }))!;
      let now = 1000;
      const clock = spyOn(performance, 'now').mockImplementation(() => now);
      // half a minute, or until it asks
      for (let i = 0; i < 30_000 / frameMs && starved === 0; i++) {
        now += frameMs;
        view.render({} as RenderFrame, [], frameMs / 1000);
      }
      clock.mockRestore();
      expect([frameMs, starved]).toEqual([frameMs, asked]);
      expect(drawn).toBeGreaterThan(0);
    }
  });

  test('is not there without WebGPU, an adapter or a device, and its code is not loaded without an adapter', async () => {
    let loads = 0;
    const load = async () => (loads++, racing(async () => scene())());
    for (const adapter of [undefined, async () => null, async () => { throw Error('blocked'); }]) {
      gpu(adapter);
      expect(await webgpuRaceView(stage, load)(track, options)).toBeNull();
    }
    expect(loads).toBe(0);
    gpu(async () => ({ features: new Set(), requestDevice: async () => { throw Error('no device'); } }));
    const factory = webgpuRaceView(stage, load);
    expect(await factory(track, options)).toBeNull();
    expect(await factory(track, options)).toBeNull();
    expect(onPage).toHaveLength(0);
  });

  test('a device lost while the race loads: null at once, the late scene is released, the next race opens a new device', async () => {
    const devices = [device(), device()];
    let opened = 0;
    gpu(async () => ({ features: new Set(), requestDevice: async () => devices[opened++] }));
    const slow = Promise.withResolvers<Scene>();
    const scenes = [slow.promise, Promise.resolve(scene())];
    const factory = webgpuRaceView(stage, racing(() => scenes.shift()!));
    const first = factory(track, options);
    await Bun.sleep(0);
    devices[0].lose();
    expect(await first).toBeNull();
    expect(onPage).toHaveLength(0);
    slow.resolve(scene());
    await Bun.sleep(0);
    expect(disposed).toBe(1);
    expect(await factory(track, options)).not.toBeNull();
    expect(opened).toBe(2);
  });

  test('a scene that fails to load: null, and the device is kept for the next race', async () => {
    let opened = 0;
    gpu(async () => ({ features: new Set(), requestDevice: async () => (opened++, device()) }));
    const scenes = [Promise.reject(Error('無法載入材質')), Promise.resolve(scene())];
    const factory = webgpuRaceView(stage, racing(() => scenes.shift()!));
    expect(await factory(track, options)).toBeNull();
    expect(await factory(track, options)).not.toBeNull();
    expect(opened).toBe(1);
  });
});
