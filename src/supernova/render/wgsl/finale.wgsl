// The finish of a race: confetti shot over the line, and at night a firework behind the straight. Everything follows from the
// time since the winner took the flag. STARS, SALVO, PIECES, CANNONS and VOLLEY come from layers/finale.ts.
const TAU = 6.283185;
fn chance(n: f32, k: f32) -> f32 { return fract(sin(n * 12.9898 + k * 78.233) * 43758.5453); }
const NOWHERE = vec4f(2, 2, 2, 1);

// ── firework ──
const PEONY = 0u;
const CROWN = 1u; // a shell with a heart of another colour
const RING = 2u;
const WILLOW = 3u;
const GLITTER = 4u;

struct Star {
  @builtin(position) clip: vec4f,
  @location(0) at: vec2f,
  @location(1) @interpolate(flat) light: vec3f,
  @location(2) @interpolate(flat) round: f32,
}
fn salt(k: f32) -> vec3f {
  let c = floor(k * 6);
  if (c < 1) { return vec3f(1, .1, .03); }
  if (c < 2) { return vec3f(1, .5, .1); }
  if (c < 3) { return vec3f(.12, 1, .2); }
  if (c < 4) { return vec3f(.12, .32, 1); }
  if (c < 5) { return vec3f(.75, .12, 1); }
  return vec3f(1, .82, .62);
}
@vertex fn star(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Star {
  let shell = f32(instance / STARS);
  let k = instance % STARS; // the last one is the glow around the burst
  var out: Star;
  out.clip = NOWHERE;
  let salvo = floor(shell / 3);
  let rise = 1.5 + .5 * chance(shell, 1);
  let t = finale.since - SALVO * salvo - (shell - 3 * salvo) * (.08 + .5 * chance(salvo, 2)) - .3;
  let kind = u32(5 * chance(shell, 3));
  let long = select(select(2.1, 2.7, kind == GLITTER), 3.6, kind == WILLOW);
  if (t < 0 || t > rise + long) { return out; }
  let side = select(-1., 1., chance(shell, 4) > .5);
  let foot = finale.place + finale.ahead * mix(-60, 420, chance(shell, 5)) + finale.right * side * (finale.half + 70 + 70 * chance(shell, 6));
  let burst = foot + vec3f(8 * chance(shell, 7) - 4, 80 + 65 * chance(shell, 8), 8 * chance(shell, 9) - 4);
  let at = vec2f(f32(vertex & 1u), f32(vertex >> 1u)) * 2 - 1;
  out.at = at;
  let age = t - rise;
  let colour = salt(chance(shell, 10));
  let r = vec3f(chance(f32(k), shell), chance(f32(k) + .5, shell), chance(f32(k) + .7, shell + .3));
  var here: vec3f;
  var before: vec3f;
  var light: vec3f;
  var width = .24;
  if (age < 0) {
    // On its way up it drops sparks.
    if (k > 20u) { return out; }
    let behind = min(t, .018 * f32(k));
    let up = 1 - pow(1 - (t - behind) / rise, 2);
    here = mix(foot, burst, up) + (r - .5) * 2.4 * behind - vec3f(0, 5 * behind * behind, 0);
    before = here - (burst - foot) / rise * (1 - up) * .03;
    light = vec3f(1, .55, .2) * 9 * (1 - f32(k) / 21);
    width = .14;
  } else if (k == STARS - 1) {
    // The air around it lights up.
    let distance = length(burst - f.eye);
    let size = 58.;
    out.clip = projectWorld(burst);
    let scale = size / (.5 * f.size.y * length(vec3f(f.clip[0].y, f.clip[1].y, f.clip[2].y)));
    if (out.clip.w < size) { out.clip = NOWHERE; return out; }
    out.clip += vec4f(at * vec2f(f.size.y / f.size.x, 1) * size * length(vec3f(f.clip[0].y, f.clip[1].y, f.clip[2].y)), 0, 0);
    out.light = mix(colour, vec3f(1, .8, .6), .4) * (1.4 * exp(-age * 9) + .12 * exp(-age * 1.8)) * (1 - hazeOver(distance));
    out.round = 1;
    return out;
  } else {
    let inner = kind == CROWN && k % 3u == 0u;
    // Evenly over a sphere, or around a tilted ring.
    let y = 1 - 2 * (f32(k) + .5) / f32(STARS);
    let turn = 2.399963 * f32(k);
    var way = vec3f(cos(turn) * sqrt(1 - y * y), y, sin(turn) * sqrt(1 - y * y));
    if (kind == RING) {
      let a = TAU * f32(k) / f32(STARS);
      let tilt = 1.1 * chance(shell, 11) + .3;
      let bearing = TAU * chance(shell, 12);
      way = vec3f(cos(a), sin(a) * sin(tilt), sin(a) * cos(tilt));
      way = vec3f(way.x * cos(bearing) - way.z * sin(bearing), way.y, way.x * sin(bearing) + way.z * cos(bearing));
    }
    way += (r - .5) * select(.14, .05, kind == RING);
    let drag = select(1.75, 1.15, kind == WILLOW);
    let speed = select(select(62., 44., kind == WILLOW), 30., inner) * (.85 + .3 * chance(shell, 13)) * (.94 + .12 * r.x);
    let tail = select(.075, .42, kind == WILLOW);
    let then = max(age - tail * (.6 + .4 * r.y), 0);
    let far = vec2f(1 - exp(-drag * age), 1 - exp(-drag * then)) / drag;
    let fall = 9.81 * (vec2f(age, then) - far) / drag;
    here = burst + way * speed * far.x - vec3f(0, fall.x, 0);
    before = burst + way * speed * far.y - vec3f(0, fall.y, 0);
    let old = age / (long * (.8 + .2 * r.z));
    if (old > 1) { return out; }
    var glow = 13 * pow(1 - old, 1.2);
    light = select(colour, salt(chance(shell, 14)), inner);
    if (kind == WILLOW) { light = vec3f(1, .5, .14); glow *= .55; }
    if (kind == GLITTER) { light = mix(vec3f(1, .8, .5), colour, .3); glow *= select(1., 2.2 * step(.6, fract(age * 9 + r.x * 7)), old > .3); }
    light = mix(light, vec3f(1, .93, .8), .8 * exp(-age * 9)) * glow * (1 + 2 * exp(-age * 9));
  }
  let toEye = f.eye - here;
  let distance = length(toEye);
  let streak = here - before;
  let reach = length(streak);
  let along = select(vec3f(0, 1, 0), streak / max(reach, 1e-5), reach > 1e-5);
  let across = cross(along, toEye / distance);
  let pixel = distance / (.5 * f.size.y * length(vec3f(f.clip[0].y, f.clip[1].y, f.clip[2].y)));
  let half = max(width, 1.1 * pixel);
  out.clip = projectWorld(select(before, here, at.y > 0) + along * at.y * half + across / max(length(across), .2) * at.x * half);
  if (out.clip.w < f.near || distance < 4) { out.clip = NOWHERE; return out; }
  out.light = light * width / half * (1 - hazeOver(distance));
  return out;
}
@fragment fn burning(in: Star) -> @location(0) vec4f {
  let r = dot(in.at, in.at);
  // A star is brightest at its head.
  let soft = select(pow(1 - in.at.x * in.at.x, 2) * (.25 + .75 * smoothstep(-1, .9, in.at.y)), pow(saturate(1 - r), 3) * .3, in.round > .5);
  return vec4f(in.light * soft, 0);
}

// ── confetti ──
struct Slip {
  @builtin(position) clip: vec4f,
  @location(0) p: vec3f,
  @location(1) @interpolate(flat) normal: vec3f,
  @location(2) @interpolate(flat) colour: vec4f,
}
@vertex fn slip(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Slip {
  let shot = instance / PIECES;
  let id = f32(instance);
  let cannon = shot % CANNONS;
  var out: Slip;
  out.clip = NOWHERE;
  let r = vec4f(chance(id, 1), chance(id, 2), chance(id, 3), chance(id, 4));
  let t = finale.since - .1 - VOLLEY * f32(shot / CANNONS) - .12 * f32(cannon / 2) - .25 * r.x * r.x;
  if (t < 0) { return out; }
  let side = f32(cannon % 2) * 2 - 1;
  let on = 8 + 16 * f32(cannon / 2);
  let muzzle = finale.place + finale.ahead * on + finale.right * side * (finale.half + 1.2) + vec3f(0, 1.2 + finale.grade * on, 0);
  // Shot up and over the road, braked at once by the air; from then on it sinks, sways and drifts.
  let q = vec3f(chance(id, 5), chance(id, 6), chance(id, 7)) - .5;
  let v = (-finale.right * side * .42 + finale.ahead * .16 + vec3f(0, 1, 0) + q * vec3f(.62, .5, .62)) * (22 + 30 * r.y);
  let drag = 2.1 + 1.2 * r.z;
  let sink = .9 + .8 * r.w;
  let braked = (1 - exp(-drag * t)) / drag;
  let sway = vec2f(sin(t * (1.7 + r.x) + 40 * r.y), cos(t * (1.4 + r.z) + 40 * r.w)) * .35 * min(t, 1.5);
  var p = muzzle + v * braked - vec3f(0, sink * (t - braked), 0) + vec3f(sway.x + fx.wind.x * .5 * t, 0, sway.y + fx.wind.y * .5 * t);
  let ground = finale.place.y + finale.grade * dot(p - finale.place, finale.ahead) + .012;
  // When it is down: it stays where it fell, flat.
  let down = p.y <= ground;
  if (down) {
    let landed = max((muzzle.y + v.y / drag - ground) / sink + 1 / drag, 0);
    let ran = (1 - exp(-drag * landed)) / drag;
    p = muzzle + v * ran + vec3f(fx.wind.x * .5 * landed, 0, fx.wind.y * .5 * landed);
    p.y = ground;
  }
  let left = 1 - smoothstep(26, 34, t + 6 * r.z);
  if (left <= 0) { return out; }
  let a = TAU * r.x;
  let level = vec3f(cos(a), 0, sin(a));
  let tumble = select(t * (5 + 9 * r.y) + 6 * r.z, 0, down);
  let other = vec3f(-level.z * cos(tumble), sin(tumble), level.x * cos(tumble));
  let distance = length(p - f.eye);
  let pixel = distance / (.5 * f.size.y * length(vec3f(f.clip[0].y, f.clip[1].y, f.clip[2].y)));
  let size = vec2f(.042, .026) * left;
  let drawn = max(size, vec2f(.55 * pixel));
  let at = vec2f(f32(vertex & 1u), f32(vertex >> 1u)) * 2 - 1;
  out.p = p + level * at.x * drawn.x + other * at.y * drawn.y;
  out.clip = projectWorld(out.p);
  if (down) { out.clip.z *= 1.004; }
  if (distance < .5) { out.clip = NOWHERE; return out; }
  out.normal = cross(level, other);
  let tint = u32(r.w * 6);
  var colour = vec3f(.83, .82, .8);
  switch (tint) {
    case 0u, 1u: { colour = vec3f(.82, .5, .1); }
    case 2u: { colour = vec3f(.62, .03, .03); }
    case 3u: { colour = vec3f(.03, .13, .55); }
    case 4u: { colour = vec3f(.62, .63, .66); }
    default: {}
  }
  out.colour = vec4f(colour, size.x * size.y / (drawn.x * drawn.y));
  return out;
}
@fragment fn paper(in: Slip) -> @location(0) vec4f {
  var s: Surface;
  s.p = in.p;
  s.v = normalize(f.eye - in.p);
  s.n = in.normal * sign(dot(in.normal, s.v) + 1e-5);
  s.base = in.colour.rgb;
  s.rough = .38;
  s.dielectric = .05;
  // Thin: the light behind it shines through.
  return vec4f((shade(s) + .3 * in.colour.rgb * skylight.sun.rgb * saturate(-dot(s.n, f.sun))) * in.colour.a, in.colour.a);
}
