/**
 * Session context carried through a session (and a race weekend) so the results screen knows what comes next.
 * Plain data. Re-exported by ui/menus as the MenuSystem contract types.
 */
import type { WeekendStep } from './options';
import type { SessionRequest } from './sessionBuilder';

export type MenuHome = 'main' | 'championship' | 'grandPrix' | 'timeTrial' | 'career' | 'myTeam' | 'story' | 'splitScreen' | 'online';

/** Everything needed to build the remaining sessions of a weekend. */
export interface WeekendPlan {
  /** base request of the weekend (kind is replaced per session) */
  request: SessionRequest;
  /** Each order retains the eliminated drivers behind the field still in contention. */
  qualifyingOrder: string[] | null;
  sprintQualifyingOrder?: string[] | null;
}

/** Carried through a session so results know where to go next. Plain data. */
export interface SessionContext {
  returnTo: MenuHome;
  /** Current weekend step, more specific than the simulation's session kind. */
  step?: WeekendStep;
  /** Sessions still to run after the current one. */
  weekendQueue: WeekendStep[];
  /** career / My Team round index (0-based) */
  round: number | null;
  /** story chapter / challenge id */
  storyId: string | null;
  /** optional weekend plan (menus fill it; absent for contexts built elsewhere) */
  plan?: WeekendPlan;
}
