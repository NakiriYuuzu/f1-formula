// Light from outside the air at a height, for a body this far above the horizon (sine). Reads the table `through`.
fn lightThrough(height: f32, up: f32) -> vec3f {
  let h = max(0., height);
  let horizon = -sqrt(h * (2 * floorRadius() + h)) / (floorRadius() + h);
  // The disc sinks below the horizon bit by bit.
  return textureSampleLevel(through, linearSampler, throughCoord(h, max(up, horizon)), 0).rgb * smoothstep(-.0048, .0048, up - horizon);
}
