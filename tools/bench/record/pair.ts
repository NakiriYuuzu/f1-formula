/**
 * Two computers and the link between them, simulated: the game's own host and guest sessions, each with its own clock,
 * its own pictures and one thread that can be busy (what arrives meanwhile waits), both recorded. Stalls, holes in the
 * link and the like are planted at known times, so that what online.ts says about them can be checked.
 */
import { LETTER } from '../../../src/app/record/format';
import { Tape, type Keeper } from '../../../src/app/record/tape';
import { Driver, dice } from './driver';
import { Shelf } from './file';
import { Play, type Clock, type Game } from './game';

export type Cause = 'host frame' | 'guest frame' | 'network' | 'other';

/** Something that goes wrong at `at` s for `ms`. A stall is one long picture; a page that is blocked does nothing at all between two of them. */
export interface Plant {
  what: 'host stall' | 'guest stall' | 'host blocked' | 'guest blocked' | 'link holds' | 'link loses' | 'host upload full' | 'host pauses' | 'host hidden' | 'guest hidden';
  at: number;
  ms: number;
}
export const CAUSE: Record<Plant['what'], Cause> = {
  'host stall': 'host frame', 'guest stall': 'guest frame', 'host blocked': 'host frame', 'guest blocked': 'guest frame', 'link holds': 'network', 'link loses': 'network', 'host upload full': 'network', 'host pauses': 'other', 'host hidden': 'other', 'guest hidden': 'other',
};
/** ms between two ticks of the timer that drives a hidden host's race: a browser that slows it down (16.7 when it does not) */
const SLOW_TIMER = 200;

export interface PairOptions {
  seconds: number;
  seed?: number;
  /** one way (ms), and what is added at random */
  delay?: number;
  jitter?: number;
  loss?: number;
  /** what the way to the guest takes longer than the way back (ms) */
  uneven?: number;
  /** the guest's clock: ahead by (ms), and faster by (parts per million) */
  ahead?: number;
  ppm?: number;
  plants?: Plant[];
  /** a page that was blocked reads the messages that waited before it draws the picture it owes (a browser may do either) */
  messagesFirst?: boolean;
  /** … and that picture takes so many ms longer */
  catchUp?: number;
  /** ms a picture takes, and up to 4 more */
  work?: number;
  /** s from the start of the host's game to the guest's (less than 0: the host's is the later one) */
  guestLate?: number;
  cars?: number;
  layout?: string;
  fps?: [host: number, guest: number];
  recorded?: boolean;
  /** where the two recordings go instead of into the files that are returned */
  keepers?: [host: Keeper, guest: Keeper];
}

export interface Pair {
  host: Uint8Array;
  guest: Uint8Array;
  /** the world of each at the end */
  worlds: [host: string, guest: string];
}

/** One of the two computers. Times in ms of the simulation; its own clock runs ahead and faster. */
class Side {
  readonly clock: Clock = { now: 0 };
  readonly shelf = new Shelf();
  readonly tape?: Tape;
  play!: Play;
  driver!: Driver;
  busyUntil = 0;
  due = 0;
  /** a hidden host */
  private away = false;
  private last = NaN;
  private waiting: (() => void)[] = [];
  private spent = 0;
  /** it was blocked and has not drawn since */
  private owes = false;
  /** when its next letter to itself comes back (page.ts) */
  private letterAt: number;

  /** `phase`: its first picture, in pictures from the start. */
  constructor(private readonly game: Game, private readonly ahead: number, private readonly rate: number, private readonly every: number, phase: number, private readonly random: () => number, private readonly how: PairOptions, recorded: boolean, keeper?: Keeper) {
    if (recorded) this.tape = new Tape(keeper ?? this.shelf, { browser: 'none' });
    this.due = this.letterAt = phase * every;
  }

  /** Its turn: the game reads its clock. */
  at(now: number): void {
    this.clock.now = this.ahead + now * this.rate;
    this.game.on(this.clock);
  }

  /** The link as the page sees it: a message waits while the page is busy. */
  mailbox(link: any, net: any): any {
    const side = this;
    return {
      get open() { return link.open; },
      send: (channel: string, data: unknown) => link.send(channel, data),
      buffered: (channel: string) => link.buffered(channel),
      onMessage: null as any,
      get onClose() { return link.onClose; },
      set onClose(fn) { link.onClose = fn; },
      close: () => link.close(),
      listen() {
        link.onMessage = (channel: string, data: unknown) => {
          const read = (): void => this.onMessage?.(channel, data);
          if (net.now < side.busyUntil || side.waiting.length > 0) side.waiting.push(read);
          else {
            side.at(net.now);
            read();
          }
        };
        return this;
      },
    };
  }

  /** When there is something to do next: messages to read once the page is free, its letter to itself, or a picture. */
  get next(): number {
    return Math.min(this.busyUntil > 0 ? this.busyUntil : this.letterAt, this.due);
  }

  /** Something else keeps the page busy: it neither draws nor reads. */
  block(now: number, ms: number): void {
    this.busyUntil = this.due = Math.max(this.busyUntil, now) + ms;
    this.owes = true;
  }

  /** Reads what waited, or draws a picture that takes the page `stall` ms longer. */
  run(now: number, stall: () => number): void {
    this.at(now);
    const { messagesFirst = false, catchUp = 0, work = 3 } = this.how, owes = this.owes && now >= this.due;
    if (now >= this.busyUntil && (messagesFirst || !owes)) {
      this.busyUntil = 0;
      for (const read of this.waiting.splice(0)) read();
      // (behind all that waited)
      if (now >= this.letterAt) {
        if (this.tape?.letter()) this.tape.letter();
        this.letterAt = now + LETTER;
      }
    }
    if (now < this.due) return;
    if (owes) this.owes = false;
    const sim = Number.isNaN(this.last) ? 0 : ((now - this.last) * this.rate) / 1000;
    this.last = now;
    this.driver.drive(now / 1000, sim);
    this.spent = work + 4 * this.random() + stall() + (owes ? catchUp : 0);
    this.play.frame(sim, undefined, this.away);
    this.busyUntil = now + this.spent;
    // the next picture is the next one of the screen after the work is done
    const every = this.away ? SLOW_TIMER : this.every;
    this.due = Math.max(now + every, Math.ceil((this.busyUntil - now) / every) * every + now);
  }

  /** The page is hidden until `until`: a guest stops and that time does not count, a host's race goes on by a timer (App.onVisibility). */
  hide(now: number, until: number): void {
    this.at(now);
    this.play.session.pageHidden();
    this.tape?.note('page', { hidden: true });
    this.away = this.play.session.onlineRole === 'host';
    this.play.session.setAway(this.away);
    if (!this.away) this.due = Math.max(this.due, until);
  }

  show(now: number): void {
    this.at(now);
    this.tape?.note('page', { hidden: false });
    this.away = false;
    this.play.session.setAway(false);
    this.last = NaN;
  }

  work = (): number => this.spent;
}

export function simulatePair(game: Game, options: PairOptions): Pair {
  const { seconds, seed = 1, delay = 62, jitter = 6, loss = 0.005, uneven = 0, ahead = 3700, ppm = 50, guestLate = 0, cars = 22, layout = 'suzuka', fps = [60, 60], recorded = true } = options;
  const { modules } = game, plants = (options.plants ?? []).map((p) => ({ ...p, from: 0, done: false }));
  const { config } = modules.builder.buildQuickStart({ kind: 'race', layoutId: layout, seed, laps: 50 });
  // two people on it: the second in the car behind the first
  const mine = config.players[0], seat = config.grid.findIndex((g: any) => g.playerIndex === 0);
  const other = config.grid[seat === 0 ? 1 : seat - 1];
  other.playerIndex = 1;
  config.players.push({ ...structuredClone(mine), playerIndex: 1, driverId: other.driverId, teamId: other.teamId });
  config.grid = [...config.grid.filter((g: any) => g.playerIndex >= 0), ...config.grid.filter((g: any) => g.playerIndex < 0)].slice(0, cars);

  const random = dice(seed);
  const net = new modules.loopback.LoopbackNetwork({ delayMs: delay, jitterMs: jitter, loss, seed: seed + 5 });
  const [a, b] = net.pair();
  const host = new Side(game, 0, 1, 1000 / fps[0], 0.2 + Math.max(0, -guestLate) * fps[0], random, options, recorded, options.keepers?.[0]);
  const guest = new Side(game, ahead, 1 + ppm * 1e-6, 1000 / fps[1], 0.7 + Math.max(0, guestLate) * fps[1], random, options, recorded, options.keepers?.[1]);
  // a link that loses everything for a while, and a way there that is longer than the way back
  let losing = false;
  const late: { at: number; send: () => void }[] = [];
  const down = { get open() { return a.open; }, send(channel: string, data: any) {
    if (losing && channel === 'state') return;
    if (uneven > 0) late.push({ at: net.now + uneven, send: () => a.send(channel, data) });
    else a.send(channel, data);
  }, buffered: (channel: string) => a.buffered(channel), set onMessage(fn: any) { a.onMessage = fn; }, set onClose(fn: any) { a.onClose = fn; }, get onClose() { return a.onClose; }, close: () => a.close() };
  const up = { get open() { return b.open; }, send(channel: string, data: any) { if (!losing || channel !== 'state') b.send(channel, data); }, buffered: (channel: string) => b.buffered(channel),
    set onMessage(fn: any) { b.onMessage = fn; }, set onClose(fn: any) { b.onClose = fn; }, get onClose() { return b.onClose; }, close: () => b.close() };

  const { DEFAULT_SETTINGS } = modules.defaults, track = modules.tracks.getLayout(config.layoutId);
  const openGuest = (): void => {
    guest.at(net.now);
    const mail = guest.mailbox(up, net).listen();
    const client = new modules.client.ClientSession(config, track, 1, 1, guest.tape?.link(mail, 0) ?? mail, { corrected: guest.tape && ((...fix: Parameters<Tape['corrected']>) => guest.tape!.corrected(...fix)) });
    guest.play = new Play(game, config, DEFAULT_SETTINGS, { clock: guest.clock, tape: guest.tape, net: { role: 'client', client }, work: guest.work });
    guest.driver = new Driver(guest.play, 0.88);
  };
  const openHost = (): void => {
    host.at(net.now);
    host.play = new Play(game, structuredClone(config), DEFAULT_SETTINGS, {
      clock: host.clock, tape: host.tape, net: { role: 'host', session: 1, players: [{ playerIndex: 1, name: 'NAME-OF-A-PLAYER', transport: host.mailbox(down, net).listen() }] }, work: host.work,
    });
    host.driver = new Driver(host.play, 0.9);
  };
  if (guestLate <= 0) openGuest();
  if (guestLate >= 0) openHost();

  const end = seconds * 1000;
  for (;;) {
    const side = host.next <= guest.next ? host : guest, to = Math.min(side.next, ...late.map((l) => l.at), ...plants.filter((p) => !p.done).map((p) => (p.from ? p.from + p.ms : p.at * 1000)));
    if (to >= end) break;
    net.advance(Math.max(0, to - net.now));
    for (let i = late.length - 1; i >= 0; i--) if (late[i]!.at <= net.now) late.splice(i, 1)[0]!.send();
    for (const p of plants) {
      if (p.done || net.now < p.at * 1000) continue;
      if (p.from === 0) {
        p.from = net.now;
        if (p.what === 'link holds') net.stall(p.ms);
        if (p.what === 'link loses') losing = true;
        if (p.what === 'host upload full') net.setBandwidth(6000, a);
        if (p.what.endsWith('blocked')) (p.what === 'host blocked' ? host : guest).block(net.now, p.ms);
        if (p.what.endsWith('hidden')) (p.what === 'host hidden' ? host : guest).hide(net.now, net.now + p.ms);
        if (p.what === 'host pauses') { host.at(net.now); host.play.session.setPaused(true); }
        // (a stall is one long picture: the side takes it with its next one)
      } else if (net.now >= p.from + p.ms && !p.what.endsWith('stall')) {
        p.done = true;
        if (p.what === 'link loses') losing = false;
        if (p.what === 'host upload full') net.setBandwidth(0, a);
        if (p.what.endsWith('hidden')) (p.what === 'host hidden' ? host : guest).show(net.now);
        if (p.what === 'host pauses') { host.at(net.now); host.play.session.setPaused(false); }
      }
    }
    if (to < side.next) continue;
    if (!side.play) (side === host ? openHost : openGuest)();
    const stalled = side === host ? 'host stall' : 'guest stall';
    side.run(to, () => {
      const plant = plants.find((p) => p.what === stalled && p.from > 0 && !p.done);
      if (!plant) return 0;
      plant.done = true;
      return plant.ms;
    });
  }
  const worlds = [host, guest].map((side) => JSON.stringify(side.play.session.world)) as Pair['worlds'];
  for (const side of [host, guest]) {
    side.at(end);
    side.play.session.dispose();
  }
  return { host: recorded ? host.shelf.file : new Uint8Array(), guest: recorded ? guest.shelf.file : new Uint8Array(), worlds };
}
