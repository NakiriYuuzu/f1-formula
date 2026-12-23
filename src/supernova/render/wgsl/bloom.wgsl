// Glow: the picture is halved step by step and added back up (dual filter, ARM SIGGRAPH 2015). `source` is read, `written` is filled.
fn tap(uv: vec2f) -> vec3f { return textureSampleLevel(source, linearSampler, uv, 0).rgb; }
fn placeOf(pixel: vec3u) -> vec2f { return (vec2f(pixel.xy) + .5) / vec2f(textureDimensions(written)); }

// Four bilinear taps cover the 4 x 4 pixels. The weights keep one glinting pixel from filling the glow, frame by frame,
// and the clamp keeps one broken pixel (NaN) from blacking out the picture through the glow and the exposure.
@compute @workgroup_size(8, 8) fn quarter(@builtin(global_invocation_id) pixel: vec3u) {
  let uv = placeOf(pixel);
  let texel = 1 / vec2f(textureDimensions(source));
  var sum = vec4f(0);
  for (var i = 0u; i < 4u; i++) {
    let c = clamp(tap(uv + texel * (vec2f(f32(i & 1u), f32(i >> 1u)) * 2 - 1)), vec3f(0), vec3f(64));
    sum += vec4f(c, 1) / (1 + max(c.r, max(c.g, c.b)));
  }
  textureStore(written, pixel.xy, vec4f(sum.rgb / sum.w, 1));
}
@compute @workgroup_size(8, 8) fn halve(@builtin(global_invocation_id) pixel: vec3u) {
  let uv = placeOf(pixel);
  let d = 1 / vec2f(textureDimensions(source));
  let sum = tap(uv) * 4 + tap(uv - d) + tap(uv + d) + tap(uv + vec2f(d.x, -d.y)) + tap(uv + vec2f(-d.x, d.y));
  textureStore(written, pixel.xy, vec4f(sum / 8, 1));
}
// `level`: what halving has left at this size. It leans by SPREAD to the wider glow below it.
@compute @workgroup_size(8, 8) fn double(@builtin(global_invocation_id) pixel: vec3u) {
  let uv = placeOf(pixel);
  let d = .5 / vec2f(textureDimensions(source));
  let sum = tap(uv + vec2f(-2 * d.x, 0)) + tap(uv + vec2f(2 * d.x, 0)) + tap(uv + vec2f(0, -2 * d.y)) + tap(uv + vec2f(0, 2 * d.y))
    + 2 * (tap(uv + d) + tap(uv - d) + tap(uv + vec2f(d.x, -d.y)) + tap(uv + vec2f(-d.x, d.y)));
  textureStore(written, pixel.xy, vec4f(mix(textureLoad(level, pixel.xy, 0).rgb, sum / 12, SPREAD), 1));
}
