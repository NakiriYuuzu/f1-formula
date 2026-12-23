// Linear light to the canvas: ambient occlusion, blur, sharpening, glow, exposure, white balance, tone curve. The only place that knows
// display colour.

// Is this pixel a car? 0..1. And the share of its light that comes from all around, see car().
fn isCar(alpha: f32) -> f32 { return saturate(-2 * alpha); }
fn around(alpha: f32) -> f32 { return select(alpha, saturate(-alpha - .5), alpha < 0); }
// While the shutter was open: the path of what stands still here over the picture, and the spread of a point that is out of
// focus (pixels). The road near the followed car stays sharp: its shadow goes with it.
fn smear(uv: vec2f, depth: f32) -> vec3f {
  let ray = vec3f((uv * vec2f(2, -2) + vec2f(-1, 1)) * f.halfView, -1);
  let near = depth / f.near;
  let off = -f.travel * near - cross(f.turn, ray);
  let clear = smoothstep(2.6, 4.4, length(ray / max(near, 1e-5) - f.subject));
  let path = (off.xy + ray.xy * off.z) / f.halfView * vec2f(.5, -.5) * f.size * clear;
  return vec3f(path * min(1, .05 * f.size.x / max(length(path), 1e-3)), .5 * f.size.y * f.aperture * abs(1 / max(f.focus, 1e-3) - near) / f.halfView.y);
}
fn exposed(uv: vec2f, here: vec4f, blur: vec3f, seed: f32) -> vec3f {
  let taps = clamp(u32(max(length(blur.xy), blur.z) * .5) + 2, 3, BLUR_TAPS);
  var sum = vec4f(here.rgb, 1) * .001;
  // Out of focus: a spiral, each tap the golden angle on from the last.
  var out = select(vec2f(0), .5 * blur.z * vec2f(cos(6.2832 * seed), sin(6.2832 * seed)), blur.z > 0);
  for (var i = 0u; i < taps; i++) {
    let t = (f32(i) + seed) / f32(taps);
    let c = textureSampleLevel(scene, linearSampler, uv + (blur.xy * (t - .5) + out * sqrt(fract(t + .5))) / f.size, 0);
    sum += vec4f(min(c.rgb, vec3f(64)), 1) * (1 - isCar(c.a));
    out = vec2f(-.73737 * out.x - .67549 * out.y, .67549 * out.x - .73737 * out.y);
  }
  return mix(sum.rgb / sum.w, here.rgb, isCar(here.a));
}

// Ambient occlusion at a pixel of the scene, from the pixels of half size on the same surface.
fn opennessAt(at: vec2f, depth: f32) -> f32 {
  if (depth <= 0) { return 1.; }
  // Pixel i of half size stands for pixel 2i.
  let place = (at + .5) * .5 - .5;
  let corner = (floor(place) + 1) / vec2f(textureDimensions(halfDepth));
  let t = fract(place);
  let close = abs(textureGather(0, halfDepth, nearest, corner) - depth) / depth;
  let weight = vec4f((1 - t.x) * t.y, t.x * t.y, t.x * (1 - t.y), (1 - t.x) * (1 - t.y)) / (.02 + close) + .0001;
  return dot(textureGather(0, openness, nearest, corner), weight) / dot(weight, vec4f(1));
}
// The curve of a television camera: that of BT.709 up to its knee, from where it bends towards white at 2.2 times the light of a
// white line in the sun. On a screen it makes the picture a fifth steeper than the scene, which is what photographs of races show:
// road in the sun at sRGB 65 to 107, a shadow a twelfth of it, white paint at 220 to 236, and hardly anything clipped.
const KNEE = .76;
fn film(c: vec3f) -> vec3f {
  let x = max(c, vec3f(0));
  let v = select(1.099 * pow(x, vec3f(.45)) - .099, 4.5 * x, x < vec3f(.018));
  let left = 1 - saturate((v - KNEE) / (3 * (1 - KNEE)));
  return min(v, vec3f(KNEE)) + (1 - KNEE) * (1 - left * left * left);
}
@fragment fn composite(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  // The scene may be smaller than its place on the canvas.
  let straight = (pos.xy - f.rect.xy) / f.rect.zw;
  // Drops on the lens and hot air, see lens.wgsl. The glow is a blurred picture of the scene.
  let bent = textureSampleLevel(lens, linearSampler, straight, 0);
  let uv = straight + bent.xy;
  let texel = 1 / f.size;
  let blurred = textureSampleLevel(bloom, linearSampler, uv, 0).rgb;
  let glow = blurred * f.glow;
  // The corners of a lens get a little less light.
  let corner = straight - .5;
  let gain = f.balance * exposure[u32(f.slot)] * (1 - .16 * dot(corner, corner));
  var here = textureSampleLevel(scene, linearSampler, uv, 0);
  let depth = textureLoad(sceneDepth, vec2i(uv * f.size), 0);
  var keep = 1 - f.glow;
  // Alpha is the share of the light that comes from all around, see lit().
  if (OCCLUSION) { keep *= 1 - around(here.a) * (1 - opennessAt(uv * f.size, depth)); }
  var still = true;
  if (BLUR_TAPS > 0) {
    let blur = smear(uv, depth);
    still = max(dot(blur.xy, blur.xy), blur.z * blur.z) < 1 || here.a <= -.5;
    if (!still) { here = vec4f(exposed(uv, here, blur, hash(pos.xy + 61 * fract(f.time * 7.13))), here.a); }
  }
  var light = here.rgb;
  if (still && f.sharpen > 0 && bent.z < .06) {
    // Contrast-adaptive (AMD CAS): strong in flat detail, off at hard edges, so that nothing rings. In the square root of light,
    // which is near what the curve makes of it.
    let bright = .7 * gain * keep;
    let c = sqrt(bright * light);
    let n = sqrt(bright * textureSampleLevel(scene, linearSampler, uv - vec2f(0, texel.y), 0).rgb);
    let s = sqrt(bright * textureSampleLevel(scene, linearSampler, uv + vec2f(0, texel.y), 0).rgb);
    let e = sqrt(bright * textureSampleLevel(scene, linearSampler, uv + vec2f(texel.x, 0), 0).rgb);
    let w = sqrt(bright * textureSampleLevel(scene, linearSampler, uv - vec2f(texel.x, 0), 0).rgb);
    let low = min(c, min(min(n, s), min(e, w)));
    let high = max(c, max(max(n, s), max(e, w)));
    let weight = -.2 * f.sharpen * sqrt(saturate(min(low, 1 - high) / max(high, vec3f(.0001))));
    let sharp = max(vec3f(0), (c + weight * (n + s + e + w)) / (1 + 4 * weight));
    light = sharp * sharp / bright;
  }
  let shown = film(gain * (keep * mix(light, blurred, bent.z) + glow) * (1 - bent.w));
  // Half a level of noise hides the steps in skies and night gradients.
  return vec4f(shown + (hash(pos.xy) - .5) / 255, 1);
}
