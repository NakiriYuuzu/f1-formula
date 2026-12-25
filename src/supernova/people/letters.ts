/** The three letters of a team and the number of its car as they are sewn on suits and printed on helmets: a picture made here, for 36 kits at most: 24 drivers and 12 crews. */
import { GLYPHS } from '../glyphs';

/** Kits in a row of the picture. The upper half of a cell holds the letters, the lower the number. */
export const CELLS = 6;
/** Half the width of a stroke, and the margin that goes with it. */
const PEN = .62;

/** One byte for each texel: 0 cloth, 255 thread, the edge as wide as a texel. */
export function letters(names: readonly { name?: string; number?: string }[], size: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(size * size), cell = size / CELLS;
  const write = (text: string, left: number, top: number) => {
    const all = [...text.toUpperCase()].filter(sign => GLYPHS[sign]).slice(0, 4), step = 6.4, wide = all.length * step - step + 4, k = Math.min(cell * .92 / (wide + 2 * PEN), cell * .43 / (6 + 2 * PEN)), x0 = left + (cell - wide * k) / 2, y0 = top + (cell / 2 - 6 * k) / 2;
    all.forEach((sign, i) => {
      for (const stroke of GLYPHS[sign].split('/')) {
        const at = stroke.split(' ').map(Number);
        for (let j = 0; j + 3 < at.length; j += 2) {
          const ax = x0 + (at[j] + i * step) * k, ay = y0 + at[j + 1] * k, bx = x0 + (at[j + 2] + i * step) * k, by = y0 + at[j + 3] * k, pen = PEN * k, dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy || 1;
          for (let y = Math.max(0, Math.floor(Math.min(ay, by) - pen - 1)); y <= Math.min(size - 1, Math.max(ay, by) + pen + 1); y++) for (let x = Math.max(0, Math.floor(Math.min(ax, bx) - pen - 1)); x <= Math.min(size - 1, Math.max(ax, bx) + pen + 1); x++) {
            const t = Math.max(0, Math.min(1, ((x + .5 - ax) * dx + (y + .5 - ay) * dy) / l)), d = Math.hypot(x + .5 - ax - t * dx, y + .5 - ay - t * dy);
            out[y * size + x] = Math.max(out[y * size + x], Math.round(255 * Math.max(0, Math.min(1, pen - d + .5))));
          }
        }
      }
    });
  };
  names.slice(0, CELLS * CELLS).forEach(({ name = '', number = '' }, i) => { const x = i % CELLS * cell, y = Math.floor(i / CELLS) * cell; write(name, x, y); write(number, x, y + cell / 2); });
  return out;
}