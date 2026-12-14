import type { CarEntry, WorldState } from '../core/types';

// Published 2025 calendar, local race dates and scheduled laps, not the final classification.
// https://www.formula1.com/en/racing/2025 · https://www.formula1.com/en/results/2025/races
export interface ChampionshipEvent {
  id: string;
  date: string;
  laps: number;
  sprintLaps: number;
}

function round(id: string, date: string, laps: number, sprintLaps = 0): ChampionshipEvent {
  return { id, date: `2025-${date}`, laps, sprintLaps };
}

export const CALENDAR_2025: readonly ChampionshipEvent[] = [
  round('melbourne', '03-16', 58),
  round('shanghai', '03-23', 56, 19),
  round('suzuka', '04-06', 53),
  round('bahrain', '04-13', 57),
  round('jeddah', '04-20', 50),
  round('miami', '05-04', 57, 19),
  round('imola', '05-18', 63),
  round('monaco', '05-25', 78),
  round('barcelona', '06-01', 66),
  round('montreal', '06-15', 70),
  round('spielberg', '06-29', 71),
  round('silverstone', '07-06', 52),
  round('spa', '07-27', 44, 15),
  round('hungaroring', '08-03', 70),
  round('zandvoort', '08-31', 72),
  round('monza', '09-07', 53),
  round('baku', '09-21', 51),
  round('singapore', '10-05', 62),
  round('cota', '10-19', 56, 19),
  round('mexico-city', '10-26', 71),
  round('interlagos', '11-09', 71, 24),
  round('las-vegas', '11-22', 50),
  round('lusail', '11-30', 57, 19),
  round('yas-marina', '12-07', 58),
];

// The two Vite entries run in separate documents. Opt in before importing the shared game.
let enabled = false;
export function setSupernova2025(value: boolean) { enabled = value; }
export function isSupernova2025() { return enabled; }

export function uses2025Rules(config: { regulation: string }) {
  return enabled && config.regulation === '2025';
}

export function tyreSetsUsed(car: CarEntry): number {
  return 1 + car.pit.stops + car.race.restartSets;
}

/** Qatar Race Director’s Event Notes v3 §29. Laps behind SC and VSC also use the set. */
export function qatarSetDue(world: WorldState, car: CarEntry): boolean {
  const cfg = world.config;
  return uses2025Rules(cfg) && cfg.layoutId === 'lusail' && cfg.kind === 'race' && !cfg.raceFormat &&
    car.timing.lap - car.race.setFirstLap + 1 >= 25 && car.timing.lap < world.session.totalLaps;
}

export function monacoTyreRule(config: { regulation: string; layoutId: string }) {
  return uses2025Rules(config) && config.layoutId === 'monaco';
}
