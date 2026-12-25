import { print } from '../car/wheelFace';
import { linesOf, SIGNS } from '../glyphs';

/** Signs side by side and one above the other in the picture, and texels to a unit: a sign is 4 units wide and 6 high, with one more all round. */
const ACROSS = 8, DOWN = 6, TEXELS = 6;
/** The picture tells distances up to this many units. */
const REACH = 1.5;
/** From the start of one letter to that of the next. */
const STEP = 5.6;
/** Below them the print on the face of the steering wheel: metres right of and above its middle, texels to a metre, distances up to so many metres. */
const FACE = { left: -0.11, right: 0.11, low: -0.085, high: 0.075, texels: 4000, reach: .0012 };
const WIDTH = Math.round((FACE.right - FACE.left) * FACE.texels), SIGNS_HIGH = DOWN * 8 * TEXELS, HEIGHT = SIGNS_HIGH + Math.round((FACE.high - FACE.low) * FACE.texels);

/** One picture: at each texel the distance to the nearest stroke of the figures 0 to 9, the letters and a few signs, then of the wheel's print. */
export function signs(): { width: number; height: number; data: Uint8Array<ArrayBuffer> } {
  const data = new Uint8Array(WIDTH * HEIGHT).fill(255);
  /** A stroke between two places in texels. `reach`: texels to the greatest distance told. Nothing is drawn outside `box`. */
  const draw = (ax: number, ay: number, bx: number, by: number, reach: number, [x0, y0, x1, y1]: readonly number[]) => {
    const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy || 1;
    for (let y = Math.max(y0, Math.floor(Math.min(ay, by) - reach)); y < Math.min(y1, Math.max(ay, by) + reach); y++) for (let x = Math.max(x0, Math.floor(Math.min(ax, bx) - reach)); x < Math.min(x1, Math.max(ax, bx) + reach); x++) {
      const qx = x + .5 - ax, qy = y + .5 - ay, t = Math.max(0, Math.min(1, (qx * dx + qy * dy) / l));
      data[y * WIDTH + x] = Math.min(data[y * WIDTH + x], Math.round(255 * Math.min(1, Math.hypot(qx - t * dx, qy - t * dy) / reach)));
    }
  };
  [...SIGNS].forEach((sign, i) => {
    const x = i % ACROSS * 6 * TEXELS, y = Math.floor(i / ACROSS) * 8 * TEXELS, at = (v: number, from: number) => from + (v + 1) * TEXELS;
    for (const [ax, ay, bx, by] of linesOf(sign)) draw(at(ax, x), at(ay, y), at(bx, x), at(by, y), REACH * TEXELS, [x, y, x + 6 * TEXELS, y + 8 * TEXELS]);
  });
  const { lines, words } = print(), face = [0, SIGNS_HIGH, WIDTH, HEIGHT], line = (ax: number, ay: number, bx: number, by: number) =>
    draw((ax - FACE.left) * FACE.texels, SIGNS_HIGH + (FACE.high - ay) * FACE.texels, (bx - FACE.left) * FACE.texels, SIGNS_HIGH + (FACE.high - by) * FACE.texels, FACE.reach * FACE.texels, face);
  for (const [ax, ay, bx, by] of lines) line(ax, ay, bx, by);
  for (const { text, at: [x, y], high } of words) {
    const unit = high / 6, left = x - (text.length * STEP - STEP + 4) * unit / 2, top = y + high / 2;
    [...text].forEach((sign, i) => { for (const [ax, ay, bx, by] of linesOf(sign)) line(left + (i * STEP + ax) * unit, top - ay * unit, left + (i * STEP + bx) * unit, top - by * unit); });
  }
  return { width: WIDTH, height: HEIGHT, data };
}
/** The same in every race. */
let picture: ReturnType<typeof signs> | undefined;
export function printTexture(device: GPUDevice) {
  const { width, height, data } = picture ??= signs();
  const texture = device.createTexture({ label: 'print', size: [width, height], format: 'r8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture }, data, { bytesPerRow: width }, [width, height]);
  return texture;
}

/** Up to ten signs as a constant of WGSL, for written(). */
export function phrase(text: string): string {
  const words = [0, 0];
  [...text].forEach((sign, i) => { words[Math.floor(i / 5)] |= (sign === ' ' ? 63 : SIGNS.indexOf(sign)) << 6 * (i % 5); });
  return `Phrase(vec2u(${words.map(word => `${word}u`)}), ${text.length})`;
}

/** For modules that bind printTexture() as `lettering`. */
export const SIGNS_WGSL = `struct Phrase { signs: vec2u, length: f32 }
const SIGN_STEP = ${STEP};
${Object.entries({ MINUS: '-', PLUS: '+', POINT: '.', COLON: ':', N: 'N', R: 'R' }).map(([name, sign]) => `const SIGN_${name} = ${SIGNS.indexOf(sign)}u;`).join('\n')}
const SIGNS_SIZE = vec2f(${WIDTH}, ${HEIGHT});
// Distance from the strokes of a sign, in the units of which it is 4 wide and 6 high. \`at\`: from its lower left corner.
fn stroked(n: u32, at: vec2f) -> f32 {
  if (n >= ${SIGNS.length}) { return ${REACH}; }
  let q = clamp(vec2f(at.x, 6 - at.y) + 1, vec2f(.1), vec2f(5.9, 7.9));
  let near = textureSampleLevel(lettering, linearSampler, (vec2f(f32(n % ${ACROSS}), f32(n / ${ACROSS})) * vec2f(6, 8) + q) * ${TEXELS} / SIGNS_SIZE, 0).r;
  return ${REACH} * near + length(vec2f(at.x, 6 - at.y) + 1 - q);
}
// The same for a line of them. \`at\`: from the middle of the line.
fn written(text: Phrase, at: vec2f) -> f32 {
  let x = at.x + .5 * (text.length * SIGN_STEP - 1.6);
  let nth = u32(clamp(floor((x + .8) / SIGN_STEP), 0, text.length - 1));
  return stroked((text.signs[nth / 5] >> (6 * (nth % 5))) & 63, vec2f(x - f32(nth) * SIGN_STEP, at.y + 3));
}
// A whole number of up to four figures.
fn number(n: u32) -> Phrase {
  let count = 1u + u32(n > 9) + u32(n > 99) + u32(n > 999);
  var signs = 0u;
  var rest = n;
  for (var i = count; i > 0; i--) { signs |= (rest % 10) << (6 * (i - 1)); rest /= 10; }
  return Phrase(vec2u(signs, 0), f32(count));
}
// Metres to the nearest line printed on the face of the steering wheel, up to ${FACE.reach}. \`at\`: metres right of and above its middle.
fn printed(at: vec2f) -> f32 {
  let texel = vec2f(at.x - ${FACE.left}, ${FACE.high} - at.y) * ${FACE.texels};
  if (any(texel < vec2f(1)) || any(texel > vec2f(${WIDTH - 1}, ${HEIGHT - SIGNS_HIGH - 1}))) { return ${FACE.reach}; }
  return ${FACE.reach} * textureSampleLevel(lettering, linearSampler, (texel + vec2f(0, ${SIGNS_HIGH})) / SIGNS_SIZE, 0).r;
}`;
