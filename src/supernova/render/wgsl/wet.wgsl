// What the water on the road mirrors. The road only says what its water is like; the light in it comes over the finished picture,
// from wetOver(), which looks into `reflection` (reflections.ts).

// What the pipelines with `water: true` return. `water`: that of the road, see waterOf(), and nothing for what stands before it.
struct Drawn { @location(0) light: vec4f, @location(1) water: vec4f }

// The share of the light that a film mirrors. Seen flat, a rough one shows the sides that lean towards the eye.
fn filmMirror(film: Film, v: vec3f) -> f32 {
  let nv = saturate(dot(film.n, v));
  let a = film.rough * film.rough;
  return film.share * schlick(film.f0, sqrt(nv * nv + .8 * a * a)) * (1 - .3 * film.rough);
}
// The water at a pixel of the main pass, weighted by that share, so that the samples of an edge average well:
// xy the slope of its surface against the road below it, z how rough it is, w the share.
fn waterOf(film: Film, level: vec3f, share: f32) -> vec4f { return vec4f(film.n.xz - level.xz, film.rough, 1) * share; }
// Too little to see, but search.wgsl tells by it the land from what stands on it, which has none.
const LAND = vec4f(0, 0, .0003, .001);

// How rough a film lies: 0 water only between the stones, 1 over them. `pool`: it stands. `rings`: the rain on it, where its rings are too small to see.
fn filmRough(film: f32, pool: f32, rings: f32) -> f32 {
  let still = mix(mix(.48, .22, film), .05, pool);
  return sqrt(sqrt(pow(still, 4) + .0011 * rings));
}
// A rough film is not one mirror but many small ones, each with a slope of its own. Those as large as a pixel (`footprint`, m) break a light
// into specks, only the smaller ones blur it. They run together when the eye goes fast. Call filmMirror() before it: a speck that leans
// towards the eye mirrors less, but more of it is seen.
fn specked(film: Film, p: vec3f, v: vec3f, footprint: f32) -> Film {
  let size = .8 * footprint;
  let seen = SPECKS / ((1 + 40 * size * size) * sqrt(1 + 9 * dot(f.moved, f.moved) / (size * size)));
  if (seen < .15 || film.rough < .12) { return film; }
  let level = floor(log2(size));
  let next = fract(log2(size));
  let at = p.xz * exp2(-level);
  let slope = ((noise(at + 17 * level) - .5) * (1 - next) + (noise(at * .5 + 17 * (level + 1)) - .5) * next) * 4.8 / length(vec2f(1 - next, next));
  let lean = .707 * film.rough * film.rough * seen * slope;
  return Film(film.share, film.f0, film.rough * sqrt(sqrt(1 - seen * seen)), normalize(film.n + vec3f(v.x, 0, v.z) * lean));
}
const SPECKS = .7; // the share of the slopes that are as large as a pixel
