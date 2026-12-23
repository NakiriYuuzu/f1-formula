import { WIND } from '../circuit/waterMaps';
import { bindings } from './bindings';
import type { SceneGpu } from './layer';
import { uniformStruct } from './uniform';
import wavesSource from './wgsl/waves.wgsl?raw';

const G = 9.81;
/** Edges of the tiles (m), the wavelengths in each, and how far each is turned (radians), so that they never repeat together. */
export const BANDS = [{ tile: 173, from: 90, to: 14, turn: .35 }, { tile: 41, from: 14, to: 2.6, turn: -.5 }, { tile: 9.7, from: 2.6, to: .3, turn: 1.1 }] as const;
/** Waves in a tile, and its smaller copies. */
const COUNT = 40, MIPS = 5;
/** The table of slopes has a row for every second doubling of the fetch from 16 m on. */
export const ROWS = 8;
/** What the ripples too small for any tile add to the mean squared slope, at rest and per m/s of wind. */
const RIPPLES = [.0012, .0007] as const;

/**
 * The mean squared slope of the waves in each band, by the JONSWAP spectrum of a wind that has blown over so much water
 * (Hasselmann et al., 1973): short of a certain length all waves are as steep as they can be, and longer ones have not grown yet.
 */
export function slopesAt(wind: number, fetch: number): number[] {
  const alpha = .076 * (wind * wind / (fetch * G)) ** .22, peak = 22 * (G * G / (wind * fetch)) ** (1 / 3);
  return BANDS.map(({ from, to }) => {
    const low = Math.sqrt(2 * Math.PI * G / from), high = Math.sqrt(2 * Math.PI * G / to), steps = 24;
    let sum = 0;
    for (let i = 0; i < steps; i++) {
      const w = low * (high / low) ** ((i + .5) / steps), width = w < peak ? .07 : .09;
      // The slope is k = w^2 / g times the height, so that w^-5 becomes 1 / w, and that a sum over logarithms.
      sum += Math.exp(-1.25 * (peak / w) ** 4) * 3.3 ** Math.exp(-((w - peak) ** 2) / (2 * (width * peak) ** 2));
    }
    return alpha * sum * Math.log(high / low) / steps;
  });
}
/** `slopesAt` for the fetches 16 m, 64 m, 256 m and so on, with the ripples in the fourth place. */
export const slopeTable = (wind: number) => Array.from({ length: ROWS }, (_, n) => [...slopesAt(wind, 16 * 4 ** n), RIPPLES[0] + RIPPLES[1] * wind]).flat();

function dice(seed: number) {
  return () => { seed = seed * 16807 % 2147483647; return seed / 2147483647; };
}
/** Forty waves that fit into the tile, spread around the wind. Their directions are those of the turned tile. */
export function trainOf({ tile, from, to, turn }: typeof BANDS[number], seed: number) {
  const random = dice(seed), unit = 2 * Math.PI / tile, wind = Math.atan2(WIND[1], WIND[0]) - turn;
  return Array.from({ length: COUNT }, (_, i) => {
    const k = 2 * Math.PI / (from * (to / from) ** ((i + random()) / COUNT));
    // The shorter the wave the less it cares for the wind.
    const spread = (random() + random() + random() - 1.5) * (1.1 + .8 * i / COUNT), angle = wind + spread;
    const x = Math.round(k * Math.cos(angle) / unit) || 1, z = Math.round(k * Math.sin(angle) / unit), length = unit * Math.hypot(x, z);
    return { x: x * unit, z: z * unit, length, slope: Math.sqrt(2 / COUNT), pace: Math.sqrt(G * length), start: 2 * Math.PI * random() };
  });
}

/** The tiles of wgsl/waves.wgsl, moved on every frame. */
export async function createWaves({ device, tier, module, compute, computePass }: SceneGpu) {
  const size = tier.probeSize < 256 ? 64 : 128, trains = BANDS.map((band, n) => trainOf(band, 11 + 7 * n)), mips = size === 64 ? MIPS - 1 : MIPS;
  const TILE = uniformStruct('Tile', { size: 'f32', first: 'f32', lift: 'f32' });
  const own = bindings(device, 2, 'waves', { tile: 'uniform Tile', train: 'read array<Wave>', written: 'texture_storage_2d<rgba16float, write>' });
  const pipeline = await compute({ label: 'waves', entry: 'waves', groups: [own.layout],
    module: module('waves', TILE.wgsl, own.wgsl, `const COUNT = ${COUNT}u;`, wavesSource) });
  const texture = device.createTexture({ label: 'waves', size: [size, size, BANDS.length], mipLevelCount: mips, format: 'rgba16float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
  const train = device.createBuffer({ label: 'waves', size: BANDS.length * COUNT * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const uniforms = BANDS.map(({ tile }, n) => {
    const buffer = device.createBuffer({ label: 'waves', size: TILE.floats * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const values = new Float32Array(TILE.floats), square = trains[n].reduce((sum, w) => sum + (w.slope / w.length) ** 2 / 2, 0);
    TILE.set(values, { size: tile, first: n * COUNT, lift: 1 / Math.sqrt(square) });
    device.queue.writeBuffer(buffer, 0, values);
    return buffer;
  });
  const steps = BANDS.flatMap((_, n) => Array.from({ length: mips }, (_, mip) => ({ across: size >> mip,
    group: own.bind({ tile: { buffer: uniforms[n] }, train: { buffer: train }, written: texture.createView({ dimension: '2d', baseArrayLayer: n, arrayLayerCount: 1, baseMipLevel: mip, mipLevelCount: 1 }) }) })));
  const values = new Float32Array(BANDS.length * COUNT * 4);
  return {
    view: texture.createView({ dimension: '2d-array' }),
    move(encoder: GPUCommandEncoder, time: number) {
      for (const [n, waves] of trains.entries()) for (const [i, { x, z, slope, pace, start }] of waves.entries()) values.set([x, z, slope, (start + pace * time) % (2 * Math.PI)], 4 * (n * COUNT + i));
      device.queue.writeBuffer(train, 0, values);
      const pass = computePass(encoder, 'waves');
      pass.setPipeline(pipeline);
      for (const { across, group } of steps) { pass.setBindGroup(2, group); pass.dispatchWorkgroups(Math.ceil(across / 8), Math.ceil(across / 8)); }
      pass.end();
    },
    dispose() { for (const resource of [texture, train, ...uniforms]) resource.destroy(); },
  };
}
