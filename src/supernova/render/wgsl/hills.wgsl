// How high hills and woods stand between a place and the sun, for pastHills() in light.wgsl: they are too far away for the
// shadow map. Needs heights.wgsl.
// `sweep`: horizontal direction to the sun, first row to renew, edge of the map.

fn landAt(level: u32, at: vec2f) -> f32 {
  let q = (at - land.origin.xy) / land.levels[level].z;
  let node = vec2i(floor(q));
  let t = q - vec2f(node);
  return mix(mix(heightOf(level, node), heightOf(level, node + vec2i(1, 0)), t.x),
    mix(heightOf(level, node + vec2i(0, 1)), heightOf(level, node + 1), t.x), t.y);
}
@compute @workgroup_size(8, 8) fn hills(@builtin(global_invocation_id) id: vec3u) {
  let texel = vec2u(id.x, id.y + u32(sweep.row));
  let cell = 1 / (select(f.land.w, f.land.z, id.z == 0) * sweep.size);
  let place = f.land.xy + (vec2f(texel) + .5 - sweep.size / 2) * cell;
  let near = .496 / f.land.z;
  let far = .496 / f.land.w;
  let here = landAt(select(5u, 2u, id.z == 0), place);
  var steepest = -1.;
  var nearness = 0.;
  for (var s = select(110., 16., id.z == 0); s < 34000; s *= 1.13) {
    let at = place + sweep.sun * s;
    let out = max(abs(at.x - f.land.x), abs(at.y - f.land.y));
    if (out > far) { break; }
    // The nodes of the coarser levels are as far apart as the steps of the walk.
    let level = select(5 + u32(clamp(log2(s * .13 / 80), 0, 2)), 2 + u32(clamp(log2(s * .13 / 10), 0, 2)), out < near);
    let rise = (landAt(level, at) - here - 1) / s;
    if (rise > steepest) { steepest = rise; nearness = 1 / max(s, 150.); }
  }
  textureStore(horizon, texel, id.z, vec4f(steepest, nearness, here, 0));
}
