/**
 * The pit plan picked before the race: the briefing's buttons (src/ui/menus/screens/briefing.ts) on a minimal fake DOM, and
 * the pick on its way through the session builder into the race.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { SessionConfig } from '../src/core/types';
import { planText } from '../src/ai/index';
import { getLayout } from '../src/data/tracks/index';
import { buildQuickStart, buildSessionConfig, requestFromConfig, type PlayerChoice } from '../src/meta/sessionBuilder';
import { createWorld } from '../src/race/index';
import { planButtons } from '../src/ui/menus/screens/briefing';

class FakeEl {
  className = '';
  textContent = '';
  children: FakeEl[] = [];
  click: () => void = () => undefined;
  classList = {
    toggle: (c: string, on: boolean): void => {
      const rest = this.className.split(' ').filter((x) => x !== c);
      this.className = (on ? [...rest, c] : rest).join(' ');
    },
  };
  append(...c: FakeEl[]): void {
    this.children.push(...c);
  }
  appendChild(c: FakeEl): void {
    this.children.push(c);
  }
  setAttribute(): void {}
  addEventListener(type: string, fn: () => void): void {
    if (type === 'click') this.click = fn;
  }
}
const g = globalThis as unknown as { document?: unknown };
let saved: unknown;
beforeAll(() => {
  saved = g.document;
  g.document = { createElement: () => new FakeEl(), createTextNode: (t: string) => Object.assign(new FakeEl(), { textContent: t }) };
});
afterAll(() => {
  g.document = saved;
});

const buttons = (config: SessionConfig, choices: PlayerChoice[]): FakeEl[] => planButtons(config, choices) as unknown as FakeEl[];
const picked = (els: FakeEl[]): string[] => els.filter((e) => e.className.includes('is-selected')).map((e) => e.children[0].textContent);

test('the briefing shows the plans the race will start with, and a pick reaches the car', () => {
  const { config } = buildQuickStart({ kind: 'race', layoutId: 'monza', laps: 30, seed: 5 });
  const request = requestFromConfig(config);
  const first = buildSessionConfig(request);
  const els = buttons(first, request.players);
  expect(els.map((e) => e.children[0].textContent)).toEqual(['A', 'B', 'C']);
  expect(picked(els)).toEqual(['A']);
  els[2].click();
  expect(picked(els)).toEqual(['C']);

  const race = buildSessionConfig(request);
  expect(race.players[0].plan).toBe('C');
  const car = createWorld(race, getLayout('monza')).cars.find((c) => c.playerIndex === 0)!;
  expect(car.race.plan).toBe('C');
  expect(els.map((e) => e.children[1].textContent)).toEqual(car.race.plans.map((p) => planText(p)));
  // back from the setup screen, or another go at the same race: the pick stands
  expect(picked(buttons(race, request.players))).toEqual(['C']);
  expect(buildSessionConfig(requestFromConfig(race)).players[0].plan).toBe('C');
});

test('split screen: each player its own; nothing to pick outside a race or on rain tyres', () => {
  const split = buildQuickStart({ kind: 'split', layoutId: 'monza', laps: 30, seed: 5 }).config;
  const request = requestFromConfig(split);
  const els = buttons(split, request.players);
  expect(els).toHaveLength(8);
  els[6].click();
  expect(request.players.map((p) => p.plan)).toEqual([undefined, 'B']);
  const practice = buildQuickStart({ kind: 'practice', layoutId: 'monza' }).config;
  expect(buttons(practice, requestFromConfig(practice).players)).toEqual([]);
  expect(buildSessionConfig({ ...requestFromConfig(practice), players: request.players }).players[0].plan).toBeUndefined();
  const wet = buildQuickStart({ kind: 'race', layoutId: 'monza', laps: 30, seed: 5, weather: 'heavyRain' }).config;
  expect(buttons(wet, requestFromConfig(wet).players)).toEqual([]);
});
