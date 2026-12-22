// bun tools/supernova/lines.ts <file>: every centre line in survey metres, for the Python importers.
import { buildLayout, circuits } from '../../src/supernova/circuit/catalog';

const round = (a: ArrayLike<number>) => Array.from(a, v => Math.round(v * 100) / 100);
const lines = Object.fromEntries(circuits.map(({ id }) => {
  const t = buildLayout(id);
  return [id, { x: round(t.px), z: round(t.pz), y: round(t.py), length: t.length }];
}));
await Bun.write(process.argv[2], JSON.stringify(lines));
