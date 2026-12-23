// How much the road rises for each metre east and south (xy; zw where the lap crosses over itself), without a crease anywhere:
// the slope of a smooth curve through nine heights of the road map.
@compute @workgroup_size(8, 8) fn tilted(@builtin(global_invocation_id) id: vec3u) {
  let last = vec2i(textureDimensions(roads)) - 1;
  if (any(vec2i(id.xy) > last)) { return; }
  var tilt = vec4f(0);
  for (var i = -1; i <= 1; i++) {
    let weight = select(.125, .75, i == 0) * .5 * roadMap.step;
    let across = heights(vec2i(id.xy) + vec2i(1, i), last) - heights(vec2i(id.xy) + vec2i(-1, i), last);
    let along = heights(vec2i(id.xy) + vec2i(i, 1), last) - heights(vec2i(id.xy) + vec2i(i, -1), last);
    tilt += weight * vec4f(across.x, along.x, across.y, along.y);
  }
  textureStore(written, id.xy, tilt);
}
fn heights(at: vec2i, last: vec2i) -> vec2f { return textureLoad(roads, clamp(at, vec2i(0), last), 0).xz; }
