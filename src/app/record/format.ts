/**
 * The file of the play recorder (?record=1): a line that names the format, then parts, each a byte (0 as it is, 1 gzipped),
 * its length and its bytes, so that a file that was cut off still reads up to there. The first part is the header (JSON).
 * Every other one holds about a second of play: rows of the TABLES, column by column, and notes (JSON) of what happens
 * now and then: keys, marks, orders to the game, states of the car. Pure: the page, its worker and the readers share it.
 */
const MAGIC = 'F1REC 1\n';

/** f: floating point, u: whole and not negative, i: whole; the digit is the size in bytes. */
type Kind = 'f8' | 'f4' | 'u4' | 'u2' | 'u1' | 'i4';

/**
 * What is written down. `at`: the clock of the page (performance.now(), ms). Metres, seconds and radians as the game has
 * them: a car at yaw y points along (sin y, cos y) in x, z, and turning right makes its yaw smaller.
 */
export const TABLES = {
  /**
   * A picture. sim: real time (s) it gave the clock of the simulation; work: ms the session's code took for it; mail: ms
   * spent on messages since the one before; steps it ran; lost, waits: time (s) that clock dropped and kept for later;
   * shown: world time (s) of the picture (a guest: the host's time it shows the other cars at); x, z, yaw: where it has the
   * own car; rivalX, rivalZ: … and the other player's (online; the first, if there are several); camera: index into the
   * header's `cameras`; turn, tilt, lean: where that looks (yaw, up, its top to the right); flags: FRAME_FLAGS.
   */
  frame: {
    at: 'f8', sim: 'f8', work: 'f4', mail: 'f4', steps: 'u1', lost: 'f4', waits: 'f4', shown: 'f8', x: 'f4', z: 'f4', yaw: 'f4',
    rivalX: 'f4', rivalZ: 'f4', camera: 'u1', turn: 'f4', tilt: 'f4', lean: 'f4', flags: 'u1',
  },
  /** A step (1/120 s) of the own car: what the driver asks for (steer + = right; taps: bits of ONE_SHOTS, then overtake), the
   * angle of the front wheels (+ = right), yaw rate, body slip (+ = it slides to the right of its nose) and place. */
  step: { steer: 'f4', throttle: 'f4', brake: 'f4', taps: 'u1', wheel: 'f4', yawRate: 'f4', slip: 'f4', speed: 'f4', x: 'f4', z: 'f4', yaw: 'f4' },
  /** Online: a message, sent (out 1) or received. step: steps run by then; peer: seat of the other side; kind: index into
   * MESSAGES; seq: of a snapshot, an own state or the newest input; time: what it carries of the host's time (s; a probe: its
   * clock, ms); queued: bytes that still wait on the link before it. */
  message: { at: 'f8', step: 'u4', peer: 'u1', out: 'u1', kind: 'u1', bytes: 'u4', seq: 'u2', time: 'f8', queued: 'u4' },
  /** A stretch in which the page was too busy to read what came in. A browser does not say when a message arrived, so the page
   * writes itself a letter every LETTER ms, which waits like one (Tape.letter). from: the last time all had been read; to: the next. */
  busy: { from: 'f8', to: 'f8' },
  /** Online: what the host tells a guest of the guest's own car, as it was sent and as it arrived. ack: newest input in it (-1 none). */
  told: { at: 'f8', peer: 'u1', out: 'u1', seq: 'u2', ack: 'i4', time: 'f8', x: 'f4', z: 'f4', yaw: 'f4', speed: 'f4' },
  /** Online guest: a correction of its own car. seq, ack, time: the state it goes back to; again: inputs played once more on
   * top; dx, dz: from there to where the car was; flags: FIX_FLAGS. */
  fix: { at: 'f8', step: 'u4', seq: 'u2', ack: 'i4', time: 'f8', again: 'u2', dx: 'f4', dz: 'f4', flags: 'u1' },
  /** Online host, a row per picture and guest: how late its inputs are played (steps), the newest one played, the steps of
   * this picture that were guessed, waited out or driven as a ghost, all steps played again so far, where its car is, and
   * the bytes that wait on the link to it. */
  guest: { frame: 'u4', peer: 'u1', delay: 'i4', played: 'f8', guessed: 'u1', held: 'u1', ghost: 'u1', again: 'u4', x: 'f4', z: 'f4', queued: 'u4' },
} as const satisfies Record<string, Record<string, Kind>>;

export type TableName = keyof typeof TABLES;
export type Row<T extends TableName> = Record<keyof (typeof TABLES)[T], number>;

export const FRAME_FLAGS = { paused: 1, hidden: 2, looksBack: 4, watches: 8 } as const;
export const FIX_FLAGS = { jumped: 1, neutral: 2 } as const;
/** A page writes itself its next letter this long (ms) after the last came back; one that is back later than LATE (ms) after it was held up by more than a picture of the usual kind. */
export const LETTER = 10, LATE = 25;
/** The kinds of message: the binary ones by their type byte, then the JSON ones by name. */
export const MESSAGES = ['', 'input', 'snapshot', 'own', 'probe', 'echo', 'events', 'mirror', 'ping', 'pong', 'pause', 'left', 'result', 'cmd', 'other'] as const;

/** Something that happens now and then: `e` says what; f, s: pictures and steps before it; t: the clock; in: during a picture. */
export interface Note {
  e: string;
  f: number;
  s: number;
  t: number;
  in?: 1;
  [more: string]: unknown;
}

const ARRAYS = { f8: Float64Array, f4: Float32Array, u4: Uint32Array, u2: Uint16Array, u1: Uint8Array, i4: Int32Array };
type Column = InstanceType<(typeof ARRAYS)[Kind]>;
const NAMES = Object.keys(TABLES) as TableName[];

/** About a second of rows and notes, as the recorder hands them on. */
export interface Chunk {
  /** rows of each table, in the order of TABLES */
  rows: number[];
  /** their columns one after the other */
  data: Uint8Array<ArrayBuffer>;
  notes: string[];
}

/** Rows of every table in memory that never grows; `full` empties it when a table has no room left. */
export class Rows {
  private readonly tables = NAMES.map((name) => ({
    columns: Object.entries(TABLES[name]).map(([key, kind]) => ({ key, data: new ARRAYS[kind](CAPACITY) as Column })),
    n: 0,
  }));

  constructor(private readonly full: () => void) {}

  put<T extends TableName>(name: T, row: Row<T>): void {
    const table = this.tables[NAMES.indexOf(name)]!;
    if (table.n === CAPACITY) this.full();
    for (const { key, data } of table.columns) data[table.n] = (row as Record<string, number>)[key]!;
    table.n++;
  }

  /** Everything put in since the last time. */
  take(): Pick<Chunk, 'rows' | 'data'> {
    const rows = this.tables.map((t) => t.n);
    const parts = this.tables.flatMap((t) => t.columns.map(({ data }) => new Uint8Array(data.buffer, 0, t.n * data.BYTES_PER_ELEMENT)));
    const data = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
    let at = 0;
    for (const p of parts) {
      data.set(p, at);
      at += p.length;
    }
    for (const t of this.tables) t.n = 0;
    return { rows, data };
  }
}
const CAPACITY = 1024;

const utf8 = new TextEncoder();

/** A chunk as the bytes of a part (not gzipped yet). */
export function chunkBytes({ rows, data, notes }: Chunk): Uint8Array<ArrayBuffer> {
  const head = utf8.encode(JSON.stringify({ rows }).slice(0, -1) + `,"notes":[${notes.join(',')}]}`);
  const out = new Uint8Array(4 + head.length + data.length);
  new DataView(out.buffer).setUint32(0, head.length, true);
  out.set(head, 4);
  out.set(data, 4 + head.length);
  return out;
}

/** The start of a file: its name line and the header. */
export function fileHead(header: object): Uint8Array<ArrayBuffer> {
  const line = utf8.encode(MAGIC), part = filePart(utf8.encode(JSON.stringify(header)), false);
  const out = new Uint8Array(line.length + part.length);
  out.set(line);
  out.set(part, line.length);
  return out;
}

export function filePart(bytes: Uint8Array, gzipped: boolean): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(5 + bytes.length);
  const view = new DataView(out.buffer);
  view.setUint8(0, gzipped ? 1 : 0);
  view.setUint32(1, bytes.length, true);
  out.set(bytes, 5);
  return out;
}

/** A recording read back: the columns of each table over the whole of it, and its notes in order. */
export interface Recording {
  header: Record<string, any>;
  tables: { [T in TableName]: Record<keyof (typeof TABLES)[T], Float64Array> & { n: number } };
  notes: Note[];
  /** the file ends in the middle of a part: what came before it is here */
  cut: boolean;
}

export function readRecording(given: Uint8Array, gunzip: (bytes: Uint8Array) => Uint8Array): Recording {
  // (a Buffer of node's would hand out views where this one copies)
  const file = new Uint8Array(given.buffer, given.byteOffset, given.byteLength), text = new TextDecoder();
  if (text.decode(file.subarray(0, MAGIC.length)) !== MAGIC) throw new Error('not a recording of this format');
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const parts: Uint8Array[] = [];
  let at = MAGIC.length;
  while (at + 5 <= file.length && at + 5 + view.getUint32(at + 1, true) <= file.length) {
    const length = view.getUint32(at + 1, true), bytes = file.subarray(at + 5, at + 5 + length);
    parts.push(view.getUint8(at) === 1 ? gunzip(bytes) : bytes);
    at += 5 + length;
  }
  const header = JSON.parse(text.decode(parts.shift()));
  const notes: Note[] = [];
  const pieces = new Map<string, Float64Array[]>();
  for (const part of parts) {
    const length = new DataView(part.buffer, part.byteOffset, part.byteLength).getUint32(0, true);
    const head = JSON.parse(text.decode(part.subarray(4, 4 + length)));
    for (const note of head.notes) notes.push(note);
    let from = 4 + length;
    // (the header names the tables the file was written with: an older one reads too)
    Object.entries(header.tables as Record<string, Record<string, Kind>>).forEach(([name, columns], i) => {
      for (const [key, kind] of Object.entries(columns)) {
        const size = head.rows[i] * ARRAYS[kind].BYTES_PER_ELEMENT;
        const column = Float64Array.from(new ARRAYS[kind](part.slice(from, from + size).buffer));
        from += size;
        const id = `${name}.${key}`;
        (pieces.get(id) ?? pieces.set(id, []).get(id)!).push(column);
      }
    });
  }
  const join = (id: string): Float64Array => {
    const list = pieces.get(id) ?? [], out = new Float64Array(list.reduce((sum, p) => sum + p.length, 0));
    let n = 0;
    for (const p of list) {
      out.set(p, n);
      n += p.length;
    }
    return out;
  };
  const tables = Object.fromEntries(NAMES.map((name) => {
    const columns = Object.fromEntries(Object.keys(TABLES[name]).map((key) => [key, join(`${name}.${key}`)]));
    return [name, { ...columns, n: Object.values(columns)[0]!.length }];
  })) as unknown as Recording['tables'];
  return { header, tables, notes, cut: at !== file.length };
}
