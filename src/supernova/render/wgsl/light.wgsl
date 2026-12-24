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
  fibre: vec3f, // along the threads of cloth, the longer the more of them show, see woven(). Left out: it looks the same from every side
  lay: f32, // the share of the threads that runs along `fibre`. The others cross it
}
// A clear layer over a surface: varnish on paint, water on the road.
struct Film {
  share: f32, // of the surface that has it
  f0: f32, // its reflectance at normal incidence
  rough: f32,
  n: vec3f,
}
// x^5, faster than pow(). These run for every lamp at every pixel.
fn fifth(x: f32) -> f32 { return x * x * x * x * x; }
// `edge`: how much more it mirrors at a grazing angle. Under a clear layer no light comes in flatter than 42 degrees, so there it is 0.
fn fresnel(f0: vec3f, edge: f32, cosine: f32) -> vec3f { return f0 + (1 - f0) * (edge * fifth(1 - saturate(cosine))); }
fn schlick(f0: f32, cosine: f32) -> f32 { return f0 + (1 - f0) * fifth(1 - saturate(cosine)); }
fn squared(x: f32) -> f32 { return x * x; }
// The part of a highlight that depends on the shape of the surface alone: GGX, light and view shadowed together (Heitz 2014), as
// Hammon wrote it without roots (2017). `a`: roughness squared.
fn microfacets(nl: f32, nv: f32, nh: f32, a: f32) -> f32 {
  let denom = nh * nh * (a * a - 1) + 1;
  return .5 * a * a / max(1e-7, 3.14159 * denom * denom * mix(2 * nl * nv, nl + nv, a));
}
// The same for cloth of carbon fibre: every thread shines in a streak across itself. Where one pixel holds threads that run both ways
// two streaks cross, wider for the waves of the threads. Widths from a measured tape (Meister, Kolbe, Groves 2022), and .024 more, squares
// added, for the satin lacquer that the light passes twice.
fn woven(n: vec3f, v: vec3f, l: vec3f, h: vec3f, fibre: vec3f, lay: f32) -> f32 {
  let across = cross(n, fibre);
  let long = mix(.07, .034, abs(2 * lay - 1));
  const WIDE = .27;
  let q = vec2f(squared(dot(h, fibre)), squared(dot(h, across)));
  let up = squared(dot(n, h));
  let a = vec2f(1 / (long * long), 1 / (WIDE * WIDE));
  let one = squared(dot(q, a) + up);
  let other = squared(dot(q, a.yx) + up);
  let nl = saturate(dot(n, l));
  let nv = max(.001, dot(n, v));
  return .5 * (lay / one + (1 - lay) / other) / (3.14159 * long * WIDE * mix(2 * nl * nv, nl + nv, sqrt(long * WIDE)) + 1e-7);
}
// `base`: the colour of its matt part, less what the surface mirrors: that never reaches the colour under it.
fn direct(s: Surface, l: vec3f, h: vec3f, base: vec3f, f0: vec3f, edge: f32) -> vec3f {
  let nl = saturate(dot(s.n, l));
  let nv = max(.001, dot(s.n, s.v));
  var shine = microfacets(nl, nv, saturate(dot(s.n, h)), s.rough * s.rough);
  let threads = length(s.fibre);
  if (threads > 0) { shine = mix(shine, woven(s.n, s.v, l, h, s.fibre / threads, s.lay), threads); }
  return nl * (base * .31831 + shine * fresnel(f0, edge, dot(h, s.v)));
}
// The sun is a disc: it makes the sharpest highlight this much wider.
const SUN_DISC = .0006;
// The same through a clear layer, which has a highlight of its own.
fn throughFilm(s: Surface, film: Film, l: vec3f, base: vec3f, f0: vec3f) -> vec3f {
  let h = normalize(s.v + l);
  let under = direct(s, l, h, base, f0, 1 - film.share);
  let fr = film.share * schlick(film.f0, dot(h, s.v));
  let nl = saturate(dot(film.n, l));
  let nv = max(.001, dot(film.n, s.v));
  // What reaches the surface under it has passed the layer twice, on its way in and out.
  let passed = (1 - film.share * schlick(film.f0, nl)) * (1 - film.share * schlick(film.f0, nv));
  return under * passed + nl * fr * microfacets(nl, nv, saturate(dot(film.n, h)), film.rough * film.rough + SUN_DISC);
}
// The share of its surroundings a surface mirrors at this angle (Karis, "Physically based shading on mobile", 2014). That fit takes from
// a rough surface all it mirrors at a low angle, a third of what a dry road under a grey sky sends to the eye. The last term, fitted to
// the integral, gives it back.
fn mirroredUnder(f0: vec3f, edge: f32, rough: f32, nv: f32) -> vec3f {
  let r = rough * vec4f(-1, -.0275, -.572, .022) + vec4f(1, .0425, 1.04, -.04);
  let low = exp2(-9.28 * nv);
  let k = min(r.x * r.x, low) * r.x + r.y;
  return f0 * (-1.04 * k + r.z) + edge * (max(0., 1.04 * k + r.w) + .08 * saturate(2.6 * rough - .95) * low);
}
fn mirrored(f0: vec3f, rough: f32, nv: f32) -> vec3f { return mirroredUnder(f0, 1, rough, nv); }
// Where it finds them: the rougher a surface, the higher above the mirrored ray.
fn mirrorRay(s: Surface) -> vec3f { return reflect(-s.v, s.n) + s.n * (.7 * s.rough * s.rough); }
// Everything but reflections. `around`: light from the whole sky, which ambient occlusion may take away. `light`: sun, moon and lamps.
// `share`: of its surroundings the surface mirrors.
struct Falling { around: vec3f, light: vec3f, share: vec3f }
fn falling(s: Surface, film: Film) -> Falling {
  let f0 = mix(vec3f(s.dielectric), s.base, s.metal);
  let share = mirroredUnder(f0, 1 - film.share, s.rough, saturate(dot(s.n, s.v)));
  let diffuse = s.base * (1 - s.metal) * (1 - share);
  let face = select(s.n, s.face, any(s.face != vec3f(0)));
  var around = diffuse * ambient(s.n);
  var light = vec3f(0);
  if (FLOODLIT && f.night > LAMPS_ON) {
    light += floodlight(s, film, face, diffuse, f0) * lampsLit();
    let pit = pitLight(s.p, s.n) * lampsLit();
    light += diffuse * PIT_COLOUR * (.4 * pit.y);
    // Most of the row's light passes round what stands in its way, as that of a sky does: it goes with the light from all around.
    around += diffuse * (PIT_COLOUR * (pit.x + .6 * pit.y) + fromRoad(s.n) * lampsLit());
  }
  // Where the floodlights are ten times as bright nobody sees the shadows of the moon, nor the moon in a mirror.
  let sun = skylight.sun.rgb * (.31831 * saturate(dot(s.n, f.sun)));
  var seen = 1.;
  if (FLOODLIT) { seen = smoothstep(.1, .2, dot(s.base * sun, LUMA) / max(dot(light + around, LUMA), .0001)); }
  if (seen > 0) { light += throughFilm(s, film, f.sun, diffuse, f0) * skylight.sun.rgb * (visibility(s.p, face) * seen); }
  if (FLOODLIT) { light += diffuse * sun * (1 - seen); }
  return Falling(around, light, share);
}
// What leaves for the eye. Alpha: how much of it comes from all around, which ambient occlusion may take away. It is an amount of light
// like the colour and not a share of it, so it stays true where samples of two surfaces are averaged and where one is laid over the other.
// A mirror shows what hides the sky, a matt surface only loses its light: `dull` is what matt surfaces reflect.
fn leaving(all: vec3f, around: vec3f, dull: vec3f) -> vec4f {
  return vec4f(all, min(dot(around + dull, LUMA), dot(all, LUMA)));
}
fn dullness(rough: f32) -> f32 { return smoothstep(.2, .7, rough); }
// Light from a surface that mirrors nothing but the sky.
fn lit(s: Surface) -> vec4f {
  let fall = falling(s, Film(0, 0, 1, s.n));
  let ray = mirrorRay(s);
  var env = sky(ray, s.rough);
  if (FLOODLIT && s.rough < .5) { env += pitMirror(ray, s.rough) * lampsLit(); }
  let mirror = env * fall.share;
  return leaving(fall.around + fall.light + mirror + s.glow + env * s.water * .13, fall.around, mirror * dullness(s.rough));
}
fn shade(s: Surface) -> vec3f { return lit(s).rgb; }

// What pipelines with `water: true` return. `water`: that of the road, see waterOf() in wet.wgsl, and nothing for what stands before it.
struct Drawn { @location(0) light: vec4f, @location(1) water: vec4f }
// Too little to see, but search.wgsl tells by it the land from what stands on it, which has none.
const LAND = vec4f(0, 0, .0003, .001);
