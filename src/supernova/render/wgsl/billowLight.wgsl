// Second step of billow.wgsl: eight sprites from the four clouds, each seen from two sides.
const VIEW_STEPS = 32;
const LIGHT_STEPS = 6;

fn densityAt(p: vec3f, view: u32) -> f32 {
  let cloud = (view >> 1u) & 3u;
  let q = select(p, vec3f(p.z, -p.y, p.x), (view & 1u) == 1u);
  return textureSampleLevel(clouds, linearSampler, q * .5 + .5, 0)[cloud] * step(max(abs(q.x), max(abs(q.y), abs(q.z))), 1.);
}
fn reaching(p: vec3f, direction: vec3f, view: u32, thick: f32) -> f32 {
  var depth = 0.;
  for (var i = 0; i < LIGHT_STEPS; i++) { depth += densityAt(p + direction * (.07 + .19 * f32(i)), view) * .19; }
  // Light that is scattered on arrives as well: much softer than exp(-depth) alone.
  return .62 * exp(-thick * depth) + .38 * exp(-.22 * thick * depth);
}
@compute @workgroup_size(8, 8) fn lightSprites(@builtin(global_invocation_id) id: vec3u) {
  let uv = (vec2f(id.xy) + .5) / f32(SIZE) * 2 - 1;
  let mist = id.z >= 4u;
  let thick = select(5.2, 1.2, mist);
  var light: array<f32, 6>;
  var seen = 1.;
  var weight = 0.;
  var depth = 0.;
  let step = 2. / f32(VIEW_STEPS);
  for (var i = 0; i < VIEW_STEPS; i++) {
    // x right, y up, z towards the eye
    let p = vec3f(uv.x, -uv.y, 1 - (f32(i) + .5) * step);
    let density = densityAt(p, id.z);
    if (density < .004) { continue; }
    depth += density * step;
    let kept = seen * (1 - exp(-density * thick * step));
    seen -= kept;
    weight += kept;
    light[0] += kept * reaching(p, vec3f(1, 0, 0), id.z, thick);
    light[1] += kept * reaching(p, vec3f(0, 1, 0), id.z, thick);
    light[2] += kept * reaching(p, vec3f(0, 0, 1), id.z, thick);
    light[3] += kept * reaching(p, vec3f(-1, 0, 0), id.z, thick);
    light[4] += kept * reaching(p, vec3f(0, -1, 0), id.z, thick);
    light[5] += kept * reaching(p, vec3f(0, 0, -1), id.z, thick);
  }
  let k = 1 / max(weight, 1e-4);
  // Where the sprite is empty the light still fades smoothly, or filtering would draw a dark rim.
  let empty = select(0., 1., weight < 1e-4);
  textureStore(nearSide, id.xy, id.z, mix(vec4f(light[0], light[1], light[2], 0) * k, vec4f(1, 1, 1, 0), empty) + vec4f(0, 0, 0, saturate(depth)));
  textureStore(farSide, id.xy, id.z, mix(vec4f(light[3], light[4], light[5], 0) * k, vec4f(1, 1, 1, 0), empty));
}
@compute @workgroup_size(8, 8) fn halveSprites(@builtin(global_invocation_id) id: vec3u) {
  var near = vec4f(0);
  var far = vec4f(0);
  for (var i = 0u; i < 4u; i++) {
    let texel = vec2i(id.xy * 2 + vec2u(i & 1u, i >> 1u));
    near += textureLoad(nearSource, texel, id.z, 0);
    far += textureLoad(farSource, texel, id.z, 0);
  }
  textureStore(nearSide, id.xy, id.z, near / 4);
  textureStore(farSide, id.xy, id.z, far / 4);
}
