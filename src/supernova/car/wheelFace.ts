/** The face of the steering wheel: what sits on it and what is printed beside that. Metres to the right of its middle and above it, as its driver sees it. */
export interface Control {
  kind: 'button' | 'dial' | 'roller';
  at: readonly [right: number, up: number];
  radius: number;
  color: number;
  label: string;
  /** clicks of a dial all round, and the one it stands at */
  stops?: number;
  stop?: number;
}
const WHITE = 0xd5d5d2, RED = 0xc92420, GREEN = 0x2b9a45, BLUE = 0x1f6fcc, YELLOW = 0xe4b51e, BLACK = 0x17181b, ORANGE = 0xe0701a;
export const CONTROLS: readonly Control[] = [
  { kind: 'button', at: [-0.0715, 0.053], radius: 0.0068, color: RED, label: 'PIT' }, { kind: 'button', at: [0.0715, 0.053], radius: 0.0068, color: GREEN, label: 'N' },
  { kind: 'button', at: [-0.0915, 0.047], radius: 0.0048, color: YELLOW, label: '-10' }, { kind: 'button', at: [0.0915, 0.047], radius: 0.0048, color: YELLOW, label: '+10' },
  { kind: 'roller', at: [-0.0715, 0.0308], radius: 0.0088, color: BLACK, label: 'ENTRY' }, { kind: 'roller', at: [0.0715, 0.0308], radius: 0.0088, color: BLACK, label: 'BBAL' },
  { kind: 'button', at: [-0.09, 0.027], radius: 0.0044, color: BLUE, label: '-1' }, { kind: 'button', at: [0.09, 0.027], radius: 0.0044, color: BLUE, label: '+1' },
  { kind: 'button', at: [-0.0725, 0.0105], radius: 0.006, color: BLUE, label: 'RADIO' }, { kind: 'button', at: [0.0725, 0.0105], radius: 0.006, color: WHITE, label: 'DRS' },
  { kind: 'button', at: [-0.0735, -0.0105], radius: 0.0052, color: ORANGE, label: 'OVT' }, { kind: 'button', at: [0.0735, -0.0105], radius: 0.0052, color: BLACK, label: 'DRINK' },
  { kind: 'dial', at: [0, -0.0545], radius: 0.0125, color: RED, label: '', stops: 12, stop: 4 },
  { kind: 'dial', at: [-0.0425, -0.0475], radius: 0.0095, color: YELLOW, label: 'TYRE', stops: 10, stop: 7 }, { kind: 'dial', at: [0.0425, -0.0475], radius: 0.0095, color: BLUE, label: 'DIFF', stops: 10, stop: 2 },
  { kind: 'button', at: [-0.0665, -0.0315], radius: 0.004, color: WHITE, label: 'BOX' }, { kind: 'button', at: [0.0665, -0.0315], radius: 0.004, color: WHITE, label: 'OK' },
];
/** Way of a stop from the middle of its dial: the first is on top, the others follow clockwise. */
export const stopAt = (stop: number, stops: number): [number, number] => [Math.sin(2 * Math.PI * stop / stops), Math.cos(2 * Math.PI * stop / stops)];
/** Height of the printed letters. */
const LETTERS = 0.0031;

/** Lines of print, and words by their middle and height. */
export function print() {
  const lines: [number, number, number, number][] = [], words: { text: string; at: [number, number]; high: number }[] = [];
  for (const { kind, at: [x, y], radius, label, stops } of CONTROLS) {
    if (stops) for (let i = 0; i < stops; i++) {
      const [s, c] = stopAt(i, stops), near = radius * 1.12 + 0.0016, far = near + 0.0021;
      lines.push([x + near * s, y + near * c, x + far * s, y + far * c]);
      if (stops > 10) words.push({ text: String(i + 1), at: [x + (far + 0.0029) * s, y + (far + 0.0024) * c], high: 0.0026 });
    }
    const below = kind === 'dial' ? radius * 1.12 + 0.0085 : kind === 'roller' ? radius * 0.95 + 0.0024 : radius + 0.0048;
    if (label) words.push({ text: label, at: [x, y - below], high: LETTERS });
  }
  // A line around the display and one that parts the dials from it.
  lines.push([-0.0595, -0.0275, 0.0595, -0.0275]);
  return { lines, words };
}
