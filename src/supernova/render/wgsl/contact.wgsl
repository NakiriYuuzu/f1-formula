// Soft occlusion under a car, on a quad just above the road. Where there is ambient occlusion it belongs to that, otherwise it
// darkens the road itself.
struct Contact { @builtin(position) clip: vec4f, @location(0) local: vec2f, @location(1) @interpolate(flat) car: u32 }
@vertex fn chassisShadow(@builtin(vertex_index) vertex: u32, @builtin(instance_index) car: u32) -> Contact {
  let body = poses[1u + 9u * car].model;
  let corners = array<vec2f, 6>(vec2f(-1,-1), vec2f(1,-1), vec2f(1,1), vec2f(-1,-1), vec2f(1,1), vec2f(-1,1));
  let p = corners[vertex] * vec2f(1.55, 3.25);
  let point = body * vec4f(p.x, .022, p.y, 1);
  return Contact(projectWorld(point.xyz), p, car);
}
// The share of the light that gets there. Metres sideways and forward from the middle of the car.
fn underCar(place: vec2f) -> f32 {
  let p = abs(place);
  let front = place.y > 0;
  let underbody = 1 - smoothstep(.08, .89, length(max(p - vec2f(.62, select(1.84, 2.06, front)), vec2f(0))));
  // The middle of each tread, TYRES in contract.ts.
  let tyre = 1 - smoothstep(.12, .51, length((p - vec2f(select(.7725, .82, front), 1.8)) * vec2f(select(.96, 1.08, front), .82)));
  let floor = 1 - smoothstep(.27, .92, length(max(p - vec2f(.28, 1.03), vec2f(0))));
  return pow(1 - max(underbody * .62 + floor * .24, tyre * .94), 2.2);
}
@fragment fn contactShade(i: Contact) -> @location(0) vec4f { return vec4f(0, 0, 0, 1 - underCar(i.local)); }
@fragment fn contactOcclusion(i: Contact) -> @location(0) vec4f {
  let body = poses[1u + 9u * i.car].model;
  let place = f.eye + fromEye(floor(i.clip.xy) * 2 + .5, textureLoad(halfDepth, vec2i(i.clip.xy), 0).r) - body[3].xyz;
  let local = vec3f(dot(place, body[0].xyz) / dot(body[0], body[0]), dot(place, body[1].xyz), dot(place, body[2].xyz) / dot(body[2], body[2]));
  return vec4f(mix(underCar(local.xz), 1, smoothstep(.04, .2, abs(local.y))));
}
