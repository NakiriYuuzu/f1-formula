/** One original piece as the game plays it: sound files, a picture, and the numbers that say whether it is fit to ship. See README.md. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { INSTRUMENTS, Rig } from '../../../src/audio/musicInstruments';
import { STEPS_PER_BAR } from '../../../src/audio/musicScore';
import type { GameEvent } from '../../../src/core/types';
import { average, BANDS, cover, loudness, seams, spectra, tilt, toDb, truePeak, width, type Seam } from './meter';
import { picture } from './picture';
import { digits as f, driving, inDir, listen, OFF, part, save, score, ship, slug, START } from './piece';
import { drive, type Moment } from './race';

// ───────────────────────────── on paper ─────────────────────────────

const steps = Array.from({ length: score.totalSteps }, (_, step) => score.at(step));
const moods = score.follows ? ([undefined, 'alone', 'fight', 'neutral', 'lastLaps', 'finish'] as const) : [undefined];
const missing = moods.flatMap((mood) => steps.flatMap((_, step) => score.at(step, mood))).find((e) => !score.instruments?.[e.voice] && !INSTRUMENTS[e.voice]);
assert(!missing, `No instrument plays '${missing?.voice}'`);
const bar = STEPS_PER_BAR * score.stepSeconds, bars = score.totalSteps / STEPS_PER_BAR, pass = bars * bar;
/** what each voice plays in each bar, and how much of that it has played before */
const patterns = Array.from({ length: bars }, (_, b) => {
  const byVoice: Record<string, unknown[]> = {};
  steps.slice(b * STEPS_PER_BAR, (b + 1) * STEPS_PER_BAR).forEach((events, k) => events.forEach((e) => (byVoice[e.voice] ??= []).push([k, e.notes, e.dur])));
  return Object.entries(byVoice).map((entry) => JSON.stringify(entry));
}).flat();
const repeated = 1 - new Set(patterns).size / patterns.length;

/** a pass and four bars more: the loop is in it */
const long = START + pass + 4 * bar;

// ───────────────────────────── what it costs ─────────────────────────────

/** what a thousand million instructions of Slipstream take on a quiet M2 Pro (ms) */
const MS_PER_BILLION = 102;
/** Of a run of its own. CPU time swings by more than two with the load of the machine, this count by a hundredth. */
function instructions(what: 'piece' | 'silence'): number {
  const { stderr } = spawnSync('/usr/bin/time', ['-l', process.execPath, ...process.execArgv, ...process.argv.slice(1)], { env: { ...process.env, COUNTED: what }, encoding: 'utf8' });
  const count = /(\d+) +instructions retired/.exec(stderr)?.[1];
  assert(count, stderr);
  return Number(count);
}
if (process.env.COUNTED) {
  await listen(long, { settings: process.env.COUNTED === 'silence' ? OFF : {}, compressor: 'none' });
  process.exit(0);
}

// ───────────────────────────── played ─────────────────────────────

let dropped = 0, most = 0, sourceSeconds = 0, playing = 0;
const { play, keep } = Rig.prototype;
Rig.prototype.play = function (e, t) {
  playing = t;
  const sounds = play.call(this, e, t);
  if (!sounds) dropped++;
  most = Math.max(most, this.voiceCount);
  return sounds;
};
Rig.prototype.keep = function (nodes, sources, end) {
  sourceSeconds += sources.length * (end - playing);
  keep.call(this, nodes, sources, end);
};

const heard = await listen(long);
const voices = { dropped, most, sources: sourceSeconds / long };
save(slug, heard);
const begins = score.layout.map((s) => START + s.startBar * bar);
picture(inDir(`${slug}.png`), heard.channels, [...begins, START + pass]);
const once = part(heard.channels, START, START + pass), whole = loudness(once), spectrum = average(spectra(once));

const share = (bands: Float64Array, from: number, to = bands.length): number => toDb(bands.slice(from, to).reduce((a, b) => a + b, 0) / bands.reduce((a, b) => a + b, 0));
const sections = score.layout.map(({ name: section, startBar, bars: length }) => {
  const sound = part(heard.channels, START + startBar * bar, START + (startBar + length) * bar), bands = average(spectra(sound));
  return { section, bars: length, loudness: loudness(sound).integrated, low: share(bands, 0, 5), middle: share(bands, 5, 16), high: share(bands, 16), width: width(sound) };
});

const [loop, ...lines] = seams(heard.channels, Array.from({ length: bars }, (_, b) => START + (b + 1) * bar), bar).reverse();
const largest = (key: keyof Seam): number => Math.max(...lines.map((s) => Math.abs(s[key])));

// ───────────────────────────── before it ships: all volumes at full, and under a race ─────────────────────────────

const RACE_SECONDS = 40;
/** the car that is listened to: tenth on the grid */
const LISTENER = 9;
/** the signals of the race, one a second */
const SIGNALS = [
  { type: 'raceControl', mode: 'sc', previous: 'green' }, { type: 'raceControl', mode: 'green', previous: 'scEnding' }, { type: 'raceControl', mode: 'red', previous: 'green' },
  { type: 'blueFlag', carId: LISTENER }, { type: 'controlWarning', carId: LISTENER }, { type: 'chequered' }, { type: 'lightsOn', count: 1 },
] as unknown as GameEvent[];

/** `dry`: the piece before the compressor */
async function underRace(dry: readonly Float32Array[]) {
  const moments: Moment[] = [];
  for (const { time, keep } of drive({ layoutId: 'silverstone', laps: 5, seed: 20251 })) {
    if (time >= 45) moments.push(keep());
    if (moments.length === RACE_SECONDS * 60) break;
  }
  const race = driving(moments, LISTENER);
  save(`${slug}-in-race`, await listen(RACE_SECONDS, race));
  // Before the compressor, which turns everything down alike. The music at its level in the race.
  const engine = await listen(RACE_SECONDS, { ...race, settings: OFF, compressor: 'none' });
  let next = 0;
  const signals = await listen(SIGNALS.length + 1, { settings: OFF, compressor: 'none', frame: (audio, _, now) => { if (now >= next + 0.5 && next < SIGNALS.length) audio.handleEvents([SIGNALS[next++]], [LISTENER]); } });
  const music = part(dry, START, START + pass).map((c) => c.map((x) => x * 0.35));
  const [cars, notes, beeps] = [engine.channels, music, signals.channels].map(spectra);
  const during = (n: number): Float64Array => notes[n % notes.length];
  const loudest = Math.max(...beeps.flatMap((s) => [...s])), clear = beeps.filter((s) => Math.max(...s) > loudest * 1e-3);
  const beepsUnder = (others: (n: number) => Float64Array): number => cover(clear.flatMap((s) => Array.from({ length: 50 }, (_, i) => [s, others(i * Math.floor(cars.length / 50))] as const)));
  return {
    below: loudness(engine.channels).integrated - loudness(music).integrated,
    engineCovered: cover(cars.map((s, n) => [s, during(n)] as const)),
    musicCovered: cover(cars.map((s, n) => [during(n), s] as const)),
    signalsCovered: { byEngine: beepsUnder((n) => cars[n]), byBoth: beepsUnder((n) => cars[n].map((p, b) => p + during(n)[b])) },
    // the median band by band: what a band has most of the time
    engineSpectrum: BANDS.map((_, b) => toDb(cars.map((s) => s[b]).sort((x, y) => x - y)[cars.length >> 1])),
    musicSpectrum: BANDS.map((_, b) => toDb(notes.map((s) => s[b]).sort((x, y) => x - y)[notes.length >> 1])),
  };
}
const full = ship ? await listen(long, { settings: { masterVolume: 1, musicVolume: 1 } }) : null;
const dry = ship ? await listen(long, { compressor: 'none' }) : null;
const race = dry && score.scene === 'race' ? await underRace(dry.channels) : null;

// ───────────────────────────── the verdict ─────────────────────────────

const result = {
  title: score.title, scene: score.scene, bpm: score.bpm, bars, seconds: pass, gzipped: Number(process.env.SCORE_BYTES),
  loudness: whole, peak: truePeak(heard.channels), full: full && { peak: truePeak(full.channels), loudness: loudness(full.channels).integrated },
  width: width(once), monoLoss: whole.integrated - loudness([once[0].map((x, i) => (x + once[1][i]) / Math.SQRT2)]).integrated,
  tilt: tilt(spectrum), low: share(spectrum, 0, 5), sections, repeated,
  loop: { ...loop, others: { step: largest('step'), spectrum: largest('spectrum'), loudness: largest('loudness') } },
  voices, race,
  // every call at the least of three times
  cost: full && dry && { cpu: ((instructions('piece') - instructions('silence')) / long) * 1e-9 * MS_PER_BILLION, longest: Math.max(...heard.calls.map((ms, n) => Math.min(ms, full.calls[n], dry.calls[n]))) },
  spectrum: [...spectrum].map(toDb),
};
writeFileSync(inDir(`${slug}.json`), `${JSON.stringify(result, null, 1)}\n`);

let misses = 0;
const row = (what: string, value: string, target = '', ok = true): void => {
  if (!ok) misses++;
  console.log(`${ok ? ' ' : '!'} ${what.padEnd(36)} ${value.padEnd(26)} ${target}`);
};
const within = (x: number, low: number, high: number): boolean => x >= low && x <= high;
console.log(`${score.title}: ${score.scene}, ${score.bpm} BPM, ${bars} bars, ${f(pass)} s, ${f(result.gzipped / 1024)} KB`);
row('loudness, default volumes', `${f(whole.integrated)} LUFS`, '-21.5 +-1 (Score.level)', within(whole.integrated, -22.5, -20.5));
row('loudest 3 s, range', `${f(whole.shortTerm)} LUFS, ${f(whole.range)} LU`, 'range 4 to 10', within(whole.range, 4, 10));
row('width: sides under the middle', `${f(result.width)} dB`, '-14 to -4', within(result.width, -14, -4));
row('lost in mono', `${f(result.monoLoss)} LU`, 'under 1.5', result.monoLoss < 1.5);
row('spectrum, 100 Hz to 4 kHz', `${f(result.tilt)} dB/octave`, '-5 +-1.5', within(result.tilt, -6.5, -3.5));
row('share of what is under 125 Hz', `${f(result.low)} dB`, '-6 to -1.5', within(result.low, -6, -1.5));
row('heard before (voice by bar)', `${f(100 * repeated, 0)} %`, 'under 60', repeated < 0.6);
row('loop: step, spectrum, loudness', `${f(loop.step, 3)}, ${f(loop.spectrum)} dB, ${f(loop.loudness)} LU`, `the other bar lines: ${f(result.loop.others.step, 3)}, ${f(result.loop.others.spectrum)}, ${f(result.loop.others.loudness)}`,
  loop.step <= result.loop.others.step && loop.spectrum <= result.loop.others.spectrum && Math.abs(loop.loudness) <= result.loop.others.loudness);
row('notes dropped, voices at once', `${voices.dropped}, up to ${voices.most}`, '0, up to 40', voices.dropped === 0 && voices.most <= 40);
row('sources that sound, on average', f(voices.sources), 'under 45', voices.sources < 45);
if (result.full) row('all volumes at full', `${f(result.full.peak)} dBTP, ${f(result.full.loudness)} LUFS`, 'peak under -1', result.full.peak < -1);
if (result.cost) {
  row('CPU for a second of music', `${f(result.cost.cpu, 0)} ms`, 'under 60', result.cost.cpu < 60);
  row('longest single call once it plays', `${f(result.cost.longest)} ms`, 'under 8', result.cost.longest < 8);
}
if (race) {
  row('in a race: under the engine', `${f(race.below)} LU`);
  row('covered: engine, the music itself', `${f(100 * race.engineCovered, 0)} %, ${f(100 * race.musicCovered, 0)} %`, 'engine under 10', race.engineCovered < 0.1);
  row('covered: signals, without, with it', `${f(100 * race.signalsCovered.byEngine, 0)} %, ${f(100 * race.signalsCovered.byBoth, 0)} %`, 'up to 3 more', race.signalsCovered.byBoth - race.signalsCovered.byEngine < 0.03);
}
console.log('  section      bars   LUFS   <125 Hz  -1.6 kHz    above   width (dB)');
for (const s of sections) console.log(`  ${s.section.padEnd(12)} ${String(s.bars).padStart(4)} ${[s.loudness, s.low, s.middle, s.high, s.width].map((x) => f(x).padStart(8)).join(' ')}`);
console.log(ship ? (misses ? `${misses} off target` : 'Fit to ship.') : 'Not measured without --ship: full volume, CPU, the race.');
process.exit(0);
