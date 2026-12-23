/** The bumps of the road (track/roughness.ts): their spectrum, their place, and that everybody gets the same ones. */
import { afterAll, describe, expect, test } from 'bun:test';
import { circuits } from '../src/supernova/circuit/catalog';
import { installSeasonTracks } from '../src/supernova/seasonTracks';
import { REAL_TRACK_DEFS, getLayout, setRealTrackDefs } from '../src/data/tracks';
import { buildTrack } from '../src/track/track';
import { bumpAt, roughnessOf } from '../src/track/roughness';

const previousDefs = [...REAL_TRACK_DEFS], previousPractice = [...circuits];
installSeasonTracks();
afterAll(() => {
  setRealTrackDefs(previousDefs);
  circuits.splice(0, circuits.length, ...previousPractice);
});

const COUNT = 4096, STEP = 0.5;
const along = (id: string, lateral: number) => Float64Array.from({ length: COUNT }, (_, i) => bumpAt(getLayout(id), i * STEP, lateral));
/** Between two wave numbers (1/m): the density G(n0) in 1e-6 m3 of a line, taken back along the slope of ISO 8608, and its coherence with another. */
function spectrum(a: Float64Array, b: Float64Array, from: number, to: number) {
  let own = 0, both = 0, one = 0, two = 0, n = 0;
  for (let k = Math.ceil(from * COUNT * STEP); k <= to * COUNT * STEP; k++, n++) {
    let ar = 0, ai = 0, br = 0, bi = 0;
    for (let i = 0; i < COUNT; i++) {
      const c = Math.cos((2 * Math.PI * k * i) / COUNT), s = Math.sin((2 * Math.PI * k * i) / COUNT);
      ar += a[i] * c; ai += a[i] * s; br += b[i] * c; bi += b[i] * s;
    }
    own += ((ar * ar + ai * ai) * 2 * STEP / COUNT) * (k / (COUNT * STEP) / 0.1) ** 2;
    both += ar * br + ai * bi; one += ar * ar + ai * ai; two += br * br + bi * bi;
  }
  return { density: (own / n) * 1e6, coherence: both / Math.sqrt(one * two) };
}

describe('road bumps', () => {
  test('the spectrum is that of ISO 8608 in the class of the circuit, from waves of 20 m to waves of 3 m', () => {
    for (const id of ['spa', 'cota', 'silverstone']) {
      const line = along(id, -0.8);
      for (const [from, to] of [[0.05, 0.1], [0.1, 0.2], [0.2, 0.35]] as const) {
        const { density } = spectrum(line, line, from, to);
        expect(density / roughnessOf(id)).toBeGreaterThan(0.6);
        expect(density / roughnessOf(id)).toBeLessThan(1.5);
      }
      expect(Math.max(...line.map(Math.abs))).toBeLessThan(0.05);
    }
    expect(roughnessOf('cota')).toBeGreaterThan(2 * roughnessOf('spa'));
  });

  test('the wheel tracks of a car share the long waves and not the short ones', () => {
    const left = along('spa', -0.8), right = along('spa', 0.8);
    expect(spectrum(left, right, 0.02, 0.05).coherence).toBeGreaterThan(0.9);
    expect(spectrum(left, right, 0.2, 0.4).coherence).toBeLessThan(0.75);
  });

  test('the same place has the same height: in a second session, a lap later, and driven the other way round', () => {
    const track = getLayout('zandvoort'), again = buildTrack(track.def), back = buildTrack(track.def, { reverse: true });
    for (const [s, lateral] of [[12.3, 0.4], [1234.5, -3.2], [track.length - 0.1, 6]] as const) {
      expect(bumpAt(again, s, lateral)).toBe(bumpAt(track, s, lateral));
      expect(bumpAt(track, s + track.length, lateral)).toBeCloseTo(bumpAt(track, s, lateral), 9);
      expect(bumpAt(back, back.length - s, -lateral)).toBeCloseTo(bumpAt(track, s, lateral), 6);
    }
    // (without a step where the lap closes or a lane ends)
    expect(Math.abs(bumpAt(track, track.length - 0.01, 0) - bumpAt(track, 0.01, 0))).toBeLessThan(0.001);
    expect(Math.abs(bumpAt(track, 500, 1.5999) - bumpAt(track, 500, 1.6001))).toBeLessThan(1e-5);
  });
});
