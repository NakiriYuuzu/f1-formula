// The atmosphere layer only sees the road the mirror lies in, so the mirrored distance takes its haze here.
// Windows as facade() in surface.wgsl has them: dark by day, some of them lit at night.
fn panes(in: Fragment, wall: vec3f, light: vec3f) -> vec3f {
  let variation = hash(floor(in.material.xy) + floor(wall.rb * 15));
  let edge = abs(fract(in.material.xy) - .5);
  let glass = step(max(edge.x - mix(.315, .47, step(wall.r, wall.b)), edge.y - mix(.325, .405, step(wall.r, wall.b))), 0);
  return mix(wall * light, vec3f(.05, .06, .07) * light + vec3f(1.0, .72, .39) * f.night * step(.76, variation) * .82, glass);
}
@fragment fn reflected(in: Fragment) -> @location(0) vec4f {
  if (dot(f.roadPlane, vec4f(in.p, 1)) < .025 || in.material.w > 0) { discard; }
  if (in.kind == LEAVES && textureSampleLevel(oak, linearSampler, in.material.xy, 2).a < .45) { discard; }
  let n = normalize(in.normal);
  let light = skylight.sun.rgb * saturate(dot(n, f.sun)) * .31831 + ambient(n);
  let seen = select(in.color * light, panes(in, in.color, light), in.kind == FACADE);
  return vec4f(mix(seen + emission(in), skylight.horizon.rgb, hazeOver(length(f.eye - in.p))), 1);
}
