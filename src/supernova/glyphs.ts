/** Plain letters as strokes, for all that is written in the game's world: suits, boards beside the road, signs over the garages. */

/** Strokes in a box 4 wide and 6 high, y down. */
export const GLYPHS: Record<string, string> = {
  A: '0 6 0 1.5 1.5 0 2.5 0 4 1.5 4 6/0 3.8 4 3.8', B: '0 0 0 6 3 6 4 5 4 4 3 3 0 3/0 0 2.8 0 3.7 .9 3.7 2.1 3 3', C: '4 1.3 2.8 0 1.2 0 0 1.3 0 4.7 1.2 6 2.8 6 4 4.7', D: '0 0 0 6 2.6 6 4 4.6 4 1.4 2.6 0 0 0', E: '4 0 0 0 0 6 4 6/0 3 3.2 3',
  F: '4 0 0 0 0 6/0 3 3.2 3', G: '4 1.3 2.8 0 1.2 0 0 1.3 0 4.7 1.2 6 2.8 6 4 4.7 4 3.2 2.3 3.2', H: '0 0 0 6/4 0 4 6/0 3 4 3', I: '2 0 2 6', J: '4 0 4 4.7 2.8 6 1.2 6 0 4.7', K: '0 0 0 6/4 0 0 3.4/1.3 2.4 4 6', L: '0 0 0 6 4 6', M: '0 6 0 0 2 3 4 0 4 6',
  N: '0 6 0 0 4 6 4 0', O: '1.3 0 2.7 0 4 1.3 4 4.7 2.7 6 1.3 6 0 4.7 0 1.3 1.3 0', P: '0 6 0 0 2.8 0 4 1.1 4 2.3 2.8 3.4 0 3.4', Q: '1.3 0 2.7 0 4 1.3 4 4.7 2.7 6 1.3 6 0 4.7 0 1.3 1.3 0/2.4 4.2 4.2 6.3', R: '0 6 0 0 2.8 0 4 1.1 4 2.3 2.8 3.4 0 3.4/2 3.4 4 6',
  S: '4 1.2 2.8 0 1.2 0 0 1.1 0 1.9 1 2.9 3 3.1 4 4.1 4 4.9 2.8 6 1.2 6 0 4.8', T: '0 0 4 0/2 0 2 6', U: '0 0 0 4.7 1.3 6 2.7 6 4 4.7 4 0', V: '0 0 2 6 4 0', W: '0 0 .9 6 2 2.6 3.1 6 4 0', X: '0 0 4 6/4 0 0 6', Y: '0 0 2 3 4 0/2 3 2 6', Z: '0 0 4 0 0 6 4 6',
  0: '1.3 0 2.7 0 4 1.3 4 4.7 2.7 6 1.3 6 0 4.7 0 1.3 1.3 0', 1: '.8 1.2 2.2 0 2.2 6', 2: '0 1.3 1.2 0 2.8 0 4 1.2 4 2.2 0 6 4 6', 3: '0 .9 1.2 0 2.8 0 4 1 4 2 3 2.9 1.6 2.9/3 2.9 4 3.9 4 4.9 2.8 6 1.2 6 0 5', 4: '3 6 3 0 0 4.3 4 4.3', 5: '4 0 .4 0 0 2.8 2.7 2.5 4 3.6 4 4.8 2.8 6 1.2 6 0 5',
  6: '3.6 .3 1.8 0 0 2.4 0 4.8 1.2 6 2.8 6 4 4.8 4 3.7 2.8 2.7 1.2 2.7 0 3.7', 7: '0 0 4 0 1.6 6', 8: '1.2 0 2.8 0 3.8 1 3.8 1.9 2.7 2.9 1.3 2.9 .2 1.9 .2 1 1.2 0/1.3 2.9 0 4 0 4.9 1.2 6 2.8 6 4 4.9 4 4 2.7 2.9', 9: '.4 5.7 2.2 6 4 3.6 4 1.2 2.8 0 1.2 0 0 1.2 0 2.3 1.2 3.3 2.8 3.3 4 2.3',
  '-': '.8 3.2 3.2 3.2', "'": '2 0 2 1.4', '+': '.5 3 3.5 3/2 1.5 2 4.5', '.': '2 6 2 6', '/': '.4 6.4 3.6 -.4', ':': '2 1.8 2 1.8/2 4.6 2 4.6', '%': '.6 .9 .6 .9/3.4 5.1 3.4 5.1/.5 5.8 3.5 .2',
};
/** Those in the picture of render/signs.ts, in its order. */
export const SIGNS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-+./:%';

type Stroke = [ax: number, ay: number, bx: number, by: number];
/** Both ends of each straight stroke of a sign. */
export const linesOf = (sign: string): Stroke[] => (GLYPHS[sign] ?? '').split('/').flatMap(line => {
  const at = line.split(' ').map(Number);
  return Array.from({ length: Math.max(0, at.length / 2 - 1) }, (_, i) => at.slice(2 * i, 2 * i + 4) as Stroke);
});

/** The strokes of a line of text, [x0, y0, x1, y1] each, x from its left end and y down from its upper edge, and how wide it is. A letter is 6 high. */
export function strokesOf(text: string, step = 6) {
  const strokes: Stroke[] = [], signs = [...text.toUpperCase()];
  let x = 0;
  for (const sign of signs) {
    // An I and a 1 take no more room than they need.
    const thin = sign === 'I' || sign === "'";
    const left = x - (thin ? 2 : 0);
    for (const [ax, ay, bx, by] of linesOf(sign)) strokes.push([left + ax, ay, left + bx, by]);
    x += GLYPHS[sign] ? step - (thin ? 4 : 0) : step * .7;
  }
  return { strokes, width: Math.max(0, x - step + 4) };
}
