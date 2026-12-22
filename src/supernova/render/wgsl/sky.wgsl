// The sky as light source: written by layers/atmosphere.ts, read by every lit surface.
fn harmonics(n: vec3f) -> array<f32, 9> {
  return array(.282095, .488603 * n.y, .488603 * n.z, .488603 * n.x, 1.092548 * n.x * n.y, 1.092548 * n.y * n.z,
    .315392 * (3 * n.z * n.z - 1), 1.092548 * n.x * n.z, .546274 * (n.x * n.x - n.y * n.y));
}
// Light of the sky and the ground on a surface, as the radiance of a white one. Without the sun.
fn ambient(n: vec3f) -> vec3f {
  let terms = harmonics(n);
  var sum = vec3f(0);
  for (var i = 0; i < 9; i++) { sum += skylight.sh[i].rgb * terms[i]; }
  return max(sum, vec3f(0));
}
const DOME_LEVELS = 5.;
fn roughnessOf(level: f32) -> f32 { return pow(level / DOME_LEVELS, 1.4); }
