// Foam blocks, one box per instance.
struct Block { place: vec4f /* centre, yaw */, size: vec4f /* width, height, depth, red */ }
struct Foam {
  @builtin(position) clip: vec4f,
  @location(0) p: vec3f,
  @location(1) normal: vec3f,
  @location(2) @interpolate(flat) red: f32,
}
const QUAD = array(vec2f(-.5, -.5), vec2f(.5, -.5), vec2f(.5, .5), vec2f(-.5, -.5), vec2f(.5, .5), vec2f(-.5, .5));
fn turned(v: vec3f, yaw: f32) -> vec3f {
  let s = sin(yaw);
  let c = cos(yaw);
  return vec3f(v.x * c + v.z * s, v.y, v.z * c - v.x * s);
}
fn foam(id: u32, instance: u32, mirror: f32) -> Foam {
  let block = blocks[instance];
  let axis = id / 6u % 3u;
  let side = select(-1., 1., id < 18u);
  let corner = QUAD[id % 6u];
  var p: vec3f;
  p[axis] = .5 * side;
  p[(axis + 1u) % 3u] = corner.x * side;
  p[(axis + 2u) % 3u] = corner.y;
  var n: vec3f;
  n[axis] = side;
  let world = block.place.xyz + turned(p * block.size.xyz, block.place.w);
  let seen = world - f.roadPlane.xyz * ((1 - mirror) * dot(f.roadPlane, vec4f(world, 1)));
  return Foam(projectWorld(seen), world, turned(n, block.place.w), block.size.w);
}
@vertex fn block(@builtin(vertex_index) id: u32, @builtin(instance_index) instance: u32) -> Foam { return foam(id, instance, 1); }
@vertex fn mirrorBlock(@builtin(vertex_index) id: u32, @builtin(instance_index) instance: u32) -> Foam { return foam(id, instance, -1); }
@vertex fn blockShadow(@builtin(vertex_index) id: u32, @builtin(instance_index) instance: u32) -> @builtin(position) vec4f {
  return f.lightClip * vec4f(foam(id, instance, 1).p, 1);
}
fn paint(red: f32) -> vec3f { return mix(vec3f(.78, .78, .75), vec3f(.68, .06, .015), red); }
@fragment fn foamLight(in: Foam) -> @location(0) vec4f {
  var s: Surface;
  s.p = in.p;
  s.v = normalize(f.eye - in.p);
  s.n = in.normal;
  s.base = paint(in.red) * (.93 + .07 * noise(in.p.xz * 41 + in.p.y * 67));
  s.rough = .92;
  s.dielectric = .04;
  s.pixel = in.clip.xy;
  return vec4f(shade(s), 1);
}
@fragment fn foamMirrored(in: Foam) -> @location(0) vec4f {
  if (dot(f.roadPlane, vec4f(in.p, 1)) < .025) { discard; }
  let light = skylight.sun.rgb * saturate(dot(in.normal, f.sun)) * .31831 + ambient(in.normal);
  return vec4f(mix(paint(in.red) * light, skylight.horizon.rgb, hazeOver(length(f.eye - in.p))), 1);
}
