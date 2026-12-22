// The nearest caster of every 8 x 8 texels of a shadow map. One look at it tells most of the picture that nothing is in its light.
@fragment fn reduce(@builtin(position) pos: vec4f) -> @builtin(frag_depth) f32 {
  let size = vec2f(textureDimensions(whole));
  let corner = floor(pos.xy) * 8 + 1;
  var nearest = vec4f(1);
  for (var i = 0u; i < 16; i++) { nearest = min(nearest, textureGather(whole, texels, (corner + 2 * vec2f(f32(i & 3), f32(i >> 2))) / size)); }
  return min(min(nearest.x, nearest.y), min(nearest.z, nearest.w));
}
