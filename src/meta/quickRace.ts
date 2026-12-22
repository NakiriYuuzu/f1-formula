/**
 * Quick race (main menu): one press starts a race-only Grand Prix with the last Grand Prix track, team, driver and
 * options saved in the profile (the race format, elimination included). Pure: the caller passes the roster, the setup lookup and the seed.
 */
import type { CarSetup } from '../core/types';
import type { SessionContext } from './context';
import { findLayout, listLayouts, raceFormatFor, resolveLaps } from './options';
import type { ProfileSave } from './prefs';
import { resolveSeat, type Roster } from './roster';
import { requestForKind, type SessionRequest } from './sessionBuilder';

export interface QuickRacePlan {
  /** the race session to build */
  request: SessionRequest;
  ctx: SessionContext;
  layoutName: string;
  teamName: string;
  teamId: string;
  driverId: string;
}

/**
 * The quick race for this profile, or null when no layout or no team with drivers exists. A saved team or driver
 * that is not in the roster (another roster pack was active) falls back to a seat of this one (resolveSeat).
 */
export function quickRacePlan(profile: ProfileSave, roster: Roster, setupFor: (layoutId: string) => CarSetup, seed: number): QuickRacePlan | null {
  const gp = profile.gp;
  const layout = findLayout(gp.layoutId) ?? listLayouts()[0];
  if (!layout) return null;
  const { teamId, driverId } = resolveSeat(roster, gp);
  const team = roster.teams.find((t) => t.id === teamId);
  if (!team) return null;
  const raceFormat = raceFormatFor(gp.raceFormat, gp.eliminationInterval, gp.enduranceDuration);
  const base: SessionRequest = {
    mode: 'grandPrix',
    kind: 'race',
    layoutId: layout.id,
    raceLaps: resolveLaps(gp.laps, layout.fullLaps),
    weather: gp.weather,
    timeOfDay: gp.timeOfDay,
    aiDifficulty: gp.aiDifficulty,
    qualifying: gp.qualifying,
    rules: { ...gp.rules },
    seed: seed >>> 0,
    players: [{ playerIndex: 0, driverId, teamId: team.id, setup: setupFor(layout.id), assists: { ...profile.assists }, startCompound: null }],
    roster,
    aiCount: null,
    gridOrder: null,
    playerStartPosition: null,
    ghost: null,
    objective: null,
    ...(raceFormat ? { raceFormat } : {}),
  };
  return {
    request: requestForKind(base, 'race', null),
    ctx: { returnTo: 'main', weekendQueue: [], round: null, storyId: null, plan: { request: base, qualifyingOrder: null } },
    layoutName: layout.displayName,
    teamName: team.name,
    teamId: team.id,
    driverId,
  };
}
