// Sparks, stones, clods of turf and flung drops: thrown, slowed by the air, bounced and stopped, all from their birth and the
// race time (effects/recorder.ts). Solid ones are drawn as stones, the others as the streak they draw during an exposure.
struct Bit {
  p: vec3f, born: f32,
  v: vec3f, life: f32,
  colour: vec3f, size: f32,
  ground: f32, grade: f32, drag: f32, bounce: f32,
  kind: f32, seed: f32, spare: vec2f,
}
const SPARK = 0.;
const FLASH = 3.;
const DROP = 4.;
const SHARD = 5.;
const GRAVITY = 9.81;
const EXPOSURE = .011; // seconds that the shutter is open. Drops are drawn shorter: pale lines would read as scratches

struct Flight { p: vec3f, turning: f32 }
fn flight(b: Bit, age: f32) -> Flight {
  let start = max(b.p.y - b.ground, 0.);
  var up = b.v.y;
  let strike = sqrt(up * up + 2 * GRAVITY * start);
  var left = age;
  var fall = (up + strike) / GRAVITY;
  var height = start;
  up = strike;
  var moving = min(age, fall);
  if (age <= fall) { height = start + b.v.y * age - .5 * GRAVITY * age * age; }
  else {
    left -= fall;
    height = 0;
    for (var i = 0; i < 3; i++) {
      up *= b.bounce;
      let hop = 2 * up / GRAVITY;
      if (left < hop) { height = up * left - .5 * GRAVITY * left * left; moving += left; break; }
      left -= hop;
      moving += hop;
      if (i == 2) { moving += .16 * (1 - exp(-left / .16)); }
    }
  }
  let run = (1 - exp(-b.drag * moving)) / b.drag;
  var p = b.p + b.v * run;
  p.y = b.ground + b.grade * length(b.v.xz) * run + max(height, 0);
  return Flight(p, moving);
}

// Seconds until it lies still.
fn flying(b: Bit) -> f32 {
  let strike = sqrt(b.v.y * b.v.y + 2 * GRAVITY * max(b.p.y - b.ground, 0.));
  let k = b.bounce;
  return (b.v.y + strike * (1 + 2 * (k + k * k + k * k * k))) / GRAVITY;
}

struct Solid {
  @builtin(position) clip: vec4f,
  @location(0) p: vec3f,
  @location(1) @interpolate(flat) normal: vec3f,
  @location(2) @interpolate(flat) colour: vec3f,
}
fn turned(v: vec3f, axis: vec3f, angle: f32) -> vec3f { return v * cos(angle) + cross(axis, v) * sin(angle) + axis * dot(axis, v) * (1 - cos(angle)); }
@vertex fn solid(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Solid {
  let b = bits[order[instance]];
  let age = f.time - b.born;
  var out: Solid;
  if (age < 0) { out.clip = vec4f(2, 2, 2, 1); return out; }
  let at = flight(b, age);
  // Eight faces with corners at uneven distances.
  let face = vertex / 3;
  let sign = select(vec3f(-1), vec3f(1), vec3<bool>((face & 1u) == 1u, (face & 2u) == 2u, (face & 4u) == 4u));
  let axis = normalize(vec3f(fract(b.seed * 11.3) - .5, fract(b.seed * 29.7) - .5, fract(b.seed * 53.9) - .47));
  let angle = 6.28 * b.seed + at.turning * (9 + 22 * fract(b.seed * 5.1));
  // A bit fades by shrinking, never smaller than half a pixel while it is young.
  let distance = length(at.p - f.eye);
  let flake = b.kind == SHARD;
  let shrunk = 1 - smoothstep(select(.8, .97, flake), 1, age / b.life);
  let size = select(max(b.size, distance / f.size.y * .55), b.size, flake) * shrunk;
  if (flake && size < distance / f.size.y * .3) { out.clip = vec4f(2, 2, 2, 1); return out; }
  var corners: array<vec3f, 3>;
  for (var i = 0u; i < 3u; i++) {
    var corner = vec3f(0);
    corner[i] = sign[i] * (.65 + .7 * fract(b.seed * (17.1 + 7.3 * f32(i) + 3.7 * sign[i])));
    if (flake) {
      // Thin and long. It tumbles about a level axis and comes to lie flat.
      let bearing = 6.28 * fract(b.seed * 3.3);
      corner *= vec3f(1.1, .09, .35 + .5 * fract(b.seed * 41.3));
      corner = turned(corner, vec3f(0, 1, 0), bearing + 3 * at.turning);
      corners[i] = turned(corner, vec3f(cos(bearing), 0, sin(bearing)), max(flying(b) - age, 0) * (14 + 26 * fract(b.seed * 5.1))) * size;
    } else { corners[i] = turned(corner, axis, angle) * size; }
  }
  let n = normalize(cross(corners[1] - corners[0], corners[2] - corners[0])) * sign.x * sign.y * sign.z;
  out.p = at.p + vec3f(0, select(.5, .12, flake) * size, 0) + corners[vertex % 3];
  out.clip = projectWorld(out.p);
  out.normal = n;
  out.colour = b.colour;
  return out;
}
@fragment fn stony(in: Solid) -> @location(0) vec4f {
  var s: Surface;
  s.p = in.p;
  s.v = normalize(f.eye - in.p);
  s.n = in.normal * sign(dot(in.normal, s.v) + 1e-5);
  s.base = in.colour;
  s.rough = .95;
  s.dielectric = .03;
  return vec4f(shade(s), 1);
}

struct Streak {
  @builtin(position) clip: vec4f,
  @location(0) at: vec2f,
  @location(1) @interpolate(flat) light: vec4f, // premultiplied, and how much it covers
  @location(2) @interpolate(flat) round: f32,
}
@vertex fn streak(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Streak {
  let b = bits[order[instance]];
  let age = f.time - b.born;
  var out: Streak;
  if (age < 0) { out.clip = vec4f(2, 2, 2, 1); return out; }
  let at = vec2f(f32(vertex & 1u), f32(vertex >> 1u)) * 2 - 1;
  out.at = at;
  let old = age / b.life;
  if (b.kind == FLASH) {
    // The road lit by the shower.
    let p = vec3f(b.p.x + at.x * b.size, b.ground + b.grade * at.y * b.size + .02, b.p.z + at.y * b.size) + b.v * age;
    out.clip = projectWorld(p);
    out.clip.z *= 1.01;
    out.light = vec4f(b.colour * 1.1 * (1 - old), 0);
    out.round = 1;
    return out;
  }
  let here = flight(b, age).p;
  let open = select(EXPOSURE, .35 * EXPOSURE, b.kind == DROP);
  let before = flight(b, max(age - open, 0)).p + fx.motion * open;
  let toEye = f.eye - here;
  let distance = length(toEye);
  let way = here - before;
  let long = length(way);
  let along = select(vec3f(0, 1, 0), way / max(long, 1e-5), long > 1e-5);
  var side = cross(along, toEye / distance);
  side = side / max(length(side), .15);
  let pixel = distance / (.5 * f.size.y * length(vec3f(f.clip[0].y, f.clip[1].y, f.clip[2].y)));
  let width = max(b.size, 1.5 * pixel);
  let end = select(before, here, at.y > 0) + along * at.y * width;
  out.clip = projectWorld(end + side * at.x * width);
  if (out.clip.w < f.near || distance < .3) { out.clip = vec4f(2, 2, 2, 1); return out; }
  // Spread over a longer way and a wider line the same light is weaker.
  let share = b.size / width * mix(1, min(1, 14 * b.size / (long + 2 * width)), .55);
  let clear = 1 - hazeOver(distance);
  if (b.kind == SPARK) {
    // From white through yellow and orange to a dull red as it cools.
    let heat = pow(1 - old, .8) * (.75 + .25 * fract(b.seed * 7.7));
    let glow = vec3f(1, b.colour.g * heat * heat, b.colour.b * heat * heat * heat * heat) * 32 * heat * heat;
    out.light = vec4f(glow * share * clear, 0);
  } else {
    let cover = .42 * min(1, share * 2) * (1 - old) * clear;
    out.light = vec4f(throughDrop(here, toEye / distance) * cover * .9, cover);
  }
  return out;
}
@fragment fn glowing(in: Streak) -> @location(0) vec4f {
  let r = dot(in.at, in.at);
  let soft = select(pow(1 - in.at.x * in.at.x, 2), pow(saturate(1 - r), 2) * .12, in.round > .5);
  return in.light * soft;
}
