import type { BuiltTrack } from '../../src/core/types';
import { groundOf } from '../../src/supernova/circuit/ground';
import { makeLand } from '../../src/supernova/circuit/loadGround';

const site = new URL('../../public/', import.meta.url).href;
/** The land of a circuit from the files the game ships. */
export const landOf = (track: BuiltTrack) => makeLand(track, site);
export const groundFor = async (track: BuiltTrack) => groundOf((await landOf(track)).data);
