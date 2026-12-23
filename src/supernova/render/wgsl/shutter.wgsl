// The scene as an open shutter and a long lens blur it, at half the size: composite.wgsl shows it where the blur is wider than its
// pixels. Cars stay out of it, so that they neither smear nor leave a rim. Alpha is the share of the looks that met no car.
@fragment fn shutter(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let uv = pos.xy / vec2f(textureDimensions(scene) / 2);
  var depth: f32;
  if (OCCLUSION) { depth = textureLoad(halfDepth, vec2i(pos.xy), 0).r; } else { depth = textureLoad(sceneDepth, vec2i(uv * f.size), 0); }
  let blur = smear(uv, depth);
  let wide = max(length(blur.xy), blur.z);
  if (wide < 1) { return vec4f(0); }
  let seed = hash(pos.xy + 61 * fract(f.time * 7.13));
  let taps = clamp(u32(wide * .4) + 2, 4, BLUR_TAPS);
  // Out of focus: a spiral, each look the golden angle on from the last.
  var out = select(vec2f(0), .5 * blur.z * vec2f(cos(6.2832 * seed), sin(6.2832 * seed)), blur.z > 0);
  var sum = vec4f(0);
  for (var i = 0u; i < taps; i++) {
    let t = (f32(i) + seed) / f32(taps);
    let c = textureSampleLevel(scene, linearSampler, uv + (blur.xy * (t - .5) + out * sqrt(fract(t + .5))) / f.size, 0);
    sum += vec4f(min(c.rgb, vec3f(64)), 1) * (1 - isCar(c.a));
    out = vec2f(-.73737 * out.x - .67549 * out.y, .67549 * out.x - .73737 * out.y);
  }
  return sum / f32(taps);
}
