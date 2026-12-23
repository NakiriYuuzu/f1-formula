// The scene as the wet road mirrors it: everything is turned over at the height of the road below it, so that a picture of a
// hilly lap stays joined to what it mirrors.
@vertex fn mirrorScene(v: Vertex) -> Fragment {
  var out = transform(v);
  var road = mirrorHeight(out.p.xz);
  // A car knows better than the map what it stands on.
  if (out.vehicle > 0) { road += out.car.x - mirrorHeight(poses[1u + v.instance * 9u].model[3].xz); }
  out.clip = projectWorld(vec3f(out.p.x, 2 * road - out.p.y, out.p.z));
  out.local = vec3f(out.p.y - road, 0, 0);
  return out;
}
// Alpha: 1 / metres from the eye to the mirrored place, which tells how far a rough road blurs it. 0 is the sky.
@fragment fn reflected(in: Fragment) -> @location(0) vec4f {
  if (in.local.x < .025) { discard; }
  if (in.kind == LEAVES && textureSampleLevel(oak, linearSampler, in.material.xy, 2).a < .45) { discard; }
  let n = normalize(in.normal);
  let lamps = f.night * (.3 + .25 * saturate(n.y)) * (1 - smoothstep(9, 16, in.local.x));
  let light = skylight.sun.rgb * saturate(dot(n, f.sun)) * .31831 + ambient(n) + lamps;
  let far = length(f.eye - in.p + vec3f(0, 2 * in.local.x, 0));
  // The atmosphere layer only sees the road the mirror lies in, so the mirrored distance takes its haze here.
  return vec4f(mix(in.color * light + emission(in), skylight.horizon.rgb, hazeOver(far)), 1 / far);
}
