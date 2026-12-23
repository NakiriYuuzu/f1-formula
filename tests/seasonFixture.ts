/** The circuits as raced (seasonTracks.ts), for tests. They replace the list of the whole process, and with it the scale of each lap. */
import { afterAll } from 'bun:test';
import { REAL_TRACK_DEFS, setRealTrackDefs } from '../src/data/tracks';
import { circuits } from '../src/supernova/circuit/catalog';
import { installSeasonTracks } from '../src/supernova/seasonTracks';

/** Installs them and returns what puts the old ones back. */
export function seasonTracks(): () => void {
  const defs = [...REAL_TRACK_DEFS], practice = [...circuits];
  installSeasonTracks();
  return () => {
    setRealTrackDefs(defs);
    circuits.splice(0, circuits.length, ...practice);
  };
}

/** For a whole test file: the files that run after it in the same process get the old ones back. */
export const useSeasonTracks = (): void => afterAll(seasonTracks());
