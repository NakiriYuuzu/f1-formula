import { expect, test } from 'bun:test';
import { statSync } from 'node:fs';
import { buildLayout } from '../src/supernova/circuit/catalog';
import { tyreWork } from '../src/supernova/circuit/trackside';
import { asphaltOf, lapMap } from '../src/supernova/render/lapMap';

const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;

for (const id of ['silverstone', 'spa', 'monaco']) {
  test(`${id}: rubber lies along the racing line, most of it where the tyres work, and dust beside it`, () => {
    const t = buildLayout(id), { width, height, data } = lapMap(t), work = tyreWork(t);
    const texel = (s: number, lateral: number, channel: number) => {
      const row = Math.floor(s / t.length * height) % height, half = t.halfWidth[Math.floor(s / t.spacing) % t.count];
      return data[4 * (row * width + Math.min(width - 1, Math.max(0, Math.floor((lateral / half + 1) / 2 * width)))) + channel];
    };
    const line = [...t.racingLine.keys()], samples = (channel: number, off: number, of = line) => mean(of.map(i => {
      const side = t.racingLine[i] > 0 ? -1 : 1;
      return texel(t.s[i], t.racingLine[i] + side * off, channel);
    }));
    expect(samples(0, .8)).toBeGreaterThan(3 * samples(0, 4.5));
    expect(samples(1, 4.5)).toBeGreaterThan(5 * samples(1, .8) + 20);
    const hard = line.filter(i => work[i] > .7), easy = line.filter(i => work[i] < .1);
    expect(samples(0, .8, hard)).toBeGreaterThan(1.3 * samples(0, .8, easy));
    // The lap closes: its last row is as like its first as any two rows are.
    const apart = (a: number, b: number, channel: number) => mean(Array.from({ length: width }, (_, u) => Math.abs(data[4 * (a * width + u) + channel] - data[4 * (b * width + u) + channel])));
    for (const channel of [0, 1, 2]) expect(apart(0, height - 1, channel)).toBeLessThan(4);
  });
}

test('asphalt gets paler as it ages, within the published albedo', () => {
  const tar = (id: string) => asphaltOf(buildLayout(id)).tar;
  expect(tar('las-vegas')).toBeLessThan(tar('silverstone'));
  expect(tar('silverstone')).toBeLessThan(tar('bahrain'));
  expect(tar('las-vegas')).toBeGreaterThanOrEqual(.05);
  expect(tar('bahrain')).toBeLessThan(.15);
});

test('the scans of the road stay within 14 MB', () => {
  const bytes = ['road/worn', 'road/laid', 'road/gravel', 'road/concrete', 'asphalt'].map(name => statSync(new URL(`../public/supernova/${name}.jpg`, import.meta.url)).size);
  expect(bytes.reduce((sum, size) => sum + size)).toBeLessThan(14e6);
});
