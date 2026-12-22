// One lighting model for every surface: sun with shadow, light of the sky, floodlights, reflections. Reads group 1.
const LAMPS_ON = .12; // as in pose.ts
override FLOODLIT: bool = true; // see litPipelines() in layer.ts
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
  face: vec3f, // normal of the surface without bumps, for its shadow. Left out: `n`
  lift: f32, // look for shadows this far towards the light (m): over the crown of a tree that is drawn as flat cards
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
// Light from a surface to the eye. Alpha: the share of it that comes from all around, which ambient occlusion may take away.
fn lit(s: Surface) -> vec4f {
  let night = f.night;
  let n = s.n;
  let v = s.v;
  let f0 = mix(vec3f(s.dielectric), s.base, s.metal);
  let diffuse = s.base * (1 - s.metal);
  let face = select(n, s.face, any(s.face != vec3f(0)));
  let around = diffuse * ambient(n);
  var light = around;
  if (FLOODLIT && night > LAMPS_ON) {
    light += floodlight(s.p, n, v, face, diffuse, f0, s.rough) * (night - LAMPS_ON) / (1 - LAMPS_ON);
  }
  let sun = direct(n, v, f.sun, diffuse, f0, s.rough) * skylight.sun.rgb;
  // Where the floodlights are ten times as bright nobody sees the shadows of the moon.
  var seen = 1.;
  if (FLOODLIT) { seen = smoothstep(.1, .2, dot(sun, LUMA) / max(dot(light, LUMA), .0001)); }
  if (seen > 0) { light += sun * mix(1, visibility(s.p + f.sun * s.lift, face), seen); } else { light += sun; }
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
  let mirror = env * mirrored(f0, s.rough, saturate(dot(n, v)));
  let all = light + mirror + s.glow + env * s.water * .13;
  // A mirror shows what hides the sky, a matt surface only loses its light.
  return vec4f(all, saturate(dot(around + mirror * smoothstep(.2, .7, s.rough), LUMA) / max(dot(all, LUMA), .0001)));
}
fn shade(s: Surface) -> vec3f { return lit(s).rgb; }
