// Soft occlusion under a car, on a quad just above the road.
struct Contact { @builtin(position) clip: vec4f, @location(0) local: vec2f, @location(1) @interpolate(flat) strength: f32, @location(2) @interpolate(flat) tyres: f32 }
@vertex fn chassisShadow(@builtin(vertex_index) vertex: u32, @builtin(instance_index) car: u32) -> Contact {
  let body = poses[1u + 9u * car].model;
  let corners = array<vec2f, 6>(vec2f(-1,-1), vec2f(1,-1), vec2f(1,1), vec2f(-1,-1), vec2f(1,1), vec2f(-1,1));
  let p = corners[vertex] * vec2f(1.55, 3.1);
  let size = poses[8u + 9u * car].data.zw;
  let shade = poses[9u + 9u * car].data; // yaw, pitch of the road, height over it, strength
  var point = (body * vec4f(p.x, .022, p.y, 1)).xyz;
  if (size.x > 0) {
    // Off its wheels: flat on the road, as long and as wide as the car is seen from above.
    let ahead = vec2f(sin(shade.x), cos(shade.x));
    let q = size * p.yx;
    let middle = body[1].xz * .45;
    let spread = middle + ahead * q.x + vec2f(ahead.y, -ahead.x) * q.y;
    point = body[3].xyz + vec3f(spread.x, .03 - shade.z + tan(shade.y) * dot(spread, ahead), spread.y);
  }
  var clip = projectWorld(point);
  // (it lies there at any angle to the slope: .2 m nearer the camera, the ground's rise does not cut it)
  if (size.x > 0) { clip.z *= clip.w / max(clip.w - .2, .1); }
  return Contact(clip, p, shade.w, poses[7u + 9u * car].data.w);
}
@fragment fn contactShade(i: Contact) -> @location(0) vec4f {
  let p = abs(i.local);
  let underbody = 1 - smoothstep(.08, .89, length(max(p - vec2f(.62, 1.84), vec2f(0))));
  let tyre = 1 - smoothstep(.12, .51, length((p - vec2f(.82, 1.8)) * vec2f(1.15, .82)));
  let floor = 1 - smoothstep(.27, .92, length(max(p - vec2f(.28, 1.03), vec2f(0))));
  return vec4f(0, 0, 0, 1 - pow(1 - max((underbody * .62 + floor * .24) * i.strength, tyre * .94 * i.tyres), 2.2));
}
