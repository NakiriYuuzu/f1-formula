/**
 * What recording costs: the time spent in the recorder for every picture of a race with 22 cars, alone and on both sides
 * of an online race, with everything the page does on its own thread (the pieces it hands to the worker included).
 *
 *   bun tools/bench/record/cost.ts [--seconds 60]
 *
 * On an idle machine, please. The first seconds are listed apart: the code is not compiled yet then.
 */
import { chunkBytes, fileHead, filePart, type Chunk } from '../../../src/app/record/format';
import { Tape, type Keeper } from '../../../src/app/record/tape';
import { loadGame, realNow, type Game } from './game';
import { drive } from './make';
import { simulatePair } from './pair';

/** s of play in which the code still warms up */
const WARM = 5;

/** What page.ts does with a piece, as far as it can be done without a page: the bytes, a Blob and a message to a worker. */
export class PageLike implements Keeper {
  private readonly pieces: Blob[] = [];
  constructor(private readonly worker: { postMessage(data: unknown, move: ArrayBuffer[]): void }) {}
  open(_: string, header: object): void { this.add(fileHead(header)); }
  chunk(chunk: Chunk): void { this.add(filePart(chunkBytes(chunk), false)); }
  close(): void {}
  private add(piece: Uint8Array<ArrayBuffer>): void {
    const n = this.pieces.push(new Blob([piece])) - 1;
    this.worker.postMessage({ id: 'x', name: 'x', n, piece }, [piece.buffer]);
  }
}

interface Book { frames: Float64Array; n: number; now: number; calls: number }

/** Times every call into a recorder from outside it, picture by picture. */
export function watch(): Map<Tape, Book> {
  const books = new Map<Tape, Book>(), proto = Tape.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
  let depth = 0;
  for (const name of ['begin', 'end', 'note', 'did', 'frameStart', 'clock', 'step', 'picture', 'frameEnd', 'events', 'corrected', 'message', 'letter']) {
    const real = proto[name]!;
    proto[name] = function (this: Tape, ...args: unknown[]) {
      let book = books.get(this);
      if (!book) books.set(this, (book = { frames: new Float64Array(200_000), n: 0, now: 0, calls: 0 }));
      const from = depth++ === 0 ? realNow() : 0;
      try {
        return real.apply(this, args);
      } finally {
        if (--depth === 0) {
          book.now += realNow() - from;
          book.calls++;
        }
        if (name === 'frameEnd') {
          book.frames[book.n++] = book.now;
          book.now = 0;
        }
      }
    };
  }
  return books;
}

export function measure(game: Game, seconds: number, worker: ConstructorParameters<typeof PageLike>[0], print: (line: string) => void): void {
  const books = watch(), keeper = () => new PageLike(worker);
  const tell = (what: string, { frames, n, calls }: Book): void => {
    const perSecond = n / seconds, cold = Math.round(WARM * perSecond), warm = frames.slice(cold, n).sort(), at = (q: number) => (1000 * warm[Math.min(warm.length - 1, Math.floor(q * warm.length))]!).toFixed(1);
    const sum = warm.reduce((a, b) => a + b, 0);
    print(`${what}: ${n} pictures, ${(calls / n).toFixed(1)} calls each; microseconds a picture: half under ${at(0.5)}, 99 % under ${at(0.99)}, 99.9 % under ${at(0.999)}, most ${at(1)}; mean ${((1000 * sum) / warm.length).toFixed(1)}; over 200: ${warm.filter((x) => x > 0.2).length}; the first ${WARM} s: most ${(1000 * frames.slice(0, cold).reduce((a, b) => Math.max(a, b), 0)).toFixed(0)}`);
  };
  drive(game, { seconds, cars: 22, seed: 3, keeper: keeper() });
  for (const book of books.values()) tell('alone, 22 cars', book);
  books.clear();
  simulatePair(game, { seconds, seed: 3, keepers: [keeper(), keeper()] });
  const [guest, host] = [...books.values()];
  tell('host, 22 cars', host!);
  tell('guest, 22 cars', guest!);
}

if (import.meta.main) {
  const args = Bun.argv.slice(2), seconds = args.includes('--seconds') ? Number(args[args.indexOf('--seconds') + 1]) : 60;
  const worker = new Worker(URL.createObjectURL(new Blob(['onmessage = () => {};'])));
  measure(await loadGame(`${import.meta.dir}/../../..`), seconds, worker, console.log);
  worker.terminate();
}
