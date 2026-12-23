// Lays the small picture of the puffs over the scene. Of the four small pixels around, those count that lie as deep as this one: as each of its samples,
// so that thin edges stay smooth.
@fragment fn mistOver(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let at = pos.xy * fx.small / f.size - .5;
  let base = floor(at);
  let t = at - base;
  let last = vec2i(fx.small) - 1;
  var texels: array<vec4f, 4>;
  var there: vec4f;
  for (var i = 0; i < 4; i++) {
    let texel = clamp(vec2i(base) + vec2i(i & 1, i >> 1u), vec2i(0), last);
    texels[i] = textureLoad(smallMist, texel, 0);
    there[i] = f.near / max(textureLoad(smallDepth, texel, 0), 1e-7);
  }
  let near = vec4f((1 - t.x) * (1 - t.y), t.x * (1 - t.y), (1 - t.x) * t.y, t.x * t.y) + .002;
  var weights = vec4f(0);
  for (var i = 0; i < SAMPLES; i++) {
    let depth = vec4f(f.near / max(textureLoad(sceneDepth, vec2i(pos.xy), i), 1e-7));
    let alike = near / (.03 + abs(there - depth) / min(there, depth));
    weights += alike / (dot(alike, vec4f(1)) * f32(SAMPLES));
  }
  return texels[0] * weights.x + texels[1] * weights.y + texels[2] * weights.z + texels[3] * weights.w;
}
