// While the shutter was open: the path over the picture (pixels) of what stands still here and of what itself goes `moved` metres along the
// axes of the view, and the spread of a point that is out of focus.
fn smear(uv: vec2f, depth: f32, moved: vec3f) -> vec3f {
  let ray = vec3f((uv * vec2f(2, -2) + vec2f(-1, 1)) * f.halfView, -1);
  let near = depth / f.near;
  let off = (moved - f.travel) * near - cross(f.turn, ray);
  let path = (off.xy + ray.xy * off.z) / f.halfView * vec2f(.5, -.5) * f.size;
  return vec3f(path * min(1, .05 * f.size.x / max(length(path), 1e-3)), .5 * f.size.y * f.aperture * abs(1 / max(f.focus, 1e-3) - near) / f.halfView.y);
}
