import type { BuiltTrack } from '../../core/types';
import { buffersOf, makeLand } from './loadGround';

onmessage = async ({ data: { track, base } }: MessageEvent<{ track: BuiltTrack; base: string }>) => {
  try {
    const land = await makeLand(track, base);
    postMessage(land, { transfer: [...buffersOf(land)] });
  } catch (reason) {
    postMessage({ error: reason instanceof Error ? reason.message : String(reason) });
  }
};
