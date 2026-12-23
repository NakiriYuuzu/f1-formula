/** The three letters of a team and the number of its car as they are sewn on suits and printed on helmets: a picture made here, for 25 kits at most. */

/** Strokes in a box 4 wide and 6 high, y down. */
const GLYPHS: Record<string, string> = {
  A: '0 6 0 1.5 1.5 0 2.5 0 4 1.5 4 6/0 3.8 4 3.8', B: '0 0 0 6 3 6 4 5 4 4 3 3 0 3/0 0 2.8 0 3.7 .9 3.7 2.1 3 3', C: '4 1.3 2.8 0 1.2 0 0 1.3 0 4.7 1.2 6 2.8 6 4 4.7', D: '0 0 0 6 2.6 6 4 4.6 4 1.4 2.6 0 0 0', E: '4 0 0 0 0 6 4 6/0 3 3.2 3',
  F: '4 0 0 0 0 6/0 3 3.2 3', G: '4 1.3 2.8 0 1.2 0 0 1.3 0 4.7 1.2 6 2.8 6 4 4.7 4 3.2 2.3 3.2', H: '0 0 0 6/4 0 4 6/0 3 4 3', I: '2 0 2 6', J: '4 0 4 4.7 2.8 6 1.2 6 0 4.7', K: '0 0 0 6/4 0 0 3.4/1.3 2.4 4 6', L: '0 0 0 6 4 6', M: '0 6 0 0 2 3 4 0 4 6',
  N: '0 6 0 0 4 6 4 0', O: '1.3 0 2.7 0 4 1.3 4 4.7 2.7 6 1.3 6 0 4.7 0 1.3 1.3 0', P: '0 6 0 0 2.8 0 4 1.1 4 2.3 2.8 3.4 0 3.4', Q: '1.3 0 2.7 0 4 1.3 4 4.7 2.7 6 1.3 6 0 4.7 0 1.3 1.3 0/2.4 4.2 4.2 6.3', R: '0 6 0 0 2.8 0 4 1.1 4 2.3 2.8 3.4 0 3.4/2 3.4 4 6',
  S: '4 1.2 2.8 0 1.2 0 0 1.1 0 1.9 1 2.9 3 3.1 4 4.1 4 4.9 2.8 6 1.2 6 0 4.8', T: '0 0 4 0/2 0 2 6', U: '0 0 0 4.7 1.3 6 2.7 6 4 4.7 4 0', V: '0 0 2 6 4 0', W: '0 0 .9 6 2 2.6 3.1 6 4 0', X: '0 0 4 6/4 0 0 6', Y: '0 0 2 3 4 0/2 3 2 6', Z: '0 0 4 0 0 6 4 6',
  0: '1.3 0 2.7 0 4 1.3 4 4.7 2.7 6 1.3 6 0 4.7 0 1.3 1.3 0', 1: '.8 1.2 2.2 0 2.2 6', 2: '0 1.3 1.2 0 2.8 0 4 1.2 4 2.2 0 6 4 6', 3: '0 .9 1.2 0 2.8 0 4 1 4 2 3 2.9 1.6 2.9/3 2.9 4 3.9 4 4.9 2.8 6 1.2 6 0 5', 4: '3 6 3 0 0 4.3 4 4.3', 5: '4 0 .4 0 0 2.8 2.7 2.5 4 3.6 4 4.8 2.8 6 1.2 6 0 5',
  6: '3.6 .3 1.8 0 0 2.4 0 4.8 1.2 6 2.8 6 4 4.8 4 3.7 2.8 2.7 1.2 2.7 0 3.7', 7: '0 0 4 0 1.6 6', 8: '1.2 0 2.8 0 3.8 1 3.8 1.9 2.7 2.9 1.3 2.9 .2 1.9 .2 1 1.2 0/1.3 2.9 0 4 0 4.9 1.2 6 2.8 6 4 4.9 4 4 2.7 2.9', 9: '.4 5.7 2.2 6 4 3.6 4 1.2 2.8 0 1.2 0 0 1.2 0 2.3 1.2 3.3 2.8 3.3 4 2.3',
  '-': '.8 3 3.2 3', '+': '.5 3 3.5 3/2 1.5 2 4.5', '.': '2 6 2 6', '/': '.4 6.4 3.6 -.4', ':': '2 1.8 2 1.8/2 4.6 2 4.6', '%': '.6 .9 .6 .9/3.4 5.1 3.4 5.1/.5 5.8 3.5 .2',
};
/** All of them in the order of the picture in render/signs.ts. */
export const SIGNS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-+./:%';
/** Both ends of each straight stroke. */
export const strokesOf = (sign: string) => (GLYPHS[sign] ?? '').split('/').flatMap(line => {
  const at = line.split(' ').map(Number);
  return Array.from({ length: Math.max(0, at.length / 2 - 1) }, (_, i) => at.slice(2 * i, 2 * i + 4) as [number, number, number, number]);
});
/** Kits in a row of the picture. The upper half of a cell holds the letters, the lower the number. */
export const CELLS = 5;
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
