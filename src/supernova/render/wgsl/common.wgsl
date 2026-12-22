// In front of every module, after the Frame, Pose and group 0 declarations.

// Keep millimetre gaps between paint, wings and road markings even kilometres from the origin.
fn projectWorld(world: vec3f) -> vec4f {
  let p = f.clip * vec4f(world - f.eye, 0);
  return vec4f(p.xy, f.depthOffset + f.depthScale * p.w, p.w);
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
// One triangle over the whole view, at the depth of the sky.
fn covering(id: u32) -> vec4f { return vec4f(f32((id << 1u) & 2u) * 2 - 1, f32(id & 2u) * 2 - 1, 0, 1); }
@vertex fn fullscreen(@builtin(vertex_index) id: u32) -> @builtin(position) vec4f { return covering(id); }
// Unit vector from the eye through a pixel of this view.
fn viewRay(pixel: vec2f) -> vec3f {
  let ndc = pixel / f.size * vec2f(2, -2) + vec2f(-1, 1);
  let w = f.unproject * vec4f(ndc, .998, 1);
  return normalize(w.xyz / w.w - f.eye);
}
// The light at the bottom of the sky, which haze and spray scatter towards the eye.
fn horizon() -> vec3f {
  return mix(mix(vec3f(.41, .45, .53), vec3f(.42, .47, .54), f.wet), vec3f(.03, .038, .068), f.night);
}
// How much of the view the air hides over a distance in metres.
fn hazeOver(distance: f32) -> f32 { return 1 - exp(-distance * mix(.00022, .0024, max(f.wet, f.rain))); }
