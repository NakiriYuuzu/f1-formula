/**
 * Packs the pieces of a recording (page.ts) and keeps them in the browser until its file is out, so that a page that
 * crashes or is closed takes at most the last second with it. As long as a tab writes a recording it has a lock on it; the
 * browser frees that when the tab is gone, however it went. So a recording without one was left behind, and goes to the page.
 */
import { filePart } from './format';

/** Piece `n` of the recording `id` (the first is the start of its file), or that recording is no longer needed. */
export type ToStore = { id: string; name: string; n: number; piece: Uint8Array<ArrayBuffer> } | { drop: string };
export interface Leftover {
  id: string;
  name: string;
  file: Blob;
}
export type FromStore = { id: string; n: number; piece: Uint8Array<ArrayBuffer> } | { leftover: Leftover };

interface Kept {
  name: string;
  piece: Uint8Array<ArrayBuffer>;
}

const settled = <T>(request: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

async function pieces(mode: IDBTransactionMode): Promise<IDBObjectStore> {
  const open = indexedDB.open('formula-nova-record', 1);
  // (keys: [recording, number of the piece])
  open.onupgradeneeded = () => open.result.createObjectStore('pieces');
  return (await (db ??= settled(open))).transaction('pieces', mode).objectStore('pieces');
}
let db: Promise<IDBDatabase> | undefined;
const allOf = (id: string): IDBKeyRange => IDBKeyRange.bound([id], [id, []]);

/** Does this once no other tab has the lock on a recording. */
const locked = (id: string, then: () => Promise<void>): Promise<unknown> => navigator.locks.request(`formula-nova-record ${id}`, then);
/** This tab's own recording, and what gives the lock on it back. */
let own = '', free = (): void => undefined;
/** (A page without https has no locks: it records all the same.) */
const hold = (id: string): Promise<void> => new Promise<void>((held, none) => {
  own = id;
  locked(id, () => new Promise((done) => { free = done; held(); })).catch(none);
}).catch(() => undefined);

async function gzip(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
}

async function keep(message: ToStore): Promise<void> {
  if ('drop' in message) {
    await settled((await pieces('readwrite')).delete(allOf(message.drop)));
    if (message.drop === own) free();
    return;
  }
  const { id, name, n } = message;
  let { piece } = message;
  if (n === 0) await hold(id);
  else {
    // (the page's piece is a part of the file, not gzipped: a byte, its length, its bytes)
    piece = filePart(await gzip(piece.subarray(5)), true);
    postMessage({ id, n, piece } satisfies FromStore);
  }
  await settled((await pieces('readwrite')).put({ name, piece } satisfies Kept, [id, n]));
}

/** What was left behind goes to the page: at once, or as soon as a tab that still has it is gone (one that ends its recording leaves nothing). */
async function leftovers(): Promise<void> {
  const ids = new Set((await settled((await pieces('readonly')).getAllKeys())).map((key) => (key as [string, number])[0]));
  for (const id of ids) {
    void locked(id, async () => {
      const list = await settled<Kept[]>((await pieces('readonly')).getAll(allOf(id)));
      if (list.length > 0) postMessage({ leftover: { id, name: list[0]!.name, file: new Blob(list.map((k) => k.piece)) } } satisfies FromStore);
    }).catch(() => undefined);
  }
}

// one after the other, so that a recording is not dropped before its last piece is in; without a store the page still has all
let last: Promise<unknown> = leftovers().catch(() => undefined);
onmessage = ({ data }: MessageEvent<ToStore>) => {
  last = last.then(() => keep(data)).catch(() => undefined);
};
