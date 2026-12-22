// Linear light to the canvas: exposure, glow, sharpening, tone curve, grading. The only place that knows display colour.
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
  let uv = straight + bent.xy;
  let texel = 1 / f.size;
  let blurred = textureSampleLevel(bloom, linearSampler, uv, 0).rgb;
  let glow = blurred * f.glow;
  let gain = exposure[u32(f.slot)];
  let keep = 1 - f.glow;
  let c = film(gain * (keep * mix(textureSampleLevel(scene, linearSampler, uv, 0).rgb, blurred, bent.z) + glow) * (1 - bent.w));
  var sharp = c;
  if (f.sharpen > 0 && bent.z < .06) {
    let n = film(gain * (keep * textureSampleLevel(scene, linearSampler, uv - vec2f(0, texel.y), 0).rgb + glow));
    let s = film(gain * (keep * textureSampleLevel(scene, linearSampler, uv + vec2f(0, texel.y), 0).rgb + glow));
    let e = film(gain * (keep * textureSampleLevel(scene, linearSampler, uv + vec2f(texel.x, 0), 0).rgb + glow));
    let w = film(gain * (keep * textureSampleLevel(scene, linearSampler, uv - vec2f(texel.x, 0), 0).rgb + glow));
    // Contrast-adaptive (AMD CAS): strong in flat detail, off at hard edges, so that nothing rings.
    let low = min(c, min(min(n, s), min(e, w)));
    let high = max(c, max(max(n, s), max(e, w)));
    let weight = -.2 * f.sharpen * sqrt(saturate(min(low, 1 - high) / max(high, vec3f(.0001))));
    sharp = saturate((c + weight * (n + s + e + w)) / (1 + 4 * weight));
  }
  let grey = dot(sharp, LUMA);
  let rich = mix(vec3f(grey), sharp, f.saturation);
  let graded = mix(rich, rich * rich * (3 - 2 * rich), f.contrast);
  // Half a level of noise hides the steps in skies and night gradients.
  return vec4f(graded + (hash(pos.xy) - .5) / 255, 1);
}
