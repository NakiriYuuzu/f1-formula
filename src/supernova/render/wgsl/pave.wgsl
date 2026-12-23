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
// The rubber of single cars that ran a little beside the line: a layer as wide as LANE.x metres, as long as LANE.y.
fn tracked(uv: vec2f) -> f32 {
  var clear = 1.;
  for (var i = 0; i < 70; i++) {
    let id = f32(i);
    let turn = 6.2832 * (uv.y + hash(vec2f(id, 1)));
    let across = (fract(uv.x - hash(vec2f(id, 2)) - .035 * sin(turn) - .012 * sin(3 * turn + id) + .5) - .5) * LANE.x;
    let half = mix(.13, .2, hash(vec2f(id, 3)));
    let since = fract(uv.y - hash(vec2f(id, 4)));
    let long = .15 + .8 * hash(vec2f(id, 5));
    // Darker at both shoulders of the tread, soft at the sides, and fading in and out.
    let q = abs(across) / half;
    let tread = (1 - smoothstep(.75, 1.15, q)) * (.55 + .45 * smoothstep(.2, .85, q));
    let force = hash(vec2f(id, 6));
    clear *= 1 - .62 * force * force * tread * smoothstep(0, .25 * long, since) * (1 - smoothstep(.55 * long, long, since));
  }
  return 1 - clear;
}
// What is wider than a hand. RG belong to the lane, LANE metres large: tracks of tyres and the fine lines along the lap that pavers,
// brooms and wheels leave. BA belong to the land: brightness of asphalt seen from the air over 2.5 times its mean, and clouds.
@compute @workgroup_size(8, 8) fn widened(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(textureDimensions(written));
  let uv = (vec2f(id.xy) + .5) / size;
  let grooves = tracked(uv) * mix(.75, 1.2, lattice(uv * vec2f(512, 6), vec2f(512, 6), 3)) * mix(.8, 1.2, lattice(uv * vec2f(171, 9), vec2f(171, 9), 7));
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
  textureStore(written, id.xy, vec4f(saturate(grooves), saturate(.5 + 1.5 * (lines - .5)), saturate(light / (2.5 * AERIAL_MEAN)), saturate(.5 + .75 * clouds)));
}
@compute @workgroup_size(8, 8) fn halved(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= textureDimensions(written))) { return; }
  var sum = vec4f(0);
  for (var i = 0u; i < 4; i++) { sum += textureLoad(source, 2 * id.xy + vec2u(i & 1, i >> 1), 0); }
  textureStore(written, id.xy, sum / 4);
}
