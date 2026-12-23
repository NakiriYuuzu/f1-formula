// While the shutter was open, for shutter.wgsl and composite.wgsl.

// Is this pixel a car? 0..1, see car().
fn isCar(alpha: f32) -> f32 { return saturate(-2 * alpha); }
// The path of what stands still here over the picture, and the spread of a point that is out of
// focus (pixels). The road near the followed car stays sharp: its shadow goes with it.
fn smear(uv: vec2f, depth: f32) -> vec3f {
  let ray = vec3f((uv * vec2f(2, -2) + vec2f(-1, 1)) * f.halfView, -1);
  let near = depth / f.near;
  let off = -f.travel * near - cross(f.turn, ray);
  let clear = smoothstep(2.6, 4.4, length(ray / max(near, 1e-5) - f.subject));
  let path = (off.xy + ray.xy * off.z) / f.halfView * vec2f(.5, -.5) * f.size * clear;
  return vec3f(path * min(1, .05 * f.size.x / max(length(path), 1e-3)), .5 * f.size.y * f.aperture * abs(1 / max(f.focus, 1e-3) - near) / f.halfView.y);
}
