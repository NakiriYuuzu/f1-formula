/**
 * Nobody enters anything twice. A person's story in every mode, played on the real menus (the whole MenuSystem on a small
 * fake DOM): circuit after circuit, each time in a browser opened anew that knows only what is on disk. The first visit
 * turns every control once, sets the car up and picks a start tyre; from then on only the circuit is chosen.
 * And nobody loses anything saved: with a second tab on the same saves, or the version before (42651c0).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { DEFAULT_SETTINGS, DEFAULT_SETUP, SETUP_RANGES } from '../src/core/defaults';
import type { CarSetup, PlayerIndex, SessionConfig, TireCompound } from '../src/core/types';
import { createCareer } from '../src/meta/career';
import { loadChampionship, saveChampionship, type Championship } from '../src/meta/championship';
import type { SessionContext } from '../src/meta/context';
import { createMyTeam } from '../src/meta/myTeam';
import { FILM_ROUNDS } from '../src/data/filmSeason';
import { asRecord, sanitizeSetup } from '../src/meta/guards';
import { findLayout, listLayouts, type WeatherChoice, type WeekendFormat, type WeekendStep } from '../src/meta/options';
import { standardRoster } from '../src/meta/roster';
import { loadCareer, loadMyTeam, loadOnlineSetup, loadProfile, loadSetup, saveCareer, saveMyTeam, saveOnlineSetup, saveProfile, saveSetup } from '../src/meta/save';
import { DEFAULT_SEASON_SETTINGS, type CalendarRound, type RoundRecord } from '../src/meta/season';
import { buildQuickStart, requestFromConfig } from '../src/meta/sessionBuilder';
import { getStore, readRecord, setStore, writeRecord, type KeyValueStore } from '../src/meta/storage';
import { GuestLobby, HostLobby } from '../src/net/lobby';
import { LoopbackNetwork } from '../src/net/loopback';
import { OnlineRoom, type RoomEvents } from '../src/net/room';
import { FORMAT_LABEL } from '../src/ui/menus/labels';
import { getAdjuster } from '../src/ui/menus/nav';
import { onlineHooks, setOnlineHooks } from '../src/ui/menus/onlineHooks';
import type { Screen } from '../src/ui/menus/screen';
import { BriefingScreen } from '../src/ui/menus/screens/briefing';
import { CarSetupScreen } from '../src/ui/menus/screens/carSetup';
import { defaultLobbySettings } from '../src/ui/menus/screens/online';
import { useRealGrid } from './rosterFixture';
import { useSeasonTracks } from './seasonFixture';

useSeasonTracks();

// ───────────────────────────── a page ─────────────────────────────

type Handler = (e: Record<string, unknown>) => void;

/** As much of an element as the menus use: a tree with classes, attributes, listeners and simple selectors. */
class El {
  className = '';
  hidden = false;
  inert = false;
  disabled = false;
  value = '';
  parentElement: El | null = null;
  children: El[] = [];
  dataset: Record<string, string> = {};
  private text = '';
  private readonly attrs = new Map<string, string>();
  private readonly handlers = new Map<string, Handler[]>();
  readonly style = { setProperty() {} };
  readonly classList = {
    list: () => this.className.split(' ').filter(Boolean),
    contains: (c: string) => this.classList.list().includes(c),
    add: (...names: string[]) => names.forEach((c) => this.classList.toggle(c, true)),
    remove: (...names: string[]) => names.forEach((c) => this.classList.toggle(c, false)),
    toggle: (c: string, on = !this.classList.contains(c)) => { this.className = [...this.classList.list().filter((x) => x !== c), ...(on ? [c] : [])].join(' '); },
  };
  constructor(readonly tag: string) {}
  get textContent(): string { return this.text + this.children.map((c) => c.textContent).join(''); }
  set textContent(t: string) { this.children = []; this.text = t; }
  get childElementCount() { return this.children.length; }
  get firstChild() { return this.children[0]; }
  get isConnected(): boolean { return this === page || (this.parentElement?.isConnected ?? false); }
  append(...children: (El | string)[]) {
    for (const c of children) {
      if (typeof c === 'string') { this.text += c; continue; }
      c.remove();
      c.parentElement = this;
      this.children.push(c);
    }
  }
  replaceChildren(...children: El[]) { for (const c of [...this.children]) c.remove(); this.text = ''; this.append(...children); }
  remove() {
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    this.parentElement = null;
  }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, v);
    if (k === 'hidden') this.hidden = true;
    if (k === 'disabled') this.disabled = true;
    if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-(.)/g, (_, c: string) => c.toUpperCase())] = v;
  }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  addEventListener(type: string, fn: Handler) { this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]); }
  removeEventListener() {}
  fire(type: string) { for (const fn of this.handlers.get(type) ?? []) fn({ target: this, currentTarget: this, stopPropagation() {}, preventDefault() {} }); }
  click() { if (!this.disabled) this.fire('click'); }
  focus() { this.fire('focus'); }
  blur() {}
  contains(other: El | null): boolean { return other !== null && (other === this || this.contains(other.parentElement)); }
  /** Knows .class, tag, [attribute], [attribute="value"], :not([disabled]) and lists of these. */
  matches(selector: string): boolean {
    return selector.split(',').some((one) => {
      if (one.includes(':not([disabled])') && this.disabled) return false;
      return (one.replace(/:not\([^)]*\)/g, '').match(/\.?[\w-]+|\[[^\]]+\]/g) ?? []).every((part) => {
        if (part.startsWith('.')) return this.classList.contains(part.slice(1));
        if (!part.startsWith('[')) return this.tag === part;
        const [, name, value] = /^\[([\w-]+)(?:="?([^"\]]*)"?)?\]$/.exec(part)!;
        const own = this.getAttribute(name!);
        return own !== null && (value === undefined || own === value);
      });
    });
  }
  closest(selector: string): El | null { return this.matches(selector) ? this : (this.parentElement?.closest(selector) ?? null); }
  querySelectorAll(selector: string): El[] { return this.children.flatMap((c) => [...(c.matches(selector) ? [c] : []), ...c.querySelectorAll(selector)]); }
  querySelector(selector: string): El | null { return this.querySelectorAll(selector)[0] ?? null; }
  getClientRects() { return [this.getBoundingClientRect()]; }
  getBoundingClientRect() { return { left: 0, right: 1, top: 0, bottom: 1, width: 1, height: 1 }; }
}

let page: El;
let timers: (() => void)[];
const nothing = () => undefined;
const none = class {};
const before = new Map<string, PropertyDescriptor | undefined>();
const FAKES: Record<string, unknown> = {
  document: { createElement: (tag: string) => new El(tag), documentElement: new El('html'), addEventListener: nothing, removeEventListener: nothing, activeElement: null, visibilityState: 'visible' },
  window: { addEventListener: nothing, removeEventListener: nothing, setTimeout: (fn: () => void) => timers.push(fn), clearTimeout: nothing, setInterval: () => 0, clearInterval: nothing, matchMedia: () => ({ matches: false, addEventListener: nothing }) },
  HTMLElement: El, Element: El, Node: El, HTMLInputElement: none, HTMLButtonElement: none, KeyboardEvent: none,
  getComputedStyle: () => ({ overflowY: 'visible' }), CSS: { escape: (s: string) => s }, requestAnimationFrame: () => 1, cancelAnimationFrame: nothing,
};
beforeAll(() => {
  for (const [k, value] of Object.entries(FAKES)) {
    before.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { configurable: true, writable: true, value });
  }
});
afterAll(() => {
  for (const [k, d] of before) if (d) Object.defineProperty(globalThis, k, d); else Reflect.deleteProperty(globalThis, k);
});

// ───────────────────────────── a player at it ─────────────────────────────

const oldStore = getStore();
/** What the browser keeps when it is closed. */
let disk: Map<string, string>;
let started: SessionConfig[];
let menus: { stack: Screen[] } & InstanceType<Awaited<typeof import('../src/ui/menus/index')>['MenuSystem']>;

beforeEach(() => {
  useRealGrid();
  disk = new Map();
  started = [];
});
afterEach(() => {
  menus.destroy();
  setOnlineHooks(null);
  setStore(oldStore);
});

/** Closes the browser and opens the game again, at the main menu. */
async function reopen(): Promise<void> {
  const { MenuSystem } = await import('../src/ui/menus/index');
  const store: KeyValueStore = { getItem: (k) => disk.get(k) ?? null, setItem: (k, v) => void disk.set(k, v), removeItem: (k) => void disk.delete(k) };
  setStore(store);
  page = new El('body');
  timers = [];
  const cb = {
    startSession: (config: SessionConfig) => started.push(config), applySettings: nothing, showroom: nothing, podium: nothing, uiSound: nothing,
    toggleFullscreen: nothing, requestTilt: async () => 'off', tiltStatus: () => 'off', graphics: () => ({ webgpu: true }),
  };
  menus = new MenuSystem(page as unknown as HTMLElement, structuredClone(DEFAULT_SETTINGS), cb as unknown as ConstructorParameters<typeof MenuSystem>[2]) as unknown as typeof menus;
  menus.showHome('main');
}

/** What is done in another tab of the same browser while this one stays as it is. */
async function inAnotherTab(visit: () => void | Promise<void>): Promise<void> {
  const here = [menus, page, timers] as const;
  await reopen();
  await visit();
  menus.destroy();
  [menus, page, timers] = here;
}

const screen = (): El => menus.stack.at(-1)!.el as unknown as El;
const all = (selector: string): El[] => screen().querySelectorAll(selector);

/** Presses the button, tile, tab or card with this label. */
function press(label: string): void {
  const names = '.nvm-btn__label, .nvm-tile__label, .nvm-pick__name, .nvm-story__title';
  const hit = all('button').find((b) => (b.querySelector(names) ?? b).textContent === label);
  if (!hit) throw new Error(`no button ${label} on ${menus.stack.at(-1)!.title}: ${all('button').map((b) => (b.querySelector(names) ?? b).textContent).join(' | ')}`);
  hit.click();
}
/** The button with this small print. */
const button = (sub: string): El => all('.nvm-btn').find((b) => b.querySelector('.nvm-btn__sub')?.textContent === sub)!;

const rowOf = (label: string): El => {
  const hit = all('.nvm-row').find((r) => r.querySelector('.nvm-row__label')!.textContent === label);
  if (!hit) throw new Error(`no row ${label} on ${menus.stack.at(-1)!.title}`);
  return hit;
};
const shown = (row: El): string => row.querySelector('.nvm-cycler__value, .nvm-slider__value')?.textContent ?? row.querySelector('input')!.value;
const value = (label: string): string => shown(rowOf(label));
const turn = (label: string, steps = 1): void => {
  const adjust = getAdjuster(rowOf(label).querySelector('.nvm-cycler, .nvm-slider') as unknown as Element)!;
  for (let i = 0; i < Math.abs(steps); i++) adjust(steps > 0 ? 1 : -1, false);
};
/** Turns a control until it shows this. */
const choose = (label: string, wanted: string): void => {
  for (let i = 0; i < 200 && value(label) !== wanted; i++) turn(label);
  expect(value(label)).toBe(wanted);
};

/** Runs over the screen, and over each page of its tabs. */
function onEveryPage(visit: () => void): void {
  const tabs = screen().querySelector('.nvm-sections')?.querySelectorAll('.nvm-tab').map((t) => t.textContent) ?? [''];
  for (const tab of tabs) {
    if (tab) press(tab);
    visit();
  }
  if (tabs[0]) press(tabs[0]);
}
/** Every control of the screen and what it shows. */
function options(...except: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  onEveryPage(() => { for (const row of all('.nvm-row')) out[row.querySelector('.nvm-row__label')!.textContent] = shown(row); });
  for (const label of except) delete out[label];
  return out;
}
/** Turns every control of the screen by a step, whatever controls it has. */
function turnEverything(...except: string[]): void {
  onEveryPage(() => {
    for (const label of all('.nvm-row').map((r) => r.querySelector('.nvm-row__label')!.textContent)) {
      if (except.includes(label)) continue;
      const input = rowOf(label).querySelector('input');
      const was = value(label);
      if (input) {
        input.value = 'Neu';
        input.fire('input');
      } else {
        turn(label);
        if (value(label) === was) turn(label, -1);
      }
      expect(`${label}: ${value(label)}`).not.toBe(`${label}: ${was}`);
    }
  });
}

const circuitName = (id: string): string => findLayout(id)!.displayName;
const labelOf = (key: keyof CarSetup): string => SETUP_RANGES.find((r) => r.key === key)!.label;
/** One step up on every slider: nobody's default. The second car's brake balance is one step further. */
const mine = (car = 0): CarSetup => {
  const setup = Object.fromEntries(SETUP_RANGES.map((r) => [r.key, DEFAULT_SETUP[r.key] + r.step])) as unknown as CarSetup;
  return { ...setup, brakeBias: setup.brakeBias + car };
};
const changed = (car = 0): CarSetup => ({ ...mine(car), frontWing: mine(car).frontWing + 1 });
/** Moves the sliders of the setup screen to these numbers. */
const tune = (setup: CarSetup): void => { for (const r of SETUP_RANGES) turn(r.label, (setup[r.key] - Number.parseFloat(value(r.label))) / r.step); };
/** The start tyre each car gets: not the automatic one. */
const TYRES = [['hard', '硬胎'], ['soft', '軟胎']] as const;
const pickTyre = (label: string): void => {
  for (let i = 0; i < 6 && !value('起步輪胎').startsWith(label); i++) turn('起步輪胎');
  expect(value('起步輪胎')).toStartWith(label);
};
/** What the setup screen says about where its numbers come from. */
const origin = (): string => all('.nvm-note').find((n) => n.textContent.startsWith('這條賽道還沒調過'))?.textContent ?? '';
const carriedFrom = (circuit: string): string => `這條賽道還沒調過，先沿用上次在「${circuitName(circuit)}」的設定。`;
/** On the setup screen of the briefing or the lobby. */
function inSetup(visit: () => void, button = '賽車設定'): void {
  press(button);
  visit();
  press('完成');
}

/** Presses the start button of the screen, or this one; the session that starts. */
function start(label?: string): SessionConfig {
  const n = started.length;
  if (label) press(label);
  else all('.nvm-btn--primary')[0]!.click();
  for (let fn = timers.shift(); fn; fn = timers.shift()) fn();
  expect(started).toHaveLength(n + 1);
  return started[n]!;
}
/** A race in the own online room from its briefing, on this tyre or the remembered one: what the car starts on. */
async function hosted(layoutId: string, tyre?: string): Promise<TireCompound> {
  await reopen();
  menus.push(new BriefingScreen(menus, requestFromConfig(buildQuickStart({ kind: 'race', layoutId }).config), { returnTo: 'online', weekendQueue: [], round: null, storyId: null }, false));
  if (tyre) inSetup(() => pickTyre(tyre));
  return tyreOf(start());
}
const setupOf = (config: SessionConfig, car = 0): CarSetup => config.players.find((p) => p.playerIndex === car)!.setup;
const tyreOf = (config: SessionConfig, car = 0): TireCompound => config.grid.find((g) => g.playerIndex === car)!.startCompound;
/** What a session is besides its circuit and its luck. */
const terms = ({ mode, kind, weather, dynamicWeather, aiDifficulty, rules, raceFormat, players }: SessionConfig): unknown =>
  ({ mode, kind, weather, dynamicWeather, aiDifficulty, rules, raceFormat, who: players.map(({ driverId, teamId, assists }) => ({ driverId, teamId, assists })) });

type Circuits = readonly [string, string, string];
const REAL: Circuits = ['silverstone', 'monza', 'spa'];
interface Mode {
  /** three circuits it can be played on */
  circuits: Circuits;
  /** from the main menu to the briefing on a circuit; `first`: the first visit, which turns every control */
  open: (circuit: string, first: boolean) => void | Promise<void>;
  /** the setup buttons on the briefing, one for each car of this computer */
  cars?: string[];
  /** what stays the same from session to session, when it is not all but the circuit */
  same?: (config: SessionConfig) => unknown;
}

/**
 * On the first circuit everything is entered. On the second and the third only the circuit: the numbers and the tyre come
 * from the first, until the front wing is changed on the third. Back on the second, where nothing ever was, the last used
 * numbers; back on the first its own.
 */
async function story({ circuits: [a, b, c], open, cars = ['賽車設定'], same = terms }: Mode): Promise<void> {
  const visit = async (circuit: string, setup: (car: number) => CarSetup, action: (car: number) => void, first = false): Promise<SessionConfig> => {
    await reopen();
    await open(circuit, first);
    cars.forEach((button, car) => inSetup(() => action(car), button));
    const config = start();
    expect(config.layoutId).toBe(circuit);
    cars.forEach((_, car) => {
      expect(setupOf(config, car)).toEqual(setup(car));
      expect(tyreOf(config, car)).toBe(TYRES[car]![0]);
    });
    return config;
  };
  const from = (circuit: string) => (car: number): void => {
    expect(origin()).toBe(carriedFrom(circuit));
    expect(value('起步輪胎')).toStartWith(TYRES[car]![1]);
  };

  const entered = await visit(a, mine, (car) => { tune(mine(car)); pickTyre(TYRES[car]![1]); }, true);
  const later = [
    await visit(b, mine, from(a)),
    await visit(c, changed, (car) => { from(a)(car); turn(labelOf('frontWing')); expect(origin()).toBe(''); }),
    await visit(b, changed, from(c)),
    await visit(a, mine, () => expect(origin()).toBe('')),
  ];
  for (const config of later) expect(same(config)).toEqual(same(entered));
}

/** The controls of a screen: `enter` turns them on the first visit, and later they show what they showed then. */
function kept(): (first: boolean, enter: () => void, ...except: string[]) => void {
  let entered: Record<string, string> = {};
  return (first, enter, ...except) => {
    if (first) {
      enter();
      entered = options(...except);
      expect(entered).not.toEqual({});
    }
    expect(options(...except)).toEqual(entered);
  };
}
const pickCircuit = (id: string): void => all(`[data-layout="${id}"]`)[0]!.click();
const pickSeat = (team: string, driver: string): void => {
  press(team);
  press(driver);
};
const raceOnly = (): void => choose('週末賽制', FORMAT_LABEL.raceOnly);

/** Grand Prix up to its last page, on a circuit. */
function grandPrix(): (circuit: string, first: boolean) => void {
  const page = kept();
  return (circuit, first) => {
    press('大獎賽');
    pickCircuit(circuit);
    if (first) pickSeat('Mercedes', 'George Russell');
    else for (const _ of ['team', 'driver']) all('.is-selected')[0]!.click();
    page(first, () => { turnEverything(); raceOnly(); });
  };
}

async function splitBriefing(): Promise<void> {
  await reopen();
  press('多人');
  press('雙人分割畫面');
  press('開始比賽');
}

const IDENTITY = { firstName: 'Test', lastName: 'Driver', abbr: 'TST', number: 88, nationality: 'TWN', helmet: { primary: '#ff0000', secondary: '#00ff00', accent: '#0000ff' } };
const TEAM = { name: 'Nova Works', shortName: 'NVW', livery: { primary: '#ff5a1f', secondary: '#111111', accent: '#ffffff', pattern: 'stripe' as const }, powerUnit: 'Ferrari', identity: IDENTITY, teammateId: 'cortez', settings: DEFAULT_SEASON_SETTINGS };
/** A career or a team of one's own: the season is entered on the first visit; the calendar brings the circuits. */
function season<T extends { calendar: CalendarRound[]; results: unknown[] }>(tile: string, create: () => T, load: () => T | null, save: (s: T) => void): Mode {
  const page = kept();
  return { circuits: REAL, open: (layoutId, first) => {
    const now = first ? create() : load()!;
    save({ ...now, calendar: now.calendar.map((round, i) => (i === now.results.length ? { ...round, layoutId, weather: 'clear', changes: [] } : round)) });
    press('生涯');
    press(tile);
    press('賽季設定');
    page(first, () => { turnEverything(); raceOnly(); });
    press('完成');
    press('開始週末');
  } };
}

describe('three circuits in a row, the browser closed in between: only the circuit is chosen', () => {
  test('大獎賽', async () => {
    const upToTheOptions = grandPrix();
    await story({ circuits: REAL, open: (circuit, first) => { upToTheOptions(circuit, first); press('開始週末'); } });
  });

  test('快速比賽 takes along what the last Grand Prix had', async () => {
    const upToTheOptions = grandPrix();
    await reopen();
    upToTheOptions(REAL[0], true);
    press('開始週末');
    inSetup(() => { tune(mine()); pickTyre('硬胎'); });
    const entered = start();
    for (const circuit of REAL) {
      await reopen();
      upToTheOptions(circuit, false);
      await reopen();
      const config = start('快速比賽');
      expect(config.layoutId).toBe(circuit);
      expect(setupOf(config)).toEqual(mine());
      expect(tyreOf(config)).toBe('hard');
      expect(terms(config)).toEqual(terms(entered));
    }
  });

  test('計時賽', async () => {
    const page = kept();
    await story({ circuits: REAL, open: (circuit, first) => {
      press('計時賽');
      pickCircuit(circuit);
      if (first) { button('賽車').click(); pickSeat('Ferrari', 'Charles Leclerc'); }
      page(first, () => turnEverything('賽道類型', '賽道方向'), '賽道類型', '賽道方向');
      press('開始計時賽');
    } });
  });

  test('雙人分割畫面, both players', async () => {
    const page = kept();
    await story({ circuits: REAL, cars: ['賽車設定（P1）', '賽車設定（P2）'], open: (circuit, first) => {
      press('多人');
      press('雙人分割畫面');
      if (first) {
        button('P1 車手').click();
        pickSeat('Ferrari', 'Charles Leclerc');
        button('P2 車手').click();
        pickSeat('Mercedes', 'George Russell');
      }
      page(first, () => turnEverything('賽道類型', '賽道'), '賽道類型', '賽道');
      choose('賽道', circuitName(circuit));
      press('開始比賽');
    } });
  });

  test('車手生涯', async () => {
    await story(season('車手生涯', () => createCareer(IDENTITY, 'mclaren', DEFAULT_SEASON_SETTINGS, 3, listLayouts()), loadCareer, saveCareer));
  });

  test('我的車隊', async () => {
    await story(season('我的車隊', () => createMyTeam(TEAM, 5, listLayouts()), loadMyTeam, saveMyTeam));
  });

  test('錦標賽, also left before its first session or started anew', async () => {
    const rounds = FILM_ROUNDS.slice(0, 3).map((r) => r.id) as unknown as Circuits;
    const page = kept();
    const visit = async (first = false): Promise<void> => {
      await reopen();
      press('錦標賽');
      page(first, turnEverything);
    };
    // the driver alone, too
    await reopen();
    press('錦標賽');
    turn('選擇車手');
    const driver = value('選擇車手');
    await reopen();
    press('錦標賽');
    expect(value('選擇車手')).toBe(driver);
    await visit(true);
    await visit();
    const { driverId, aiDifficulty } = loadChampionship();
    await story({ circuits: rounds, same: (config) => [config.players[0]!.driverId, config.aiDifficulty], open: (circuit) => {
      // the season has come to this round
      saveChampionship({ ...loadChampionship(), results: rounds.slice(0, rounds.indexOf(circuit)).map((layoutId): RoundRecord => ({ layoutId, weather: 'clear', fastestLapDriverId: null, classification: [] })) });
      press('錦標賽');
      all('.nvm-btn--primary')[0]!.click();
    } });
    expect(started.map((config) => [config.players[0]!.driverId, config.aiDifficulty])).toContainEqual([driverId, aiDifficulty]);
    saveChampionship({ ...loadChampionship(), step: 'race' });
    await reopen();
    press('錦標賽');
    press('重新開始錦標賽');
    press('重新開始');
    page(false, nothing);
    await visit();
  });

  test('錦標賽: a seat handed over in the briefing of the race stays so back on the page before it', async () => {
    await reopen();
    saveChampionship({ ...loadChampionship(), step: 'race' });
    press('錦標賽');
    press('繼續正賽');
    press('Cortez 接替 Hayes');
    const { substitute, aiDifficulty } = loadChampionship();
    expect(substitute).toEqual({ out: 'hayes', in: 'cortez' });
    press('返回');
    expect(screen().textContent).toContain('取消換人：Hayes 回到車上');
    turn('AI 難度');
    expect(loadChampionship()).toMatchObject({ substitute, aiDifficulty: aiDifficulty + 1 });
    press('繼續正賽');
    expect(start().players[0]!.driverId).toBe('cortez');
  });

  test('新星之路', async () => {
    const cards: Record<string, string> = { 'isola-verde-rev': '完美主義者', 'mirage-sands-rev': '追獵領跑者', 'highland-ridge': '最後三圈' };
    await story({ circuits: Object.keys(cards) as unknown as Circuits, same: ({ players }) => players[0]!.assists, open: (circuit) => {
      press('生涯');
      press('新星之路');
      press('挑戰賽');
      press(cards[circuit]!);
    } });
  });
});

describe('錦標賽 in two tabs: a page from before the other one raced on costs no round', () => {
  /** The other tab has come to this session. */
  const movedOn = (rounds: number, step: WeekendStep, more: Partial<Championship> = {}): void => {
    const results = FILM_ROUNDS.slice(0, rounds).map(({ id }): RoundRecord => ({ layoutId: id, weather: 'clear', fastestLapDriverId: null, classification: [] }));
    saveChampionship({ ...loadChampionship(), results, step, ...more });
  };
  const season = () => {
    const { results, step, seats, substitute } = loadChampionship();
    return { rounds: results.length, step, seats, substitute };
  };
  const kicker = (): string => all('.nvm-heading__kicker')[0]!.textContent;

  test('AI 難度 counts for the season as it is now', async () => {
    await reopen();
    movedOn(2, 'fp1');
    press('錦標賽');
    movedOn(5, 'race');
    turn('AI 難度');
    expect(season()).toMatchObject({ rounds: 5, step: 'race' });
    expect(loadChampionship().aiDifficulty).toBe(81);
    expect([kicker(), value('AI 難度')]).toEqual(['第 6 / 9 站・正賽', '81']);
  });

  test('選擇車手 is only for a season not begun', async () => {
    await reopen();
    press('錦標賽');
    const { driverId } = loadChampionship();
    movedOn(0, 'fp1', { aiDifficulty: 95 });
    turn('選擇車手');
    const chosen = loadChampionship();
    expect(chosen.driverId).not.toBe(driverId);
    expect([chosen.aiDifficulty, value('AI 難度')]).toEqual([95, '95']);
    movedOn(0, 'fp2');
    turn('選擇車手');
    expect(loadChampionship()).toEqual({ ...chosen, step: 'fp2' });
    expect(kicker()).toBe('第 1 / 9 站・自由練習 FP2');
    expect(options()).not.toHaveProperty('選擇車手');
  });

  test('a seat changes hands as the button said, or not at all', async () => {
    await reopen();
    movedOn(2, 'fp1');
    const [other] = loadChampionship().seats.filter((id) => id !== 'hayes');
    press('錦標賽');
    movedOn(5, 'q1');
    press('Cortez 接替 Hayes');
    const late = { rounds: 5, step: 'race', substitute: null } as const;
    const { seats } = loadChampionship();
    expect(new Set(seats)).toEqual(new Set(['cortez', other!]));
    expect(season()).toEqual({ ...late, step: 'q1', seats });
    // qualifying is over: what was free would cost the last place on the grid
    movedOn(5, 'race');
    press('Hayes 接替 Cortez');
    expect(season()).toEqual({ ...late, seats });
    expect(screen().textContent).toContain('那台車從最後面起跑');
    // on the briefing: the other tab was quicker with the same change
    press('繼續正賽');
    const substitute = { out: 'cortez', in: 'hayes' };
    movedOn(5, 'race', { substitute });
    press('Hayes 接替 Cortez');
    expect(season()).toEqual({ ...late, seats, substitute });
    // and takes it back a round later
    movedOn(6, 'race');
    press('取消換人：Cortez 回到車上');
    expect(season()).toEqual({ ...late, rounds: 6, seats });
    expect(kicker()).toBe('第 7 / 9 站・正賽');
    // and the season is over
    press('繼續正賽');
    movedOn(9, 'fp1');
    press('Hayes 接替 Cortez');
    expect(season()).toEqual({ rounds: 9, step: 'fp1', seats, substitute: null });
    expect(kicker()).toBe('9 站已完賽');
  });

  test('開始 and 重新開始 are not for a round that is over', async () => {
    await reopen();
    movedOn(2, 'fp1');
    press('錦標賽');
    movedOn(5, 'race');
    press('繼續自由練習 FP1');
    expect(kicker()).toBe('第 6 / 9 站・正賽');
    press('重新開始錦標賽');
    movedOn(6, 'fp1');
    press('重新開始');
    expect(season()).toMatchObject({ rounds: 6, step: 'fp1' });
    expect(kicker()).toBe('第 7 / 9 站・自由練習 FP1');
  });
});

describe('start tyre', () => {
  /** A Grand Prix up to its briefing. */
  const race = async (circuit: string, weather: WeatherChoice, format: WeekendFormat = 'raceOnly'): Promise<void> => {
    await reopen();
    const profile = loadProfile();
    saveProfile({ ...profile, gp: { ...profile.gp, layoutId: circuit, weather, format } });
    menus.showHome('grandPrix');
    press('開始週末');
  };
  const ctx: SessionContext = { returnTo: 'grandPrix', weekendQueue: [], round: null, storyId: null };

  test('no slicks on a wet grid and no rain tyres on a dry one, automatic stays automatic, a gamble is for one race', async () => {
    await race('silverstone', 'clear');
    inSetup(() => pickTyre('硬胎'));
    expect(tyreOf(start())).toBe('hard');
    // rain: nothing was chosen for it yet
    await race('monza', 'heavyRain');
    inSetup(() => expect(value('起步輪胎')).toBe('自動（全雨胎）'));
    expect(tyreOf(start())).toBe('wet');
    await race('monza', 'lightRain');
    inSetup(() => { expect(value('起步輪胎')).toBe('自動（半雨胎）'); pickTyre('全雨胎'); });
    expect(tyreOf(start())).toBe('wet');
    await race('spa', 'lightRain');
    inSetup(() => { expect(value('起步輪胎')).toStartWith('全雨胎'); pickTyre('自動'); });
    expect(tyreOf(start())).toBe('inter');
    await race('monza', 'lightRain');
    inSetup(() => pickTyre('軟胎'));
    expect(tyreOf(start())).toBe('soft');
    await race('monza', 'lightRain');
    expect(tyreOf(start())).toBe('wet');
    // dry again, also with rain on the way
    for (const weather of ['overcast', 'dynamic'] as const) {
      await race('spa', weather);
      expect(tyreOf(start())).toBe('hard');
    }
    inSetup(() => pickTyre('自動'));
    await race('monza', 'clear');
    inSetup(() => expect(value('起步輪胎')).toBe('自動（中性胎）'));
    expect(tyreOf(start())).toBe('medium');
    // a circuit's own, and from then on the last used one
    for (const circuit of ['silverstone', 'suzuka']) {
      await race(circuit, 'clear');
      expect(tyreOf(start())).toBe('hard');
    }
    // a damaged record
    writeRecord('startTyres', { 'race:heavyRain': { silverstone: 'soft' }, 'race:dry': { silverstone: 'wet', monza: 'chewing gum' } });
    for (const [weather, tyre] of [['heavyRain', 'wet'], ['clear', 'medium']] as const) {
      await race('silverstone', weather);
      expect(tyreOf(start())).toBe(tyre);
    }
  });

  test('every kind of session has its own, and what the last session started on is not taken for a choice', async () => {
    await race('silverstone', 'clear', 'qualiRace');
    const qualifying = start();
    expect([qualifying.kind, tyreOf(qualifying)]).toEqual(['qualifying', 'soft']);
    // the race after it, from the configuration of the qualifying
    menus.push(new BriefingScreen(menus, { ...requestFromConfig(qualifying), kind: 'race' }, ctx, true));
    inSetup(() => { expect(value('起步輪胎')).toBe('自動（中性胎）'); pickTyre('硬胎'); });
    expect(tyreOf(start())).toBe('hard');
    await race('monza', 'clear', 'qualiRace');
    expect(tyreOf(start())).toBe('soft');
    await race('monza', 'clear');
    expect(tyreOf(start())).toBe('hard');
  });

  test('the tyre a sprint qualifying prescribes goes before a remembered one', async () => {
    await race('silverstone', 'clear', 'qualiRace');
    inSetup(() => pickTyre('硬胎'));
    menus.push(new BriefingScreen(menus, { ...requestFromConfig(start()), step: 'sq1' }, { ...ctx, step: 'sq1' }, false));
    inSetup(() => expect(options()).not.toHaveProperty('起步輪胎'));
    expect(tyreOf(start())).toBe('medium');
  });

  test('a sprint qualifying, where there is nothing to choose, changes nothing about the last chosen one', async () => {
    await race('silverstone', 'clear', 'qualiRace');
    inSetup(() => pickTyre('硬胎'));
    const { players, ...qualifying } = requestFromConfig(start());
    await race('monza', 'clear', 'qualiRace');
    inSetup(() => pickTyre('中性胎'));
    start();
    menus.push(new BriefingScreen(menus, { ...qualifying, players, step: 'sq3' }, { ...ctx, step: 'sq3' }, false));
    expect(tyreOf(start())).toBe('soft');
    await race('spa', 'clear', 'qualiRace');
    expect(tyreOf(start())).toBe('medium');
  });

  test('online it goes on from the last race there, also where the tyre came from the single player', async () => {
    await race('suzuka', 'clear');
    inSetup(() => pickTyre('硬胎'));
    start();
    expect(await hosted('silverstone', '軟胎')).toBe('soft');
    expect(await hosted('suzuka')).toBe('hard');
    expect(await hosted('spa')).toBe('hard');
  });

  test('雙人分割畫面: player 2 does not get the tyre player 1 chose', async () => {
    await splitBriefing();
    inSetup(() => pickTyre('硬胎'), '賽車設定（P1）');
    start();
    await splitBriefing();
    const config = start();
    expect([tyreOf(config, 0), tyreOf(config, 1)]).toEqual(['hard', 'medium']);
  });
});

describe('where a setup comes from', () => {
  const setupScreen = async (circuit: string, playerIndex: PlayerIndex, online = false): Promise<void> => {
    await reopen();
    const player = { playerIndex, driverId: '', teamId: '', setup: online ? loadOnlineSetup(circuit) : loadSetup(circuit, playerIndex), assists: loadProfile().assists, startCompound: null };
    menus.push(new CarSetupScreen(menus, player, circuit, 'race', 'clear', '', { online }));
  };
  const wing = (): number => Number(value(labelOf('frontWing')));
  const numbers = (frontWing: number): CarSetup => ({ ...DEFAULT_SETUP, frontWing });
  /** A session on this circuit, straight from the menus. */
  const drive = (layoutId: string, returnTo: SessionContext['returnTo'] = 'main', kind: 'race' | 'split' = 'race'): void =>
    menus.startSession(buildQuickStart({ kind, layoutId }).config, { returnTo, weekendQueue: [], round: null, storyId: null });
  /** Carried over, but nobody knows whether it is the last used one. */
  const borrowedFrom = (circuit: string): string => `這條賽道還沒調過，先沿用「${circuitName(circuit)}」的設定。`;
  /**
   * The setup screen of the version before (42651c0) on the same saves: it makes a setup of every key in lower case, drops the
   * others, and stores what it shows, changed or not. What it showed.
   */
  const versionBefore = (key: string, to?: CarSetup, record = 'setups'): CarSetup => {
    const book = Object.fromEntries(Object.entries(asRecord(readRecord(record))).filter(([k]) => /^[a-z0-9-]{1,64}$/.test(k)).map(([k, raw]) => [k, sanitizeSetup(raw)]));
    const shown = book[key] ?? DEFAULT_SETUP;
    writeRecord(record, { ...book, [key]: to ?? shown });
    return shown;
  };

  test('player 2 goes on from player 1, online from the single-player one, and the screen says so', async () => {
    await setupScreen('spa', 0);
    expect([wing(), origin()]).toEqual([25, '']);
    saveSetup('silverstone', numbers(31));
    await setupScreen('silverstone', 1);
    expect([wing(), origin()]).toEqual([31, '這條賽道還沒調過，先沿用 P1 在這條賽道的設定。']);
    await setupScreen('spa', 1);
    expect([wing(), origin()]).toEqual([31, `這條賽道還沒調過，先沿用 P1 在「${circuitName('silverstone')}」的設定。`]);
    await setupScreen('silverstone', 0, true);
    expect([wing(), origin()]).toEqual([31, '這條賽道還沒調過，先沿用單機模式在這條賽道的設定。']);
    await setupScreen('spa', 0, true);
    expect([wing(), origin()]).toEqual([31, `這條賽道還沒調過，先沿用單機模式在「${circuitName('silverstone')}」的設定。`]);
    // with one of its own online goes on from that, and the single player does not notice
    turn(labelOf('frontWing'));
    await setupScreen('monza', 0, true);
    expect([wing(), origin()]).toEqual([32, carriedFrom('spa')]);
    await setupScreen('silverstone', 0, true);
    expect([wing(), origin()]).toEqual([31, '這條賽道還沒調過，先沿用單機模式在這條賽道的設定。']);
    await setupScreen('monza', 0);
    expect([wing(), origin()]).toEqual([31, carriedFrom('silverstone')]);
  });

  test('player 2 also goes on with what player 1 has just changed on the same briefing', async () => {
    await splitBriefing();
    inSetup(() => tune(numbers(40)), '賽車設定（P1）');
    inSetup(() => expect([wing(), origin()]).toEqual([40, '這條賽道還沒調過，先沿用 P1 在這條賽道的設定。']), '賽車設定（P2）');
    const config = start();
    expect([setupOf(config, 0), setupOf(config, 1)]).toEqual([numbers(40), numbers(40)]);
    await splitBriefing();
    inSetup(() => tune(numbers(41)), '賽車設定（P1）');
    expect(setupOf(start(), 1)).toEqual(numbers(41));
  });

  test('a change or a reset gives a circuit its own, a look does not', async () => {
    await setupScreen('spa', 0);
    press('完成');
    saveSetup('silverstone', numbers(40));
    await setupScreen('spa', 0);
    expect(wing()).toBe(40);
    press('重設為預設值');
    expect(all('.nvm-note').map((n) => n.textContent)).toContain('已改成這條賽道自己的設定。');
    await setupScreen('spa', 0);
    expect([wing(), origin()]).toEqual([25, '']);
    expect(loadSetup('silverstone')).toEqual(numbers(40));
  });

  test('the last used one is that of the last session, not of the last change', async () => {
    await reopen();
    saveSetup('silverstone', numbers(31));
    saveSetup('monza', numbers(40));
    expect(loadSetup('spa')).toEqual(numbers(40));
    menus.startSession(buildQuickStart({ kind: 'race', layoutId: 'silverstone' }).config, { returnTo: 'main', weekendQueue: [], round: null, storyId: null });
    await reopen();
    expect(loadSetup('spa')).toEqual(numbers(31));
  });

  test('online the last used one is what the car had in the last race there, also when that came from the single player', async () => {
    await reopen();
    saveSetup('suzuka', numbers(40));
    saveSetup('monza', numbers(45));
    drive('suzuka', 'online');
    await setupScreen('spa', 0, true);
    expect([wing(), origin()]).toEqual([40, carriedFrom('suzuka')]);
    saveOnlineSetup('silverstone', numbers(31));
    drive('monza', 'online');
    await setupScreen('spa', 0, true);
    expect([wing(), origin()]).toEqual([45, carriedFrom('monza')]);
    // nothing of it reaches the single player
    drive('suzuka');
    drive('silverstone', 'online');
    await setupScreen('spa', 0);
    expect([wing(), origin()]).toEqual([40, carriedFrom('suzuka')]);
  });

  test('player 2 follows player 1 from circuit to circuit until it has a setup of its own', async () => {
    await reopen();
    saveSetup('monza', numbers(40));
    saveSetup('silverstone', numbers(31));
    drive('silverstone', 'splitScreen', 'split');
    await setupScreen('monza', 1);
    expect([wing(), origin()]).toEqual([40, '這條賽道還沒調過，先沿用 P1 在這條賽道的設定。']);
    saveSetup('spa', numbers(12), 1);
    drive('spa', 'splitScreen', 'split');
    await setupScreen('monza', 1);
    expect([wing(), origin()]).toEqual([12, carriedFrom('spa')]);
  });

  test('two tabs: the screen names the circuit its numbers are from', async () => {
    await reopen();
    saveSetup('silverstone', numbers(31));
    menus.push(new BriefingScreen(menus, requestFromConfig(buildQuickStart({ kind: 'race', layoutId: 'spa' }).config), { returnTo: 'main', weekendQueue: [], round: null, storyId: null }, false));
    await inAnotherTab(() => { saveSetup('monza', numbers(40)); drive('monza'); });
    inSetup(() => expect([wing(), origin()]).toEqual([40, carriedFrom('monza')]));
    expect(setupOf(start())).toEqual(numbers(40));
  });

  test('a save of the version before, which kept whatever its setup screen showed: the default in there is nobody\'s setup', async () => {
    await reopen();
    writeRecord('setups', { silverstone: numbers(31), monza: numbers(40), 'monza--p2': numbers(33), spa: DEFAULT_SETUP });
    writeRecord('onlineSetups', { spa: DEFAULT_SETUP });
    await setupScreen('silverstone', 0);
    expect([wing(), origin()]).toEqual([31, '']);
    await setupScreen('spa', 0, true);
    expect([wing(), origin()]).toEqual([40, `這條賽道還沒調過，先沿用單機模式在「${circuitName('monza')}」的設定。`]);
    // (it did not note which one was used last)
    await setupScreen('spa', 0);
    expect([wing(), origin()]).toEqual([40, borrowedFrom('monza')]);
    // chosen now, it is one
    press('重設為預設值');
    await setupScreen('spa', 0);
    expect([wing(), origin()]).toEqual([25, '']);
    expect([loadSetup('silverstone'), loadSetup('monza'), loadSetup('monza', 1)]).toEqual([numbers(31), numbers(40), numbers(33)]);
  });

  test('back and forth between the version before and this one: each has the setups of the other', async () => {
    for (const online of [true, false]) {
      disk = new Map();
      const record = online ? 'onlineSetups' : 'setups';
      const here = async (circuit: string): Promise<[number, string]> => { await setupScreen(circuit, 0, online); return [wing(), origin()]; };
      await setupScreen('silverstone', 0, online);
      tune(numbers(31));
      // a look over there, and nobody knows any more which one was used last, until the next change or session here
      expect(versionBefore('silverstone', undefined, record)).toEqual(numbers(31));
      expect(await here('spa')).toEqual([31, borrowedFrom('silverstone')]);
      await setupScreen('zandvoort', 0, online);
      press('重設為預設值');
      // over there: one changed, a new one, and one looked at that nobody ever set up
      versionBefore('silverstone', numbers(33), record);
      versionBefore('monza', numbers(12), record);
      versionBefore('spa', undefined, record);
      expect(await here('silverstone')).toEqual([33, '']);
      expect(await here('monza')).toEqual([12, '']);
      expect(await here('zandvoort')).toEqual([25, '']);
      expect(await here('spa')).toEqual([12, borrowedFrom('monza')]);
      drive('silverstone', online ? 'online' : 'main');
      expect(await here('spa')).toEqual([33, carriedFrom('silverstone')]);
      turn(labelOf('frontWing'));
      expect(versionBefore('spa', undefined, record)).toEqual(numbers(34));
      versionBefore('silverstone', DEFAULT_SETUP, record);
      expect(await here('silverstone')).toEqual([25, '']);
      expect(await here('monza')).toEqual([12, '']);
      expect(await here('spa')).toEqual([34, '']);
    }
    versionBefore('monza--p2', numbers(14));
    expect([loadSetup('monza'), loadSetup('monza', 1)]).toEqual([numbers(12), numbers(14)]);
    saveSetup('monza', numbers(16), 1);
    expect([versionBefore('monza'), versionBefore('monza--p2')]).toEqual([numbers(12), numbers(16)]);
  });
});

// ───────────────────────────── online ─────────────────────────────

/** A room without WebRTC around a real lobby. */
const room = (lobby: { hostLobby: HostLobby } | { role: 'guest' }): OnlineRoom => Object.assign(Object.create(OnlineRoom.prototype) as OnlineRoom, {
  role: 'host', code: 'K7MPQ2', hostLobby: null, guestLobby: null, events: {} as RoomEvents, session: 0, closedFlag: false, peers: new Map(), signal: { close: nothing }, ...lobby,
});
/** The awaited steps of making and joining a room. */
const settle = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

describe('線上多人, a new room every time', () => {
  let net: LoopbackNetwork;
  /** what the friend's computer told this one to start */
  let guestStarts: SessionConfig[];
  let spy: { mockRestore(): void };
  const goOnline = async (): Promise<void> => {
    const { OnlineController } = await import('../src/app/online');
    setOnlineHooks(new OnlineController({ start: (_, config) => guestStarts.push(config), closed: nothing }));
    press('多人');
    press('線上多人');
  };
  beforeEach(() => {
    net = new LoopbackNetwork({ delayMs: 20 });
    guestStarts = [];
  });
  afterEach(() => spy.mockRestore());

  test('the host, with a friend in the room whose car stays the friend\'s', async () => {
    spy = spyOn(OnlineRoom, 'host').mockImplementation(async (opts, roster, settings) => {
      const hostLobby = new HostLobby({ code: 'K7MPQ2', name: opts.name, roster, settings });
      const [h, g] = net.pair();
      hostLobby.addGuest(h);
      const friend = new GuestLobby(g, '朋友', { changed: nothing, start: nothing });
      net.advance(500);
      friend.setReady(true);
      net.advance(500);
      const made = room({ hostLobby });
      hostLobby.onChange = () => made.events.changed?.();
      return made;
    });
    const page = kept(), lobby = kept();
    await story({ circuits: REAL, same: (config) => [terms(config), setupOf(config, 1), tyreOf(config, 1)], open: async (circuit, first) => {
      await goOnline();
      page(first, () => turnEverything('房間代碼'), '房間代碼');
      press('建立房間');
      await settle();
      lobby(first, () => { turnEverything('賽道'); raceOnly(); }, '賽道');
      choose('賽道', circuitName(circuit));
      press('開始比賽');
    } });
    expect(tyreOf(started[0]!, 1)).toBe('medium');
    // none of it is in the single-player book, and a single-player setup of the same circuit goes before the last online one
    expect(loadSetup(REAL[0])).toEqual(DEFAULT_SETUP);
    saveSetup('suzuka', { ...DEFAULT_SETUP, suspension: 3 });
    expect(loadOnlineSetup('suzuka')).toEqual({ ...DEFAULT_SETUP, suspension: 3 });
    expect(loadOnlineSetup('bahrain')).toEqual(mine());
  });

  test('the guest', async () => {
    let far!: HostLobby;
    spy = spyOn(OnlineRoom, 'join').mockImplementation(async (opts) => {
      const [h, g] = net.pair();
      far.addGuest(h);
      const made = room({ role: 'guest' });
      made.guestLobby = new GuestLobby(g, opts.name, { changed: () => made.events.changed?.(), start: (...session) => made.events.start?.(...session) });
      return made;
    });
    const page = kept(), lobby = kept();
    /** Into a room of the friend's on this circuit. */
    const join = async (circuit: string, first = false, friendsSeat?: { teamId: string; driverId: string }): Promise<void> => {
      await reopen();
      far = new HostLobby({ code: 'K7MPQ2', name: '朋友', roster: standardRoster(), settings: { ...defaultLobbySettings(), layoutId: circuit } });
      if (friendsSeat) far.setHostPick(friendsSeat.teamId, friendsSeat.driverId);
      await goOnline();
      page(first, () => turnEverything('房間代碼'), '房間代碼');
      const code = rowOf('房間代碼').querySelector('input')!;
      code.value = 'K7MPQ2';
      code.fire('input');
      press('加入房間');
      await settle();
      net.advance(500);
    };
    /** The friend starts the race: this player's car as it is there. */
    const race = (): CarSetup => {
      net.advance(500);
      far.startSession(1, buildQuickStart({ kind: 'race', layoutId: far.state.settings.layoutId }).config, true);
      net.advance(500);
      expect(guestStarts.at(-1)?.layoutId).toBe(far.state.settings.layoutId);
      return far.guestCar(1)!.setup;
    };
    const [a, b, c] = REAL;

    await join(a, true);
    lobby(true, () => { turnEverything(); turn('車手', 4); net.advance(500); });
    const { teamId, driverId } = far.state.players[1]!;
    inSetup(() => tune(mine()));
    expect(race()).toEqual(mine());

    await join(b);
    lobby(false, nothing);
    expect(far.state.players[1]).toMatchObject({ teamId, driverId });
    expect(far.guestCar(1)!.assists).toEqual(loadProfile().assists);
    inSetup(() => expect(origin()).toBe(carriedFrom(a)));
    expect(race()).toEqual(mine());

    // the friend changes the circuit while the guest is in the room
    await join(b);
    far.setSettings({ layoutId: c });
    net.advance(500);
    inSetup(() => { expect(origin()).toBe(carriedFrom(a)); turn(labelOf('frontWing')); });
    expect(race()).toEqual(changed());

    // the friend sits in the guest's seat: another one for this room, and the guest's own again in the next
    await join(b, false, { teamId, driverId });
    expect(far.state.players[1]!.driverId).not.toBe(driverId);
    expect(race()).toEqual(changed());
    await join(a);
    lobby(false, nothing);
    expect(far.state.players[1]!.driverId).toBe(driverId);
    expect(race()).toEqual(mine());
    // the last used numbers are those of the last race
    await join(b);
    expect(race()).toEqual(mine());
  });

  test('a race as a guest, who has no tyre to choose, leaves the one for the own room alone', async () => {
    const made = room({ role: 'guest' });
    spy = spyOn(OnlineRoom, 'join').mockImplementation(async () => made);
    expect([await hosted('monza', '硬胎'), await hosted('silverstone', '軟胎')]).toEqual(['hard', 'soft']);
    await reopen();
    await goOnline();
    await onlineHooks()!.join('K7MPQ2');
    made.events.start!(1, buildQuickStart({ kind: 'race', layoutId: 'monza' }).config, true);
    expect(guestStarts).toHaveLength(1);
    expect(await hosted('spa')).toBe('soft');
  });

  describe('the own room, its race length and the seat are there again', () => {
    let lobby: ReturnType<typeof kept>;
    /** From the main menu into a room of one's own, in a tab of its own. */
    const host = (visit: () => void): Promise<void> => inAnotherTab(async () => {
      await goOnline();
      press('建立房間');
      await settle();
      visit();
    });
    beforeEach(async () => {
      lobby = kept();
      spy = spyOn(OnlineRoom, 'host').mockImplementation(async (opts, roster, settings) => {
        const hostLobby = new HostLobby({ code: 'K7MPQ2', name: opts.name, roster, settings });
        const made = room({ hostLobby });
        hostLobby.onChange = () => made.events.changed?.();
        return made;
      });
      await reopen();
    });

    test('also when another tab was on the page 線上多人 meanwhile and changes something there', async () => {
      await goOnline();
      await host(() => lobby(true, turnEverything));
      turnEverything('房間代碼');
      const entered = options('房間代碼');
      await host(() => lobby(false, nothing));
      await reopen();
      await goOnline();
      expect(options('房間代碼')).toEqual(entered);
    });

    test('also when the version before has saved: it knows five fields and drops the others', async () => {
      await host(() => lobby(true, turnEverything));
      const { mode, serverUrl, relay, entry } = asRecord(readRecord('onlinePrefs'));
      writeRecord('onlinePrefs', { name: 'Neu', mode, serverUrl, relay, entry });
      await host(() => { lobby(false, nothing); expect(screen().textContent).toContain('P1 Neu（房主）'); });
    });

    test('and so is the career as the entry, also after a room without it (with other names in the game it is not there)', async () => {
      const career = createCareer(IDENTITY, 'mclaren', DEFAULT_SEASON_SETTINGS, 3, listLayouts());
      saveCareer(career);
      await host(() => lobby(true, () => { turn('參賽身分'); turnEverything('參賽身分'); }));
      saveCareer(null);
      await host(() => expect(options()).not.toHaveProperty('參賽身分'));
      saveCareer(career);
      await host(() => lobby(false, nothing));
    });
  });
});
