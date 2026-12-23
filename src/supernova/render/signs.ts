import { SIGNS, strokesOf } from '../people/letters';

/** Signs side by side and one above the other in the picture, and texels to a unit: a sign is 4 units wide and 6 high, with one more all round. */
const ACROSS = 8, DOWN = 6, TEXELS = 6;
/** The picture tells distances up to this many units. */
const REACH = 1.5;
/** From the start of one letter to that of the next. */
const STEP = 5.6;

/** One picture with the figures 0 to 9, the letters and a few signs: at each texel the distance to the nearest stroke. */
export function signs(): { width: number; height: number; data: Uint8Array<ArrayBuffer> } {
  const width = ACROSS * 6 * TEXELS, height = DOWN * 8 * TEXELS, data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const px = (x + .5) / TEXELS, py = (y + .5) / TEXELS, column = Math.floor(px / 6), row = Math.floor(py / 8);
    let near = REACH;
    for (const [ax, ay, bx, by] of strokesOf(SIGNS[row * ACROSS + column] ?? '')) {
      const dx = bx - ax, dy = by - ay, qx = px - column * 6 - 1 - ax, qy = py - row * 8 - 1 - ay;
      const t = Math.max(0, Math.min(1, (qx * dx + qy * dy) / (dx * dx + dy * dy || 1)));
      near = Math.min(near, Math.hypot(qx - t * dx, qy - t * dy));
    }
    data[y * width + x] = Math.round(255 * near / REACH);
  }
  return { width, height, data };
}
export function signTexture(device: GPUDevice) {
  const { width, height, data } = signs();
  const texture = device.createTexture({ label: 'signs', size: [width, height], format: 'r8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture }, data, { bytesPerRow: width }, [width, height]);
  return texture;
}

/** Up to ten signs as a constant of WGSL, for written(). */
export function phrase(text: string): string {
  const words = [0, 0];
  [...text].forEach((sign, i) => { words[Math.floor(i / 5)] |= (sign === ' ' ? 63 : SIGNS.indexOf(sign)) << 6 * (i % 5); });
  return `Phrase(vec2u(${words.map(word => `${word}u`)}), ${text.length})`;
}

/** For modules that bind signTexture() as `signs`. */
export const SIGNS_WGSL = `struct Phrase { signs: vec2u, length: f32 }
const SIGN_STEP = ${STEP};
// Distance from the strokes of a sign, in the units of which it is 4 wide and 6 high. \`at\`: from its lower left corner.
fn stroked(n: u32, at: vec2f) -> f32 {
  let q = clamp(vec2f(at.x, 6 - at.y) + 1, vec2f(.1), vec2f(5.9, 7.9));
  let near = textureSampleLevel(signs, linearSampler, (vec2f(f32(n % ${ACROSS}), f32(n / ${ACROSS})) + q / vec2f(6, 8)) / vec2f(${ACROSS}, ${DOWN}), 0).r;
  return ${REACH} * near + length(vec2f(at.x, 6 - at.y) + 1 - q);
}
// The same for a line of them. \`at\`: from the middle of the line.
fn written(text: Phrase, at: vec2f) -> f32 {
  let x = at.x + .5 * (text.length * SIGN_STEP - 1.6);
  let nth = u32(clamp(floor((x + .8) / SIGN_STEP), 0, text.length - 1));
  return stroked((text.signs[nth / 5] >> (6 * (nth % 5))) & 63, vec2f(x - f32(nth) * SIGN_STEP, at.y + 3));
}`;
