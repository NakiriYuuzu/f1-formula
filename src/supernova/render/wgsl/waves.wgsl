// Wind waves in three square tiles of sea, one for each range of wavelengths (render/waves.ts). Every tile has a slope of 1 in the
// mean square: water.wgsl makes it as steep as the wind and its fetch do. In every texel: slope east and south in the tile,
// height over its own mean square, and the mean of the squared slope, of which a level that no longer shows its short waves still knows.
struct Wave { k: vec2f, slope: f32, phase: f32 }

@compute @workgroup_size(8, 8) fn waves(@builtin(global_invocation_id) id: vec3u) {
  let texel = tile.size / f32(textureDimensions(written).x);
  let at = (vec2f(id.xy) + .5) * texel;
  var lean = vec2f(0);
  var height = 0.;
  var lost = 0.;
  for (var i = u32(tile.first); i < u32(tile.first) + COUNT; i++) {
    let wave = train[i];
    let k = length(wave.k);
    let kept = exp(-.18 * k * k * texel * texel);
    let angle = dot(wave.k, at) - wave.phase;
    lean += wave.k * (wave.slope * kept / k * cos(angle));
    height += wave.slope * kept / k * sin(angle);
    lost += .5 * wave.slope * wave.slope * (1 - kept * kept);
  }
  height *= tile.lift;
  // Crests are steeper than troughs.
  lean *= 1 + .3 * clamp(height, -1.5, 2);
  textureStore(written, id.xy, vec4f(lean, height, dot(lean, lean) + lost));
}
