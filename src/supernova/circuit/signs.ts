/** What is written beside the lap: the names on the hoardings, as a picture of distances to their strokes, and letters laid out as faces. No brands: a circuit, its place and plain colours. */
import { strokesOf } from '../glyphs';
import type { Batch, Point } from './geometry';

/** A hoarding (m): its lower edge over the road, its height, and how far it hangs before the barrier. */
export const HOARDING = { low: .13, high: .98, out: .07 } as const;

/** Names and colours of the boards of a circuit. The first is that of the longest boards. */
interface Signage { words: readonly string[]; colours: readonly number[]; /** colours that stretches of its rails are painted in */ rails?: readonly number[] }
const NAVY = 0x18264f, WHITE = 0xe9e8e2, RED = 0xb3161f, GREEN = 0x0c5b38, BLUE = 0x1c4f96, BLACK = 0x16181c, YELLOW = 0xe3b412, ORANGE = 0xd9600f, TEAL = 0x0c6a70, SAND = 0xc9ac7c, PURPLE = 0x4b2475;
const SIGNS: Record<string, Signage> = {
  'silverstone': { words: ['SILVERSTONE', 'NORTHAMPTONSHIRE'], colours: [NAVY, WHITE, RED], rails: [0x8f1c28, WHITE] },
  'hungaroring': { words: ['HUNGARORING', 'MOGYORÓD'], colours: [GREEN, WHITE, RED] }, 'monza': { words: ['MONZA', 'AUTODROMO'], colours: [GREEN, WHITE, RED, BLUE] },
  'zandvoort': { words: ['ZANDVOORT', 'NOORD-HOLLAND'], colours: [ORANGE, NAVY, WHITE] }, 'suzuka': { words: ['SUZUKA', 'MIE JAPAN'], colours: [RED, WHITE, NAVY] },
  'mexico-city': { words: ['MEXICO', 'CIUDAD DE MEXICO'], colours: [GREEN, 0xb01a63, WHITE] }, 'spa': { words: ['SPA-FRANCORCHAMPS', 'ARDENNES'], colours: [BLACK, YELLOW, RED] },
  'las-vegas': { words: ['LAS VEGAS', 'NEVADA'], colours: [BLACK, PURPLE, RED] }, 'yas-marina': { words: ['YAS MARINA', 'ABU DHABI'], colours: [TEAL, NAVY, WHITE] },
  'monaco': { words: ['MONACO', 'MONTE CARLO'], colours: [RED, WHITE] }, 'singapore': { words: ['SINGAPORE', 'MARINA BAY'], colours: [RED, WHITE, PURPLE] },
  'bahrain': { words: ['BAHRAIN', 'SAKHIR'], colours: [RED, WHITE, SAND] }, 'interlagos': { words: ['INTERLAGOS', 'SAO PAULO'], colours: [GREEN, YELLOW, BLUE] },
  'cota': { words: ['AUSTIN', 'TEXAS'], colours: [NAVY, RED, WHITE] }, 'barcelona': { words: ['BARCELONA', 'CATALUNYA'], colours: [RED, YELLOW, NAVY] },
  'madrid': { words: ['MADRID', 'ESPANA'], colours: [RED, YELLOW, WHITE] }, 'spielberg': { words: ['SPIELBERG', 'STEIERMARK'], colours: [NAVY, RED, WHITE] },
  'imola': { words: ['IMOLA', 'EMILIA-ROMAGNA'], colours: [RED, WHITE, GREEN] }, 'melbourne': { words: ['MELBOURNE', 'ALBERT PARK'], colours: [BLUE, GREEN, WHITE] },
  'montreal': { words: ['MONTREAL', 'QUEBEC'], colours: [BLUE, RED, WHITE] }, 'jeddah': { words: ['JEDDAH', 'RED SEA'], colours: [GREEN, WHITE, TEAL] },
  'shanghai': { words: ['SHANGHAI', 'JIADING'], colours: [RED, YELLOW, WHITE] }, 'sepang': { words: ['SEPANG', 'SELANGOR'], colours: [BLUE, YELLOW, RED] },
  'nurburgring': { words: ['NURBURGRING', 'EIFEL'], colours: [BLACK, RED, WHITE] }, 'paul-ricard': { words: ['LE CASTELLET', 'PROVENCE'], colours: [BLUE, WHITE, RED] },
};

/** Texels up a hoarding, to either side of a stroke's edge that still tell its distance, and across the picture. */
const TALL = 64, SPREAD = 8, WIDE = 1024;
/** Height of a letter in texels, and in sixths of that half the width of its strokes and the way from one to the next. */
const LETTER = 41, PEN = .64, STEP = 6;
/** Metres on a hoarding for a texel. */
const TEXEL = HOARDING.high / TALL;

export interface SignSheet { width: number; height: number; /** two bytes a texel: 128 at the edge of a stroke and more inside it, then the share of it that ink covers */ data: Uint8Array<ArrayBuffer> }
/** A word where it stands on the sheet, for `metres` of hoarding: u from its left edge to its right one, v from its upper edge to its lower. */
interface Word { u: readonly [number, number]; v: readonly [number, number]; metres: number; left: number; row: number; wide: number; text: string }
export interface Signs { name: string; words: Word[]; height: number; colours: readonly number[]; rails: readonly number[] }

/** The boards of a circuit. `step`: metres between two samples of its lap, words end at one. */
export function signsOf(id: string, step: number): Signs {
  const { words, colours, rails = [] } = SIGNS[id] ?? { words: [id.replace(/-/g, ' ')], colours: [NAVY, WHITE, RED] }, rows: number[] = [];
  const laid = words.map(name => {
    const text = name.normalize('NFD').replace(/[\u0300-\u036f]/g, ''), long = strokesOf(text, STEP).width * LETTER / 6 * TEXEL;
    const metres = step * Math.ceil((long + 1) / step), wide = Math.min(WIDE, Math.round(metres / TEXEL));
    // On the first row that has room for it.
    let row = rows.findIndex(used => used + wide <= WIDE);
    if (row < 0) row = rows.push(0) - 1;
    const left = rows[row];
    rows[row] += wide;
    return { text, metres, wide, left, row };
  });
  const height = 2 ** Math.ceil(Math.log2(rows.length * TALL));
  return { name: laid[0].text, colours, rails, height, words: laid.map(word => ({ ...word,
    u: [word.left / WIDE, (word.left + word.wide) / WIDE] as const, v: [word.row * TALL / height, (word.row + 1) * TALL / height] as const })) };
}

/** The picture of its words. */
export function sheetOf({ words, height }: Signs): SignSheet {
  const data = new Uint8Array(2 * WIDE * height), high = LETTER / 6, half = PEN * high, reach = half + SPREAD;
  for (const { text, wide, left, row } of words) {
    // A word that is too long for the sheet is set tighter.
    const { strokes, width } = strokesOf(text, STEP), k = Math.min(high, (wide - 2 * SPREAD) / (width + 2 * PEN)), x0 = left + (wide - width * k) / 2, y0 = row * TALL + (TALL - LETTER) / 2;
    for (const [ax, ay, bx, by] of strokes) {
      const px = x0 + ax * k, py = y0 + ay * high, dx = (bx - ax) * k, dy = (by - ay) * high, l = dx * dx + dy * dy || 1;
      const to = Math.min(left + wide, Math.max(px, px + dx) + reach), low = Math.min(row * TALL + TALL, Math.max(py, py + dy) + reach);
      for (let y = Math.max(row * TALL, Math.floor(Math.min(py, py + dy) - reach)); y < low; y++) for (let x = Math.max(left, Math.floor(Math.min(px, px + dx) - reach)); x < to; x++) {
        const t = Math.max(0, Math.min(1, ((x + .5 - px) * dx + (y + .5 - py) * dy) / l)), inside = half - Math.hypot(x + .5 - px - t * dx, y + .5 - py - t * dy), at = 2 * (y * WIDE + x);
        data[at] = Math.max(data[at], Math.round(255 * Math.max(0, Math.min(1, .5 + inside / (2 * SPREAD)))));
        data[at + 1] = Math.max(data[at + 1], Math.round(255 * Math.max(0, Math.min(1, .5 + inside))));
      }
    }
  }
  return { width: WIDE, height, data };
}

/** What hangs between a sample of the lap and the next: its colour and its part of the sheet, u at both ends. */
export interface Piece { colour: number; u: readonly [number, number]; v: readonly [number, number] }
/**
 * The hoardings on one side of the lap, right (1) or left (-1): runs of the same board, with bare barrier between them.
 * `share` of the barrier is covered. `open` tells how much longer the barrier is than the road beside sample i, 0 where nothing can hang.
 */
export function hoardings({ words, colours }: Signs, count: number, step: number, side: 1 | -1, share: number, open: (i: number) => number): (Piece | undefined)[] {
  const out: (Piece | undefined)[] = new Array(count).fill(undefined);
  for (let i = side > 0 ? 0 : 19, run = side > 0 ? 0 : 1; i < count; run++) {
    const colour = colours[run % colours.length], word = words[(run >> 1) % words.length], long = Math.round(word.metres / step), start = i;
    for (let board = 0; board < 3 + run % 3; board++) {
      const fits = i + long <= count && Array.from({ length: long }, (_, k) => open(i + k)).every(stretch => stretch > .7 && stretch < 1.5);
      const [left, right] = word.u, at = (k: number) => side > 0 ? right + (left - right) * k / long : left + (right - left) * k / long;
      // A board whose name would be cut or bent out of shape has none.
      for (let k = 0; k < long && i < count; k++, i++) if (open(i)) out[i] = { colour, u: fits ? [at(k), at(k + 1)] : [left, left], v: word.v };
    }
    i += Math.round((i - start) * (1 / share - 1)) + (run % 4 ? 0 : 5);
  }
  return out;
}

/** Writes a line of text as faces of `ink`: `at` takes metres to the right of its middle and up from its lower edge, as its reader sees it. It is never wider than `most`. */
export function inscribe(ink: Batch, text: string, height: number, at: (right: number, up: number) => Point, most = Infinity, pen = .62) {
  const { strokes, width } = strokesOf(text), k = height / 6, narrow = Math.min(1, most / ((width + 2 * pen) * k));
  for (const [x0, y0, x1, y1] of strokes) {
    const long = Math.hypot(x1 - x0, y1 - y0) || 1, dx = (x1 - x0) / long * pen, dy = (y1 - y0) / long * pen;
    // Longer by half its width at both ends, so that corners close.
    const p = (x: number, y: number, side: number, end: number) => at((x + end * dx * .8 - side * dy - width / 2) * k * narrow, (6 - (y + end * dy * .8 + side * dx)) * k);
    ink.quad(p(x0, y0, 1, -1), p(x0, y0, -1, -1), p(x1, y1, -1, 1), p(x1, y1, 1, 1));
  }
}
