/**
 * A session as a recording may carry it: all that drives it again, and nobody's name. Ids of the game's own teams and
 * drivers stay (an AI driver's style hangs on them); every other one is a player's or from a roster of theirs, and is
 * numbered, with the style that hangs on it written beside it. Pure.
 */
import { driverStyle, type DriverStyle } from '../../ai/personality';
import type { DriverDef, SessionConfig, TeamDef } from '../../core/types';
import { FILM_GRID } from '../../data/filmGrid';
import { DRIVERS, TEAMS } from '../../data/teams';

const KNOWN = new Set([...DRIVERS, ...TEAMS, ...FILM_GRID.drivers, ...FILM_GRID.teams].map((x) => x.id));
const LIVERY = { primary: '#808080', secondary: '#808080', accent: '#808080' };

function numbered(kind: string): (id: string) => string {
  const given = new Map<string, string>();
  return (id) => {
    if (id === '' || KNOWN.has(id)) return id;
    if (!given.has(id)) given.set(id, `${kind}-${given.size + 1}`);
    return given.get(id)!;
  };
}

export function nameless(config: SessionConfig): SessionConfig {
  const driver = numbered('driver'), team = numbered('team');
  const seat = <T extends { driverId: string; teamId: string }>(x: T): T => ({ ...x, driverId: driver(x.driverId), teamId: team(x.teamId) });
  return {
    ...config,
    players: config.players.map(seat),
    grid: config.grid.map(seat),
    teams: config.teams.map((t, i): TeamDef => ({
      id: team(t.id), name: `Team ${i + 1}`, shortName: `T${String(i + 1).padStart(2, '0')}`, livery: LIVERY, base: '', powerUnit: '',
      rating: t.rating, dirtyAir: t.dirtyAir, drag: t.drag, driverIds: [driver(t.driverIds[0]), driver(t.driverIds[1])],
    })),
    drivers: config.drivers.map((d, i): DriverDef & { style?: DriverStyle } => ({
      id: driver(d.id), firstName: 'Driver', lastName: String(i + 1), abbr: `D${String(i + 1).padStart(2, '0')}`, number: i + 1, nationality: '',
      teamId: team(d.teamId), skill: d.skill, helmet: LIVERY, ...(KNOWN.has(d.id) ? {} : { style: driverStyle(d) }),
    })),
    ...(config.development ? { development: Object.fromEntries(Object.entries(config.development).map(([id, gains]) => [team(id), gains])) } : {}),
    // a ghost only drives beside the player, an objective only judges the result
    ghost: null,
    objective: null,
  };
}
