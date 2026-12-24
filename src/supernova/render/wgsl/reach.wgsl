// The longest path and the widest spread in each square of the picture and those around it: what may pass before a sharp place there.
@compute @workgroup_size(8, 8) fn longest(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(paths);
  let side = (size.x + SQUARES - 1) / SQUARES;
  let first = id.xy * side;
  if (any(first >= size)) { return; }
  let end = min(first + side, size);
  var most = vec4f(0);
  // Every other pixel of every other row: nothing that could pass before something is smaller.
  for (var y = first.y; y < end.y; y += 2) { for (var x = first.x; x < end.x; x += 2) { most = longer(most, textureLoad(paths, vec2u(x, y), 0)); } }
  textureStore(written, id.xy, most);
}
@compute @workgroup_size(8, 8) fn around(@builtin(global_invocation_id) id: vec3u) {
  let last = vec2i(textureDimensions(paths)) - 1;
  var most = vec4f(0);
  for (var i = 0; i < 9; i++) { most = longer(most, textureLoad(paths, clamp(vec2i(id.xy) + vec2i(i % 3, i / 3) - 1, vec2i(0), last), 0)); }
  textureStore(written, id.xy, most);
}
fn longer(a: vec4f, b: vec4f) -> vec4f { return vec4f(select(a.xy, b.xy, dot(b.xy, b.xy) > dot(a.xy, a.xy)), max(a.z, b.z), 0); }
