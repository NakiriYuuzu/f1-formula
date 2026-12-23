// The scene as the wet road mirrors it: everything is turned over at the height of the road below it, so that a picture of a
// hilly lap stays joined to what it mirrors.
@vertex fn mirrorScene(v: Vertex) -> Fragment {
  var out = transform(v);
  var road = mirrorHeight(out.p.xz);
  // A car knows better than the map what it stands on.
  if (out.vehicle > 0) { road += out.car.x - mirrorHeight(poses[1u + v.instance * 9u].model[3].xz); }
  out.clip = projectWorld(vec3f(out.p.x, 2 * road - out.p.y, out.p.z));
  out.local = vec3f(out.p.y - road, 0, 0);
  if (out.kind == RAIN_LIGHT) { out.signals.x = 1 + lampMean(out.signals.x); }
  return out;
}
@fragment fn reflected(in: Fragment) -> @location(0) vec4f {
  if (in.local.x < .025) { discard; }
  if (in.kind == LEAVES && textureSampleLevel(oak, linearSampler, in.material.xy, 2).a < .45) { discard; }
  return mirroredLight(in.p, normalize(in.normal), in.color, emission(in), in.local.x);
}
