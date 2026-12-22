// The atmosphere layer only sees the road the mirror lies in, so the mirrored distance takes its haze here.
@fragment fn reflected(in: Fragment) -> @location(0) vec4f {
  if (dot(f.roadPlane, vec4f(in.p, 1)) < .025 || in.material.w > 0) { discard; }
  if (in.kind == LEAVES && textureSampleLevel(oak, linearSampler, in.material.xy, 2).a < .45) { discard; }
  let n = normalize(in.normal);
  let light = skylight.sun.rgb * saturate(dot(n, f.sun)) * .31831 + ambient(n);
  return vec4f(mix(in.color * light + emission(in), skylight.horizon.rgb, hazeOver(length(f.eye - in.p))), 1);
}
