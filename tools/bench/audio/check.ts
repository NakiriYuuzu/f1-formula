/**
 * The meter against the standards' own test signals: the tones that EBU Tech 3341 and 3342 define, made here from their
 * tables, and the compliance files of Report ITU-R BS.2217 when a directory with them is given. The compressor against
 * a real Chrome.
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { OfflineAudioContext } from 'node-web-audio-api';
import { loudness, loudnessCurve, truePeak } from './meter';
import { compressorNode, loadCompressor } from './stage';
import { readWav } from './wav';

const RATE = 48000;
let failed = 0;
function expect(name: string, got: number, wanted: number, over = 0.1, under = over): void {
  const ok = got === wanted || (got <= wanted + over + 1e-9 && got >= wanted - under - 1e-9);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name.padEnd(58)} ${got.toFixed(2).padStart(8)}  wanted ${wanted.toFixed(1)}`);
}

/** Stereo sine in parts of [seconds, dBFS], without a jump in phase. */
function tones(parts: readonly (readonly [number, number])[], hz = 1000): Float32Array[] {
  const samples = new Float32Array(parts.reduce((n, [seconds]) => n + Math.round(seconds * RATE), 0));
  let i = 0;
  for (const [seconds, level] of parts) {
    const amplitude = 10 ** (level / 20);
    for (const end = i + Math.round(seconds * RATE); i < end; i++) samples[i] = amplitude * Math.sin((2 * Math.PI * hz * i) / RATE);
  }
  return [samples, samples];
}
const times = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i));
const SILENCE = -Infinity;

for (const level of [-23, -33]) {
  const m = loudness(tones([[20, level]]));
  for (const key of ['integrated', 'shortTerm', 'momentary'] as const) expect(`3341 case ${level === -23 ? 1 : 2}: 1 kHz at ${level} dBFS, ${key}`, m[key], level);
}
const integrated = (name: string, parts: [number, number][]): void => expect(`3341 ${name}, integrated`, loudness(tones(parts)).integrated, -23);
integrated('case 3: -36, -23, -36 dBFS', [[10, -36], [60, -23], [10, -36]]);
integrated('case 4: -72, -36, -23, -36, -72 dBFS', [[10, -72], [10, -36], [60, -23], [10, -36], [10, -72]]);
integrated('case 5: -26, -20, -26 dBFS', [[20, -26], [20.1, -20], [20, -26]]);

/** The value furthest from `wanted`. */
const worst = (values: readonly number[], wanted: number): number => values.reduce((a, b) => (Math.abs(b - wanted) > Math.abs(a - wanted) ? b : a));
expect('3341 case 9: short-term, constant after 3 s', worst(loudnessCurve(tones(times(5, () => [[1.34, -20], [1.66, -30]] as const).flat()), 3), -23), -23);
expect('3341 case 10: highest short-term of 20 late starts', worst(times(20, (i) => loudness(tones([[i * 0.15, SILENCE], [3, -23], [1, SILENCE]])).shortTerm), -23), -23);
expect('3341 case 12: momentary, constant after 1 s', worst(loudnessCurve(tones(times(25, () => [[0.18, -20], [0.22, -30]] as const).flat()), 0.4).slice(60), -23), -23);
expect('3341 case 13: highest momentary of 20 late starts', worst(times(20, (i) => loudness(tones([[i * 0.02, SILENCE], [0.4, -23], [1, SILENCE]])).momentary), -23), -23);

/** Tapered sine of one second. */
function steady(divisor: number, amplitude: number, degrees: number): Float32Array[] {
  const samples = Float32Array.from({ length: RATE }, (_, i) => amplitude * Math.min(1, i / 480, (RATE - i) / 480) * Math.sin((2 * Math.PI * i) / divisor + (degrees * Math.PI) / 180));
  return [samples, samples];
}
for (const [number, divisor, amplitude, degrees, wanted] of [[15, 4, 0.5, 0, -6], [16, 4, 0.5, 45, -6], [17, 6, 0.5, 60, -6], [18, 8, 0.5, 67.5, -6], [19, 4, 1.41, 45, 3]] as const) {
  expect(`3341 case ${number}: fs/${divisor}, ${amplitude} FFS, ${degrees} degrees, true peak`, truePeak(steady(divisor, amplitude, degrees)), wanted, 0.2, 0.4);
}
// Cases 20 to 23: a tone at fs/6 with one period of fs/4 at full scale in it, made at four times the rate, filtered and thinned out.
const fine = new Float64Array(4 * RATE);
for (let i = 0, phase = 0, middle = Math.round((fine.length / 2) / 24) * 24; i < fine.length; i++) {
  const loud = i >= middle && i < middle + 16;
  fine[i] = (loud ? 1 : 0.5) * Math.min(1, i / 1920, (fine.length - i) / 1920) * Math.sin(phase);
  phase += (2 * Math.PI) / (loud ? 16 : 24);
}
const TAPS = 255;
const lowpass = times(TAPS, (i) => {
  const n = i - (TAPS - 1) / 2, x = (Math.PI * n) / 4;
  return ((n === 0 ? 1 : Math.sin(x) / x) / 4) * (0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (TAPS - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (TAPS - 1)));
});
for (const offset of [0, 1, 2, 3]) {
  const samples = Float32Array.from({ length: RATE - 64 }, (_, i) => lowpass.reduce((sum, k, j) => sum + k * (fine[4 * i + offset + j] ?? 0), 0));
  expect(`3341 case ${20 + offset}: a loud period between the samples, true peak`, truePeak([samples, samples]), 0, 0.2, 0.4);
}

for (const [number, parts, wanted] of [[1, [-20, -30], 10], [2, [-20, -15], 5], [3, [-40, -20], 20], [4, [-50, -35, -20, -35, -50], 15]] as const) {
  expect(`3342 case ${number}: ${parts.join(', ')} dBFS, loudness range`, loudness(tones(parts.map((level) => [20, level] as const))).range, wanted, 1);
}

// A triangle through a compressor, 500 samples of it summed, is how web pages take the fingerprint of a browser. Chrome's
// values are published: fingerprint.com/blog/audio-fingerprinting, and the same for 10 kHz with the settings of its library.
for (const [hz, release, wanted] of [[1000, 0.2, 101.4565], [10000, 0.25, 124.0435]] as const) {
  const ctx = new OfflineAudioContext(1, 5000, 44100);
  await loadCompressor(ctx);
  const tone = ctx.createBufferSource(), compressor = compressorNode(ctx, 'browser') as unknown as DynamicsCompressorNode;
  // Chrome's triangle: the odd partials under half the rate
  const wave = new Float32Array(5000);
  for (let n = 1, sign = 8 / Math.PI ** 2; n * hz < 22050; n += 2, sign = -sign) wave.forEach((x, i) => void (wave[i] = x + (sign * Math.sin((2 * Math.PI * hz * n * i) / 44100)) / n ** 2));
  const buffer = ctx.createBuffer(1, wave.length, 44100);
  buffer.copyToChannel(wave, 0);
  tone.buffer = buffer;
  for (const [name, value] of Object.entries({ threshold: -50, knee: 40, ratio: 12, attack: 0, release })) (compressor[name as 'threshold'] as AudioParam).value = value;
  tone.connect(compressor as never).connect(ctx.destination);
  tone.start(0);
  const samples = (await ctx.startRendering()).getChannelData(0).slice(4500, 5000);
  expect(`compressor: Chrome's audio fingerprint, ${hz} Hz`, samples.reduce((sum, x) => sum + Math.abs(x), 0), wanted, 0.1);
}

const dir = process.argv[2];
if (dir) {
  // the names carry the loudness; only the two gate tests need the table of the report
  const TABLE: Record<string, number> = { AbsGateTest: -69.5, RelGateTest: -10 };
  for (const file of readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => /\.wav$/i.test(f)).sort()) {
    const named = /(\d\d)_?LKFS/i.exec(file), gate = Object.keys(TABLE).find((key) => file.includes(key));
    const { channels, rate } = readWav(join(dir, file));
    if (rate !== RATE || channels.length > 2) { console.log(`     ${file}: ${channels.length} channels at ${rate} Hz, not measured`); continue; }
    expect(`BS.2217 ${file.split('/').at(-1)}`, loudness(channels).integrated, gate ? TABLE[gate] : -Number(named![1]));
  }
} else console.log('Pass a directory with the files of Report ITU-R BS.2217 to check against them too (see README.md).');
console.log(failed ? `FAIL: ${failed}` : 'The meter agrees with every signal, the compressor with Chrome.');
process.exit(failed ? 1 : 0);
