/**
 * The play recorder on the page (?record=1): its two keys, a line on the screen, and the files. A worker packs every
 * second of play and keeps it in the browser (keep.worker.ts). The page holds the pieces too, so that it can hand out a
 * file at once, also while it is being closed. A file always begins where its recording does: a later one holds all that
 * an earlier one does.
 */
import { isTextEntryTarget } from '../../input/index';
import { readGpuName } from '../../render/core/autoQuality';
import { chunkBytes, fileHead, filePart, LETTER, type Chunk } from './format';
import type { FromStore, Leftover, ToStore } from './keep.worker';
import { Tape, type Keeper } from './tape';

/** Keys for a mark and for a file: of each, the first that the player has not given to something else. */
const MARK = ['KeyT', 'KeyG', 'KeyN', 'KeyK'], SAVE = ['KeyO', 'KeyU', 'KeyJ', 'KeyI'];
/** A page that is hidden or closed hands out a file when this many pieces (seconds) are not in one yet. */
const WORTH = 10;
/** How long (ms) the line says what just happened. */
const SAID = 4000;

export function openTape(): Tape {
  const line = document.body.appendChild(document.createElement('div'));
  // halfway down the right edge: the HUD has its corners and the middle
  line.style.cssText = 'position:fixed;right:6px;top:50%;z-index:9999;pointer-events:none;padding:4px 8px;border-radius:4px;background:rgba(8,9,20,.66);color:#fff;font:12px/1.5 system-ui,sans-serif;white-space:pre';
  let quiet: ReturnType<typeof setTimeout> | undefined;
  const say = (text = ''): void => {
    clearTimeout(quiet);
    line.textContent = `● ${text || shelf.state}`;
    if (text) quiet = setTimeout(say, SAID);
  };
  const shelf = new Shelf(say);
  const tape = new Tape(shelf, about());
  say();

  // (first on the window, so before the game's own listener: when a key event was made is known by the time it is handled)
  const made = (e: KeyboardEvent): void => tape.keyed(e.timeStamp);
  window.addEventListener('keyup', made, true);
  window.addEventListener('keydown', (e) => {
    made(e);
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || isTextEntryTarget(e.target)) return;
    if (e.code === shelf.markKey && tape.running) say(`已標記第 ${tape.mark()} 處`);
    if (e.code === shelf.saveKey) {
      tape.note('page', { saved: true });
      tape.handOn();
      shelf.save();
    }
  }, true);

  // its letters to itself (a timer alone would not do: a browser may serve it before the messages that wait)
  const { port1, port2 } = new MessageChannel(), write = (): void => port2.postMessage(null);
  port1.onmessage = () => {
    if (tape.letter(document.hidden)) write();
    else setTimeout(write, LETTER);
  };
  write();

  const goesAway = (): void => {
    tape.handOn();
    shelf.saveUnfinished();
  };
  document.addEventListener('visibilitychange', () => {
    tape.note('page', { hidden: document.hidden });
    if (document.hidden) goesAway();
  });
  window.addEventListener('pagehide', goesAway);
  return tape;
}

/** The recording that runs, or the last one, in pieces. */
class Shelf implements Keeper {
  markKey = MARK[0]!;
  saveKey = SAVE[0]!;
  private readonly worker = new Worker(new URL('./keep.worker.ts', import.meta.url), { type: 'module' });
  private id = '';
  private name = '';
  private open_ = false;
  /** as it is until the worker has packed it (a Blob: its bytes are with the browser, not in this page) */
  private pieces: Blob[] = [];
  /** pieces that a file already has */
  private out = 0;
  private leftovers: Leftover[] = [];

  constructor(private readonly say: (text?: string) => void) {
    this.worker.onmessage = ({ data }: MessageEvent<FromStore>) => {
      if ('leftover' in data) {
        this.leftovers.push(data.leftover);
        this.say();
      } else if (data.id === this.id) this.pieces[data.n] = new Blob([data.piece]);
    };
  }

  get state(): string {
    const [mark, save] = [this.markKey, this.saveKey].map((code) => code.slice(3));
    if (this.open_) return `錄製中　${mark}：這裡不對勁　${save}：存檔`;
    // (once there is a recording of this visit, the key hands out that one)
    return this.leftovers.length > 0 && this.pieces.length === 0 ? `上次的錄影還在，按 ${save} 存檔` : '錄影模式：比賽一開始就會錄';
  }

  open(name: string, header: { id: string; settings: { keyBindings: object } }): void {
    const taken = new Set(Object.values(header.settings.keyBindings).flat());
    const free = (keys: string[]): string => keys.find((k) => !taken.has(k)) ?? keys[0]!;
    this.markKey = free(MARK);
    this.saveKey = free(SAVE);
    Object.assign(this, { id: header.id, name, open_: true, pieces: [], out: 0 });
    this.add(fileHead(header));
    this.say();
  }

  chunk(chunk: Chunk): void {
    this.add(filePart(chunkBytes(chunk), false));
  }

  close(): void {
    this.open_ = false;
    this.save();
    this.worker.postMessage({ drop: this.id } satisfies ToStore);
  }

  /** A file of all there is; before the first recording: one that an earlier visit left behind. */
  save(): void {
    if (this.pieces.length > 0) {
      this.out = this.pieces.length;
      this.download(this.name, new Blob(this.pieces));
      return;
    }
    const left = this.leftovers.shift();
    if (!left) return;
    this.download(left.name, left.file);
    this.worker.postMessage({ drop: left.id } satisfies ToStore);
  }

  saveUnfinished(): void {
    if (!this.open_ || this.pieces.length - this.out < WORTH) return;
    this.out = this.pieces.length;
    this.download(this.name.replace('.', '-unfinished.'), new Blob(this.pieces));
  }

  private add(piece: Uint8Array<ArrayBuffer>): void {
    const { id, name } = this, n = this.pieces.push(new Blob([piece])) - 1;
    this.worker.postMessage({ id, name, n, piece } satisfies ToStore, [piece.buffer]);
  }

  private download(name: string, file: Blob): void {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    this.say(`已存檔 ${name}（沒看到檔案就再按一次 ${this.saveKey.slice(3)}）`);
  }
}

/** What the header says of the page: no address, nothing that tells who it is. */
function about(): Record<string, unknown> {
  const { userAgent, hardwareConcurrency: cores } = navigator, code = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src;
  const browser = ['Edg', 'OPR', 'Firefox', 'Chrome', 'Version'].map((name) => new RegExp(`${name}/\\d+`).exec(userAgent)?.[0]).find(Boolean);
  return {
    browser, system: /Windows|Android|iPhone|iPad|Mac OS X/.exec(userAgent)?.[0] ?? 'Linux', cores, gpu: readGpuName(),
    window: [innerWidth, innerHeight, devicePixelRatio],
    // (the bundler names the file after what is in it)
    build: code && new URL(code).pathname.split('/').at(-1),
  };
}
