// The scene as still water mirrors it: everything is turned over at the level of the water.
@vertex fn mirrorScene(v: Vertex) -> Fragment {
  var out = transform(v);
  out.clip = turnedOver(out.p);
  out.local = vec3f(out.p.y - f.mirrorLevel, 0, 0);
  if (out.kind == RAIN_LIGHT) { out.signals.x = 1 + lampMean(out.signals.x); }
  return out;
}
@fragment fn reflected(in: Fragment) -> @location(0) vec4f {
  if (in.local.x < .025) { discard; }
  return mirroredLight(in.p, normalize(in.normal), in.color, emission(in), in.local.x);
}
// Paint in a mirror of the car: under lacquer it is deeper than in the light of the still water, and takes some of the sky.
@fragment fn reflectedCar(in: Fragment) -> @location(0) vec4f {
  let n = normalize(in.normal);
  return mirroredLight(in.p, n, in.color * .72, emission(in) + skylight.horizon.rgb * (.012 + .05 * saturate(n.y)), in.local.x);
}
// The lap in a mirror of the car: its kinds of ground by their mean colours, see road.wgsl.
@fragment fn reflectedRoad(in: Fragment) -> @location(0) vec4f {
  if (in.local.x < .025) { discard; }
  var color = in.color;
  let at = in.material.xy;
  let block = (at.y - 1) / 2.4;
  let blur = max(fwidth(block), 1e-4);
  if (in.kind == ASPHALT) { color = select(vec3f(dot(color, LUMA)), vec3f(roadMap.tar) * (1 - .35 * exp(-at.x * at.x / 3)), at.y >= 1); }
  if (in.kind == KERB && at.y >= 1) {
    let red = saturate((abs(fract(block) - .5) - .25) / blur + .5);
    color = mix(vec3f(.6), vec3f(.4, .03, .035), red);
  }
  // Water on it takes the light of the sky from behind.
  return mirroredLight(in.p, vec3f(0, 1, 0), mix(color, color * .5, f.wet), skylight.horizon.rgb * (.3 * f.wet), in.local.x);
}
