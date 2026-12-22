// Glow: the picture is halved step by step and added back up (dual filter, ARM SIGGRAPH 2015).
struct Screen { @builtin(position) p: vec4f, @location(0) uv: vec2f }
@vertex fn screen(@builtin(vertex_index) id: u32) -> Screen {
  let p = covering(id);
  return Screen(p, p.xy * vec2f(.5, -.5) + .5);
}
fn tap(uv: vec2f) -> vec3f { return textureSampleLevel(source, linearSampler, uv, 0).rgb; }

// Four bilinear taps cover the 4 x 4 pixels. The weights keep one glinting pixel from filling the glow, frame by frame,
// and the clamp keeps one broken pixel (NaN) from blacking out the picture through the glow and the exposure.
@fragment fn quarter(in: Screen) -> @location(0) vec4f {
  let texel = 1 / vec2f(textureDimensions(source));
  var sum = vec4f(0);
  for (var i = 0u; i < 4u; i++) {
    let c = clamp(tap(in.uv + texel * (vec2f(f32(i & 1u), f32(i >> 1u)) * 2 - 1)), vec3f(0), vec3f(64));
    sum += vec4f(c, 1) / (1 + max(c.r, max(c.g, c.b)));
  }
  return vec4f(sum.rgb / sum.w, 1);
}
@fragment fn halve(in: Screen) -> @location(0) vec4f {
  let d = 1 / vec2f(textureDimensions(source));
  let sum = tap(in.uv) * 4 + tap(in.uv - d) + tap(in.uv + d) + tap(in.uv + vec2f(d.x, -d.y)) + tap(in.uv + vec2f(-d.x, d.y));
  return vec4f(sum / 8, 1);
}
@fragment fn double(in: Screen) -> @location(0) vec4f {
  let d = .5 / vec2f(textureDimensions(source));
  let sum = tap(in.uv + vec2f(-2 * d.x, 0)) + tap(in.uv + vec2f(2 * d.x, 0)) + tap(in.uv + vec2f(0, -2 * d.y)) + tap(in.uv + vec2f(0, 2 * d.y))
    + 2 * (tap(in.uv + d) + tap(in.uv - d) + tap(in.uv + vec2f(d.x, -d.y)) + tap(in.uv + vec2f(-d.x, d.y)));
  return vec4f(sum / 12, 1);
}
