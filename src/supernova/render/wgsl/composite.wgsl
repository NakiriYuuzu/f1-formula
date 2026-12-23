// Linear light to the canvas: ambient occlusion, exposure, glow, sharpening, tone curve, grading. The only place that knows
// display colour.

// Ambient occlusion at a pixel of the scene, from the pixels of half size on the same surface.
fn opennessAt(at: vec2f) -> f32 {
  let depth = textureLoad(sceneDepth, vec2i(at), 0);
  if (depth <= 0) { return 1.; }
  // Pixel i of half size stands for pixel 2i.
  let place = (at + .5) * .5 - .5;
  let corner = (floor(place) + 1) / vec2f(textureDimensions(halfDepth));
  let t = fract(place);
  let close = abs(textureGather(0, halfDepth, nearest, corner) - depth) / depth;
  let weight = vec4f((1 - t.x) * t.y, t.x * t.y, t.x * (1 - t.y), (1 - t.x) * (1 - t.y)) / (.02 + close) + .0001;
  return dot(textureGather(0, openness, nearest, corner), weight) / dot(weight, vec4f(1));
}
fn film(c: vec3f) -> vec3f {
  let x = max(c, vec3f(0));
  let aces = (x * (2.51 * x + .03)) / (x * (2.43 * x + .59) + .14);
  return pow(saturate(aces), vec3f(1.0 / 2.2));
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
  let gain = exposure[u32(f.slot)];
  let here = textureSampleLevel(scene, linearSampler, uv, 0);
  var keep = 1 - f.glow;
  // Alpha is the share of the light that comes from all around, see lit().
  if (OCCLUSION) { keep *= 1 - here.a * (1 - opennessAt(uv * f.size)); }
  let through = min(bent.z, 1.);
  // Drops, and between them a thin veil, send light here from all over a wide piece of the scene.
  var beyond = blurred;
  if (through > .1) {
    let off = select(vec2f(0), bent.xy / bent.z, bent.w >= 0);
    beyond = mix(blurred, textureSampleLevel(soft, linearSampler, straight + off, 0).rgb, saturate(10 * through - 1));
  }
  let over = mix(glow, beyond, through);
  keep *= 1 - through;
  let bright = gain * (1 - max(bent.w, 0));
  let c = film(bright * (keep * here.rgb + over));
  var sharp = c;
  if (f.sharpen > 0 && through < .1) {
    let n = film(bright * (keep * textureSampleLevel(scene, linearSampler, uv - vec2f(0, texel.y), 0).rgb + over));
    let s = film(bright * (keep * textureSampleLevel(scene, linearSampler, uv + vec2f(0, texel.y), 0).rgb + over));
    let e = film(bright * (keep * textureSampleLevel(scene, linearSampler, uv + vec2f(texel.x, 0), 0).rgb + over));
    let w = film(bright * (keep * textureSampleLevel(scene, linearSampler, uv - vec2f(texel.x, 0), 0).rgb + over));
    // Contrast-adaptive (AMD CAS): strong in flat detail, off at hard edges, so that nothing rings.
    let low = min(c, min(min(n, s), min(e, w)));
    let high = max(c, max(max(n, s), max(e, w)));
    let weight = -.2 * f.sharpen * saturate(2 - 20 * through) * sqrt(saturate(min(low, 1 - high) / max(high, vec3f(.0001))));
    sharp = saturate((c + weight * (n + s + e + w)) / (1 + 4 * weight));
  }
  let grey = dot(sharp, LUMA);
  let rich = mix(vec3f(grey), sharp, f.saturation);
  let graded = mix(rich, rich * rich * (3 - 2 * rich), f.contrast);
  // Half a level of noise hides the steps in skies and night gradients.
  return vec4f(graded + (hash(pos.xy) - .5) / 255, 1);
}
