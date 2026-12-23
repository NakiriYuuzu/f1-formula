// The lap seen from above, see roadMap.ts. Reads group 3.

// Height of the road beside a place, and how many metres inside its edge that lies (negative outside).
fn roadAt(xz: vec2f) -> vec2f {
  let last = vec2f(textureDimensions(roads)) - 1;
  let at = clamp((xz - roadMap.corner) * roadMap.step, vec2f(0), last);
  let i = vec2i(at);
  let far = min(i + 1, vec2i(last));
  let t = at - floor(at);
  let road = mix(mix(textureLoad(roads, i, 0), textureLoad(roads, vec2i(far.x, i.y), 0), t.x),
    mix(textureLoad(roads, vec2i(i.x, far.y), 0), textureLoad(roads, far, 0), t.x), t.y);
  return select(road.xy, road.zw, f.bridge > 0);
}
// The height at which the wet road mirrors what stands here. Far away it is the road under the car: there the lap has turned
// away and nobody sees it, and a hill must not be mirrored at its own foot.
fn mirrorHeight(xz: vec2f) -> f32 {
  let car = f.probe;
  return mix(roadAt(xz).x, car.y - .84, smoothstep(MIRROR_NEAR, MIRROR_FAR, length(xz - car.xz)));
}
