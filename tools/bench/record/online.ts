/**
 * Lays the two recordings of an online race over each other and says where every pause came from:
 *
 *   bun tools/bench/record/online.ts <host or guest .f1rec> <the other> [--over 100] [--json]
 *
 * One clock for both: what the host sent arrived later than it was sent, and so did what the guest sent. Each message
 * the one way says how far the guest's clock is ahead at most, each the other way at least. The line (an offset and a
 * drift) that keeps furthest from both kinds is taken. It cannot be off by more than that distance, half the shortest
 * round trip; it is off by half of what one way takes longer than the other, which nobody can see from two clocks. The
 * causes do not depend on it: a message is late when it took longer than those before it, and the error is in all of them.
 *
 * A pause is a picture that stood still, or nothing new from the other side (the host's snapshots, the guest's inputs),
 * for more than 50 ms. The second kind is taken apart: the sender sent nothing (its picture stood still, its page was
 * hidden, the race was paused, its upload was full), the message was on its way for longer or got lost (the network), or it
 * lay there while the receiver's page was busy, as the letters of that page to itself show (format.ts, `busy`). The longest
 * part names the cause; the others stand beside it.
 *
 * What a player calls stutter shows in the pictures: a car that is suddenly somewhere else than it was heading for. That
 * is counted on both screens (JUMP), and looked for after every pause.
 */
import { FIX_FLAGS, FRAME_FLAGS, LETTER, MESSAGES, type Note, type Recording } from '../../../src/app/record/format';
import { load } from './file';

/** ms */
const PAUSE = 50;
/** What a pause did to the picture is looked for until this long (ms) after it. */
const AFTER = 1000;
/** A car drawn further (m) than this from where it was heading has jumped; one that accelerates as hard as it can (m/s²) has not. */
const JUMP = 0.1, HARDEST = 60;
/** Messages before a pause that say how long one usually takes and how often one is sent. */
const USUAL = 100;
/** What waited while a page was busy is read within this many ms after that (the browser has work of its own left). */
const BURST = 3;
/** A correction this close (ms) to a collision of the guest's car comes from it (its state arrives before the news of it). */
const CONTACT = 500;

type Name = 'host' | 'guest';
export type Cause = 'host frame' | 'guest frame' | 'network' | 'other';

export interface Pause {
  side: Name;
  /** its picture stood still, or nothing new arrived from the other side */
  what: 'picture' | 'arrivals';
  /** ms on the common clock (from the start of the host's recording) */
  at: number;
  ms: number;
  cause: Cause;
  /** arrivals: ms of it that each of them explains */
  parts?: { sender: number; network: number; receiver: number };
  why: string;
  /** what followed on the screens */
  seen: string;
}

export interface Clock {
  /** the guest's clock is ahead by this (ms) when the host's recording starts, and faster by this (parts per million) */
  ahead: number;
  ppm: number;
  /** it cannot be off by more than this (ms); below 0: no straight line fits (a computer slept) */
  bound: number;
}

export interface Way {
  /** ms: half of the messages are quicker, one in a hundred slower than the second */
  usual: number;
  slow: number;
  /** while both sides were recording */
  sent: number;
  lost: number;
}

export interface Analysis {
  clock: Clock;
  /** `gpu`: what the graphics card took for a picture (ms, a running mean), where the browser can tell */
  sides: Record<Name, { pictures: number; usual: number; slow: number; longest: number; gpu: { usual: number; most: number } | null }>;
  /** the link as WebRTC saw it at the start */
  link: { rttMs: number | null; route: string | null } | null;
  /** snapshots to the guest, inputs to the host */
  ways: Record<Name, Way>;
  /** corrections of the guest's own car: the largest (m), how many were over a tenth of a metre, and how many of those came under a safety car, a VSC or a red flag, and with a contact */
  fixes: { largest: number; over: number; neutral: number; contact: number };
  /** cars that jumped in the pictures of a side: its own and the other player's; how often and how far (m) */
  jumps: Record<Name, Record<'own' | 'rival', { count: number; largest: number }>>;
  pauses: Pause[];
  marks: { side: Name; at: number }[];
}

type Span = [from: number, to: number];
/** Stretches of time in order, none in another. */
interface Stretches {
  from: Float64Array;
  to: Float64Array;
}
const inside = (spans: readonly Span[], [from, to]: Span): number => spans.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(b, to) - Math.max(a, from)), 0);

function quantile(values: ArrayLike<number>, q: number): number {
  const sorted = Float64Array.from(values).sort();
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]! : 0;
}

/** Sequence numbers as they were counted, without the jump back at 65536; they may come out of order. */
function counted(): (seq: number) => number {
  let last = 0;
  return (seq) => (last += ((((seq - last + 0x8000) % 0x10000) + 0x10000) % 0x10000) - 0x8000);
}

interface Message {
  seq: number;
  at: number;
  /** steps of the simulation its side had run when it was sent or arrived */
  step: number;
}

/** One recording, with its times on the common clock. */
class Side {
  readonly at: Float64Array;
  readonly usual: number;
  /** the recording begins and ends */
  readonly begin: number;
  readonly end: number;
  /** when its page could not read what came in: while the game drew, and while a letter of its own had to wait */
  readonly drew: Stretches;
  readonly held: Stretches;
  /** its page was hidden; the host had the race paused, as this side knew it */
  readonly away: Span[];
  readonly paused: Span[];
  /** how far (m) its own car and the other player's jumped in each picture */
  readonly jumps: Record<'own' | 'rival', Float64Array>;

  constructor(readonly name: Name, readonly recording: Recording, readonly peer: number, readonly time: (t: number) => number) {
    const { header: { at, step }, tables: { frame, message, busy }, notes } = recording;
    this.at = frame.at.map(time);
    this.usual = quantile(this.at.slice(1).map((t, i) => t - this.at[i]!), 0.5);
    this.begin = time(at);
    const end = this.end = time(Math.max(at, frame.at.at(-1) ?? at, message.at.at(-1) ?? at, notes.at(-1)?.t ?? at));
    this.drew = { from: this.at, to: this.at.map((t, i) => t + frame.work[i]!) };
    // (if the game was drawing by the time the letter was due, the page was free until it began to)
    const from = busy.from.map(time).map((t) => {
      const began = this.at[firstAfter(this.drew.to, t + 2 * LETTER)]!;
      return began > t && began < t + 2 * LETTER ? began : t;
    });
    this.held = { from, to: busy.to.map(time) };
    // (until its first picture after that: a page takes a moment to come back)
    this.away = spans(notes, end, time, (n) => (n.e === 'page' ? (n.hidden as boolean | undefined) : undefined)).map(([a, b]): Span => [a, this.at[firstAfter(this.at, b)] ?? b]);
    // (a guest's own pause stops nothing)
    this.paused = spans(notes, end, time, (n) => (n.e === 'hostPauses' ? (n.on as boolean) : name === 'host' && n.e === 'did' && n.what === 'setPaused' ? (n.args as [boolean])[0] : undefined));
    // (a hidden host goes on without pictures)
    for (let i = 1; i < frame.n; i++) if (frame.flags[i]! & FRAME_FLAGS.hidden) this.away.push([this.at[i - 1]!, this.at[i]!]);
    // (the time a picture shows its own car at: between the last two steps that ran; that of the other cars is written down)
    let ran = 0;
    const drawn = frame.steps.map((n, i) => ((ran += n) - 1 + Math.min(1, frame.waits[i]! / step)) * step);
    // (a race that stops or a page that comes back is no jump)
    const stops = [...this.paused, ...this.away].map(([a, b]): Span => [a - 100, b + 100]);
    const running = (times: Float64Array): Float64Array => times.map((t, i) => (stops.some(([a, b]) => this.at[i]! >= a && this.at[i]! <= b) ? NaN : t));
    this.jumps = { own: jumps(frame.x, frame.z, running(drawn)), rival: jumps(frame.rivalX, frame.rivalZ, running(frame.shown)) };
  }

  /** Messages of a kind it sent to or got from the other side, in the order it did. */
  messages(kind: (typeof MESSAGES)[number], out: 0 | 1): Message[] {
    const { message } = this.recording.tables, of = MESSAGES.indexOf(kind), count = counted(), list: Message[] = [];
    for (let i = 0; i < message.n; i++) {
      if (message.kind[i] === of && message.out[i] === out && message.peer[i] === this.peer) list.push({ seq: count(message.seq[i]!), at: this.time(message.at[i]!), step: message.step[i]! });
    }
    return list;
  }

  /** The longest time between two pictures in a stretch of time; null: they went on as usual. */
  still([from, to]: Span): Span | null {
    let longest: Span | null = null;
    for (let i = Math.max(1, firstAfter(this.at, from)); i < this.at.length && this.at[i - 1]! < to; i++) {
      const gap: Span = [this.at[i - 1]!, this.at[i]!];
      if (gap[1] - gap[0] > 1.5 * this.usual && (!longest || gap[1] - gap[0] > longest[1] - longest[0])) longest = gap;
    }
    return longest;
  }
}

/** How far a car is in each picture from where the pictures before and after it say it should be at the `time` (s) they show. */
function jumps(x: Float64Array, z: Float64Array, time: Float64Array): Float64Array {
  const out = new Float64Array(x.length);
  for (let i = 2; i < x.length - 1; i++) {
    const dt = time[i]! - time[i - 1]!, before = time[i - 1]! - time[i - 2]!, after = time[i + 1]! - time[i]!;
    // (while the time shown stands still there is no speed to go by)
    if (!(Math.min(dt, before, after) > 1e-3)) continue;
    const [dx, dz] = [x, z].map((p) => p[i]! - p[i - 1]! - (((p[i - 1]! - p[i - 2]!) / before + (p[i + 1]! - p[i]!) / after) / 2) * dt) as [number, number];
    out[i] = Math.max(0, Math.hypot(dx, dz) - 0.5 * HARDEST * Math.max(dt, before, after) ** 2);
  }
  return out;
}

/** ms of the longest of the stretches that began by `late` and lasted until `then` at least; what lies outside of `early` and `end` does not count. */
function longestIn({ from, to }: Stretches, early: number, late: number, then: number, end: number): number {
  let most = 0;
  for (let i = firstAfter(to, Math.max(early, then)); from[i]! <= Math.min(late, end); i++) most = Math.max(most, Math.min(end, to[i]!) - Math.max(early, from[i]!));
  return most;
}

/** Index of the first of the sorted `times` after `t`. */
function firstAfter(times: Float64Array, t: number): number {
  let lo = 0, hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid]! <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Stretches between the notes that turn something on and those that turn it off. */
function spans(notes: readonly Note[], end: number, time: (t: number) => number, on: (n: Note) => boolean | undefined): Span[] {
  const out: Span[] = [];
  let from: number | null = null;
  for (const n of notes) {
    const now = on(n);
    if (now && from === null) from = time(n.t);
    if (now === false && from !== null) {
      out.push([from, time(n.t)]);
      from = null;
    }
  }
  if (from !== null) out.push([from, end]);
  return out;
}

/** How far the guest's clock is ahead of the host's, over the host's clock (ms from `zero`). */
export function fitClocks(host: Recording, guest: Recording): Clock & { zero: number } {
  const zero = host.header.at as number, seat = guest.header.session.seat as number;
  const [h, g] = [new Side('host', host, seat, (t) => t - zero), new Side('guest', guest, 0, (t) => t)];
  const most: [t: number, ahead: number][] = [], least: [t: number, ahead: number][] = [];
  const match = (sent: Message[], got: Message[], each: (sent: number, got: number) => void): void => {
    const when = new Map(sent.map((m) => [m.seq, m.at]));
    for (const m of got) if (when.has(m.seq)) each(when.get(m.seq)!, m.at);
  };
  for (const kind of ['snapshot', 'own'] as const) match(h.messages(kind, 1), g.messages(kind, 0), (sent, got) => most.push([sent, got - sent]));
  match(g.messages('input', 1), h.messages('input', 0), (sent, got) => least.push([got, sent - got]));
  if (most.length === 0 || least.length === 0) throw new Error('nothing that one of the two sent arrived at the other: not the same race');
  // for a drift: how high and how low the line may lie; the room between them is largest at one drift, and smaller to either side
  const room = (drift: number): Span => [
    least.reduce((max, [t, ahead]) => Math.max(max, ahead - drift * t), -Infinity),
    most.reduce((min, [t, ahead]) => Math.min(min, ahead - drift * t), Infinity),
  ];
  let lo = -1e-3, hi = 1e-3;
  for (let i = 0; i < 60; i++) {
    const a = lo + (hi - lo) / 3, b = hi - (hi - lo) / 3, [a0, a1] = room(a), [b0, b1] = room(b);
    if (a1 - a0 < b1 - b0) lo = a;
    else hi = b;
  }
  const drift = (lo + hi) / 2, [low, high] = room(drift);
  return { zero, ahead: (low + high) / 2, ppm: drift * 1e6, bound: (high - low) / 2 };
}

const ms = (x: number): string => `${Math.round(x)} ms`;
const s = (x: number): string => `${(x / 1000).toFixed(2)} s`;

export function analyse(a: Recording, b: Recording): Analysis {
  const host = a.header.side === 'host' ? a : b, guest = host === a ? b : a;
  if (host.header.side !== 'host' || guest.header.side !== 'guest') throw new Error('one file of the host and one of the guest, please');
  const race = ({ header: h }: Recording): string => `${h.config.seed} ${h.config.layoutId} ${h.session.number}`;
  if (race(host) !== race(guest)) throw new Error('these two recordings are not of the same race');
  const { zero, ...clock } = fitClocks(host, guest);
  // guest = host + ahead + ppm · host
  const sides = {
    host: new Side('host', host, guest.header.session.seat, (t) => t - zero),
    guest: new Side('guest', guest, 0, (t) => (t - clock.ahead) / (1 + clock.ppm * 1e-6)),
  };
  const pauses = [...pictures(sides.host), ...pictures(sides.guest)];
  const ways = {} as Analysis['ways'];
  for (const [from, to, kind] of [[sides.host, sides.guest, 'snapshot'], [sides.guest, sides.host, 'input']] as const) {
    const sent = from.messages(kind, 1), got = to.messages(kind, 0);
    pauses.push(...arrivals(from, to, kind, sent, got));
    const when = new Map(sent.map((m) => [m.seq, m.at])), took = got.filter((m) => when.has(m.seq)).map((m) => m.at - when.get(m.seq)!);
    // what was sent before the other side recorded, or was still on its way when it stopped, is not lost
    const arrived = new Set(got.map((m) => m.seq)), newest = quantile([...arrived], 1), slowest = quantile(took.slice(-USUAL), 1);
    const both = sent.filter((m) => m.at >= to.begin && m.at + slowest <= to.end && m.seq <= newest);
    ways[to.name] = { usual: quantile(took, 0.5), slow: quantile(took, 0.99), sent: both.length, lost: both.filter((m) => !arrived.has(m.seq)).length };
  }
  pauses.sort((p, q) => p.at - q.at);
  for (const p of pauses) p.seen = seen(sides, p);
  const { fix } = guest.tables, sizes = fix.dx.map((x, i) => Math.hypot(x, fix.dz[i]!)), large = Array.from(sizes.keys()).filter((i) => sizes[i]! > 0.1);
  const own = guest.header.session.carId, contacts = guest.notes.filter((n) => n.e === 'event' && n.type === 'collision' && (n.carId === own || n.otherCarId === own));
  const summary = ({ at, usual, recording: { tables, notes } }: Side): Analysis['sides'][Name] => {
    const gaps = at.slice(1).map((t, i) => t - at[i]!), gpu = notes.flatMap((n) => (n.e === 'view' && n.gpuMs ? [n.gpuMs as number] : []));
    return { pictures: tables.frame.n, usual, slow: quantile(gaps, 0.99), longest: quantile(gaps, 1), gpu: gpu.length > 0 ? { usual: quantile(gpu, 0.5), most: quantile(gpu, 1) } : null };
  };
  const link = [...guest.notes, ...host.notes].find((n) => n.e === 'link');
  return {
    clock, ways, pauses,
    link: link ? { rttMs: link.rttMs as number | null, route: link.route as string | null } : null,
    sides: { host: summary(sides.host), guest: summary(sides.guest) },
    fixes: { largest: quantile(sizes, 1), over: large.length, neutral: large.filter((i) => fix.flags[i]! & FIX_FLAGS.neutral).length, contact: large.filter((i) => contacts.some((n) => Math.abs(n.t - fix.at[i]!) < CONTACT)).length },
    jumps: { host: jumpsOf(sides.host), guest: jumpsOf(sides.guest) },
    marks: [sides.host, sides.guest].flatMap((side) => side.recording.notes.filter((n) => n.e === 'mark').map((n) => ({ side: side.name, at: side.time(n.t) }))),
  };
}

/** Jumps on a side's screen; several pictures in a row are one. */
function jumpsOf({ jumps: all }: Side): Analysis['jumps'][Name] {
  const of = (sizes: Float64Array) => ({ count: sizes.filter((x, i) => x > JUMP && !(sizes[i - 1]! > JUMP)).length, largest: quantile(sizes, 1) });
  return { own: of(all.own), rival: of(all.rival) };
}

/** Its pictures that stood still. */
function pictures(side: Side): Pause[] {
  const { at, name, recording: { tables: { frame } } } = side, out: Pause[] = [];
  const views = side.recording.notes.filter((n) => n.e === 'view');
  for (let i = 1; i < at.length; i++) {
    const from = at[i - 1]!, to = at[i]!, long = to - from;
    if (long <= PAUSE) continue;
    const pause = { side: name, what: 'picture' as const, at: from, ms: long, seen: '' };
    if (inside(side.away, [from, to]) > long / 2) {
      out.push({ ...pause, cause: 'other', why: `the ${name}'s page was hidden` });
      continue;
    }
    const work = frame.work[i - 1]!, rest = long - work - frame.mail[i]!, middle = (from + work + to) / 2;
    out.push({
      ...pause,
      cause: `${name} frame`,
      why: `${ms(work)} in the game's code, ${ms(frame.mail[i]!)} on messages` + (rest < long / 2 ? '' : side.held.from[firstAfter(side.held.to, middle)]! < middle
        ? '; for the rest the page did nothing at all: the browser, the graphics card or the computer was busy'
        : '; for the rest the page was free: the browser or the graphics card was late')
        + (views.find((n) => side.time(n.t) >= to)?.building ? '; changed picture settings were being prepared' : ''),
    });
  }
  return out;
}

/** Times in which nothing new came from the other side, and why. */
function arrivals(from: Side, to: Side, kind: 'snapshot' | 'input', sent: Message[], got: Message[]): Pause[] {
  const out: Pause[] = [], index = new Map(sent.map((m, i) => [m.seq, i])), arrived = new Map(got.map((m) => [m.seq, m.at]));
  // (an older one that comes late says nothing new)
  const fresh: Message[] = [];
  for (const m of got) if (index.has(m.seq) && m.seq > (fresh.at(-1)?.seq ?? -1)) fresh.push(m);
  const name = kind === 'snapshot' ? 'snapshots' : 'inputs', end = to.at.at(-1)!;
  // the game means to send one every so many steps
  const due = 1000 * from.recording.header.step * quantile(sent.slice(1).map((m, i) => m.step - sent[i]!.step), 0.5);
  for (let k = 0; k < fresh.length; k++) {
    const last = fresh[k]!, next = fresh[k + 1], until = next?.at ?? end, long = until - last.at;
    if (long <= PAUSE) continue;
    const i = index.get(last.seq)!, before = sent.slice(Math.max(0, i - USUAL), i + 1);
    // what it sent from the last one that came to the one that ended the pause
    const row = sent.slice(i, next ? index.get(next.seq)! + 1 : undefined);
    // (it sent nothing more either: the race was over)
    if (row.length < 2 || (!next && row[1]!.at + PAUSE > end)) continue;
    const slow = Math.max(due, quantile(before.slice(1).map((m, j) => m.at - before[j]!.at), 0.95));
    const took = before.filter((m) => arrived.has(m.seq)).map((m) => arrived.get(m.seq)! - m.at), [quick, usual, late] = [0.1, 0.5, 0.9].map((q) => quantile(took, q)) as [number, number, number];
    const gaps = row.slice(1).map((m, j): Span => [row[j]!.at, m.at]), silent = gaps.reduce((a, b) => (b[1] - b[0] > a[1] - a[0] ? b : a));
    // Every time it sent nothing for longer than even its slow gaps: it may have fallen silent after one that got lost. And
    // once what those are longer than the game means them to be: a sender that is always slow does not lose messages.
    const sender = gaps.reduce((sum, [a, b]) => sum + Math.max(0, b - a - slow), 0) + Math.max(0, Math.min(slow, silent[1] - silent[0]) - due);
    // How long the one that ended it can have lain there, if the page was busy right before. Or any of them, had it come as
    // they usually do: if the page could not have read it anyway, it does not matter that it was late or got lost. (But a page
    // that was free again for as long as a pause had read all there was.)
    const lay = Math.max(
      ...(next ? [to.drew, to.held] : []).map((busy) => longestIn(busy, row.at(-1)!.at + quick, until, until - BURST, until)),
      ...row.slice(1).map((m) => longestIn(to.held, m.at + quick, m.at + late, until - PAUSE, until)),
    );
    // (at most: it came at any time from the quickest on; half of what that leaves open is taken off)
    const receiver = lay - Math.min(lay, late - quick) / 2;
    const network = Math.max(0, long - due - sender - receiver);
    const parts = { sender, network, receiver };
    const pause = { side: to.name, what: 'arrivals' as const, at: last.at, ms: long, parts, seen: '' };
    if (sender >= network && sender >= receiver) out.push({ ...pause, ...silence(from, silent, name, due) });
    else if (receiver > network) {
      const away = inside(to.away, [until - receiver, until]) > receiver / 2;
      out.push({ ...pause, cause: away ? 'other' : `${to.name} frame`, why: `the ${to.name}'s page was ${away ? 'hidden' : 'busy'} and read nothing for ${ms(receiver)} of it` });
    } else {
      const missing = row.length - (next ? 2 : 1), lost = row.slice(1, 1 + missing).filter((m) => !arrived.has(m.seq)).length;
      const queued = queue(from, [last.at - usual, until]);
      out.push({
        ...pause, cause: 'network',
        why: [
          lost > 0 ? `${lost} ${name} lost` : '',
          missing > lost ? `${missing - lost} overtaken` : '',
          next ? `the next one took ${ms(next.at - row.at(-1)!.at)}, usually ${ms(usual)}` : 'nothing came any more',
          queued > 1024 ? `up to ${queued} bytes waited in the ${from.name}'s upload` : '',
        ].filter(Boolean).join('; '),
      });
    }
  }
  return out;
}

/** Most bytes that waited on the way out in a stretch of time. */
function queue(side: Side, [from, to]: Span): number {
  const { guest, frame, message } = side.recording.tables;
  let most = 0;
  for (let i = 0; i < guest.n; i++) {
    const at = side.at[guest.frame[i]!] ?? NaN;
    if (guest.peer[i] === side.peer && at >= from && at <= to) most = Math.max(most, guest.queued[i]!);
  }
  if (frame.n > 0) {
    for (let i = 0; i < message.n; i++) {
      const at = side.time(message.at[i]!);
      if (message.peer[i] === side.peer && at >= from && at <= to) most = Math.max(most, message.queued[i]!);
    }
  }
  return most;
}

/** Why a side sent nothing for longer than the `due` ms. */
function silence(side: Side, span: Span, name: string, due: number): Pick<Pause, 'cause' | 'why'> {
  const long = span[1] - span[0], what = `the ${side.name} sent no ${name} for ${ms(long)}`;
  if (inside(side.away, span) > long / 2) return { cause: 'other', why: `${what}: its page was hidden` };
  if (inside(side.paused, span) > long / 2) return { cause: 'other', why: `${what}: the race was paused` };
  const still = side.still(span);
  if (still && inside([still], span) > long / 2) return { cause: `${side.name} frame`, why: `${what}: its picture of ${s(still[0])} stood still for ${ms(still[1] - still[0])}` };
  const queued = queue(side, span);
  if (queued > 1024) return { cause: 'network', why: `${what}: its upload was full, ${queued} bytes waited in it` };
  if (long < due + 1.5 * side.usual) return { cause: `${side.name} frame`, why: `${what}: it sends only when it draws, one picture every ${ms(side.usual)}` };
  return { cause: 'other', why: `${what} although its pictures went on` };
}

/** What the players saw of it until a second later. */
function seen({ host, guest }: Record<Name, Side>, { at, ms: long }: Pause): string {
  const until = at + long + AFTER, out: string[] = [];
  const { frame, fix } = guest.recording.tables;
  let still = 0, jump = 0;
  for (let i = Math.max(1, firstAfter(guest.at, at)); i < frame.n && guest.at[i]! <= until; i++) {
    const real = guest.at[i]! - guest.at[i - 1]!, shown = 1000 * (frame.shown[i]! - frame.shown[i - 1]!);
    if (shown < 0.1 * real) still += real;
    jump = Math.max(jump, shown - real);
  }
  if (still > PAUSE) out.push(`the others stood still for ${ms(still)}`);
  if (jump > PAUSE) out.push(`they jumped ahead by ${ms(jump)}`);
  let largest = 0, jumped = false;
  for (let i = 0; i < fix.n; i++) {
    const when = guest.time(fix.at[i]!);
    if (when < at || when > until) continue;
    largest = Math.max(largest, Math.hypot(fix.dx[i]!, fix.dz[i]!));
    jumped ||= (fix.flags[i]! & FIX_FLAGS.jumped) > 0;
  }
  if (largest > 0.05) out.push(`the guest's own car was ${jumped ? 'put' : 'moved'} ${largest.toFixed(2)} m`);
  const rows = host.recording.tables.guest, steps = { guessed: 0, held: 0, ghost: 0 };
  for (let i = 0; i < rows.n; i++) {
    const when = host.at[rows.frame[i]!] ?? NaN;
    if (rows.peer[i] !== host.peer || when < at || when > until) continue;
    steps.guessed += rows.guessed[i]!;
    steps.held += rows.held[i]!;
    steps.ghost += rows.ghost[i]!;
  }
  for (const [side, car, name] of [[guest, 'own', "its own car"], [guest, 'rival', "the host's car"], [host, 'rival', "the guest's car"]] as const) {
    const most = quantile(side.jumps[car].subarray(firstAfter(side.at, at), firstAfter(side.at, until)), 1);
    if (most > JUMP) out.push(`${name} jumped ${most.toFixed(2)} m on the ${side.name}'s screen`);
  }
  const { guessed, held, ghost } = steps, share = 1000 / 120;
  if (guessed + held + ghost > 0) out.push(`the host drove the guest's car on a guess for ${ms((guessed + held) * share)}${ghost ? `, as a ghost for ${ms(ghost * share)}` : ''}`);
  return out.join(', ');
}

export function report({ clock, sides, link, ways, fixes, jumps: seenJumps, pauses, marks }: Analysis, over = PAUSE): string {
  const lines: string[] = [], total = (list: Pause[]): string => `${list.length}, ${s(list.reduce((sum, p) => sum + p.ms, 0))} in all, longest ${ms(Math.max(0, ...list.map((p) => p.ms)))}`;
  for (const name of ['host', 'guest'] as const) {
    const { pictures: n, usual, slow, longest, gpu } = sides[name];
    lines.push(`${name}: ${n} pictures, one every ${usual.toFixed(1)} ms (99 %: ${slow.toFixed(1)}, longest ${longest.toFixed(1)})${gpu ? `; the graphics card took ${gpu.usual.toFixed(1)} ms for one (at most ${gpu.most.toFixed(1)})` : ''}`);
  }
  if (link) lines.push(`link at the start: ${link.rttMs === null ? '?' : ms(link.rttMs)} there and back, ${link.route ?? 'by an unknown way'}`);
  lines.push(`clock: the guest's is ${clock.ahead.toFixed(1)} ms ahead at the start and ${clock.ppm.toFixed(1)} ppm faster; certainly to ${clock.bound.toFixed(1)} ms, and off by half of what one way takes longer than the other`);
  if (clock.bound < 0) lines.push('  no straight line fits: one of the computers slept or changed its clock, the times beside each other are not exact');
  for (const [to, what] of [['guest', 'snapshots to the guest'], ['host', 'inputs to the host']] as const) {
    const { usual, slow, sent, lost } = ways[to];
    lines.push(`${what}: ${usual.toFixed(1)} ms on the way (99 %: ${slow.toFixed(1)}), ${lost} of ${sent} lost (${((100 * lost) / Math.max(1, sent)).toFixed(2)} %)`);
  }
  lines.push(`corrections of the guest's own car: largest ${fixes.largest.toFixed(2)} m, ${fixes.over} over 0.1 m${fixes.over > 0 ? ` (${fixes.neutral} of them under a safety car, a VSC or a red flag, ${fixes.contact} with a contact)` : ''}`);
  for (const name of ['host', 'guest'] as const) {
    const { own, rival } = seenJumps[name], say = (x: typeof own): string => (x.count === 0 ? 'never' : `${x.count} times, by up to ${x.largest.toFixed(2)} m`);
    lines.push(`cars that jumped on the ${name}'s screen: its own ${say(own)}; the other player's ${say(rival)}`);
  }
  lines.push('');
  for (const [side, what, title] of [
    ['host', 'picture', "the host's picture stood still"], ['guest', 'picture', "the guest's picture stood still"],
    ['guest', 'arrivals', 'nothing new reached the guest'], ['host', 'arrivals', 'nothing new reached the host'],
  ] as const) {
    const list = pauses.filter((p) => p.side === side && p.what === what);
    lines.push(`${title}: ${total(list)}`);
    for (const cause of ['host frame', 'guest frame', 'network', 'other'] as const) {
      const of = list.filter((p) => p.cause === cause);
      if (of.length > 0) lines.push(`    ${cause}: ${total(of)}`);
    }
  }
  lines.push('');
  const rows: { at: number; text: string }[] = marks.map(({ side, at }) => ({ at, text: `${s(at).padStart(9)}  MARK by the ${side}` }));
  // the same again and again (a side with 15 pictures a second) is one line
  const left = pauses.filter((p) => p.ms > over), kind = (p: Pause): string => `${p.side} ${p.what} ${p.cause} ${p.why.replace(/[\d.]+/g, '')}`;
  while (left.length > 0) {
    const p = left.shift()!, like = kind(p);
    let end = p.at + p.ms, more = 0;
    for (let j = 0; j < left.length && left[j]!.at < end + AFTER; j++) {
      const q = left[j]!;
      if (q.ms > 1.5 * p.ms || kind(q) !== like) continue;
      left.splice(j--, 1);
      end = q.at + q.ms;
      more++;
    }
    const { parts } = p, where = p.what === 'picture' ? `${p.side}'s picture` : `nothing new at the ${p.side}`;
    const shares = parts ? ` [silent ${Math.round(parts.sender)}, on the way ${Math.round(parts.network)}, unread ${Math.round(parts.receiver)}]` : '';
    rows.push({ at: p.at, text: `${s(p.at).padStart(9)} ${ms(p.ms).padStart(8)}  ${where.padEnd(24)} ${p.cause.toUpperCase().padEnd(12)} ${more > 0 ? `(and ${more} like it until ${s(end)}) ` : ''}${p.why}${shares}${p.seen ? `; then ${p.seen}` : ''}` });
  }
  return [...lines, ...rows.sort((a, b) => a.at - b.at).map((r) => r.text)].join('\n');
}

if (import.meta.main) {
  const args = Bun.argv.slice(2), files = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--over');
  if (files.length !== 2) {
    console.error('usage: bun tools/bench/record/online.ts <host or guest .f1rec> <the other> [--over ms] [--json]');
    process.exit(2);
  }
  const result = analyse(await load(files[0]!), await load(files[1]!));
  console.log(args.includes('--json') ? JSON.stringify(result, null, 1) : report(result, args.includes('--over') ? Number(args[args.indexOf('--over') + 1]) : PAUSE));
}
