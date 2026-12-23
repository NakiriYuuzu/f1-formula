// Foam blocks, one box per instance.
struct Block { place: vec4f /* centre, yaw */, size: vec4f /* width, height, depth, red */ }
struct Foam {
  @builtin(position) clip: vec4f,
  @location(0) p: vec3f,
  @location(1) normal: vec3f,
  @location(2) @interpolate(flat) red: f32,
  @location(3) above: f32, // the wet road that mirrors it (m)
}
const QUAD = array(vec2f(-.5, -.5), vec2f(.5, -.5), vec2f(.5, .5), vec2f(-.5, -.5), vec2f(.5, .5), vec2f(-.5, .5));
fn turned(v: vec3f, yaw: f32) -> vec3f {
  let s = sin(yaw);
  let c = cos(yaw);
  return vec3f(v.x * c + v.z * s, v.y, v.z * c - v.x * s);
}
fn foam(id: u32, instance: u32) -> Foam {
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
  return Foam(projectWorld(world), world, turned(n, block.place.w), block.size.w, 0);
}
@vertex fn block(@builtin(vertex_index) id: u32, @builtin(instance_index) instance: u32) -> Foam { return foam(id, instance); }
@vertex fn mirrorBlock(@builtin(vertex_index) id: u32, @builtin(instance_index) instance: u32) -> Foam {
  var out = foam(id, instance);
  let road = mirrorHeight(out.p.xz);
  out.clip = projectWorld(vec3f(out.p.x, 2 * road - out.p.y, out.p.z));
  out.above = out.p.y - road;
  return out;
}
@vertex fn blockShadow(@builtin(vertex_index) id: u32, @builtin(instance_index) instance: u32) -> @builtin(position) vec4f {
  return castShadow(foam(id, instance).p);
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
  return lit(s);
}
@fragment fn foamMirrored(in: Foam) -> @location(0) vec4f {
  if (in.above < .025) { discard; }
  return mirroredLight(in.p, in.normal, paint(in.red), vec3f(0), in.above);
}
