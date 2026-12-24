// Paints the clouds over the circuit into a panorama, a strip of columns at a time. It holds no colours, only how much light
// of each kind a ray collects, so that sunset needs no new clouds: once scattered, often scattered, light of the open sky,
// and the share of the view they hide.
const DEPTH = 2.3; // of the cloud layer
const WATER = 42.; // light lost per kilometre in dense cloud
const ICE_HEIGHT = 8.5; // of the veils high above it

fn remap(x: f32, from0: f32, from1: f32) -> f32 { return saturate((x - from0) / (from1 - from0)); }

// Where clouds stand and how far they grow, 0..1.
fn growth(ground: vec2f) -> f32 {
  let wide = textureSampleLevel(shape, wrap, vec3f(ground / 31, .31 + b.age), 0).a * .5 + textureSampleLevel(shape, wrap, vec3f(ground / 9.3, .77 + b.age), 0).a * .5;
  return remap(wide, .72 - .6 * b.cover, 1.0 - .55 * b.cover);
}
fn density(p: vec3f, grown: f32, fine: bool) -> f32 {
  let h = (p.y - CLOUD_BASE) / DEPTH;
  if (grown <= 0 || h <= 0 || h >= 1) { return 0.; }
  let n = textureSampleLevel(shape, wrap, vec3f(p.x, p.y * 1.1, p.z) / 6.1, 0);
  // Nearly level below, piled up where the air rises most.
  let top = .12 + .88 * grown * b.heaps;
  let foot = .09 * n.g;
  let profile = smoothstep(foot, foot + .07, h) * (1 - smoothstep(.2 * top, top, h));
  let body = n.r * .55 + n.g * .3 + n.b * .15;
  var d = body * profile - (1 - .72 * pow(grown, .4)) * .92;
  if (d <= -.16 || (!fine && d <= 0)) { return 0.; }
  if (fine) {
    let curls = textureSampleLevel(detail, wrap, p / 1.07, 0).rgb;
    // The wind draws the rims out: the small shapes stand where the larger ones have moved them.
    let small = textureSampleLevel(detail, wrap, p.zxy / .31 + (curls.gbr - .5) * .55, 0).rg;
    let lumps = dot(curls, vec3f(.5, .3, .2)) * .66 + dot(small, vec2f(.6, .4)) * .34;
    // Shreds at the base and wherever little air rises, cauliflower on the towers.
    let tower = saturate(h * 6) * smoothstep(.12, .5, grown);
    d -= (.62 - mix(1 - lumps, lumps, tower)) * mix(.52, .36, tower);
  }
  // Thin at the rim, where light comes through, and near the base, where the drops are small.
  let x = saturate(d * 3);
  return x * x * mix(.35, 1, smoothstep(0, .28, h));
}

// Ice clouds in streaks along the wind up there: how much of a ray they hold, looking straight up through them.
fn ice(ground: vec2f) -> f32 {
  if (b.veil <= 0) { return 0.; }
  let along = vec2f(cos(b.place.x), sin(b.place.x));
  let q = vec2f(dot(ground, along) / 74, dot(ground, vec2f(-along.y, along.x)) / 23);
  let bent = (textureSampleLevel(shape, wrap, vec3f(q * .8, .4 + b.age), 0).ga - .5) * vec2f(.07, .17);
  let fields = textureSampleLevel(shape, wrap, vec3f(ground / 140, .17), 0).a;
  let threads = textureSampleLevel(shape, wrap, vec3f(q + bent, .63), 0).r * .64 + textureSampleLevel(shape, wrap, vec3f(vec2f(q.x * 1.9, q.y * 3.1) + bent * 2, .21), 0).g * .36;
  return b.veil * remap(fields, .72 - .45 * b.veil, 1.05 - .45 * b.veil) * squared(remap(threads, .36, 1));
}
fn squared(x: f32) -> f32 { return x * x; }

@compute @workgroup_size(8, 8) fn paintClouds(@builtin(global_invocation_id) at: vec3u) {
  let size = vec2f(textureDimensions(written));
  let id = at.xy + vec2u(u32(b.column), 0);
  if (f32(id.x) >= size.x) { return; }
  let uv = (vec2f(id) + .5) / size;
  let latitude = uv.y * uv.y * .5 * PI;
  let azimuth = (uv.x - .5) * 2 * PI;
  let ray = vec3f(cos(latitude) * cos(azimuth), sin(latitude), cos(latitude) * sin(azimuth));
  let near = distanceToHeight(ray.y, CLOUD_BASE);
  let far = min(distanceToHeight(ray.y, CLOUD_BASE + DEPTH), near + 26);
  if (near > 110) { textureStore(written, id, vec4f(0, 0, 0, b.overcast)); return; }

  let steps = clamp((far - near) / .05, 60, 170);
  let step = (far - near) / steps;
  let start = vec3f(b.blown.x + b.place.x, 0, b.blown.y + b.place.y);
  // The same size of grain all over the sky, though the columns run together overhead.
  let jitter = hash(floor(vec2f(f32(id.x) * cos(latitude), f32(id.y))));
  var through = 1.;
  var once = 0.;
  var often = 0.;
  var open = 0.;
  // Keep the sun's own patch of sky clear: a cloud there would shade nothing on the ground.
  let clearing = smoothstep(.978, .995, dot(ray, b.light)) * (1 - b.overcast);
  for (var i = 0.; i < steps && through > .01 && b.overcast < 1; i += 1) {
    let t = near + (i + jitter) * step;
    var p = start + ray * t;
    p.y = heightAlong(0, ray.y, t);
    let grown = growth(p.xz) * (1 - clearing);
    // Nothing rises here, nor a step further on.
    if (grown <= 0) { i += 1; continue; }
    let d = density(p, grown, true);
    if (d <= .002) { continue; }
    var towards = 0.;
    var reach = .05;
    var s = 0.;
    for (var k = 0; k < 6; k++) {
      let q = p + b.light * (s + .5 * reach);
      var there = grown;
      if (k > 2) { there = growth(q.xz); }
      towards += density(q, there, k < 1) * reach;
      s += reach;
      reach *= 1.75;
    }
    let shade = towards * WATER;
    // What stands above it hides the sky.
    let above = (.16 * density(p + vec3f(0, .1, 0), grown, false) + .5 * density(p + vec3f(0, .42, 0), grown, false)) * WATER;
    let kept = through * (1 - exp(-d * WATER * step));
    once += kept * exp(-shade);
    // Light that wanders through the cloud reaches far deeper than a straight beam (Wrenninge's octaves).
    often += kept * (.62 * exp(-.22 * shade) + .38 * exp(-.05 * shade)) * (1 - .4 * exp(-d * 12));
    open += kept * (.3 + .7 * exp(-.16 * above));
    through *= exp(-d * WATER * step);
  }
  // Behind them the ice clouds, so thin that light passes them in one go.
  let high = distanceToHeight(ray.y, ICE_HEIGHT);
  let veil = through * (1 - clearing) * (1 - exp(-.7 * ice(b.place.yx + .4 * b.blown + ray.xz * high) * min(1 / max(ray.y, .05), 4))) * smoothstep(130, 60, high);
  once += veil;
  often += veil * .8;
  open += veil * .8;
  through -= veil;
  // A closed deck, seen from below: only its thickness shows.
  let deck = start.xz + ray.xz * near;
  let folds = textureSampleLevel(shape, wrap, vec3f(deck / 9, .13), 0);
  let warp = (folds.gb - .5) * 1.7;
  let thick = .45 * textureSampleLevel(shape, wrap, vec3f((deck + warp) / 13, .52), 0).a + .33 * textureSampleLevel(shape, wrap, vec3f((deck + warp) / 4.6, .21), 0).r
    + .22 * textureSampleLevel(shape, wrap, vec3f(deck / 1.9, .68), 0).g;
  // Half on average, so that the deck lights the ground as much as skyAt() says.
  let pattern = clamp(.5 + .62 * (.78 - thick), .2, .78);
  let hidden = 1 - through;
  textureStore(written, id, vec4f(sqrt(saturate(vec2f(once, often))), mix(open, pattern, b.overcast), mix(hidden, 1, b.overcast)));
}
