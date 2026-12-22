/**
 * Which renderer draws a race (supernova/raceView.ts): the WebGPU view, or null (App then uses WebGL) without an adapter
 * or a device and when the device is lost or the scene fails while the race loads.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { BuiltTrack } from '../src/core/types';
import type { RaceSceneOptions } from '../src/render/RaceScene';
import { webgpuRaceView } from '../src/supernova/raceView';

const track = { def: { name: '測試賽道' } } as BuiltTrack;
const options = { settings: { resolutionScale: 1 } } as RaceSceneOptions;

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
    gpu(async () => ({ requestDevice: async () => device() }));
    const view = await webgpuRaceView(stage, racing(async () => scene()))(track, options);
    expect(onPage).toHaveLength(1);
    view!.dispose();
    expect(onPage).toHaveLength(0);
    expect(disposed).toBe(1);
  });

  test('is not there without WebGPU, an adapter or a device, and its code is not loaded without an adapter', async () => {
    let loads = 0;
    const load = async () => (loads++, racing(async () => scene())());
    for (const adapter of [undefined, async () => null, async () => { throw Error('blocked'); }]) {
      gpu(adapter);
      expect(await webgpuRaceView(stage, load)(track, options)).toBeNull();
    }
    expect(loads).toBe(0);
    gpu(async () => ({ requestDevice: async () => { throw Error('no device'); } }));
    const factory = webgpuRaceView(stage, load);
    expect(await factory(track, options)).toBeNull();
    expect(await factory(track, options)).toBeNull();
    expect(onPage).toHaveLength(0);
  });

  test('a device lost while the race loads: null at once, the late scene is released, the next race opens a new device', async () => {
    const devices = [device(), device()];
    let opened = 0;
    gpu(async () => ({ requestDevice: async () => devices[opened++] }));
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
    gpu(async () => ({ requestDevice: async () => (opened++, device()) }));
    const scenes = [Promise.reject(Error('無法載入材質')), Promise.resolve(scene())];
    const factory = webgpuRaceView(stage, racing(() => scenes.shift()!));
    expect(await factory(track, options)).toBeNull();
    expect(await factory(track, options)).not.toBeNull();
    expect(opened).toBe(1);
  });
});
