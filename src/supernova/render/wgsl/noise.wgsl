// Tiling noise for the clouds, made once: billows of three sizes in `shape`, fine curls in `detail`.
fn random(cell: vec3i, period: i32) -> vec3f {
  var v = vec3u((cell % period + period) % period) + vec3u(17, 59, 83) * u32(period);
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> vec3u(16);
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return vec3f(v >> vec3u(8)) / 16777216;
}
fn gradients(p: vec3f, period: i32) -> f32 {
  let cell = vec3i(floor(p));
  let q = fract(p);
  let t = q * q * q * (q * (q * 6 - 15) + 10);
  var sum = 0.;
  for (var i = 0; i < 8; i++) {
    let corner = vec3i(i & 1, (i >> 1) & 1, i >> 2);
    let c = vec3f(corner);
    let weight = mix(1 - t, t, c);
    sum += weight.x * weight.y * weight.z * dot(random(cell + corner, period) * 2 - 1, q - c);
  }
  return sum;
}
// 1 in the middle of a cell, falling to 0 between the cells.
fn billow(p: vec3f, period: i32) -> f32 {
  let cell = vec3i(floor(p));
  let q = fract(p);
  var nearest = 1.;
  for (var i = 0; i < 27; i++) {
    let corner = vec3i(i % 3, (i / 3) % 3, i / 9) - 1;
    let d = vec3f(corner) + random(cell + corner, period) - q;
    nearest = min(nearest, dot(d, d));
  }
  return 1 - sqrt(nearest);
}
fn billows(p: vec3f, period: i32) -> f32 {
  return .625 * billow(p * f32(period), period) + .25 * billow(p * f32(period * 2), period * 2) + .125 * billow(p * f32(period * 4), period * 4);
}
@compute @workgroup_size(4, 4, 4) fn shapeNoise(@builtin(global_invocation_id) id: vec3u) {
  let p = (vec3f(id) + .5) / vec3f(textureDimensions(written));
  let soft = saturate(.5 + .9 * (gradients(p * 4, 4) + .5 * gradients(p * 8, 8) + .25 * gradients(p * 16, 16)));
  let wide = saturate(.5 + 1.1 * (gradients(p * 2 + 3.7, 2) + .5 * gradients(p * 5 + 1.3, 5)));
  let large = billows(p, 4);
  textureStore(written, id, vec4f(large + soft * (1 - large), billows(p, 8), billows(p, 16), wide));
}
@compute @workgroup_size(4, 4, 4) fn detailNoise(@builtin(global_invocation_id) id: vec3u) {
  let p = (vec3f(id) + .5) / vec3f(textureDimensions(written));
  textureStore(written, id, vec4f(billows(p, 2), billows(p, 4), billows(p, 8), 1));
}
