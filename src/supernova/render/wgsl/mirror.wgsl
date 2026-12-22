// The haze layer only sees the road the mirror lies in, so the mirrored distance takes its haze here.
@fragment fn reflected(in: Fragment) -> @location(0) vec4f {
  if (dot(f.roadPlane, vec4f(in.p, 1)) < .025 || in.material.w > 0) { discard; }
  if (in.kind == LEAVES && textureSampleLevel(oak, linearSampler, in.material.xy, 2).a < .45) { discard; }
  let diffuse = .28 + .92 * saturate(dot(in.normal, f.sun));
  let light = diffuse * mix(1.0, .45, f.night);
  return vec4f(mix(in.color * light + emission(in), horizon(), hazeOver(length(f.eye - in.p))), 1);
}
