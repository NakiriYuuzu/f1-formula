/**
 * The pit wall in the MFD (src/ui/hud/mfd.ts) on a minimal fake DOM: the three plans, the dummy box call and the
 * team-mate's button, by tap, by key (P1 top row, P2 numpad) and by gamepad (D-pad down a row, left / right works it).
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { DEFAULT_SETTINGS } from '../src/core/defaults';
import type { BuiltTrack, CarEntry, WorldState } from '../src/core/types';
import { getLayout } from '../src/data/tracks/index';
import { InputCore } from '../src/input/core';
import type { GamepadLike } from '../src/input/gamepad';
import { buildQuickStart } from '../src/meta/sessionBuilder';
import { createWorld } from '../src/race/index';
import { controlsHelpPages } from '../src/ui/hud/controls';
import { MfdPanel } from '../src/ui/hud/mfd';

class FakeEl {
  className = '';
  own = '';
  style: Record<string, unknown> = { setProperty: (): void => undefined };
  dataset: Record<string, string> = {};
  attrs = new Map<string, string>();
  children: FakeEl[] = [];
  classes = new Set<string>();
  click: (() => void) | null = null;
  classList = {
    toggle: (c: string, on?: boolean): void => void (on ? this.classes.add(c) : this.classes.delete(c)),
    add: (c: string): void => void this.classes.add(c),
    remove: (c: string): void => void this.classes.delete(c),
  };
  constructor(readonly tag: string) {}
  get textContent(): string {
    return this.own;
  }
  set textContent(v: string) {
    this.own = v;
  }
  appendChild(c: FakeEl): FakeEl {
    this.children.push(c);
    return c;
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  addEventListener(type: string, fn: (e: { preventDefault(): void }) => void): void {
    if (type === 'click') this.click = () => fn({ preventDefault: () => undefined });
  }
  all(): FakeEl[] {
    return [this, ...this.children.flatMap((c) => c.all())];
  }
  /** visible text, hidden parts left out */
  text(): string {
    return this.classes.has('nvh-hidden') ? '' : this.own + this.children.map((c) => c.text()).join('');
  }
}

const g = globalThis as unknown as { document?: unknown };
let saved: unknown;
beforeAll(() => {
  saved = g.document;
  g.document = { createElement: (tag: string) => new FakeEl(tag), createElementNS: (_ns: string, tag: string) => new FakeEl(tag) };
});
afterAll(() => {
  g.document = saved;
});

interface Rig {
  world: WorldState;
  track: BuiltTrack;
  me: CarEntry;
  mate: CarEntry;
  mfd: MfdPanel;
  root: FakeEl;
  calls: string[];
  sync(): void;
  find(cls: string): FakeEl[];
}

/** The player running right behind its team-mate, the MFD open. */
function rig(keys: 'all' | 'digit' | 'numpad' = 'all'): Rig {
  const track = getLayout('monza');
  const { config } = buildQuickStart({ kind: 'race', layoutId: 'monza', laps: 30, seed: 5 });
  const world = createWorld(config, track);
  const me = world.cars.find((c) => c.playerIndex === 0)!;
  const mate = world.cars.find((c) => c !== me && c.teamId === me.teamId)!;
  world.session.phase = 'running';
  world.session.control.mode = 'green';
  for (const c of world.cars) c.status = c === me || c === mate ? 'running' : 'retired';
  Object.assign(mate.timing, { position: 1, interval: 0, gapToLeader: 0, lap: 5 });
  Object.assign(me.timing, { position: 2, interval: 1, gapToLeader: 1, lap: 5 });
  const calls: string[] = [];
  const root = new FakeEl('div');
  const mfd = new MfdPanel(root as unknown as Element, {
    requestPit: (c) => calls.push(`box ${c}`),
    cancelPit: () => calls.push('cancel'),
    setErsMode: (m) => calls.push(`ers ${m}`),
    setPlan: (id) => {
      me.race.plan = id;
      calls.push(`plan ${id}`);
    },
    bluffPit: () => calls.push('bluff'),
    orderMate: (k) => calls.push(`mate ${k}`),
  }, 25, keys);
  mfd.toggle();
  const sync = (): void => mfd.sync(me, world, track);
  sync();
  return { world, track, me, mate, mfd, root, calls, sync, find: (cls) => root.all().filter((e) => e.className.split(' ').includes(cls)) };
}

describe('the pit wall in the MFD', () => {
  test('shows the three plans with the running one marked; a tap changes it and the next compound follows', () => {
    const r = rig();
    const buttons = r.find('nvh-mfd-plan');
    expect(buttons.map((b) => b.text()[0])).toEqual(['A', 'B', 'C']);
    for (const b of buttons) expect(b.text()).toMatch(/第 \d+/);
    expect(buttons.map((b) => b.attrs.has('data-active'))).toEqual([true, false, false]);
    r.me.race.plans[1].stops[0].compound = 'hard';
    r.me.race.plans[0].stops[0].compound = 'soft';
    r.sync();
    expect(r.mfd.selectedCompound()).toBe('soft');
    buttons[1].click!();
    r.sync();
    expect(r.calls).toEqual(['plan B']);
    expect(r.mfd.selectedCompound()).toBe('hard');
    expect(buttons.map((b) => b.attrs.has('data-active'))).toEqual([false, true, false]);
    // on rain tyres there is no plan to show
    r.me.race.plans = [];
    r.sync();
    expect(r.find('nvh-mfd-plans')[0].text()).toBe('');
  });

  test('keys 8, 9 and 0: P1 on the top row, P2 on the numpad, neither while the panel is shut', () => {
    for (const [keys, own, other] of [['digit', 'Digit', 'Numpad'], ['numpad', 'Numpad', 'Digit']] as const) {
      const r = rig(keys);
      for (const n of [8, 9, 0]) expect(r.mfd.handleKey(`${other}${n}`)).toBe(false);
      for (const n of [8, 9, 0]) expect(r.mfd.handleKey(`${own}${n}`)).toBe(true);
      expect(r.calls).toEqual(['plan B', 'bluff', 'mate letBy']);
      r.mfd.close();
      expect(r.mfd.handleKey(`${own}8`)).toBe(false);
    }
  });

  test('gamepad: down walks the rows there are, left / right works the picked one; with a stop called down is the limiter again', () => {
    const r = rig();
    expect(r.mfd.takesRows()).toBe(true);
    const picked = (): number => r.root.all().filter((e) => e.attrs.has('data-picked')).length;
    expect(picked()).toBe(0);
    r.mfd.padStep(0); // the dummy call (no fuel row in this race)
    expect(picked()).toBe(1);
    r.mfd.padStep(1);
    r.mfd.padStep(0);
    r.mfd.padStep(1);
    r.mfd.padStep(0);
    r.mfd.padStep(1);
    r.sync();
    r.mfd.padStep(-1);
    expect(r.calls).toEqual(['bluff', 'mate letBy', 'plan B', 'plan A']);
    r.mfd.padStep(0); // back at the tyres
    const before = r.mfd.selectedCompound();
    r.mfd.padStep(1);
    expect(r.mfd.selectedCompound()).not.toBe(before);
    r.me.pit.requested = true;
    r.sync();
    expect(r.mfd.takesRows()).toBe(false);
    r.mfd.toggle();
    expect(picked()).toBe(0);
  });

  test('the team-mate: what it can be asked, taking it back; what the player is asked stands on the panel', () => {
    const r = rig();
    const button = (): FakeEl => r.find('nvh-btn-2')[1];
    expect(button().text()).toBe('請他讓我過');
    r.mate.race.teamOrder = { kind: 'letBy', mate: r.me.id, from: 'player', until: 7 };
    r.sync();
    expect(button().text()).toBe('收回請求');
    button().click!();
    expect(r.calls).toEqual(['mate letBy']);
    r.mate.race.teamOrder = null;
    r.me.timing.interval = 20;
    r.sync();
    expect(button().attrs.get('data-state')).toBe('disabled');
    button().click!();
    expect(r.calls).toHaveLength(1);
    expect(r.find('nvh-mfd-order')[0].text()).toBe('');
    r.me.race.teamOrder = { kind: 'swapBack', mate: r.mate.id, from: 'wall', until: 7 };
    r.sync();
    expect(r.find('nvh-mfd-order')[0].text()).toBe(`車隊請你把位置還給 ${r.mate.abbr}，由你決定`);
  });

  test('no dummy call with a stop called or in practice', () => {
    const r = rig();
    r.me.pit.requested = true;
    r.sync();
    r.mfd.handleKey('Digit9');
    expect(r.calls).toEqual([]);
    r.me.pit.requested = false;
    r.world.session.kind = 'practice';
    r.sync();
    for (const key of ['Digit9', 'Digit0']) r.mfd.handleKey(key);
    expect(r.calls).toEqual([]);
    expect(r.find('nvh-mfd-plans')[0].text()).toBe('');
  });
});

describe('the gamepad', () => {
  const pad = (index: number, pressed: number[] = []): GamepadLike => ({
    index,
    connected: true,
    buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i), value: pressed.includes(i) ? 1 : 0 })),
    axes: [0, 0, 0, 0],
  });

  test('D-pad down is the pit limiter, and the next row for a player whose open MFD takes it', () => {
    const core = new InputCore({ ...DEFAULT_SETTINGS });
    core.setSplitScreen(true);
    core.setPadRows(1, true);
    core.update(0.016, [pad(0), pad(1)]);
    core.update(0.016, [pad(0, [13]), pad(1, [13])]);
    expect(core.consumePadSteps()).toEqual([{ playerIndex: 1, step: 0 }]);
    expect(core.getControl(0).limiterToggle).toBe(true);
    expect(core.getControl(1).limiterToggle).toBe(false);
    core.setPadRows(1, false);
    core.update(0.016, [pad(0), pad(1)]);
    core.update(0.016, [pad(0), pad(1, [13])]);
    expect(core.consumePadSteps()).toEqual([]);
    expect(core.getControl(1).limiterToggle).toBe(true);
  });

  test('the help pages list the new keys', () => {
    const pages = controlsHelpPages({ ...DEFAULT_SETTINGS }, true);
    const keys = (id: string, label: string): string[] | undefined =>
      pages.find((p) => p.id === id)?.sections.flatMap((s) => s.rows).find((row) => row.label === label)?.keys as string[] | undefined;
    const boards = pages.filter((p) => p.id !== 'pad').map((p) => p.id);
    expect(keys(boards[0], 'MFD：換進站計畫')).toEqual(['8']);
    expect(keys(boards[1], 'MFD：請求隊友')).toEqual(['數字鍵盤 0']);
    expect(keys('pad', 'MFD：選計畫、假進站、隊友')).toEqual(['十字鍵 ↓', '十字鍵 ←→']);
  });
});
