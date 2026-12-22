// The lap seen from above, see roadMap.ts. Reads group 3.

// Height of the road at the nearest place of the lap.
fn roadHeightAt(xz: vec2f) -> f32 {
  let size = vec2f(textureDimensions(roadHeight));
  let at = clamp((xz - roadMap.corner) * roadMap.scale * size - .5, vec2f(0), size - 1.001);
  let i = vec2i(at);
  let t = fract(at);
  let far = min(i + 1, vec2i(size) - 1);
  return mix(mix(textureLoad(roadHeight, i, 0).r, textureLoad(roadHeight, vec2i(far.x, i.y), 0).r, t.x),
    mix(textureLoad(roadHeight, vec2i(i.x, far.y), 0).r, textureLoad(roadHeight, far, 0).r, t.x), t.y);
}
// The height at which the wet road mirrors what stands here. Far away it is the road under the car: there the lap has turned
// away and nobody sees it, and a hill must not be mirrored at its own foot.
fn mirrorHeight(xz: vec2f) -> f32 {
  let car = f.probe;
  return mix(roadHeightAt(xz), car.y - .84, smoothstep(MIRROR_NEAR, MIRROR_FAR, length(xz - car.xz)));
}
