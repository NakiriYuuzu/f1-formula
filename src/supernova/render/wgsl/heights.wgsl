// Nodes are counted from the north-west corner of the horizon in steps of their level, so that a node of one level is at
// half the count in the next.
fn heightOf(level: u32, node: vec2i) -> f32 {
  let at = node - vec2i(land.levels[level].xy);
  if (level < 2u) { return land.heights.x + land.heights.y * f32(textureLoad(besideHeights, at, level).r); }
  let ring = (level - 2u) / 3u;
  let raw = f32(textureLoad(ringHeights, at, ring, (level - 2u) % 3u).r);
  return select(land.heights.z + land.heights.w * raw, land.heights.x + land.heights.y * raw, ring == 0u);
}
