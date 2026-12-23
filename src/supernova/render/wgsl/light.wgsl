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
  water: f32, // open water
  face: vec3f, // normal of the surface without bumps, for its shadow. Left out: `n`
  lift: f32, // look for shadows this far towards the light (m): over the crown of a tree that is drawn as flat cards
}
// A clear layer over a surface: varnish on paint, water on the road.
struct Film {
  share: f32, // of the surface that has it
  f0: f32, // its reflectance at normal incidence
  rough: f32,
  n: vec3f,
}
fn fresnel(f0: vec3f, cosine: f32) -> vec3f { return f0 + (1 - f0) * pow(1 - saturate(cosine), 5); }
fn schlick(f0: f32, cosine: f32) -> f32 { return f0 + (1 - f0) * pow(1 - saturate(cosine), 5); }
// The part of a highlight that depends on the shape of the surface alone.
fn microfacets(nl: f32, nv: f32, nh: f32, rough: f32) -> f32 {
  let a = rough * rough;
  let denom = nh * nh * (a * a - 1) + 1;
  let k = .125 * (rough + 1) * (rough + 1);
  return a * a / max(.00001, 3.14159 * denom * denom) / (4 * mix(nl, 1.0, k) * mix(nv, 1.0, k));
}
fn direct(n: vec3f, v: vec3f, l: vec3f, base: vec3f, f0: vec3f, rough: f32) -> vec3f {
  let h = normalize(v + l);
  let nl = saturate(dot(n, l));
  let fr = fresnel(f0, dot(h, v));
  return nl * ((1 - fr) * base * .31831 + microfacets(nl, max(.001, dot(n, v)), saturate(dot(n, h)), rough) * fr);
}
// The same through a clear layer, which has a highlight of its own.
fn throughFilm(s: Surface, film: Film, l: vec3f, base: vec3f, f0: vec3f) -> vec3f {
  let under = direct(s.n, s.v, l, base, f0, s.rough);
  let h = normalize(s.v + l);
  let fr = film.share * schlick(film.f0, dot(h, s.v));
  let nl = saturate(dot(film.n, l));
  return under * (1 - fr) + nl * fr * microfacets(nl, max(.001, dot(film.n, s.v)), saturate(dot(film.n, h)), film.rough);
}
// The share of its surroundings a surface mirrors at this angle (Karis, "Physically based shading on mobile", 2014). That fit takes from
// a rough surface all it mirrors at a low angle, a third of what a dry road under a grey sky sends to the eye. The last term, fitted to
// the integral, gives it back.
fn mirrored(f0: vec3f, rough: f32, nv: f32) -> vec3f {
  let r = rough * vec4f(-1, -.0275, -.572, .022) + vec4f(1, .0425, 1.04, -.04);
  let low = exp2(-9.28 * nv);
  let k = min(r.x * r.x, low) * r.x + r.y;
  return f0 * (-1.04 * k + r.z) + max(0., 1.04 * k + r.w) + .08 * saturate(2.6 * rough - .95) * low;
}
// Where it finds them: the rougher a surface, the higher above the mirrored ray.
fn mirrorRay(s: Surface) -> vec3f { return reflect(-s.v, s.n) + s.n * (.7 * s.rough * s.rough); }
// Everything but reflections. `around`: light from the whole sky, which ambient occlusion may take away. `light`: sun, moon and lamps.
struct Falling { around: vec3f, light: vec3f }
fn falling(s: Surface, film: Film) -> Falling {
  let night = f.night;
  let f0 = mix(vec3f(s.dielectric), s.base, s.metal);
  let diffuse = s.base * (1 - s.metal);
  let face = select(s.n, s.face, any(s.face != vec3f(0)));
  let around = diffuse * ambient(s.n);
  var light = vec3f(0);
  if (FLOODLIT && night > LAMPS_ON) {
    light += floodlight(s, film, face, diffuse, f0) * (night - LAMPS_ON) / (1 - LAMPS_ON);
  }
  let sun = throughFilm(s, film, f.sun, diffuse, f0) * skylight.sun.rgb;
  // Where the floodlights are ten times as bright nobody sees the shadows of the moon.
  var seen = 1.;
  if (FLOODLIT) { seen = smoothstep(.1, .2, dot(sun, LUMA) / max(dot(light + around, LUMA), .0001)); }
  if (seen > 0) { light += sun * mix(1, visibility(s.p + f.sun * s.lift, face), seen); } else { light += sun; }
  return Falling(around, light);
}
// What leaves for the eye. Alpha: the share of it that comes from all around, which ambient occlusion may take away. A mirror
// shows what hides the sky, a matt surface only loses its light: `dull` is what matt surfaces reflect.
fn leaving(all: vec3f, around: vec3f, dull: vec3f) -> vec4f {
  return vec4f(all, saturate(dot(around + dull, LUMA) / max(dot(all, LUMA), .0001)));
}
fn dullness(rough: f32) -> f32 { return smoothstep(.2, .7, rough); }
// Light from a surface that mirrors nothing but the sky.
fn lit(s: Surface) -> vec4f {
  let fall = falling(s, Film(0, 0, 1, s.n));
  let env = sky(mirrorRay(s), s.rough);
  let mirror = env * mirrored(mix(vec3f(s.dielectric), s.base, s.metal), s.rough, saturate(dot(s.n, s.v)));
  return leaving(fall.around + fall.light + mirror + s.glow + env * s.water * .13, fall.around, mirror * dullness(s.rough));
}
fn shade(s: Surface) -> vec3f { return lit(s).rgb; }
