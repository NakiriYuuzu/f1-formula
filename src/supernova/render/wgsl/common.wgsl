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
// The red lights at the back of the cars, by poses[6].data.x: 0 off, 1 on but dark between two flashes, 2 lit. Only the lamp itself
// flashes. What it lights, spray and wet road, keeps the mean of its light: a large red area may not flash (WCAG 2.3.1).
fn lampNow(signal: f32) -> f32 { return max(0, signal - 1); }
fn lampMean(signal: f32) -> f32 { return .5 * min(1, signal); }
// The alpha of the scene is an amount of light, see leaving() in light.wgsl, and far below zero a mark. Sparks have one: the shutter leaves
// them as they are. And wherever such a lamp is on, lit or dark at the moment, alpha tells its share of the pixel.
const SPARK_ALPHA = -8.;
const LAMP_ALPHA = -64.;
fn marked(alpha: f32) -> f32 { return saturate(alpha / SPARK_ALPHA); }
fn rearLamp(alpha: f32) -> f32 { return saturate((alpha - SPARK_ALPHA) / (LAMP_ALPHA - SPARK_ALPHA)); }
// One of them shines with 800 cd at least, which is 54 000 cd/m2 over the whole panel (FIA 8874-2019), in the red of an LED.
const RAIN_LIGHT_COLOUR = vec3f(4.26, .128, .043); // of luminance 1
const RAIN_LIGHT_LUMINANCE = 54.; // thousands of cd/m2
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
// What a film of water leaves of the light that matt ground sends back: most of it is thrown down again from below the
// surface, .475 of it, and lost there (Angstrom's film). The mirror of the film comes on top.
fn drenched(base: vec3f) -> vec3f { return base * .525 / (1 - .475 * base); }
