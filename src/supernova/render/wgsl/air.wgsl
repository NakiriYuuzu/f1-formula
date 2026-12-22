// For the air stage: what the main pass left behind each pixel. Reads group 1 of the air stage.

// Distance in metres along the view ray, one MSAA sample. Zero depth is the sky: farther than anything.
fn distanceAt(pixel: vec2f, ray: vec3f, sample: i32) -> f32 {
  let depth = textureLoad(sceneDepth, vec2i(pixel), sample);
  if (depth <= 0) { return 1e9; }
  let forward = vec3f(f.clip[0].w, f.clip[1].w, f.clip[2].w);
  return f.depthOffset / (depth - f.depthScale) / dot(ray, forward);
}
