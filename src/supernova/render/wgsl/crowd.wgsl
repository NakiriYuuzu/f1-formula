// Rows of people on the stands. One instance a row of a few metres: a strip of figures cut out of it, side by side at the pitch of the seats.
struct Row {
  @location(0) line: vec4f, // x and z of both ends
  @location(1) place: vec2f, // height of the row, metres along the stand
  @location(2) look: vec2u, // colour of the fans 5:6:5, seed, share of fans in 255ths
}
struct RowPoint {
  @builtin(position) clip: vec4f,
  @location(0) p: vec3f,
  @location(1) at: vec2f, // metres along the stand and above the row
  @location(2) @interpolate(flat) facing: vec2f,
  @location(3) @interpolate(flat) look: u32,
}
const SEAT = .52;
const TALL = 1.62;
@vertex fn row(@builtin(vertex_index) id: u32, row: Row) -> RowPoint {
  let u = f32((0x16u >> id) & 1);
  let v = f32((0x34u >> id) & 1);
  let run = row.line.zw - row.line.xy;
  let long = max(length(run), .01);
  let p = vec3f(row.line.x + run.x * u, row.place.x + v * TALL, row.line.y + run.y * u);
  return RowPoint(projectWorld(p), p, vec2f(row.place.y + u * long, v * TALL), vec2f(run.y, -run.x) / long, row.look.x);
}
// What people wear: mostly white, grey, black and denim, the rest in colours that were washed before.
fn clothes(a: f32, b: f32) -> vec3f {
  if (b > .38) { return vec3f(.02 + .6 * a * a) * mix(vec3f(1), vec3f(.55, .75, 1.25), step(.75, b)); }
  let bright = hue(a * 5.3);
  return mix(bright, vec3f(dot(bright, vec3f(.3, .5, .2))), .4) * (.1 + b);
}
fn capsule(p: vec2f, a: vec2f, b: vec2f, r: f32) -> f32 {
  let d = b - a;
  return length(p - a - d * saturate(dot(p - a, d) / dot(d, d))) - r;
}
@fragment fn crowd(in: RowPoint) -> @location(0) vec4f {
  let px = max(length(vec2f(dpdx(in.at.x), dpdy(in.at.x))), length(vec2f(dpdx(in.at.y), dpdy(in.at.y))));
  let seed = f32((in.look >> 16) & 255);
  let seat = floor(in.at.x / SEAT);
  let one = hash(vec2f(seat, seed));
  let two = hash(vec2f(seat + 17, seed * 1.7));
  let three = hash(vec2f(seat * 1.3 + 5, seed + 41));
  // Stairs every 15 m, and seats that stay empty.
  let stairs = step(abs(fract(in.at.x / 15) - .5) * 15, .6);
  let there = step(one, .9) * (1 - stairs);
  // Some stand, some wave, and all of them move a little.
  let sway = sin(f.time * (1.1 + two) + one * 40);
  let stands = step(.78, two);
  let up = stands * .34 + .02 * sway;
  let p = vec2f(in.at.x - (seat + .5) * SEAT - (three - .5) * .1 - .012 * sway, in.at.y - up);
  let head = length((p - vec2f(0, 1.16)) * vec2f(1.12, .92)) - .105;
  let body = capsule(p, vec2f(0, .52), vec2f(0, .82), .175 + .03 * three);
  let waves = step(.86, three) * (.5 + .5 * sin(f.time * (3 + 2 * two) + one * 20));
  let arm = min(capsule(p, vec2f(-.19, .9), vec2f(-.27, mix(.5, 1.38, waves)), .045), capsule(p, vec2f(.19, .9), vec2f(.27, mix(.5, 1.34, waves * step(.93, three))), .045));
  let legs = max(abs(p.x) - .17, max(p.y - .55, -p.y - up));
  let shape = min(min(head, body), min(arm, legs));
  let far = smoothstep(.12, .4, px);
  var coverage = saturate(.5 - shape / max(px, .002)) * there;

  let fan = .8 * pow(vec3f(f32((in.look >> 11) & 31) / 31, f32((in.look >> 5) & 63) / 63, f32(in.look & 31) / 31), vec3f(2.2));
  var shirt = clothes(two, fract(three * 7.7));
  if (one * 255 / .9 < f32(in.look >> 24)) { shirt = fan; }
  let skin = mix(vec3f(.62, .4, .28), vec3f(.13, .07, .045), pow(fract(one * 13), 1.6));
  let hair = select(mix(vec3f(.02, .014, .01), vec3f(.32, .2, .09), fract(two * 23)), shirt * .9 + .03, fract(three * 31) < .2);
  var colour = select(shirt, vec3f(.03, .04, .075) + .1 * fract(one * 5), legs < min(body, arm) && p.y < .5);
  if (arm < body && p.y > mix(.6, 1.1, waves)) { colour = skin; }
  if (head < body) { colour = select(skin, hair, p.y > 1.2 - .05 * fract(two * 3)); }
  // Neighbours stand apart by the shade at their edges.
  colour *= mix(.5, 1, smoothstep(0, .07, -shape));
  if (far > 0) {
    // From afar a pixel holds several people: draw groups of them, the fewer colours the larger the group.
    let level = max(0, floor(log2(px / .2)));
    let group = floor(in.at.x / (SEAT * exp2(level)));
    let a = hash(vec2f(group, seed + level));
    let b = hash(vec2f(group * 1.7 + 3, seed * 1.3));
    let share = f32(in.look >> 24) / 255;
    let mean = mix(vec3f(.17, .155, .15), fan * .62 + .03, share * .7);
    let one = select(clothes(b, fract(a * 7.7)), fan, a < share);
    colour = mix(colour, mix(mean, one * (.45 + .6 * b), 1 / (1 + .45 * level)), far);
    coverage = mix(coverage, step(in.at.y, 1.25) * (.45 + .5 * fract(a * 13)), far);
  }

  if (coverage < select(.5, .06, SAMPLES > 1)) { discard; }
  var s: Surface;
  s.p = in.p;
  s.v = normalize(f.eye - in.p);
  s.pixel = in.clip.xy;
  // Round enough for the light to tell the sides apart.
  let side = vec3f(-in.facing.y, 0, in.facing.x);
  s.n = normalize(vec3f(in.facing.x, .55, in.facing.y) + side * clamp(p.x * 4, -.8, .8) * (1 - far));
  if (dot(s.n, s.v) < 0) { s.n = normalize(s.n - 2 * dot(s.n, s.v) * s.v); }
  s.base = colour * mix(.45, 1, smoothstep(.1, .8, in.at.y));
  s.rough = .9;
  s.dielectric = .03;
  return vec4f(shade(s), coverage);
}
