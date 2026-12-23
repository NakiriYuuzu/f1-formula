/**
 * Pit crew (RULEBOOK.pitStop): a clean tyre change near 2.4 s, a jammed gun (about 7 s) or a failed jack (about 9 s) now
 * and then, less often for a strong team, drawn as the car stops and shown to the driver only when it happens.
 */
import { describe, expect, test } from 'bun:test';
import type { PitFault, SessionConfig, WorldState } from '../src/core/types';
import { DEFAULT_ASSISTS, DEFAULT_RULES, DEFAULT_SETUP, SIM_DT } from '../src/core/defaults';
import { DRIVERS, TEAMS } from '../src/data/teams';
import { getLayout } from '../src/data/tracks/index';
import { RULEBOOK } from '../src/data/rulebook';
import { createWorld } from '../src/race/index';
import { engagePit, stepPitLane } from '../src/race/pitlane';
import { pitWork } from '../src/race/pitWork';
import { pitGuide, pitGuideLabel, type PitGuideInput } from '../src/ui/hud/pitGuide';

const track = getLayout('monza');
const { clean, slips } = RULEBOOK.pitStop;
const BEST = TEAMS[0]!;
const WORST = TEAMS.toSorted((a, b) => a.rating.aero - b.rating.aero)[0]!;

/** A car of `team` driven by player 0, alone. */
function world(team = BEST): WorldState {
  const driver = DRIVERS.find((d) => d.teamId === team.id)!;
  const config: SessionConfig = {
    mode: 'grandPrix', kind: 'race', layoutId: 'monza', laps: 10, timeLimit: null, qualifyingLaps: 0, weather: 'clear', dynamicWeather: false,
    timeOfDay: 'day', aiDifficulty: 90,
    players: [{ playerIndex: 0, driverId: driver.id, teamId: team.id, setup: { ...DEFAULT_SETUP }, assists: { ...DEFAULT_ASSISTS } }],
    grid: [{ driverId: driver.id, teamId: team.id, playerIndex: 0, startCompound: 'medium' }],
    teams: TEAMS, drivers: DRIVERS, rules: { ...DEFAULT_RULES }, seed: 5, ghost: null, objective: null,
  };
  const w = createWorld(config, track);
  w.session.phase = 'running';
  return w;
}

/** The car comes to rest in its box: the stop starts. */
function stop(w: WorldState, seed: number): { seconds: number; fault: PitFault | undefined } {
  const c = w.cars[0]!;
  w.rng.s = Math.imul(seed, 0x9e3779b1) >>> 0;
  c.phys.s = c.pit.boxS;
  c.phys.speed = 0;
  c.pit.phase = 'none';
  engagePit(w, track, c);
  c.pit.phase = 'lane';
  stepPitLane(w, track, c, SIM_DT);
  expect(c.pit.phase).toBe('stopped');
  return { seconds: c.race.pitStopTotal, fault: c.race.pitJobs.at(-1)!.fault };
}

/** The first seed whose stop has this fault. */
function seedOf(w: WorldState, fault: PitFault | undefined): number {
  for (let seed = 1; ; seed++) if (stop(w, seed).fault === fault) return seed;
}

describe('pit crew', () => {
  test('most stops are clean, near 2.4 s; a slip takes about 7 or 9 s and is rarer for a strong team', () => {
    const share = (w: WorldState): number => {
      const all = Array.from({ length: 4000 }, (_, i) => stop(w, i + 1));
      const good = all.filter((s) => !s.fault).map((s) => s.seconds);
      expect(Math.min(...good)).toBeGreaterThanOrEqual(clean.value[0]);
      expect(Math.max(...good)).toBeLessThanOrEqual(clean.value[1]);
      expect(good.reduce((a, b) => a + b, 0) / good.length).toBeCloseTo(2.4, 1);
      for (const fault of ['gun', 'jack'] as const) {
        const bad = all.filter((s) => s.fault === fault).map((s) => s.seconds);
        expect(bad.length).toBeGreaterThan(0);
        expect(Math.min(...bad)).toBeGreaterThanOrEqual(slips.value[fault].seconds[0]);
        expect(Math.max(...bad)).toBeLessThanOrEqual(slips.value[fault].seconds[1]);
      }
      expect(all.filter((s) => s.fault === 'gun').length).toBeGreaterThan(all.filter((s) => s.fault === 'jack').length);
      return 1 - good.length / all.length;
    };
    const strong = share(world(BEST));
    const weak = share(world(WORST));
    expect(strong).toBeLessThan(0.03);
    expect(weak).toBeGreaterThan(2 * strong);
    expect(weak).toBeLessThan(0.1);
  });

  test('the stop is settled as the car stops: what happens on the track afterwards does not change it', () => {
    const w = world();
    const seed = seedOf(w, 'gun');
    const { seconds } = stop(w, seed);
    const c = w.cars[0]!;
    c.timing.position = 1;
    w.session.control.mode = 'sc';
    let n = 0;
    for (; c.pit.phase === 'stopped'; n++) stepPitLane(w, track, c, SIM_DT);
    expect(n * SIM_DT).toBeCloseTo(seconds, 1);
    const done = w.events.find((e) => e.type === 'pitStop');
    expect(done?.type === 'pitStop' && done.duration).toBe(seconds);
  });

  test('the driver hears of a slip, and the pill shows it, when it happens and not before', () => {
    for (const [fault, text] of [['gun', '輪槍'], ['jack', '千斤頂']] as const) {
      const w = world();
      const { seconds } = stop(w, seedOf(w, fault));
      const c = w.cars[0]!;
      w.events = [];
      const guide = (): string => {
        const input = { phase: c.pit.phase, stopTotal: c.race.pitStopTotal, hold: c.race.pitHold, timer: c.pit.timer, work: pitWork(c) } as PitGuideInput;
        return pitGuideLabel(pitGuide(input), 'kmh')?.text ?? '';
      };
      expect(guide()).toBe(`換胎中 ${clean.value[0].toFixed(1)} 秒`);
      let shownAt = 0;
      for (let t = 0; c.pit.phase === 'stopped'; t += SIM_DT) {
        const said = w.events.some((e) => e.type === 'radio' && e.text.includes(text));
        if (said && shownAt === 0) shownAt = t;
        if (t < clean.value[0] - 2 * SIM_DT) expect(guide()).toStartWith('換胎中');
        if (t > clean.value[0] + 2 * SIM_DT) expect(guide()).toStartWith(text);
        stepPitLane(w, track, c, SIM_DT);
      }
      expect(shownAt).toBeCloseTo(clean.value[0], 1);
      expect(seconds).toBeGreaterThan(6);
      expect(w.events.filter((e) => e.type === 'radio' && e.text.includes(text))).toHaveLength(1);
    }
  });
});
