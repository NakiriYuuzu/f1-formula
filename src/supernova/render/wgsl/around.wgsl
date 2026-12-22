// Light that has bounced more than once, for a sun of strength 1: nearly the same from all sides.
@compute @workgroup_size(8, 8) fn aroundAir(@builtin(global_invocation_id) id: vec3u) {
  let x = outset((vec2f(id.xy) + .5) / AROUND, AROUND);
  let light = x.x * 2 - 1;
  let height = max(.005, x.y * x.y * (SHELL - a.altitude));
  var second = vec3f(0);
  var again = vec3f(0);
  for (var k = 0; k < 64; k++) {
    let up = 1 - 2 * (f32(k & 7) + .5) / 8;
    let azimuth = 2 * PI * (f32(k >> 3) + .5) / 8;
    let cosine = up * light + sqrt((1 - up * up) * (1 - light * light)) * cos(azimuth);
    let floor = distanceToFloor(height, up);
    let far = select(floor, distanceToTop(height, up), floor < 0);
    var through = vec3f(1);
    var last = 0.;
    for (var i = 0; i < 20; i++) {
      let share = (f32(i) + 1) / 20;
      let end = far * share * share;
      let t = .5 * (last + end);
      let h = heightAlong(height, up, t);
      let m = mediumAt(h);
      let step = exp(-m.lost * (end - last));
      let kept = through * (1 - step) / m.lost;
      let there = (light * floorRadius() + t * cosine) / (floorRadius() + h);
      second += kept * lightThrough(h, there) * (m.molecules + m.droplets) / (4 * PI);
      again += kept * (m.molecules + m.droplets);
      through *= step;
      last = end;
    }
    if (floor > 0) {
      let there = (light * floorRadius() + far * cosine) / floorRadius();
      second += through * lightThrough(0, there) * saturate(there) * .2 / PI;
    }
  }
  second /= 64;
  again /= 64;
  textureStore(written, id.xy, vec4f(second / (1 - min(again, vec3f(.95))), 1));
}
