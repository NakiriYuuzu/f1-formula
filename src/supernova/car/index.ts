import type { TeamDef } from '../../core/types';
import { FILM_GRID } from '../../data/filmGrid';
import type { Part } from '../contract';
import { aero, rearNumber } from './aero';
import { body, cameraBar, noseNumber } from './body';
import { buildHelmet, cockpit } from './cockpit';
import { corners } from './corners';
import { floor } from './floor';
import { DETAILS, type Lod } from './geometry';
import { livery } from './livery';
import { sidepods } from './pods';

export type { Lod } from './geometry';
/** Most triangles one car may have at each level, numbers and helmet included. */
export const TRIANGLES: Record<Lod, number> = { full: 80_000, mid: 20_000, far: 7_000 };
/** Metres at a 50 degree field of view from which the next level cannot be told apart; a longer lens moves them out. */
export const LOD_DISTANCE = { mid: 28, far: 110 };
export function lodAt(distance: number, fov: number): Lod {
  const d = distance * Math.tan(fov * Math.PI / 360) / Math.tan(50 * Math.PI / 360);
  return d < LOD_DISTANCE.mid ? 'full' : d < LOD_DISTANCE.far ? 'mid' : 'far';
}

/** What tells the two cars of a team apart: the numbers and the colour of the camera on the roll hoop. */
export function buildNumbers(team: TeamDef, seat: 0 | 1): Part[] {
  const driver = FILM_GRID.drivers.find(d => d.id === team.driverIds[seat]);
  const number = driver?.number ?? 27 + seat;
  const paint = livery(team);
  return [noseNumber(number, paint), rearNumber(number, paint), ...cameraBar(seat === 1)];
}

export function buildCar(team: TeamDef = FILM_GRID.teams[0], includeNumbers = true, lod: Lod = 'full'): Part[] {
  const p = livery(team), q = DETAILS[lod], { design } = p;
  const parts = [
    ...body(design, p, q), ...sidepods(design, p, q), ...cockpit(p, q), ...buildHelmet(team.livery, q),
    ...floor(design, p, q), ...aero(design, p, q), ...corners(design, p, q),
  ];
  if (includeNumbers) parts.push(...buildNumbers(team, 0));
  return parts;
}
