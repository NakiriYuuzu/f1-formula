/**
 * The graphics panel driven as a player does it, by keyboard, pad and finger, in the main menu's settings and above a
 * paused race: the whole MenuSystem on a small fake DOM that lays its boxes out in rows and columns.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { PadMenuInput } from '../src/input/index';
import { DEFAULT_SETTINGS } from '../src/core/defaults';
import { PRESETS } from '../src/core/graphics';
import type { Settings } from '../src/core/types';
import type { GraphicsState } from '../src/ui/menus/types';
import { WEBGL_GRAPHICS } from '../src/render/core/quality';
import { WEBGPU_GRAPHICS } from '../src/supernova/render/quality';

type Handler = (e: Record<string, unknown>) => void;
/** Boxes that put their children beside each other; all others stack them. */
const ROWS = ['nvm-row__head', 'nvm-gfx__presets', 'nvm-gfx__now', 'nvm-gfx__foot', 'nvm-tabs', 'nvm-actions', 'nvm-confirm__actions'];

class El {
  className = '';
  hidden = false;
  inert = false;
  disabled = false;
  type = '';
  value = '';
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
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
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    this.parentElement = null;
  }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, v);
    if (k === 'hidden') this.hidden = true;
    if (k === 'disabled') this.disabled = true;
    if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-(.)/g, (_, c: string) => c.toUpperCase())] = v;
  }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  removeAttribute(k: string) { this.attrs.delete(k); }
  addEventListener(type: string, fn: Handler) { this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]); }
  removeEventListener() {}
  focus() { focused = this; }
  blur() { focused = null; }
  /** The event goes from here up to the page. */
  click() {
    let stopped = false;
    const e = { target: this, currentTarget: this as El, stopPropagation: () => { stopped = true; }, preventDefault() {} };
    for (let el: El | null = this; el && !stopped; el = el.parentElement) {
      e.currentTarget = el;
      for (const fn of el.handlers.get('click') ?? []) fn(e);
    }
  }
  contains(other: El | null): boolean { return other !== null && (other === this || this.contains(other.parentElement)); }
  /** Knows .class, tag, [attribute], [attribute="value"], :not([disabled]) and lists of these. */
  matches(selector: string): boolean {
    return selector.split(',').some((one) => {
      const plain = one.trim().replace(':not([disabled])', '');
      if (one.includes(':not([disabled])') && this.disabled) return false;
      const parts = plain.match(/[.#]?[\w-]+|\[[^\]]+\]/g) ?? [];
      return parts.every((part) => {
        if (part.startsWith('.')) return this.classList.contains(part.slice(1));
        if (!part.startsWith('[')) return this.tag === part;
        const [, name, value] = /^\[([\w-]+)(?:="?([^"\]]*)"?)?\]$/.exec(part)!;
        const own = name === 'hidden' ? (this.hidden ? '' : null) : name === 'inert' ? (this.inert ? '' : null) : this.getAttribute(name!);
        return own !== null && (value === undefined || own === value);
      });
    });
  }
  closest(selector: string): El | null { return this.matches(selector) ? this : (this.parentElement?.closest(selector) ?? null); }
  querySelectorAll(selector: string): El[] { return this.children.flatMap((c) => [...(c.matches(selector) ? [c] : []), ...c.querySelectorAll(selector)]); }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
  getClientRects() { return [this.getBoundingClientRect()]; }
  getBoundingClientRect() {
    const boxes = new Map<El, { x: number; y: number; w: number; h: number }>();
    (function lay(el: El, x: number, y: number, w: number): number {
      const shown = el.children.filter((c) => !c.hidden), beside = ROWS.some((c) => el.classList.contains(c));
      let h = shown.length ? 0 : 20;
      shown.forEach((c, i) => {
        if (beside) h = Math.max(h, lay(c, x + (i * w) / shown.length, y, w / shown.length));
        else h += lay(c, x, y + h, w);
      });
      boxes.set(el, { x, y, w, h });
      return h;
    })(page, 0, 0, 1000);
    const { x, y, w, h } = boxes.get(this) ?? { x: 0, y: 0, w: 0, h: 0 };
    return { left: x, right: x + w, top: y, bottom: y + h, width: w, height: h };
  }
}

let page: El;
let focused: El | null;
let saved: [string, PropertyDescriptor | undefined][];
let ticks: (() => void)[];
let applied: Settings[];
let state: GraphicsState;

const NAMES = ['document', 'window', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Element', 'Node', 'KeyboardEvent', 'getComputedStyle', 'localStorage'];
beforeEach(() => {
  page = new El('body');
  focused = null;
  ticks = [];
  applied = [];
  state = { webgpu: true };
  saved = NAMES.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  const store = new Map<string, string>();
  const document = { createElement: (tag: string) => new El(tag), documentElement: new El('html'), body: page, addEventListener() {}, removeEventListener() {}, visibilityState: 'visible',
    get activeElement() { return focused; }, createElementNS: (_: string, tag: string) => new El(tag) };
  class KeyboardEvent {
    key: string; code: string; shiftKey = false; repeat = false; isComposing = false;
    constructor(_: string, init: { key: string; code: string }) { this.key = init.key; this.code = init.code; }
    preventDefault() {}
    stopPropagation() {}
  }
  const none = class {};
  const values: Record<string, unknown> = {
    document, HTMLElement: El, Element: El, Node: El, HTMLInputElement: none, HTMLButtonElement: none, KeyboardEvent, getComputedStyle: () => ({ overflowY: 'visible' }),
    window: { addEventListener() {}, removeEventListener() {}, setTimeout: () => 0, clearTimeout() {}, clearInterval() {}, setInterval: (fn: () => void) => ticks.push(fn), matchMedia: () => ({ matches: false, addEventListener() {} }) },
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
  };
  for (const [k, value] of Object.entries(values)) Object.defineProperty(globalThis, k, { configurable: true, writable: true, value });
});
afterEach(() => {
  for (const [k, d] of saved) if (d) Object.defineProperty(globalThis, k, d); else Reflect.deleteProperty(globalThis, k);
});

async function open(settings: Partial<Settings> = {}) {
  const { MenuSystem } = await import('../src/ui/menus/index');
  const nothing = () => undefined;
  const menus = new MenuSystem(page as unknown as HTMLElement, { ...structuredClone(DEFAULT_SETTINGS), qualityAuto: false, ...settings }, {
    startSession: nothing, applySettings: (s) => applied.push(s), showroom: nothing, podium: nothing, uiSound: nothing, toggleFullscreen: nothing,
    requestTilt: async () => 'off', tiltStatus: () => 'off', graphics: () => state,
  } as ConstructorParameters<typeof MenuSystem>[2]);
  menus.openSettingsOverlay(nothing);
  const press = (...inputs: PadMenuInput[]) => { for (const input of inputs) expect(menus.navigate(input)).toBe(true); };
  const row = (label: string) => page.querySelectorAll('.nvm-row').find((el) => el.querySelector('.nvm-row__label')?.textContent === label)!;
  const labels = () => page.querySelectorAll('.nvm-row').map((el) => el.querySelector('.nvm-row__label')!.textContent);
  const preset = (label: string) => page.querySelectorAll('.nvm-gfx__preset').find((el) => el.textContent === label)!;
  const name = () => page.querySelector('.nvm-gfx__name')!.textContent;
  /** Down with the arrow key until the row's own control has the focus. */
  const reach = (label: string) => {
    for (let i = 0; i < 200 && !(focused?.closest('.nvm-row') === row(label) && focused.tag !== 'button') && focused !== row(label).querySelector('.nvm-cycler'); i++) press('down');
    expect(row(label).contains(focused)).toBe(true);
  };
  return { menus, press, row, labels, preset, name, reach, now: () => menus.settings };
}

test('the arrow keys and the pad reach every item from the presets down, and every way back to the preset', async () => {
  const { press, labels, now } = await open({ graphics: { rain: 'ultra', scale: '75%' } });
  const seen = new Set<El>();
  for (let i = 0; i < 400 && !(focused && seen.has(focused) && i > 60); i++) { if (focused) seen.add(focused); press('down'); }
  const wanted = Object.values(WEBGPU_GRAPHICS).map((item) => item.label);
  expect(labels()).toEqual(expect.arrayContaining(wanted));
  expect([...seen].map((el) => el.closest('.nvm-row')?.querySelector('.nvm-row__label')?.textContent)).toEqual(expect.arrayContaining(wanted));
  expect([...seen].filter((el) => el.textContent === '還原此項')).toHaveLength(2);
  expect(now().graphics).toEqual({ rain: 'ultra', scale: '75%' });
});

test('left and right change an item at once; it says so, offers the way back, and the preset is 自訂', async () => {
  const { press, reach, row, name, now } = await open();
  expect(name()).toBe('高');
  reach('環境光遮蔽');
  press('left');
  expect(now().graphics).toEqual({ occlusion: 'off' });
  expect(applied.at(-1)!.graphics).toEqual({ occlusion: 'off' });
  expect(name()).toBe('自訂');
  expect(row('環境光遮蔽').textContent).toContain('自訂（高：低）');
  // the button under the control
  press('down');
  expect(focused!.textContent).toBe('還原此項');
  press('confirm');
  expect(now().graphics).toEqual({});
  expect(name()).toBe('高');
  expect(row('環境光遮蔽').textContent).toContain('跟隨等級');
  // the focus stays with the item although the button is gone
  expect(row('環境光遮蔽').contains(focused)).toBe(true);
  expect(focused!.hidden).toBe(false);
  // back to its own level is no choice either
  press('left', 'right');
  expect(now().graphics).toEqual({});
});

test('the FPS counter still has its switch, and a graphics change made before does not undo it', async () => {
  const { press, reach, now } = await open({ showFps: false });
  reach('環境光遮蔽');
  press('left');
  reach('顯示 FPS');
  press('left');
  expect(now()).toMatchObject({ showFps: true, graphics: { occlusion: 'off' } });
});

test('a share is a slider in steps of 5 %', async () => {
  const { press, reach, now } = await open();
  reach('解析度比例');
  press('left', 'left');
  expect(now().graphics).toEqual({ scale: '90%' });
  press('right', 'right');
  expect(now().graphics).toEqual({});
});

test('a preset asks before it drops the choices, and turns automatic quality off', async () => {
  const { menus, press, preset, now, name } = await open({ qualityAuto: true, graphics: { rain: 'low' } });
  preset('極致').click();
  const dialog = page.querySelector('.nvm-confirm')!;
  expect(dialog.textContent).toContain('雨');
  expect(dialog.textContent).toContain('1 項');
  // 取消 has the focus
  press('confirm');
  expect(now()).toMatchObject({ quality: 'high', qualityAuto: true, graphics: { rain: 'low' } });
  preset('極致').click();
  press('right', 'confirm');
  expect(now()).toMatchObject({ quality: 'extreme', qualityAuto: false });
  expect(now().graphics).toEqual({});
  expect(name()).toBe('極致');
  // nothing to lose: no question
  preset('低').click();
  expect(now().quality).toBe('low');
  menus.destroy();
});

test('a preset leaves what belongs to the other renderer: it is not shown, not counted and not lost', async () => {
  state = { webgpu: false };
  const { press, preset, now, name } = await open({ graphics: { scale: '75%', rain: 'low' } });
  preset('極高').click();
  expect(page.querySelector('.nvm-confirm')!.textContent).toContain('1 項（解析度比例）');
  press('right', 'confirm');
  expect(now().quality).toBe('ultra');
  expect(now().graphics).toEqual({ rain: 'low' });
  expect(name()).toBe('極高');
});

test('the pad walks along the presets', async () => {
  const { press, preset, now } = await open();
  preset('低').focus();
  press('right', 'right', 'right', 'confirm');
  expect(now().quality).toBe('ultra');
  expect(preset('極高').getAttribute('aria-pressed')).toBe('true');
  expect(PRESETS).toContain(now().quality);
});

test('全部還原 brings every shown item back and keeps the preset and automatic quality', async () => {
  const { press, now } = await open({ qualityAuto: true, quality: 'medium', graphics: { rain: 'low', sky: 'ultra' } });
  page.querySelectorAll('.nvm-btn').find((el) => el.textContent === '全部還原')!.click();
  press('right', 'confirm');
  expect(now()).toMatchObject({ quality: 'medium', qualityAuto: true, graphics: {} });
  expect(page.querySelectorAll('.nvm-btn').find((el) => el.textContent === '全部還原')!.hidden).toBe(true);
});

test('WebGL shows only the items it honours', async () => {
  state = { webgpu: false };
  const { labels } = await open();
  const shared = Object.values(WEBGL_GRAPHICS).map((item) => item.label), all = Object.values(WEBGPU_GRAPHICS).map((item) => item.label);
  expect(labels()).toEqual(expect.arrayContaining(shared));
  expect(labels().filter((label) => all.includes(label) && !(shared as string[]).includes(label))).toEqual([]);
});

test('above a race it shows how fast the race is drawn, and that a change is on its way', async () => {
  state = { webgpu: true, frame: { fps: 60, gpuMs: 8.94, width: 2560, height: 1440, building: false } };
  await open();
  const line = page.querySelector('.nvm-gfx__live')!;
  expect(line.textContent).toBe('這場比賽：60 FPS（每格 16.7 毫秒）　顯示卡 8.9 毫秒　2560 × 1440');
  state = { webgpu: true, frame: { ...state.frame!, building: true } };
  for (const tick of ticks) tick();
  expect(line.textContent).toBe('套用中…');
});