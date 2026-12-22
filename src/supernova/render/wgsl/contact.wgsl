// Soft occlusion under a car, on a quad just above the road.
struct Contact { @builtin(position) clip: vec4f, @location(0) local: vec2f }
@vertex fn chassisShadow(@builtin(vertex_index) vertex: u32, @builtin(instance_index) car: u32) -> Contact {
  let body = poses[1u + 9u * car].model;
  let corners = array<vec2f, 6>(vec2f(-1,-1), vec2f(1,-1), vec2f(1,1), vec2f(-1,-1), vec2f(1,1), vec2f(-1,1));
  let p = corners[vertex] * vec2f(1.55, 3.1);
  let point = body * vec4f(p.x, .022, p.y, 1);
  return Contact(projectWorld(point.xyz), p);
}
@fragment fn contactShade(i: Contact) -> @location(0) vec4f {
  let p = abs(i.local);
  let underbody = 1 - smoothstep(.08, .89, length(max(p - vec2f(.56, 1.74), vec2f(0))));
  let tyre = 1 - smoothstep(.12, .51, length((p - vec2f(.79, 1.7)) * vec2f(1.15, .82)));
  let floor = 1 - smoothstep(.27, .92, length(max(p - vec2f(.28, 1.03), vec2f(0))));
  return vec4f(0, 0, 0, 1 - pow(1 - max(underbody * .62 + floor * .24, tyre * .94), 2.2));
}
