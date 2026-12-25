/**
 * A stage for the game's audio without a browser. `perform` sets an offline context where the game looks for its
 * AudioContext, calls the game sixty times a second of virtual time, runs the timers it has set in between, and returns
 * what came out. Nothing sounds, and the same sources give the same samples.
 */
import { join } from 'node:path';
import { AudioWorkletNode, OfflineAudioContext } from 'node-web-audio-api';

export const RATE = 48000;
const QUANTUM = 128 / RATE;
const FPS = 60;

export interface Recording {
  channels: [Float32Array, Float32Array];
  /** CPU time of what the game does on each stop (ms) */
  calls: number[];
}

/** 'browser': the compressor the browsers have. 'none': the sum before it, to compare what goes in. */
export type Compressor = 'browser' | 'none';

/** `open` starts the game's audio and returns what is to happen on every frame. */
export async function perform(seconds: number, open: () => Promise<(now: number, dt: number) => void>, compressor: Compressor = 'browser'): Promise<Recording> {
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * RATE), RATE);
  const { startRendering, resume, suspend } = ctx;
  if (compressor === 'browser') await loadCompressor(ctx);
  ctx.createDynamicsCompressor = () => compressorNode(ctx, compressor) as unknown as DynamicsCompressorNode;
  // What an AudioContext has and an offline one has not: it runs from the first gesture on.
  Object.defineProperty(ctx, 'state', { get: () => 'running' });
  Object.assign(ctx, { resume: async () => undefined, close: async () => undefined });

  let now = 0, seed = 1;
  const timers = new Set<{ run: () => void; every: number; due: number }>();
  const real = { AudioContext: globalThis.AudioContext, setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval, random: Math.random };
  Object.assign(globalThis, {
    AudioContext: function () { return ctx; },
    setInterval: (run: () => void, ms: number) => {
      const timer = { run, every: ms / 1000, due: now + ms / 1000 };
      timers.add(timer);
      return timer;
    },
    clearInterval: (timer: never) => timers.delete(timer),
  });
  // mulberry32
  Math.random = () => {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  try {
    const frame = await open();
    // The library takes the stops only before it starts, and enters them on another thread: one that is late rejects.
    const stops: Promise<void>[] = [];
    for (let n = 1, last = 0; ; n++) {
      const at = Math.ceil(n / FPS / QUANTUM - 1e-6);
      if (at * QUANTUM >= seconds) break;
      if (at > last) stops.push(suspend.call(ctx, (last = at) * QUANTUM));
    }
    await new Promise((done) => setTimeout(done, 100 + stops.length / 20));
    const calls: number[] = [];
    const done = startRendering.call(ctx);
    for (const stop of stops) {
      await stop;
      const dt = ctx.currentTime - now, called = process.threadCpuUsage();
      now = ctx.currentTime;
      for (const timer of timers) if (timer.due <= now) { timer.due += timer.every; timer.run(); }
      frame(now, dt);
      const { user, system } = process.threadCpuUsage(called);
      calls.push((user + system) / 1000);
      // A finished node stays in the library's graph, and costs time there, until its wrapper is collected (run.ts starts Node with the flags for that).
      if (calls.length % FPS === 0) (globalThis as { gc?: () => void }).gc!();
      void resume.call(ctx);
    }
    const buffer = await done;
    const channels = [0, 1].map((i) => {
      const samples = new Float32Array(buffer.length);
      buffer.copyFromChannel(samples, i);
      return samples;
    }) as Recording['channels'];
    return { channels, calls };
  } finally {
    Object.assign(globalThis, { AudioContext: real.AudioContext, setInterval: real.setInterval, clearInterval: real.clearInterval });
    Math.random = real.random;
  }
}

export const loadCompressor = (ctx: OfflineAudioContext): Promise<void> => ctx.audioWorklet.addModule(join(process.env.AUDIO_TOOLS!, 'compressor.js'));
export function compressorNode(ctx: OfflineAudioContext, kind: Compressor) {
  if (kind === 'none') return Object.assign(ctx.createGain(), Object.fromEntries(['threshold', 'knee', 'ratio', 'attack', 'release'].map((name) => [name, { value: 0 }])));
  const node = new AudioWorkletNode(ctx, 'browser-compressor', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'clamped-max' });
  return Object.assign(node, Object.fromEntries(node.parameters));
}
