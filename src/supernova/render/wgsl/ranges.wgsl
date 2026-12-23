// The nearest and the farthest depth in squares of the picture, each level from the one before it, for search.wgsl.

// The nearest and the farthest of four squares, and of the odd ones at the end of a row or a column.
fn gathered(id: vec2u, first: bool) -> vec2f {
  let last = vec2i(textureDimensions(finer)) - 1;
  let corner = 2 * vec2i(id);
  let more = vec2i(1) + select(vec2i(0), vec2i(1), corner + 2 == last);
  var range = vec2f(0, 1);
  for (var y = 0; y <= more.y; y++) { for (var x = 0; x <= more.x; x++) {
    let one = textureLoad(finer, min(corner + vec2i(x, y), last), 0).rg;
    range = vec2f(max(range.x, one.r), min(range.y, select(one.g, one.r, first)));
  } }
  return range;
}
@compute @workgroup_size(8, 8) fn firstRange(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= textureDimensions(coarser))) { return; }
  textureStore(coarser, id.xy, vec4f(gathered(id.xy, true), 0, 0));
}
@compute @workgroup_size(8, 8) fn nextRange(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= textureDimensions(coarser))) { return; }
  textureStore(coarser, id.xy, vec4f(gathered(id.xy, false), 0, 0));
}
