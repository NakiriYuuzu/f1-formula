import type { BuiltTrack } from '../../core/types';
import { layTown, type Town } from '../city';
import { hasGeo, loadGeo, type Geo } from '../../geo';
import { fictionalGeo } from './country';
import earth from './earth.json';
import { layGround, type GroundData } from './ground';
import { CLIMATES, mapLand, type LandMaps } from './landMaps';
import { siteOf, standAt } from './site';

/** The ground of a circuit: what stands on it asks groundOf(data), the renderer draws the maps and the town. */
export interface Land { data: GroundData; maps: LandMaps; town?: Town }

/** Colours of the land from space. Scripts and tests have no canvas and go without. */
async function photograph(url: string) {
  if (typeof OffscreenCanvas === 'undefined') return;
  const response = await fetch(url);
  if (!response.ok) throw Error('無法載入地表影像');
  const image = await createImageBitmap(await response.blob());
  const context = new OffscreenCanvas(image.width, image.height).getContext('2d', { willReadFrequently: true })!;
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, image.width, image.height);
  image.close();
  return data;
}

/** `base`: the site root with its trailing slash. A worker resolves relative addresses against its own script. */
export async function makeLand(track: BuiltTrack, base: string): Promise<Land> {
  const { id, biome } = track.def;
  const [geo, photo]: [Geo, ArrayLike<number>?] = hasGeo(id)
    ? await Promise.all([loadGeo(id, base), photograph(`${base}geo/${id}/ground.webp`)]) : [fictionalGeo(track)];
  const { ctx } = siteOf(track);
  const scale = hasGeo(id) ? earth[id as keyof typeof earth].length / track.length : 1;
  const data = layGround(track, geo, scale, { ...ctx, stands: (i, side) => standAt(ctx, i, side) });
  return { data, maps: mapLand(data, CLIMATES[biome], photo) };
}

/** The ground with its buildings. */
export async function settle(track: BuiltTrack, base: string): Promise<Land> {
  const land = await makeLand(track, base);
  return { ...land, town: layTown(track, land) };
}

/** Survey, blending, maps and buildings take a second: in a worker, where there is one. */
export function loadLand(track: BuiltTrack): Promise<Land> {
  if (typeof Worker === 'undefined' || typeof document === 'undefined') return settle(track, './');
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./ground.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<Land | { error: string }>) => {
      worker.terminate();
      if ('error' in data) reject(Error(data.error)); else resolve(data);
    };
    worker.onerror = () => { worker.terminate(); reject(Error('地形建立失敗。')); };
    worker.postMessage({ track, base: new URL('./', document.baseURI).href });
  });
}

/** Every buffer of a message once, so that nothing is copied between threads. */
export function buffersOf(value: unknown, found = new Set<ArrayBuffer>()): Set<ArrayBuffer> {
  if (ArrayBuffer.isView(value)) { if (value.buffer instanceof ArrayBuffer) found.add(value.buffer); }
  else if (value && typeof value === 'object') for (const part of Object.values(value)) buffersOf(part, found);
  return found;
}
