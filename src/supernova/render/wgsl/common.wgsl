// In front of every module, after the Frame, Pose and group 0 declarations.

// Keep millimetre gaps between paint, wings and road markings even kilometres from the origin.
fn projectWorld(world: vec3f) -> vec4f {
  let p = f.clip * vec4f(world - f.eye, 0);
  return vec4f(p.xy, f.near, p.w);
}
fn hash(p: vec2f) -> f32 {
  var a = fract(p.xyx * vec3f(.1031, .1030, .0973));
  a += dot(a, a.yzx + 33.33);
  return fract((a.x + a.y) * a.z);
}
fn noise(p: vec2f) -> f32 {
  let i = floor(p);
  let t = smoothstep(vec2f(0), vec2f(1), fract(p));
  return mix(mix(hash(i), hash(i + vec2f(1, 0)), t.x),
    mix(hash(i + vec2f(0, 1)), hash(i + 1), t.x), t.y);
}
// The red lights at the back of the cars flash together. In between they stay on, dimly.
fn flash() -> f32 { return mix(.12, 1, step(.38, fract(f.time * 3.2))); }
// One triangle over the whole view, at the depth of the sky.
fn covering(id: u32) -> vec4f { return vec4f(f32((id << 1u) & 2u) * 2 - 1, f32(id & 2u) * 2 - 1, 0, 1); }
@vertex fn fullscreen(@builtin(vertex_index) id: u32) -> @builtin(position) vec4f { return covering(id); }
// Unit vector from the eye through a pixel of this view.
fn viewRay(pixel: vec2f) -> vec3f {
  let ndc = pixel / f.size * vec2f(2, -2) + vec2f(-1, 1);
  return normalize((f.unproject * vec4f(ndc, 1, 1)).xyz);
}
// Where a pixel of this view lies, in metres from the eye along the world's axes, by its raw depth.
fn fromEye(pixel: vec2f, depth: f32) -> vec3f {
  let ndc = pixel / f.size * vec2f(2, -2) + vec2f(-1, 1);
  return (f.unproject * vec4f(ndc, 1, 1)).xyz * f.near / depth;
}
// For culling on the GPU: may this sphere (metres) throw a shadow into a box of the sun? Boxes that are not in use take nothing.
fn reachesBox(centre: vec3f, radius: f32, box: u32) -> bool {
  let q = (f.sunView * vec4f(centre, 1)).xyz;
  let off = abs(q.xy - f.cascades[box].xy);
  return f.cascades[box].z > 0 && max(off.x, off.y) < f.cascades[box].z + radius && (q.z - 1) * f.sunDepth < radius;
}
// How much of the view the air near the ground hides over a distance in metres, and what it shows instead: for things that
// the atmosphere layer cannot see the distance of.
fn hazeOver(distance: f32) -> f32 { return 1 - exp(-distance * skylight.sun.a); }
