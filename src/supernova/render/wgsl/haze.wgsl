// Light lost and gained between a surface and the eye. The MSAA samples are averaged, so that wires keep their edges.
@fragment fn haze(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let ray = viewRay(pos.xy);
  var veil = 0.;
  for (var i = 0; i < SAMPLES; i++) {
    let d = distanceAt(pos.xy, ray, i);
    veil += select(hazeOver(d), 0., d > 1e8);
  }
  veil /= f32(SAMPLES);
  // Towards the sun the haze itself shines.
  let glare = vec3f(.5, .37, .2) * pow(saturate(dot(ray, f.sun)), 6) * (1 - f.wet) * (1 - f.night);
  return vec4f((horizon() + glare) * veil, veil);
}
