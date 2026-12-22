// The share of light that reaches a height from outside the air.
@compute @workgroup_size(8, 8) fn throughAir(@builtin(global_invocation_id) id: vec3u) {
  let x = outset((vec2f(id.xy) + .5) / THROUGH, THROUGH);
  let gap = SHELL - a.altitude;
  let full = sqrt(gap * (2 * floorRadius() + gap));
  let rho = full * x.y;
  let r = sqrt(rho * rho + floorRadius() * floorRadius());
  let height = rho * rho / (r + floorRadius());
  let shortest = gap - height;
  let d = shortest + x.x * (rho + full - shortest);
  let up = select(clamp((full * full - rho * rho - d * d) / (2 * r * d), -1, 1), 1., d < 1e-4);
  var depth = vec3f(0);
  var last = 0.;
  for (var i = 0; i < 48; i++) {
    let share = (f32(i) + 1) / 48;
    let end = d * share * share;
    depth += mediumAt(heightAlong(height, up, .5 * (last + end))).lost * (end - last);
    last = end;
  }
  textureStore(written, id.xy, vec4f(exp(-depth), 1));
}
