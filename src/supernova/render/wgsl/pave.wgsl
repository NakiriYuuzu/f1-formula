// Fills the layers of `gritty`, see roadInputs.ts.

fn heightAt(at: vec2i) -> f32 {
  let size = vec2i(textureDimensions(source).xx);
  return (textureLoad(source, vec2i(0, size.y) + (at + size) % size, 0).r * 2 - 1) * cut.reach;
}
// A tile of tools/supernova/road-scans.py. RG: how far the normal leans, B: brightness over four times its mean, A: height.
@compute @workgroup_size(8, 8) fn unpacked(@builtin(global_invocation_id) id: vec3u) {
  // The low tier keeps every second texel, as the mean of four.
  let every = i32(textureDimensions(source).x / textureDimensions(written).x);
  var sum = vec4f(0);
  for (var j = 0; j < every; j++) { for (var i = 0; i < every; i++) {
    let at = vec2i(id.xy) * every + vec2i(i, j);
    let rise = vec2f(heightAt(at + vec2i(1, 0)) - heightAt(at - vec2i(1, 0)), heightAt(at + vec2i(0, 1)) - heightAt(at - vec2i(0, 1))) / (2 * cut.texel);
    let shade = textureLoad(source, at, 0).r;
    sum += vec4f(saturate(.5 - rise * .5 / cut.lean), shade * shade, heightAt(at) / cut.reach * .5 + .5);
  } }
  textureStore(written, id.xy, sum / f32(every * every));
}

// Noise that closes after `period` cells.
fn lattice(p: vec2f, period: vec2f, seed: f32) -> f32 {
  let i = floor(p);
  let t = smoothstep(vec2f(0), vec2f(1), fract(p));
  let a = (i + period) % period + seed;
  let b = (i + 1 + period) % period + seed;
  return mix(mix(hash(a), hash(vec2f(b.x, a.y)), t.x), mix(hash(vec2f(a.x, b.y)), hash(b), t.x), t.y);
}
// The rubber of a race, laid down car by car: a layer as wide as LANE.x metres, as long as LANE.y, with the line at its edges.
fn tracked(uv: vec2f) -> f32 {
  let x = (uv.x - floor(uv.x + .5)) * LANE.x;
  let turn = 6.2832 * uv.y;
  let ribs = lattice(uv * vec2f(512, 6), vec2f(512, 6), 3);
  let lumps = lattice(uv * vec2f(171, 9), vec2f(171, 9), 7);
  var sum = 0.;
  for (var i = 0; i < 40; i++) {
    let id = f32(i);
    // Drivers differ by some decimetres, and none of them holds the same line all the way.
    let spread = hash(vec2f(id, 1)) + hash(vec2f(id, 2)) + hash(vec2f(id, 3)) - 1.5;
    let middle = spread * .8 + .16 * sin(turn + 6.2832 * hash(vec2f(id, 4))) + .07 * sin(3 * turn + 6.2832 * hash(vec2f(id, 5)));
    let off = abs(abs(x - middle) - .8);
    let slides = smoothstep(.3, .8, .5 + .5 * sin(turn * f32(1 + i % 3) + 6.2832 * hash(vec2f(id, 6))));
    // Darker at both shoulders of the tread.
    sum += (1 - smoothstep(.1, .21, off)) * (.55 + .45 * smoothstep(.05, .17, off)) * (.3 + .7 * slides) * (.3 + .7 * hash(vec2f(id, 7)));
  }
  var clear = exp(-.3 * sum * mix(.5, 1.5, ribs) * mix(.7, 1.3, lumps));
  // Arcs of cars that slid: they leave the line or cross it, on one axle or on both.
  for (var i = 0; i < 12; i++) {
    let id = f32(i);
    let t = fract(uv.y - hash(vec2f(id, 11))) / (.2 + .5 * hash(vec2f(id, 12)));
    if (t >= 1) { continue; }
    var at = x - (hash(vec2f(id, 14)) - .5) * LANE.x - (hash(vec2f(id, 15)) - .5) * 4 * t - (hash(vec2f(id, 13)) - .5) * 6 * t * t;
    at -= round(at / LANE.x) * LANE.x;
    let off = select(abs(at), abs(abs(at) - .8), hash(vec2f(id, 16)) < .6);
    let lines = lattice(vec2f((at + LANE.x) * 26, uv.y * 5), vec2f(4096, 5), 29 + id);
    clear *= 1 - (1 - smoothstep(.08, .21, off + .09 * (lines - .5))) * smoothstep(0, .3, t) * (1 - smoothstep(.5, 1, t)) * (.35 + .45 * hash(vec2f(id, 17))) * mix(.25, 1.35, lines);
  }
  return 1 - clear;
}
// What is wider than a hand. RG belong to the lane, LANE metres large: tracks of tyres and the fine lines along the lap that pavers,
// brooms and wheels leave. BA belong to the land: brightness of asphalt seen from the air over 2.5 times its mean, and clouds.
@compute @workgroup_size(8, 8) fn widened(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(textureDimensions(written));
  let uv = (vec2f(id.xy) + .5) / size;
  let lines = .3 * lattice(uv * vec2f(31, 2), vec2f(31, 2), 11) + .3 * lattice(uv * vec2f(97, 4), vec2f(97, 4), 13) + .4 * lattice(uv * vec2f(293, 7), vec2f(293, 7), 17);
  // Its stones are out of scale beside those of the scans: only what is wider than a hand is kept.
  let middle = vec2i(id.xy) * vec2i(textureDimensions(source) / textureDimensions(written));
  let edge = vec2i(textureDimensions(source));
  var light = 0.;
  var weights = 0.;
  for (var j = -4; j <= 4; j++) { for (var i = -4; i <= 4; i++) {
    let weight = exp(-f32(i * i + j * j) / 9);
    light += textureLoad(source, (middle + 2 * vec2i(i, j) + edge) % edge, 0).g * weight;
    weights += weight;
  } }
  light /= weights;
  var clouds = 0.;
  for (var i = 0; i < 5; i++) {
    let cells = f32(4 << u32(i));
    clouds += exp2(-f32(i) * .8) * (lattice(uv * cells, vec2f(cells), 23 + 5 * f32(i)) - .5);
  }
  textureStore(written, id.xy, vec4f(saturate(tracked(uv)), saturate(.5 + 1.5 * (lines - .5)), saturate(light / (2.5 * AERIAL_MEAN)), saturate(.5 + .75 * clouds)));
}
@compute @workgroup_size(8, 8) fn halved(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= textureDimensions(written))) { return; }
  var sum = vec4f(0);
  for (var i = 0u; i < 4; i++) { sum += textureLoad(source, 2 * id.xy + vec2u(i & 1, i >> 1), 0); }
  textureStore(written, id.xy, sum / 4);
}
