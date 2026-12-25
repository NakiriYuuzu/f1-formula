/**
 * The play recorder (?record=1; src/app/record) and its readers (tools/bench/record): a drive replays onto itself, the
 * causes planted in an online race are named, no name gets into a file, and no way of ending a recording loses it.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { driverStyle } from '../src/ai/personality';
import { chunkBytes, fileHead, filePart, FIX_FLAGS, readRecording, Rows, TABLES, type Recording } from '../src/app/record/format';
import { nameless } from '../src/app/record/nameless';
import type { SessionConfig } from '../src/core/types';
import { buildQuickStart } from '../src/meta/sessionBuilder';
import { load, parse } from '../tools/bench/record/file';
import { analyse, report, type Analysis, type Pause } from '../tools/bench/record/online';
import { CAUSE, type PairOptions, type Plant } from '../tools/bench/record/pair';

const TOOLS = resolve(import.meta.dir, '../tools/bench/record');
const dir = mkdtempSync(join(tmpdir(), 'f1-record-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A tool in a process of its own (it puts a stand-in in the place of the HUD). */
function run(...args: string[]): string {
  const { exitCode, stdout, stderr } = Bun.spawnSync(['bun', ...args], { cwd: TOOLS });
  if (exitCode !== 0) throw new Error(stderr.toString());
  return stdout.toString();
}

/** What `code` prints, with the tools and the game at hand. */
const ask = (code: string) => JSON.parse(run('-e', `
  const [{ loadGame }, { load, parse }, { replay }, { drive }, { simulatePair }, { analyse }] = await Promise.all(${JSON.stringify(['game', 'file', 'replay', 'make', 'pair', 'online'].map((name) => join(TOOLS, `${name}.ts`)))}.map((path) => import(path)));
  const game = await loadGame(${JSON.stringify(resolve(TOOLS, '../../..'))});
  ${code}`));

/** Everything in a file as text. */
function textOf(file: Uint8Array): string {
  const text = new TextDecoder('latin1'), view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  let out = '', at = 8;
  while (at < file.length) {
    const bytes = file.subarray(at + 5, at + 5 + view.getUint32(at + 1, true));
    out += text.decode(file[at] === 1 ? gunzipSync(bytes) : bytes);
    at += 5 + bytes.length;
  }
  return out;
}

describe('the file', () => {
  const rows = new Rows(() => { throw new Error('no room'); });
  const row = (seq: number) => ({ at: seq * 10.5, step: seq, peer: 0, out: 1, kind: 2, bytes: 1100, seq, time: seq / 30, queued: 0 });
  const part = (from: number, to: number, notes: object[]) => {
    for (let i = from; i < to; i++) rows.put('message', row(i));
    return filePart(chunkBytes({ ...rows.take(), notes: notes.map((n) => JSON.stringify(n)) }), false);
  };
  const file = Buffer.concat([fileHead({ side: 'host', tables: TABLES }), part(0, 3, [{ e: 'mark', n: 1 }]), part(3, 5, [{ e: 'end' }])]);

  test('comes back as it was written', () => {
    const { header, tables, notes, cut } = readRecording(file, (b) => b);
    expect(header.side).toBe('host');
    expect(tables.message.n).toBe(5);
    expect([...tables.message.at]).toEqual([0, 10.5, 21, 31.5, 42]);
    expect([...tables.message.seq]).toEqual([0, 1, 2, 3, 4]);
    expect(tables.frame.n).toBe(0);
    expect(notes.map((n) => n.e)).toEqual(['mark', 'end']);
    expect(cut).toBe(false);
  });

  test('that was cut off reads up to there', () => {
    const { tables, notes, cut } = readRecording(file.subarray(0, file.length - 7), (b) => b);
    expect(tables.message.n).toBe(3);
    expect(notes.map((n) => n.e)).toEqual(['mark']);
    expect(cut).toBe(true);
  });
});

test('a session is written down without anybody\'s name', () => {
  const { config } = buildQuickStart({ kind: 'race', seed: 1 });
  const mine = 'my-own-driver', team = 'my-own-team';
  const named = structuredClone(config);
  const seat = named.grid.find((g) => g.playerIndex === 0)!, was = { ...seat };
  Object.assign(seat, { driverId: mine, teamId: team });
  Object.assign(named.players[0]!, { driverId: mine, teamId: team });
  named.drivers = [...named.drivers.filter((d) => d.id !== was.driverId), { ...named.drivers.find((d) => d.id === was.driverId)!, id: mine, firstName: 'Somebody', lastName: 'Real', abbr: 'REA', teamId: team }];
  named.teams = named.teams.map((t) => (t.id === was.teamId ? { ...t, id: team, name: 'Real Racing' } : t));
  const out = nameless(named), text = JSON.stringify(out);
  for (const word of [mine, team, 'Somebody', 'Real', 'REA']) expect(text).not.toContain(word);
  // the car is still the same one, in the same place, with the same numbers behind it
  const at = out.grid.findIndex((g) => g.playerIndex === 0);
  expect(out.grid[at]!.driverId).toBe(out.players[0]!.driverId);
  expect(out.teams.find((t) => t.id === out.grid[at]!.teamId)!.rating).toEqual(named.teams.find((t) => t.id === team)!.rating);
  expect(out.seed).toBe(config.seed);
});

/** Every driver and team from a list of the player's own. One driver is in none of the game's lists either, but it has a style for him. */
function ownList(config: SessionConfig): void {
  const drivers = new Map(config.drivers.map((d, i) => [d.id, d.id === config.grid[1]!.driverId ? 'lindblad' : `own-driver-${i}`])), teams = new Map(config.teams.map((t, i) => [t.id, `own-team-${i}`]));
  for (const seat of [...config.grid, ...config.players]) Object.assign(seat, { driverId: drivers.get(seat.driverId), teamId: teams.get(seat.teamId) });
  for (const d of config.drivers) Object.assign(d, { id: drivers.get(d.id), teamId: teams.get(d.teamId), firstName: 'Somebody', lastName: 'Real' });
  for (const t of config.teams) Object.assign(t, { id: teams.get(t.id), name: 'Real Racing', driverIds: t.driverIds.map((id) => drivers.get(id)) });
}

test('a race against drivers of a list of the player\'s own replays onto itself, and names none of them', async () => {
  const file = join(dir, 'own-list.f1rec');
  // (the player starts in the middle of them)
  const { far, states, same } = ask(`
    const { file } = drive(game, { seconds: 40, cars: 12, change: (config) => { (${ownList})(config); config.grid.splice(6, 0, ...config.grid.splice(0, 1)); } });
    await Bun.write(${JSON.stringify(file)}, file);
    const { far, states, same } = replay(game, parse(file));
    console.log(JSON.stringify({ far: Math.max(...far), states, same }));
  `);
  expect(far).toBe(0);
  expect(states).toBeGreaterThan(60);
  expect(same).toBe(states);
  const text = textOf(new Uint8Array(await Bun.file(file).arrayBuffer()));
  for (const word of ['own-driver', 'own-team', 'lindblad', 'Somebody', 'Real']) expect(text).not.toContain(word);
  // each of them still drives in his own manner
  const { config } = buildQuickStart({ kind: 'race', seed: 1 });
  ownList(config);
  expect(nameless(config).drivers.map(driverStyle)).toEqual(config.drivers.map(driverStyle));
}, 120_000);

describe('a drive', () => {
  const file = join(dir, 'drive.f1rec');
  let made = '';
  beforeAll(() => { made = run('make.ts', 'drive', file, '--seconds', '40', '--twice'); }, 120_000);

  test('goes the same way with the recorder as without', () => {
    expect(made).toContain('without the recorder: the same world');
  });

  test('replays onto itself: uneven pictures, pause, flashback, restart and new settings included', () => {
    const { whole, windows, marks, unknown } = JSON.parse(run('drive.ts', file, '--json'));
    expect(whole).toMatchObject({ largest: 0, turned: 0, apartFrom: null, steer: 0, otherSteps: 0 });
    expect(whole.states).toBeGreaterThan(60);
    expect(whole.same).toBe(whole.states);
    expect(windows).toMatchObject({ largest: 0, turned: 0 });
    expect(windows.count).toBeGreaterThan(15);
    expect(marks).toHaveLength(2);
    expect(unknown).toEqual([]);
  }, 120_000);

  test('leaves its path when one press of a steering key is missing', () => {
    // (without a tap of the throttle it is off by some metres only)
    expect(ask(`
      const all = await load(${JSON.stringify(file)});
      const gone = all.notes.findIndex((n) => n.e === 'down' && (n.code === 'KeyA' || n.code === 'KeyD') && n.f > 300);
      console.log(Math.max(...replay(game, { ...all, notes: all.notes.filter((_, i) => i !== gone) }).far));
    `)).toBeGreaterThan(100);
  }, 120_000);

  test('with another car starts from the recorded one in every window, wherever that car had got to', () => {
    // in windows of 1 s it was near the path before, in windows of 2 s further off: what follows a common start must be the same
    const { off, back, shared, same } = ask(`
      const all = await load(${JSON.stringify(file)});
      const config = structuredClone(all.header.config);
      config.players[0].setup.frontWing += 20;
      const [short, long] = [1, 2].map((size) => replay(game, { ...all, header: { ...all.header, config } }, size));
      const back = all.notes.filter((n) => n.what === 'flashback').map((n) => [short, long].some((r) => r.stretches.some((w) => n.s >= w.from && n.s < w.to)));
      const starts = long.stretches.flatMap(({ from, to }) => short.stretches.filter((w) => w.from === from && from > 0).map((w) => [from, Math.min(to, w.to)]));
      const same = starts.filter(([from, to]) => ['x', 'z', 'yaw', 'speed'].every((c) => short.here[c].subarray(from, to).every((v, i) => v === long.here[c][from + i])));
      console.log(JSON.stringify({ off: Math.max(...long.stretches.map((w) => w.far)), back, shared: starts.length, same: same.length }));
    `);
    expect(off).toBeGreaterThan(0.1);
    expect(shared).toBeGreaterThan(10);
    expect(same).toBe(shared);
    // a flashback leads back to where that car had been: no window goes over one
    expect(back).toEqual([false]);
  }, 120_000);
});

describe('an online race', () => {
  const plants = ['host stall@8x300', 'guest stall@12x250', 'link holds@16x400', 'link loses@20x350', 'guest hidden@24x900', 'host pauses@28x700', 'host hidden@32x900'];
  let result: Analysis;
  beforeAll(async () => {
    run('make.ts', 'pair', dir, '--seconds', '36', '--cars', '6', ...plants.flatMap((p) => ['--plant', p]));
    result = analyse(await load(join(dir, 'guest.f1rec')), await load(join(dir, 'host.f1rec')));
  }, 240_000);
  /** what the long pauses that began around this second are said to be */
  const around = (second: number) => [...new Set(result.pauses.filter((p) => p.ms > 120 && Math.abs(p.at / 1000 - second) < 1.2).map((p) => `${p.side} ${p.what}: ${p.cause}`))].sort();

  test('has one clock: 3.7 s apart and 50 ppm faster', () => {
    const { ahead, ppm, bound } = result.clock;
    expect(Math.abs(ahead - 3700)).toBeLessThan(1);
    // (what counts is how far off it is at the end)
    expect(Math.abs(ahead + ppm * 1e-6 * 36_000 - (3700 + 50e-6 * 36_000))).toBeLessThan(1);
    expect(bound).toBeGreaterThan(50);
    expect(bound).toBeLessThan(80);
  });

  test('says of each pause where it came from', () => {
    expect(around(8)).toEqual(['guest arrivals: host frame', 'host arrivals: host frame', 'host picture: host frame']);
    expect(around(12)).toEqual(['guest arrivals: guest frame', 'guest picture: guest frame', 'host arrivals: guest frame']);
    expect(around(16)).toEqual(['guest arrivals: network', 'host arrivals: network']);
    expect(around(20)).toEqual(['guest arrivals: network', 'host arrivals: network']);
    expect(around(24)).toEqual(['guest picture: other', 'host arrivals: other']);
    expect(around(28)).toEqual(['guest arrivals: other', 'host arrivals: other']);
    // (its race goes on, by a slow timer)
    expect(around(32)).toEqual(['guest arrivals: other', 'host picture: other']);
    // … and finds no others of that length: three pauses for a stall, two for the rest, and one for every tick of the slow timer
    expect(result.pauses.filter((p) => p.ms > 120 && p.at < 31_000)).toHaveLength(14);
    expect(result.pauses.filter((p) => p.ms > 120 && Math.abs(p.at / 1000 - 32.5) > 1)).toHaveLength(14);
    for (const { side, ms, at, why } of result.pauses) expect({ side, ms: ms > 50, at: at > 0, why: why.length > 0 }).toEqual({ side, ms: true, at: true, why: true });
    expect(report(result)).toContain('HOST FRAME');
  });

  /** What the reader says of races that went like this. */
  const raced = (races: Partial<PairOptions>[]): Analysis[] => ask(`
    console.log(JSON.stringify(${JSON.stringify(races)}.map((options) => {
      const { host, guest } = simulatePair(game, options);
      return analyse(parse(host), parse(guest));
    })));
  `);

  test('names the page that was blocked, on either side, whether it then draws first or reads first', () => {
    // (what the other side sees of a stop is that long to within the jitter of the link: 60 is over the reader's 50 there too)
    const plants = [60, 150, 1000].flatMap((ms, i): Plant[] => [{ what: 'guest blocked', at: 7 + 4 * i, ms }, { what: 'host blocked', at: 9 + 4 * i, ms }]);
    const race = { seconds: 20, cars: 3, loss: 0, plants }, near = ({ at }: Pause): Plant => plants.reduce((a, b) => (Math.abs(b.at - at / 1000) < Math.abs(a.at - at / 1000) ? b : a));
    for (const { pauses } of raced([{ ...race }, { ...race, catchUp: 8 }, { ...race, catchUp: 14, seed: 2 }, { ...race, catchUp: 25, work: 8 }, { ...race, messagesFirst: true }, { ...race, messagesFirst: true, catchUp: 14, work: 8 }])) {
      // nothing gets lost, so nothing else can have caused a pause; and no stop has two causes
      expect(pauses.filter((p) => p.cause !== CAUSE[near(p).what])).toEqual([]);
      for (const plant of plants) expect(new Set(pauses.filter((p) => near(p) === plant).map((p) => `${p.side} ${p.what}`))).toEqual(new Set(['guest arrivals', 'host arrivals', `${plant.what.split(' ')[0]} picture`]));
    }
  }, 120_000);

  test('names the network when the link held everything back, though a page was busy for a part of that time', () => {
    const [{ pauses }] = raced([{ seconds: 12, cars: 3, loss: 0, work: 8, plants: [{ what: 'link holds', at: 8, ms: 500 }, { what: 'guest blocked', at: 8.1, ms: 200 }] }]) as [Analysis];
    expect(pauses.map((p) => `${p.side} ${p.what}: ${p.cause}`).sort()).toEqual(['guest arrivals: network', 'guest picture: guest frame', 'host arrivals: network']);
  }, 60_000);

  test('counts what was lost, not what was sent before the other side recorded or was on its way when that stopped', () => {
    const races = [[5, 0], [-5, 0], [5, 0.01], [-5, 0.03], [5, 0.1]].map(([guestLate, loss]) => ({ seconds: 30, cars: 3, guestLate, loss: loss! }));
    raced(races).forEach(({ ways }, i) => {
      const { loss } = races[i]!;
      for (const { sent, lost } of [ways.guest, ways.host]) {
        expect(sent).toBeGreaterThan(700);
        // (to within three times the spread of so many throws)
        expect(Math.abs(lost - loss * sent)).toBeLessThanOrEqual(3 * Math.sqrt(loss * (1 - loss) * sent));
      }
    });
  }, 120_000);

  test('says of a host that is always slow that it is the host, not the network', async () => {
    const slow = join(dir, 'slow');
    run('make.ts', 'pair', slow, '--seconds', '12', '--cars', '3', '--fps', '18,60', '--plant', 'link holds@8x250');
    const { pauses } = analyse(await load(join(slow, 'host.f1rec')), await load(join(slow, 'guest.f1rec')));
    const said = (cause: string) => pauses.filter((p) => p.side === 'guest' && p.cause === cause);
    expect(said('host frame').length).toBeGreaterThan(150);
    expect(said('network').map((p) => Math.round(p.at / 1000))).toEqual([8]);
    expect(said('other')).toEqual([]);
  }, 60_000);

  test('passes on what the browsers said of the link and the graphics card', async () => {
    const [host, guest] = await Promise.all(['host', 'guest'].map((side) => load(join(dir, `${side}.f1rec`)))) as [Recording, Recording];
    guest.notes.push({ e: 'link', f: 0, s: 0, t: guest.header.at as number, peer: 0, rttMs: 128.4, route: 'direct' });
    // (a second after the host's stall)
    host.notes.push({ e: 'view', f: 0, s: 0, t: (host.header.at as number) + 9000, gpuMs: 14.2, building: true });
    // (as if it had all been behind the safety car, and the largest correction had come with a contact)
    const { flags, at, dx, dz } = guest.tables.fix, sizes = Array.from(dx, (x, i) => Math.hypot(x, dz[i]!)), largest = sizes.indexOf(Math.max(...sizes));
    flags.fill(FIX_FLAGS.neutral);
    guest.notes.push({ e: 'event', f: 0, s: 0, t: at[largest]! + 20, type: 'collision', carId: guest.header.session.carId, otherCarId: null });
    const said = analyse(host, guest), text = report(said), { over, neutral, contact } = said.fixes;
    expect(neutral).toBe(over);
    expect(contact).toBeGreaterThan(0);
    expect(contact).toBeLessThan(over);
    expect(text).toContain('link at the start: 128 ms there and back, direct');
    expect(text).toContain('the graphics card took 14.2 ms for one (at most 14.2)');
    expect(text).toMatch(/host's picture +HOST FRAME .*changed picture settings were being prepared/);
  });

  test('counts cars that jump on a screen, not pictures that come late', () => {
    // nobody corrects the host's own car (only a contact moves it like that); the guest's was driven by the host while its page was hidden
    const { host, guest } = result.jumps;
    expect(guest.own.largest).toBeGreaterThan(5);
    expect(guest.own.largest).toBeCloseTo(result.fixes.largest, 0);
    expect(host.own.largest).toBeLessThan(1);
    for (const { largest } of [host.rival, guest.rival]) expect(largest).toBeLessThan(5);
  });

  test('leaves no name in the files, though names passed over the link', async () => {
    for (const side of ['host', 'guest']) {
      const file = new Uint8Array(await Bun.file(join(dir, `${side}.f1rec`)).arrayBuffer()), text = textOf(file);
      expect(text).toContain('"places"');
      expect(text).not.toContain('NAME-OF');
      expect(parse(file).header.config.drivers[0]).toMatchObject({ firstName: 'Driver', lastName: '1' });
    }
  });
});
