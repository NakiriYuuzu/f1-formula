/**
 * Low-level persistence: localStorage when usable, otherwise an in-memory store (bun tests, private browsing,
 * disabled storage). Every key is `${STORAGE_PREFIX}${SCOPE}v${SCHEMA_VERSION}:<name>` and every value is a JSON
 * envelope `{ schema, savedAt, data }`. Missing, unparsable or other-schema data reads as `undefined`.
 * Nothing in this module throws.
 */
import { STORAGE_PREFIX } from '../core/defaults';
import { asRecord, isRecord } from './guards';

export const SCHEMA_VERSION = 1;
/** Namespace of this rule set: careers and records of the earlier games start over (their keys stay, unread). */
const SCOPE = 'film:';
/** The earlier games, newest first. They kept separate saves, and a player can have both. */
const EARLIER_SCOPES = ['supernova-2025:', ''];

type Data = Record<string, unknown>;
/** One record out of both earlier games' (nothing is validated here: the loaders do that). */
type Merge = (newer: Data, older: Data) => Data;
const newest: Merge = (newer) => newer;
const union: Merge = (newer, older) => ({ ...older, ...newer });
const sumOf = (a: unknown, b: unknown): number => (Number(a) || 0) + (Number(b) || 0);
const bestOf = (a: unknown, b: unknown): number | null => {
  const known = [a, b].filter((x) => typeof x === 'number');
  return known.length > 0 ? Math.min(...known) : null;
};

/** Records that belong to the player, not to a rule set: read from the earlier games until this one saves its own. */
const CARRIED: ReadonlyMap<string, Merge> = new Map<string, Merge>([
  ['settings', newest],
  ['onlinePrefs', newest],
  ['rosterPack', newest],
  ['rosterChoice', newest],
  ['setups', union],
  ['onlineSetups', union],
  // (the first unlock date is the older game's)
  ['achievements', (newer, older) => ({ unlocked: { ...asRecord(newer.unlocked), ...asRecord(older.unlocked) } })],
  // every race counted in one of the games
  ['profile', (newer, older) => {
    const stats: Data = { ...asRecord(newer.stats) };
    for (const [name, n] of Object.entries(asRecord(older.stats))) stats[name] = sumOf(stats[name], n);
    return { ...newer, stats };
  }],
  ['story', (newer, older) => {
    const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
    const challenges: Data = { ...asRecord(older.challenges) };
    for (const [id, raw] of Object.entries(asRecord(newer.challenges))) {
      const a = asRecord(raw);
      const b = asRecord(challenges[id]);
      challenges[id] = {
        completed: a.completed === true || b.completed === true,
        attempts: sumOf(a.attempts, b.attempts),
        bestPosition: bestOf(a.bestPosition, b.bestPosition),
        bestLap: bestOf(a.bestLap, b.bestLap),
      };
    }
    return { completed: [...list(older.completed), ...list(newer.completed)], challenges };
  }],
]);

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Map-backed store used when localStorage is unavailable. */
export class MemoryStore implements KeyValueStore {
  private readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

let store: KeyValueStore | null = null;
/** Values whose write failed (quota, disabled storage): kept for this page session so reads stay consistent. */
const overlay = new Map<string, string>();

function detectStore(): KeyValueStore {
  try {
    const candidate = (globalThis as { localStorage?: KeyValueStore }).localStorage;
    if (candidate) {
      const probe = `${STORAGE_PREFIX}__probe`;
      candidate.setItem(probe, '1');
      candidate.removeItem(probe);
      return candidate;
    }
  } catch {
    // storage blocked (sandboxed iframe, privacy mode) → memory fallback
  }
  return new MemoryStore();
}

export function getStore(): KeyValueStore {
  if (!store) store = detectStore();
  return store;
}

/** Replace the backing store (tests / fixtures). `null` re-detects on next access. */
export function setStore(next: KeyValueStore | null): void {
  store = next;
  overlay.clear();
}

export function storageKey(name: string, scope = SCOPE): string {
  return `${STORAGE_PREFIX}${scope}v${SCHEMA_VERSION}:${name}`;
}

function readRaw(key: string): string | null {
  const pending = overlay.get(key);
  if (pending !== undefined) return pending;
  try {
    return getStore().getItem(key);
  } catch {
    return null;
  }
}

/**
 * Data stored under `name`, or undefined when missing / corrupt / written by another schema version. A carried record
 * this game has not saved yet comes from the earlier games.
 */
export function readRecord(name: string): unknown {
  const own = readScope(name, SCOPE);
  const merge = CARRIED.get(name);
  if (own !== undefined || !merge) return own;
  const [newer, older] = EARLIER_SCOPES.map((scope) => readScope(name, scope)).filter((data) => data !== undefined);
  return isRecord(newer) && isRecord(older) ? merge(newer, older) : newer;
}

function readScope(name: string, scope: string): unknown {
  const raw = readRaw(storageKey(name, scope));
  if (raw === null) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.schema !== SCHEMA_VERSION || !('data' in parsed)) return undefined;
    return parsed.data;
  } catch {
    return undefined;
  }
}

/** Persist `data` (must be JSON-serialisable). Returns false if it could only be kept in memory. */
export function writeRecord(name: string, data: unknown): boolean {
  const key = storageKey(name);
  let json: string;
  try {
    json = JSON.stringify({ schema: SCHEMA_VERSION, savedAt: new Date().toISOString(), data });
  } catch {
    return false;
  }
  try {
    getStore().setItem(key, json);
    overlay.delete(key);
    return true;
  } catch {
    overlay.set(key, json);
    return false;
  }
}

export function removeRecord(name: string): void {
  // the earlier games' copy must not come back in its place
  if (CARRIED.has(name)) {
    writeRecord(name, null);
    return;
  }
  const key = storageKey(name);
  overlay.delete(key);
  try {
    getStore().removeItem(key);
  } catch {
    // ignore
  }
}
