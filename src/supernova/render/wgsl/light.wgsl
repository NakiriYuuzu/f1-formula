// One lighting model for every surface: sun with shadow, light of the sky, floodlights, reflections. Reads group 1.
const LAMPS_ON = .12; // as in pose.ts
struct Surface {
  p: vec3f, // world position
  v: vec3f, // unit vector to the eye
  n: vec3f, // unit normal, on the eye's side
  base: vec3f, // linear albedo
  rough: f32,
  metal: f32,
  dielectric: f32, // reflectance of the non-metal part at normal incidence
  glow: vec3f, // light the surface gives off
  wet: f32, // film of standing water that shows the planar mirror, 0..1
  ripple: vec2f,
  water: f32, // open water
  probed: bool, // reflects the surroundings of the followed car: paint, chrome and tyres
  coat: bool, // clear coat over the base
  pixel: vec2f,
}
// What hills far beyond the shadow map leave of the sun. See hills.wgsl for the map.
fn pastHills(p: vec3f) -> f32 {
  if (f.land.z == 0) { return 1; }
  let place = p.xz - f.land.xy;
  let near = all(abs(place * f.land.z) < vec2f(.48));
  let hill = textureSampleLevel(horizon, linearSampler, place * select(f.land.w, f.land.z, near) + .5, select(1, 0, near), 0);
  // Towers rise into the light that the ground below them has lost.
  let steepest = hill.x - max(0, p.y - hill.z - 3) * hill.y;
  return smoothstep(-.006, .006, f.sun.y / max(length(f.sun.xz), .001) - steepest);
}
fn visibility(p: vec3f, n: vec3f) -> f32 {
  let pos = f.lightClip * vec4f(p + n * .035, 1);
  let uv = pos.xy * vec2f(.5, -.5) + .5;
  // Beyond the map nothing is known to stand in the light.
  let fade = max(smoothstep(.82, .99, max(abs(pos.x), abs(pos.y))), step(1, pos.z));
  let d = pos.z - f.shadowBias;
  let r = .55 / vec2f(textureDimensions(shadowMap));
  let light = textureSampleCompareLevel(shadowMap, shadowSampler, uv + r, d)
    + textureSampleCompareLevel(shadowMap, shadowSampler, uv - r, d)
    + textureSampleCompareLevel(shadowMap, shadowSampler, uv + vec2f(r.x, -r.y), d)
    + textureSampleCompareLevel(shadowMap, shadowSampler, uv + vec2f(-r.x, r.y), d);
  return mix(.25 * light, 1, fade) * pastHills(p);
}
fn fresnel(f0: vec3f, cosine: f32) -> vec3f { return f0 + (1 - f0) * pow(1 - saturate(cosine), 5); }
fn direct(n: vec3f, v: vec3f, l: vec3f, base: vec3f, f0: vec3f, rough: f32) -> vec3f {
  let h = normalize(v + l);
  let nl = saturate(dot(n, l));
  let nv = max(.001, dot(n, v));
  let nh = saturate(dot(n, h));
  let a = rough * rough;
  let denom = nh * nh * (a * a - 1) + 1;
  let distribution = a * a / max(.00001, 3.14159 * denom * denom);
  let k = .125 * (rough + 1) * (rough + 1);
  let geom = 1 / (4 * mix(nl, 1.0, k) * mix(nv, 1.0, k));
  let fr = fresnel(f0, dot(h, v));
  return nl * ((1 - fr) * base * .31831 + distribution * geom * fr);
}
// The share of its surroundings a surface mirrors at this angle (Karis, "Physically based shading on mobile", 2014).
fn mirrored(f0: vec3f, rough: f32, nv: f32) -> vec3f {
  let r = rough * vec4f(-1, -.0275, -.572, .022) + vec4f(1, .0425, 1.04, -.04);
  let k = min(r.x * r.x, exp2(-9.28 * nv)) * r.x + r.y;
  return f0 * (-1.04 * k + r.z) + max(0., 1.04 * k + r.w);
}
fn carReflection(ray: vec3f, skyLight: vec3f, rough: f32) -> vec3f {
  let uv = .5 + .42 * ray.xz / max(.76, 1 + ray.y);
  let spread = vec2f(.001 + .012 * rough, 0);
  let sceneLight = .25 * (textureSampleLevel(surroundings, linearSampler, uv + spread, 0)
    + textureSampleLevel(surroundings, linearSampler, uv - spread, 0)
    + textureSampleLevel(surroundings, linearSampler, uv + spread.yx, 0)
    + textureSampleLevel(surroundings, linearSampler, uv - spread.yx, 0));
  return mix(skyLight, sceneLight.rgb + (1 - sceneLight.a) * skyLight, smoothstep(-.16, -.04, ray.y));
}
fn shade(s: Surface) -> vec3f {
  let night = f.night;
  let n = s.n;
  let v = s.v;
  let f0 = mix(vec3f(s.dielectric), s.base, s.metal);
  let diffuse = s.base * (1 - s.metal);
  let visibilitySun = visibility(s.p, n);
  var light = diffuse * ambient(n);
  light += direct(n, v, f.sun, diffuse, f0, s.rough) * skylight.sun.rgb * visibilitySun;
  if (night > LAMPS_ON && distance(s.p, f.eye) < 500) {
    let lamps = (night - LAMPS_ON) / (1 - LAMPS_ON);
    for (var i = 0u; i < LIGHTS; i++) {
      let delta = f.lamps[i].xyz - s.p;
      let power = f.lamps[i].w * lamps * 485 / (6 + dot(delta, delta));
      if (power < .004) { continue; } // most of the land lies out of reach of the lamps
      let l = normalize(delta);
      light += direct(n, v, l, diffuse, f0, s.rough) * vec3f(.98, .97, .92) * power * smoothstep(.1, .66, l.y);
    }
  }
  let reflectedRay = reflect(-v, n);
  var env = sky(reflectedRay, s.rough);
  if (s.wet > .02) {
    let uv = s.pixel / f.size + s.ripple * vec2f(.003, .023);
    let image = textureSampleLevel(reflection, linearSampler, uv, 0);
    let local = 1 - smoothstep(.15, 1.4, abs(dot(f.roadPlane, vec4f(s.p, 1))));
    env = mix(env, image.rgb, image.a * s.wet * local);
  }
  if (s.probed) {
    let local = carReflection(reflectedRay, env, s.rough);
    let near = 1 - smoothstep(10, 57, length(s.p - f.probe));
    env = mix(env, local, near);
    if (s.coat) {
      let nv = saturate(dot(n, v));
      let varnish = .055 + .6 * pow(1 - nv, 5);
      light = mix(light, env, varnish * (1 - .5 * s.rough));
      light += s.base * (.17 + .12 * max(n.y, 0.)) * mix(vec3f(.91, .96, 1), vec3f(.36, .4, .52), night);
    }
  }
  light += env * mirrored(f0, s.rough, saturate(dot(n, v)));
  return light + s.glow + env * s.water * .13;
}
