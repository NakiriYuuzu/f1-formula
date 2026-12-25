/**
 * The play recorder on the page (src/app/record/page.ts and its worker, keep.worker.ts) with a made-up page around it: the
 * two keys, the line on the screen, the files, and that a page that is hidden, closed or crashes loses nothing. The worker
 * runs in this thread, over small stand-ins for IndexedDB and Web Locks.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { gunzipSync } from 'node:zlib';
import { readRecording, type Recording } from '../src/app/record/format';
import type { Tape } from '../src/app/record/tape';
import { DEFAULT_SETTINGS } from '../src/core/defaults';
import type { Settings } from '../src/core/types';
import { buildQuickStart } from '../src/meta/sessionBuilder';

type Listener = (e: object) => void;
const page = globalThis as unknown as Record<string, any>;
const FAKED = ['window', 'document', 'innerWidth', 'innerHeight', 'devicePixelRatio', 'Worker', 'indexedDB', 'IDBKeyRange', 'onmessage', 'postMessage', 'MessageChannel'];
const before = new Map(FAKED.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
const createObjectURL = URL.createObjectURL, dateNow = Date.now;
/** what the pages write their letters through: a page writes on until it is gone */
const channels: MessageChannel[] = [];

let listeners = new Map<string, Listener[]>();
const listen = (type: string, fn: Listener): void => { listeners.set(type, [...(listeners.get(type) ?? []), fn]); };
const fire = (type: string, event: object = {}): void => { for (const fn of listeners.get(type) ?? []) fn(event); };
const press = (code: string, more: object = {}): void => fire('keydown', { code, timeStamp: 5, repeat: false, target: null, ...more });

/** files the page handed out */
const files: { name: string; blob: Blob }[] = [];
let blob: Blob;
/** the line on the screen */
let line: { textContent: string };
/** what the browser keeps, by [recording, piece] */
const kept = new Map<string, { key: [string, number]; value: object }>();
/** Web Locks by name: the first has it, the others wait */
const locks = new Map<string, { visit: number; start: () => void }[]>();
let visits = 0, worked: Promise<unknown> = Promise.resolve();

function request<T>(result: T): { result: T; onsuccess?: () => void; onupgradeneeded?: () => void } {
  const r: ReturnType<typeof request<T>> = { result };
  queueMicrotask(() => { r.onupgradeneeded?.(); r.onsuccess?.(); });
  return r;
}

function lock(name: string, work: () => Promise<void>): Promise<void> {
  const queue = locks.get(name) ?? [];
  locks.set(name, queue);
  return new Promise((done) => {
    const mine = { visit: visits, start: () => void work().then(() => { leave(queue, mine); done(); }) };
    if (queue.push(mine) === 1) mine.start();
  });
}
function leave(queue: { start: () => void }[], one: { start: () => void }): void {
  const at = queue.indexOf(one);
  if (at >= 0) queue.splice(at, 1);
  if (at === 0) queue[0]?.start();
}
/** The page of this visit is gone without a word; the browser frees its locks. */
const crash = (visit = visits): void => { for (const queue of locks.values()) for (const one of queue.filter((l) => l.visit === visit)) leave(queue, one); };

beforeAll(() => {
  const inOrder = (range?: [[string], unknown]) => [...kept.values()].filter(({ key }) => !range || key[0] === range[0][0]).sort((a, b) => (a.key[0] < b.key[0] ? -1 : a.key[0] > b.key[0] ? 1 : a.key[1] - b.key[1]));
  const store = {
    put: (value: object, key: [string, number]) => request(void kept.set(JSON.stringify(key), { key, value })),
    delete: (range: [[string], unknown]) => request(void inOrder(range).forEach(({ key }) => kept.delete(JSON.stringify(key)))),
    getAll: (range?: [[string], unknown]) => request(inOrder(range).map((k) => k.value)),
    getAllKeys: () => request(inOrder().map((k) => k.key)),
  };
  Object.defineProperty(navigator, 'locks', { value: { request: lock }, configurable: true });
  Object.assign(page, {
    window: { addEventListener: listen },
    document: {
      hidden: false,
      body: { appendChild: (el: typeof line) => (line = el) },
      addEventListener: listen,
      querySelector: () => ({ src: 'https://host.example/game/assets/index-Ab12.js?x=1' }),
      createElement: () => ({ style: {}, href: '', download: '', click(this: { download: string }) { files.push({ name: this.download, blob }); } }),
    },
    innerWidth: 1600, innerHeight: 900, devicePixelRatio: 2,
    MessageChannel: class extends MessageChannel {
      constructor() {
        super();
        channels.push(this);
      }
    },
    indexedDB: { open: () => request({ createObjectStore() {}, transaction: () => ({ objectStore: () => store }) }) },
    IDBKeyRange: { bound: (from: unknown, to: unknown) => [from, to] },
    onmessage: null,
    // the worker's module, new for every visit, in this thread
    Worker: class {
      onmessage?: (e: { data: unknown }) => void;
      private readonly ready: Promise<unknown>;
      constructor(url: URL) {
        page.postMessage = (data: unknown) => this.onmessage?.({ data });
        this.ready = worked = import(`${url.pathname}?visit=${++visits}`);
      }
      postMessage(data: object): void {
        const copy = structuredClone(data);
        worked = worked.then(() => this.ready).then(() => page.onmessage({ data: copy }));
      }
    },
  });
  URL.createObjectURL = (b: Blob) => { blob = b; return 'blob:'; };
});
afterAll(() => {
  for (const { port1, port2 } of channels) {
    port1.onmessage = null;
    port1.close();
    port2.close();
  }
  for (const [name, was] of before) was ? Object.defineProperty(globalThis, name, was) : delete page[name];
  delete (navigator as { locks?: unknown }).locks;
  URL.createObjectURL = createObjectURL;
  Date.now = dateNow;
});

async function visit(): Promise<Tape> {
  listeners = new Map();
  const { openTape } = await import('../src/app/record/page');
  const tape = openTape();
  await settled();
  return tape;
}
/** The worker has done all it was given. */
async function settled(): Promise<void> {
  await worked;
  await Bun.sleep(20);
}

const { config } = buildQuickStart({ kind: 'tt', layoutId: 'cota', seed: 3 });
const car = { id: 0, playerIndex: 0, timing: { position: 1 }, phys: { steerAngle: 0, yawRate: 0, speed: 50, vLat: 0, vLong: 50, x: 1, z: 2, yaw: 0 } };
const session = {
  config, onlineRole: null, ownCarId: 0, track: { length: 5000 }, paused: false, viewStats: () => undefined,
  world: { cars: [car], session: { phase: 'running', control: { mode: 'green', sectorFlags: [0, 0, 0] } } },
} as unknown as Parameters<Tape['begin']>[0];

/** So many pieces (seconds) of ten pictures each. */
function play(tape: Tape, pieces: number): void {
  for (let i = 0; i < pieces; i++) {
    for (let f = 0; f < 10; f++) {
      tape.frameStart(1 / 120, false);
      tape.clock(0, 1, 0);
      tape.step(car as unknown as Parameters<Tape['step']>[0], null);
      tape.frameEnd(0);
    }
    tape.handOn();
  }
}
const read = async (file: { blob: Blob }): Promise<Recording> => readRecording(new Uint8Array(await file.blob.arrayBuffer()), (b) => new Uint8Array(gunzipSync(b)));

test('marks, saves by key, when hidden or closed and at the end; then the browser keeps nothing', async () => {
  const tape = await visit();
  expect(line.textContent).toBe('● 錄影模式：比賽一開始就會錄');
  press('KeyT');
  press('KeyO');
  expect(files).toHaveLength(0);

  tape.begin(session, DEFAULT_SETTINGS);
  expect(line.textContent).toBe('● 錄製中　T：這裡不對勁　O：存檔');
  play(tape, 3);
  press('KeyT');
  expect(line.textContent).toBe('● 已標記第 1 處');
  press('KeyT', { repeat: true });
  press('KeyT', { ctrlKey: true });
  await settled();
  press('KeyO');
  expect(files.map((f) => f.name)).toEqual([expect.stringMatching(/^f1-drive-\d{8}-\d{4}\.f1rec$/)]);
  const first = await read(files[0]!);
  expect(first.tables.frame.n).toBe(30);
  expect(first.notes.filter((n) => n.e === 'mark')).toHaveLength(1);
  expect(first.cut).toBe(false);
  expect(first.header).toMatchObject({ side: 'alone', build: 'index-Ab12.js', window: [1600, 900, 2] });
  expect(JSON.stringify(first.header)).not.toContain('host.example');

  // hidden: a file if there is something worth one
  const hide = (hidden: boolean): void => { page.document.hidden = hidden; fire('visibilitychange'); };
  hide(true);
  hide(false);
  expect(files).toHaveLength(1);
  play(tape, 12);
  hide(true);
  expect(files).toHaveLength(2);
  // (closed while hidden: nothing new)
  fire('pagehide');
  expect(files).toHaveLength(2);
  expect(files[1]!.name).toEndWith('-unfinished.f1rec');
  expect((await read(files[1]!)).tables.frame.n).toBe(150);
  hide(false);
  play(tape, 12);
  fire('pagehide');
  expect(files).toHaveLength(3);
  expect((await read(files[2]!)).tables.frame.n).toBe(270);

  // the end: everything in one file, also what the worker has not packed yet
  play(tape, 2);
  tape.end();
  expect(files).toHaveLength(4);
  expect(files[3]!.name).toBe(files[0]!.name);
  const all = await read(files[3]!);
  expect(all.tables.frame.n).toBe(290);
  expect(all.notes.filter((n) => n.e === 'page').map((n) => n.saved ?? n.hidden)).toEqual([true, true, false, true, false]);
  expect(all.notes.at(-1)!.e).toBe('end');
  expect(line.textContent).toContain('再按一次 O');
  press('KeyO');
  expect(files).toHaveLength(5);
  await settled();
  expect(kept.size).toBe(0);
});

test('the recording of a page that crashed is offered as soon as the game is open again', async () => {
  for (const seconds of [3, 10, 60]) {
    files.length = 0;
    Date.now = dateNow;
    const tape = await visit();
    tape.begin(session, DEFAULT_SETTINGS);
    play(tape, 5);
    await settled();
    crash();
    Date.now = () => dateNow() + seconds * 1000;
    await visit();
    expect(line.textContent).toBe('● 上次的錄影還在，按 O 存檔');
    press('KeyO');
    expect(files).toHaveLength(1);
    expect((await read(files[0]!)).tables.frame.n).toBe(50);
    await settled();
    expect(kept.size).toBe(0);
  }
});

test('a recording that still runs in another tab is left alone, until that one crashes', async () => {
  files.length = 0;
  Date.now = dateNow;
  const tape = await visit(), settings: Settings = structuredClone(DEFAULT_SETTINGS), other = visits;
  // (a player who uses T and O for something else gets other keys)
  settings.keyBindings.hud = ['KeyT'];
  settings.keyBindings.mfd = ['KeyO'];
  tape.begin(session, settings);
  expect(line.textContent).toBe('● 錄製中　G：這裡不對勁　U：存檔');
  play(tape, 5);
  await settled();
  expect(kept.size).toBe(6);

  // (a hidden one draws nothing: no piece for a long time)
  Date.now = () => dateNow() + 60_000;
  await visit();
  expect(line.textContent).toBe('● 錄影模式：比賽一開始就會錄');
  press('KeyO');
  expect(files).toHaveLength(0);
  expect(kept.size).toBe(6);
  crash(other);
  await settled();
  expect(line.textContent).toBe('● 上次的錄影還在，按 O 存檔');
  press('KeyO');
  expect(files).toHaveLength(1);
  expect((await read(files[0]!)).tables.frame.n).toBe(50);
  await settled();
  expect(kept.size).toBe(0);
});

test('a stretch in which the page was too busy to read is written down', async () => {
  files.length = 0;
  const tape = await visit(), { letter } = tape;
  // (until a letter of the page to itself is back and asks for no other)
  const back = () => new Promise<void>((done) => {
    tape.letter = (hidden) => {
      const again = letter.call(tape, hidden);
      if (!again) done();
      return again;
    };
  });
  tape.begin(session, DEFAULT_SETTINGS);
  await back();
  const from = performance.now();
  while (performance.now() < from + 120);
  const to = performance.now();
  await back();
  tape.end();
  const { busy } = (await read(files[0]!)).tables;
  // (the machine that runs this may have been busy at other times too)
  expect([...busy.from].some((t, i) => t <= from && busy.to[i]! >= to)).toBe(true);
});
