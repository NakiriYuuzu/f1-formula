/** The film's season: its nine rounds, and the 2023 world calendar they are taken from. */
import type { CarEntry, WorldState } from '../core/types';

export interface GrandPrix {
  id: string;
  date: string;
  /** scheduled race distance */
  laps: number;
  sprint?: boolean;
}

const gp = (id: string, date: string, laps: number, sprint = false): GrandPrix => ({ id, date: `2023-${date}`, laps, ...(sprint ? { sprint } : {}) });

// Local race dates and scheduled laps, not the classified distance (Monza ran 51 of its 53). Imola was cancelled.
// https://www.formula1.com/en/results/2023/races
export const CALENDAR_2023: readonly GrandPrix[] = [
  gp('bahrain', '03-05', 57),
  gp('jeddah', '03-19', 50),
  gp('melbourne', '04-02', 58),
  gp('baku', '04-30', 51, true),
  gp('miami', '05-07', 57),
  gp('monaco', '05-28', 78),
  gp('barcelona', '06-04', 66),
  gp('montreal', '06-18', 70),
  gp('spielberg', '07-02', 71, true),
  gp('silverstone', '07-09', 52),
  gp('hungaroring', '07-23', 70),
  gp('spa', '07-30', 44, true),
  gp('zandvoort', '08-27', 72),
  gp('monza', '09-03', 53),
  gp('singapore', '09-17', 62),
  gp('suzuka', '09-24', 53),
  gp('lusail', '10-08', 57, true),
  gp('cota', '10-22', 56, true),
  gp('mexico-city', '10-29', 71),
  gp('interlagos', '11-05', 71, true),
  gp('las-vegas', '11-18', 50),
  gp('yas-marina', '11-26', 58),
];

/** The championship: the nine races APXGP has left, in the film's order (not the real one). Full weekends, no sprints. */
export const FILM_ROUNDS: readonly GrandPrix[] = [
  'silverstone', 'hungaroring', 'monza', 'zandvoort', 'suzuka', 'mexico-city', 'spa', 'las-vegas', 'yas-marina',
].map((id) => CALENDAR_2023.find((event) => event.id === id)!);

/** Circuits in the order the menus list them: the film's rounds, then the rest of the year. */
export const SEASON_CIRCUITS: readonly GrandPrix[] = [...new Set([...FILM_ROUNDS, ...CALENDAR_2023])];

/** What a team needs from the nine races. `win`: one race win by either car. `title`: the player is drivers' champion. */
export interface SeasonObjective {
  kind: 'win' | 'title';
  goal: string;
  met: string;
  failed: string;
}
/** The film: APXGP is sold unless it wins one of the races left. */
export const APXGP_OBJECTIVE: SeasonObjective = {
  kind: 'win',
  goal: 'APXGP 任一輛車在九站中贏得一場正賽，否則車隊將遭出售',
  met: 'APXGP 贏得正賽，車隊保住了',
  failed: '九站都沒有獲勝，APXGP 遭到出售',
};
export const TITLE_OBJECTIVE: SeasonObjective = {
  kind: 'title',
  goal: '九站結束時成為車手冠軍',
  met: '你是本季車手冠軍',
  failed: '本季沒有拿下車手冠軍',
};

export function tyreSetsUsed(car: CarEntry): number {
  return 1 + car.pit.stops + car.race.restartSets;
}

/** Qatar Race Director’s Event Notes v3 §29. Laps behind SC and VSC also use the set. */
export function qatarSetDue(world: WorldState, car: CarEntry): boolean {
  const cfg = world.config;
  return cfg.layoutId === 'lusail' && cfg.kind === 'race' && !cfg.raceFormat &&
    car.timing.lap - car.race.setFirstLap + 1 >= 25 && car.timing.lap < world.session.totalLaps;
}

export function monacoTyreRule(config: { layoutId: string }) {
  return config.layoutId === 'monaco';
}
