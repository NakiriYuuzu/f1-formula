// Lays the small picture of the puffs over the scene. Of the four small pixels around, those count that lie as deep as this one.
@fragment fn mistOver(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let depth = f.near / max(textureLoad(sceneDepth, vec2i(pos.xy), 0), 1e-7);
  let at = pos.xy * fx.small / f.size - .5;
  let base = floor(at);
  let t = at - base;
  let last = vec2i(fx.small) - 1;
  var sum = vec4f(0);
  var weights = 1e-5;
  for (var i = 0; i < 4; i++) {
    let step = vec2i(i & 1, i >> 1u);
    let texel = clamp(vec2i(base) + step, vec2i(0), last);
    let there = f.near / max(textureLoad(smallDepth, texel, 0), 1e-7);
    let share = mix(1 - t, t, vec2f(step));
    let weight = (share.x * share.y + .002) / (.03 + abs(there - depth) / min(there, depth));
    sum += weight * textureLoad(smallMist, texel, 0);
    weights += weight;
  }
  return sum / weights;
}
