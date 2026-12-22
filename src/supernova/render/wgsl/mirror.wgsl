@fragment fn reflected(in: Fragment) -> @location(0) vec4f {
  if (dot(f.roadPlane, vec4f(in.p, 1)) < .025 || in.material.w > 0) { discard; }
  if (in.kind == LEAVES && textureSampleLevel(oak, linearSampler, in.material.xy, 2).a < .45) { discard; }
  let diffuse = .28 + .92 * saturate(dot(in.normal, f.sun));
  let light = diffuse * mix(1.0, .45, f.night);
  return vec4f(in.color * light + emission(in), 1);
}
