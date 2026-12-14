/**
 * Session launch flow shared by every mode: a weekend (practice → qualifying → [sprint →] race, or a subset) starts with the
 * briefing of its first session; the remaining kinds travel in SessionContext.weekendQueue.
 */
import type { SessionContext } from '../../meta/context';
import { recordChampionship } from '../../meta/championship';
import { expandQualifying, isSegment, isSprintQualifying, type WeekendStep } from '../../meta/options';
import { applyProgress, type ProgressInput, type ProgressOutcome } from '../../meta/progression';
import { weekendRequest, type SessionRequest } from '../../meta/sessionBuilder';
import type { Host } from './screen';
import { BriefingScreen } from './screens/briefing';

/** Only completed GP qualifying can earn a pole or update the teammate comparison. */
export function applyWeekendProgress(input: ProgressInput): ProgressOutcome {
  const { result, ctx } = input;
  const note = ctx.returnTo === 'championship' ? recordChampionship(input) : null;
  const partial = result.kind === 'qualifying' && (isSprintQualifying(ctx.step) || isSegment(ctx.weekendQueue[0]));
  const outcome: ProgressOutcome = partial
    ? { notes: [], newAchievements: [], personalBest: false, leaderboardRank: null, objectiveMet: null, seasonSummary: null }
    : applyProgress(input);
  if (note) outcome.notes.push(note);
  return outcome;
}

export interface WeekendStart {
  returnTo: SessionContext['returnTo'];
  round: number | null;
  storyId: string | null;
}

/** Push the briefing of the weekend's first session. */
export function launchWeekend(host: Host, base: SessionRequest, sessions: readonly WeekendStep[], start: WeekendStart): void {
  const [first = base.kind, ...rest] = expandQualifying(sessions, base.qualifying);
  const plan = { request: base, qualifyingOrder: null };
  const ctx: SessionContext = {
    returnTo: start.returnTo,
    step: first,
    weekendQueue: rest,
    round: start.round,
    storyId: start.storyId,
    plan,
  };
  host.push(new BriefingScreen(host, weekendRequest(plan, first), ctx, false));
}
