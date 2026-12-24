// Linear light to the canvas: ambient occlusion, blur, sharpening, glow, exposure, white balance, tone curve. The only place that knows
// display colour.

fn apart(a: vec4f, b: f32) -> vec4f { return abs(a - b) / max(max(a, vec4f(b)), vec4f(1e-9)); }
// Of the four places of half size around a pixel of the scene, how much each shows what the pixel shows, in the order of a gather.
// `plain`: all of them do, and the picture of half size can simply be sampled at `uv`. Mostly so. `edge`: the pixel shows two things.
// `depth`: raw, of each sample. `alike`: the same as `share`, for each sample.
struct Beside { share: vec4f, corner: vec2f, uv: vec2f, plain: bool, edge: bool, depth: vec4f, alike: mat4x4f }
fn beside(at: vec2f) -> Beside {
  // Pixel i of half size stands for pixel 2i.
  let place = at * .5 - .25;
  let size = vec2f(textureDimensions(halfDepth));
  var is: Beside;
  is.corner = (floor(place) + 1) / size;
  is.uv = (place + .5) / size;
  let there = textureGather(0, halfDepth, nearest, is.corner);
  let first = textureLoad(sceneDepth, vec2i(at), 0);
  is.edge = SAMPLES > 1 && apart(vec4f(textureLoad(sceneDepth, vec2i(at), SAMPLES - 1)), first).x > .05;
  is.plain = !is.edge && all(apart(there, first) < vec4f(.03));
  if (is.plain) { return is; }
  let t = fract(place);
  let near = vec4f((1 - t.x) * t.y, t.x * t.y, t.x * (1 - t.y), (1 - t.x) * (1 - t.y)) + .0002;
  // Every sample of the pixel counts by itself, so along an edge both sides do.
  let samples = select(1, SAMPLES, is.edge);
  for (var i = 0; i < samples; i++) {
    is.depth[i] = textureLoad(sceneDepth, vec2i(at), i);
    let alike = near / (.02 + apart(there, is.depth[i]));
    is.alike[i] = alike / dot(alike, vec4f(1));
    is.share += is.alike[i] / f32(samples);
  }
  return is;
}
// The scene at a pixel on an edge without what lies behind it or before it: the mean of those beside it that show nothing but the thing at
// `depth`. A wire has none, and stays as it is.
fn alone(at: vec2f, depth: f32, mixed: vec4f) -> vec4f {
  var sum = mixed * .001;
  var count = .001;
  for (var i = 0; i < 4; i++) {
    let pixel = vec2i(at) + vec2i(i & 1, i >> 1) * 2 - 1;
    let off = max(apart(vec4f(textureLoad(sceneDepth, pixel, 0)), depth).x, apart(vec4f(textureLoad(sceneDepth, pixel, SAMPLES - 1)), depth).x);
    let weight = 1 - smoothstep(.02, .06, off);
    sum += textureLoad(scene, pixel, 0) * weight;
    count += weight;
  }
  return sum / count;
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
  let uv = straight + bent.xy * saturate(-50 * bent.w);
  let texel = 1 / f.size;
  let blurred = textureSampleLevel(bloom, linearSampler, uv, 0).rgb;
  let glow = blurred * f.glow;
  // The corners of a lens get a little less light.
  let corner = straight - .5;
  let exposed = exposure[u32(f.slot)];
  let gain = f.balance * exposed * (1 - .16 * dot(corner, corner));
  // Rain on the glass and in the air before it throws a twentieth of the mean light, see exposure.wgsl, over the whole picture.
  let veil = .055 * f.rain * f.key / (exposed * exposed);
  let here = textureSampleLevel(scene, linearSampler, uv, 0);
  let through = min(bent.z, 1.);
  let keep = (1 - f.glow) * (1 - through);
  var near: Beside;
  if (OCCLUSION || BLUR_TAPS > 0) { near = beside(uv * f.size); }
  // Alpha is what comes from all around, see leaving().
  var bare = 1.;
  if (OCCLUSION) {
    var closed = 0.;
    if (near.plain) { closed = 1 - textureSampleLevel(openness, linearSampler, near.uv, 0).r; }
    else { closed = 1 - dot(textureGather(0, openness, nearest, near.corner), near.share); }
    bare = 1 - saturate(here.a / max(dot(here.rgb, LUMA), 1e-6)) * closed;
  }
  // Drops, and between them a thin veil, send light here from all over a wide piece of the scene.
  var beyond = blurred;
  if (through > .1) {
    let off = select(vec2f(0), bent.xy / bent.z, bent.w >= 0);
    beyond = mix(blurred, textureSampleLevel(soft, linearSampler, straight + off, 0).rgb, saturate(10 * through - 1));
  }
  let over = mix(glow, beyond, through);
  var light = here.rgb * bare;
  var moved = vec4f(0);
  if (BLUR_TAPS > 0 && near.plain) {
    moved = textureSampleLevel(smeared, linearSampler, near.uv, 0);
    moved = vec4f(moved.rgb, 1) * (moved.a * (1 - marked(here.a)));
  } else if (BLUR_TAPS > 0) {
    let blurs = textureGather(3, smeared, nearest, near.corner) * (1 - marked(here.a));
    let open = blurs * near.share;
    if (any(open > vec4f(.003))) {
      // The four texels in the order of the gather.
      let last = vec2i(textureDimensions(smeared)) - 1;
      let first = vec2i(near.corner * vec2f(last + 1) + .5) - 1;
      for (var i = 0; i < 4; i++) { moved += vec4f(textureLoad(smeared, clamp(first + vec2i(i32(i == 1 || i == 2), i32(i < 2)), vec2i(0), last), 0).rgb, 1) * open[i]; }
    }
    if (near.edge && moved.a > .003 && moved.a < .997) {
      // A sharp thing shares the pixel with a blurred one. Which of the samples show it?
      let blurred = blurs * near.alike;
      var sharp = 0;
      for (var i = 1; i < SAMPLES; i++) { if (blurred[i] < blurred[sharp]) { sharp = i; } }
      let it = alone(uv * f.size, near.depth[sharp], here);
      light = it.rgb;
      if (OCCLUSION) { light *= 1 - saturate(it.a / max(dot(it.rgb, LUMA), 1e-6)) * (1 - dot(textureGather(0, openness, nearest, near.corner), near.alike[sharp])); }
    }
  }
  if (moved.a > .003) {
    light = moved.rgb + light * (1 - moved.a);
  } else if (f.sharpen > 0 && through < .9) {
    // Contrast-adaptive (AMD CAS): strong in flat detail, off at hard edges, so that nothing rings. In the square root of light,
    // which is near what the curve makes of it.
    let north = textureSampleLevel(scene, linearSampler, uv - vec2f(0, texel.y), 0);
    let south = textureSampleLevel(scene, linearSampler, uv + vec2f(0, texel.y), 0);
    let east = textureSampleLevel(scene, linearSampler, uv + vec2f(texel.x, 0), 0);
    let west = textureSampleLevel(scene, linearSampler, uv - vec2f(texel.x, 0), 0);
    let bright = .7 * gain * keep * bare;
    let c = sqrt(bright * here.rgb);
    let n = sqrt(bright * north.rgb);
    let s = sqrt(bright * south.rgb);
    let e = sqrt(bright * east.rgb);
    let w = sqrt(bright * west.rgb);
    let low = min(c, min(min(n, s), min(e, w)));
    let high = max(c, max(max(n, s), max(e, w)));
    let weight = -.2 * f.sharpen * sqrt(saturate(min(low, 1 - high) / max(high, vec3f(.0001))));
    let sharp = max(vec3f(0), (c + weight * (n + s + e + w)) / (1 + 4 * weight));
    light = sharp * sharp * bare / bright;
  }
  let shown = film(gain * (keep * light + over + veil) * (1 - max(bent.w, 0)));
  // Half a level of noise hides the steps in skies and night gradients.
  return vec4f(shown + (hash(pos.xy) - .5) / 255, 1);
}
