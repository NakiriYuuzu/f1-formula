// One tile of asphalt by the millimetre: stones of two sizes in bitumen. RG the slope of the surface, B its shade, A its height.
fn cellular(p: vec2f, cells: f32, seed: f32) -> vec4f {
  let q = p * cells;
  let home = floor(q);
  var best = vec4f(0, 0, .55, 0); // slope, shade, height: bitumen between the stones
  for (var j = -1; j <= 1; j++) { for (var i = -1; i <= 1; i++) {
    let cell = home + vec2f(f32(i), f32(j));
    let id = (cell + cells) % cells + seed;
    let at = cell + .5 + (vec2f(hash(id), hash(id + 57.3)) - .5) * .8;
    let turn = 6.2832 * hash(id + 13.7);
    let off = q - at;
    let axes = vec2f(dot(off, vec2f(cos(turn), sin(turn))), dot(off, vec2f(-sin(turn), cos(turn))));
    let size = vec2f(.62, .48) * (.62 + .5 * hash(id + 31.1));
    let r = axes / size;
    // Broken stones: a flat top and steep sides, rather square than round.
    let edge = pow(pow(abs(r.x), 3) + pow(abs(r.y), 3), 1. / 3);
    let height = (1 - pow(saturate(edge), 4)) * (.55 + .45 * hash(id + 71.9));
    if (height > best.w) {
      let fall = pow(saturate(edge), 3) * .9;
      let tilt = (vec2f(hash(id + 5.1), hash(id + 9.4)) - .5) * .35;
      best = vec4f(normalize(off + 1e-5) * fall + tilt, .72 + .85 * hash(id + 91.7) * hash(id + 23.3), height);
    }
  } }
  return best;
}
@compute @workgroup_size(8, 8) fn gravelled(@builtin(global_invocation_id) id: vec3u) {
  let size = f32(textureDimensions(written).x);
  let p = (vec2f(id.xy) + .5) / size;
  let large = cellular(p, 137, 0);
  let small = cellular(p, 311, 400);
  let stone = select(small * vec4f(1, 1, .92, .6), large, large.w > .3 || large.w > small.w * .6);
  textureStore(written, id.xy, vec4f(stone.xy * .5 + .5, stone.z * .5, stone.w));
}
@compute @workgroup_size(8, 8) fn halved(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= textureDimensions(written))) { return; }
  var sum = vec4f(0);
  for (var i = 0u; i < 4; i++) { sum += textureLoad(source, 2 * id.xy + vec2u(i & 1, i >> 1), 0); }
  textureStore(written, id.xy, sum / 4);
}
