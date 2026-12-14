import type { TeamDef } from '../../core/types';
import { REAL_GRID } from '../../data/realGrid';
import { designForTeam } from '../../render/car/designs';
import type { Part } from '../contract';
import { aero, rearNumber } from './aero';
import { body, noseNumber } from './body';
import { cockpit } from './cockpit';
import { corners } from './corners';
import { livery } from './livery';

export function buildNumbers(team: TeamDef, seat: 0 | 1): Part[] {
  const driver = REAL_GRID.drivers.find(d => d.id === team.driverIds[seat]);
  const number = driver?.number ?? 27 + seat;
  const paint = livery(team);
  return [noseNumber(number, paint), rearNumber(number, paint)];
}

export function buildCar(team: TeamDef = REAL_GRID.teams[0], includeNumbers = true): Part[] {
  const design = designForTeam(team.id);
  const paint = livery(team);
  const parts = [...body(design, paint), ...cockpit(paint), ...aero(design, paint), ...corners(design.rimSpokes)];
  if (includeNumbers) parts.push(...buildNumbers(team, 0));
  return parts;
}
