// One mip level from the one before it: a tent four texels of the finer level to each side.
@compute @workgroup_size(8, 8) fn soften(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(written);
  if (any(id.xy >= size)) { return; }
  let uv = (vec2f(id.xy) + .5) / vec2f(size);
  let d = 1 / vec2f(textureDimensions(source));
  var sum = textureSampleLevel(source, linearSampler, uv, 0) * 4;
  for (var i = 0u; i < 4; i++) {
    let corner = vec2f(f32(i & 1), f32(i >> 1)) * 2 - 1;
    sum += textureSampleLevel(source, linearSampler, uv + corner * d, 0) * 2;
    sum += textureSampleLevel(source, linearSampler, uv + select(vec2f(corner.x, 0), vec2f(0, corner.y), corner.x == corner.y) * 2.4 * d, 0);
  }
  textureStore(written, id.xy, sum / 16);
}
