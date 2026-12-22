// The light of the whole sky in the form surfaces need: a blurred square of it for reflections, spherical harmonics for
// diffuse light, and the sun. Everything ends up in `gathered`, which is copied to the uniform `skylight`.
fn beams() -> Beams { return Beams(gathered.cloudSun.rgb, gathered.above.rgb, gathered.below.rgb); }

@compute @workgroup_size(1) fn gather() {
  let open = 1 - a.overcast;
  let sun = a.solar * open * lightThrough(EYE, a.sun.y) + a.lunar * open * lightThrough(EYE, a.moon.y);
  let high = CLOUD_BASE + 1;
  var above = vec3f(0);
  var edge = vec3f(0);
  for (var i = 0; i < 128; i++) {
    let up = sqrt((f32(i & 7) + .5) / 8);
    let azimuth = 2 * PI * (f32(i >> 3) + .5) / 16;
    let out = vec2f(cos(azimuth), sin(azimuth));
    above += openSky(vec3f(out.x * sqrt(1 - up * up), up, out.y * sqrt(1 - up * up)));
    edge += airTo(vec3f(out.x, 0, out.y), REACH).rgb;
  }
  above /= 128;
  let ground = a.ground * (sun * saturate(a.light.y) / PI + mix(above, vec3f(a.deck), a.overcast));
  gathered.sun = vec4f(sun, dot(mediumAt(0).lost, vec3f(1. / 3)) / 1000);
  gathered.horizon = vec4f(edge / 128, 0);
  gathered.cloudSun = vec4f(a.solar * lightThrough(high, a.sun.y) + .5 * a.lunar * lightThrough(high, a.moon.y), 0);
  gathered.above = vec4f(above, 0);
  gathered.below = vec4f(ground + a.glow, 0);
}

@compute @workgroup_size(8, 8) fn paintDome(@builtin(global_invocation_id) id: vec3u) {
  let ray = domeRay((vec2f(id.xy) + .5) / vec2f(textureDimensions(written)));
  var light: vec3f;
  if (ray.y > 0) { light = heavens(ray, beams(), vec3f(0)); }
  else {
    let air = airTo(ray, min(.004 / max(-ray.y, 1e-4), REACH));
    light = air.rgb + gathered.below.rgb * air.a;
  }
  textureStore(written, id.xy, vec4f(light, 1));
}

// One mip level holds the sky as a surface of one roughness mirrors it (GGX, seen head-on).
@compute @workgroup_size(8, 8) fn blurDome(@builtin(global_invocation_id) id: vec3u) {
  let size = f32(textureDimensions(written).x);
  let n = domeRay((vec2f(id.xy) + .5) / size);
  let rough = roughnessOf(log2(f32(textureDimensions(dome).x) / size));
  let side = normalize(cross(n, select(vec3f(0, 1, 0), vec3f(1, 0, 0), abs(n.y) > .9)));
  let other = cross(n, side);
  let k = pow(rough, 4);
  var sum = vec4f(0);
  for (var i = 0u; i < 48; i++) {
    let x = vec2f((f32(i) + .5) / 48, f32(reverseBits(i)) * 2.3283064e-10);
    let cosine = sqrt((1 - x.x) / (1 + (k - 1) * x.x));
    let sine = sqrt(1 - cosine * cosine);
    let h = (side * cos(2 * PI * x.y) + other * sin(2 * PI * x.y)) * sine + n * cosine;
    let l = 2 * dot(n, h) * h - n;
    let weight = dot(n, l);
    if (weight > 0) { sum += vec4f(textureSampleLevel(dome, linearSampler, domeCoord(l), 0).rgb, 1) * weight; }
  }
  textureStore(written, id.xy, vec4f(sum.rgb / sum.a, 1));
}

@compute @workgroup_size(1) fn projectDome() {
  let size = textureDimensions(dome);
  var sh: array<vec3f, 9>;
  for (var y = 0u; y < size.y; y++) {
    for (var x = 0u; x < size.x; x++) {
      let uv = (vec2f(f32(x), f32(y)) + .5) / vec2f(size);
      let p = abs(uv * 2 - 1);
      let q = select(1 - p.yx, p, p.x + p.y <= 1);
      let l = vec3f(q, abs(1 - p.x - p.y));
      // The solid angle of a texel on an octahedron.
      let light = textureLoad(dome, vec2u(x, y), 0).rgb * 4 / (f32(size.x * size.y) * pow(dot(l, l), 1.5));
      let terms = harmonics(domeRay(uv));
      for (var i = 0; i < 9; i++) { sh[i] += light * terms[i]; }
    }
  }
  // Under floodlights the stands, the haze and the road throw light back from everywhere.
  sh[0] += vec3f(.041, .044, .05) * a.night * 3.5449077;
  for (var i = 0; i < 9; i++) { gathered.sh[i] = vec4f(sh[i] * array(1., 2. / 3, 2. / 3, 2. / 3, .25, .25, .25, .25, .25)[i], 0); }
}
