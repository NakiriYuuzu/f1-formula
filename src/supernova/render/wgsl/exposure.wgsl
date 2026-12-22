// Exposure per view from the smallest level of the glow. Only half of a change in light is corrected, in stops: shade stays
// darker than sun, and leaving a tunnel dazzles for a moment.
@compute @workgroup_size(1) fn adapt() {
  let size = textureDimensions(smallest);
  var sum = 0.;
  var weights = 0.;
  for (var y = 0u; y < size.y; y++) {
    for (var x = 0u; x < size.x; x++) {
      let c = textureLoad(smallest, vec2u(x, y), 0).rgb;
      let uv = (vec2f(f32(x), f32(y)) + .5) / vec2f(size);
      // The road matters more than the sky.
      let weight = mix(.3, 1., smoothstep(.25, .6, uv.y));
      sum += weight * log2(max(dot(c, LUMA), .002));
      weights += weight;
    }
  }
  let average = exp2(sum / weights);
  // What the chase camera sees by day and at night, so that the usual view needs no correction.
  let key = mix(.155, .055, f.night * f.night);
  let wanted = clamp(sqrt(key / average), .65, 1.7);
  let last = exposure[u32(f.slot)];
  // The eye takes longer to open than to close.
  let rate = 1 - exp(-f.dt * select(1.1, 2.6, wanted < last));
  exposure[u32(f.slot)] = select(mix(last, wanted, rate), wanted, f.cut > 0 || !(last > 0));
}
