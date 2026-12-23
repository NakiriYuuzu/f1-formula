// Foam blocks, one box per instance.
struct Block { place: vec4f /* centre, yaw */, size: vec4f /* width, height, depth, red */ }
struct Foam {
  @builtin(position) clip: vec4f,
  @location(0) p: vec3f,
  @location(1) normal: vec3f,
  @location(2) @interpolate(flat) red: f32,
  @location(3) at: vec3f, // metres on the face of a piece as its reader sees it, and whether it is one that is read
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
  return Foam(projectWorld(world), world, turned(n, block.place.w), block.size.w, vec3f(side * p.x * block.size.x, p.y * block.size.y, f32(axis == 2u)));
}
@vertex fn block(@builtin(vertex_index) id: u32, @builtin(instance_index) instance: u32) -> Foam { return foam(id, instance); }
@vertex fn blockShadow(@builtin(vertex_index) id: u32, @builtin(instance_index) instance: u32) -> @builtin(position) vec4f {
  return castShadow(foam(id, instance).p);
}
fn paint(red: f32) -> vec3f { return mix(vec3f(.78, .78, .75), vec3f(.68, .06, .015), red); }
@fragment fn foamLight(in: Foam) -> @location(0) vec4f {
  var s: Surface;
  s.p = in.p;
  s.v = normalize(f.eye - in.p);
  s.n = in.normal;
  // Arrows point the way the road goes: `red` is 2 or 3 where that is to the left.
  let red = in.red % 2;
  let along = in.at.x * select(1., -1., in.red > 1.5) + abs(in.at.y) * .9;
  let arrow = in.at.z * (1 - smoothstep(-.5, .5, (abs(fract(along / .15 + .3) - .5) - .22) / max(fwidth(along) / .15, .001)));
  s.base = mix(paint(red), paint(1 - red), arrow * red) * (.93 + .07 * noise(in.p.xz * 41 + in.p.y * 67));
  s.rough = .92;
  s.dielectric = .04;
  return lit(s);
}
