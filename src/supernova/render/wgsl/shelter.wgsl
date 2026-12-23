// What keeps the rain off, from the map of shadows.ts. Reads group 1. There is a map only while it rains.
fn shelterMap() -> u32 { return u32(f.slot) % CASCADES; }

// Height of the highest thing at a place, where the rain lands. Beyond the map: far below.
fn roofAt(xz: vec2f) -> f32 {
  let at = (xz - f.shelter.xy) * f.shelter.z + .5;
  if (f.shelter.z <= 0 || any(abs(at - .5) >= vec2f(.499))) { return -1e6; }
  let depth = textureLoad(shadowMap, vec2i(at * vec2f(textureDimensions(shadowMap))), shelterMap(), 0);
  return select(f.shelter.w - depth * SHELTER_DEPTH, -1e6, depth >= 1);
}
