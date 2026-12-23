// How much of the sun a point sees. Reads group 1 and what cascades.ts puts into `f`.

// Vogel's spiral: evenly spread over a disc at every count. `turn` goes on by the golden angle from sample to sample, which is
// faster than a table. It starts the same everywhere, because noise would show without temporal filtering.
const FIRST_TURN = vec2f(1, 0);
fn nextTurn(turn: vec2f) -> vec2f { return vec2f(-.73737 * turn.x - .67549 * turn.y, .67549 * turn.x - .73737 * turn.y); }
fn onDisc(turn: vec2f, i: u32, count: u32) -> vec2f { return turn * sqrt((f32(i) + .5) / f32(count)); }
// Half width of a penumbra for each metre to what casts the shadow: the sun's radius, and a little for the bright haze around it.
const SUN_SPREAD = .0062;
// Steepest slope of a surface against the light that the depth comparison follows.
const STEEPEST = 2.5;

// 1 inside a box, 0 at its edge.
fn within(level: u32, q: vec3f) -> f32 {
  let box = f.cascades[level];
  if (box.z <= 0) { return 0.; }
  let off = abs(q.xy - box.xy) / box.z;
  return 1 - smoothstep(.84, .96, max(off.x, off.y));
}

// Nothing stands in the light within 4 texels of the map around the point: see reduce.wgsl.
fn openToSun(level: u32, q: vec3f) -> bool {
  let box = f.cascades[level];
  return textureSampleCompareLevel(shadowBlocks, shadowSampler, ((q.xy - box.xy) / box.z * vec2f(.5, -.5) + .5) * SUN_BLOCKS, level, q.z - (.02 + .5 * box.w) / f.sunDepth) >= 1;
}

// What hills far beyond the boxes leave of the sun. See hills.wgsl for the map.
fn pastHills(p: vec3f) -> f32 {
  if (f.land.z == 0) { return 1.; }
  let place = p.xz - f.land.xy;
  let near = all(abs(place * f.land.z) < vec2f(.48));
  let hill = textureSampleLevel(horizon, linearSampler, place * select(f.land.w, f.land.z, near) + .5, select(1, 0, near), 0);
  // Towers rise into the light that the ground below them has lost.
  let steepest = hill.x - max(0, p.y - hill.z - 3) * hill.y;
  return smoothstep(-.006, .006, f.sun.y / max(length(f.sun.xz), .001) - steepest);
}

// The share of the sun's light that reaches a point of a surface: `n` is the normal of the surface itself, without bumps.
// One loop, and every sample picks its box: samples from two boxes blend them without a second loop.
fn visibility(p: vec3f, n: vec3f) -> f32 {
  let last = CASCADES - 1;
  let q = (f.sunView * vec4f(p, 1)).xyz;
  let known = select(within(last, q), 0., q.z >= 1);
  let land = pastHills(p) * step(0, dot(n, f.sun));
  if (land * known <= 0) { return land; }
  // How the surface falls away along the light, for each metre across it.
  var slope = vec2f(dot(n, vec3f(f.sunView[0].x, f.sunView[1].x, f.sunView[2].x)), dot(n, vec3f(f.sunView[0].y, f.sunView[1].y, f.sunView[2].y)))
    / max(dot(n, f.sun), .001);
  slope *= min(1, STEEPEST / max(length(slope), .001));

  // The smallest box that holds the point.
  var level = 0.;
  for (var i = 0u; i < last; i++) { level += 1 - within(i, q); }
  // Is there anything at all between the sun and the neighbourhood of the point? For most of the ground there is not.
  if (openToSun(max(1, u32(level)), q)) { return land; }
  var radius = 0.;
  if (SOFT) {
    // Mean distance to what stands in the light. It is looked for in the second box: the first is too fine for a wide search.
    let search = max(1, u32(level));
    let box = f.cascades[search];
    let size = f32(textureDimensions(shadowMap).x);
    var sum = 0.;
    var count = 0.;
    var turn = FIRST_TURN;
    for (var i = 0u; i < 8; i++) {
      let off = onDisc(turn, i, 8) * 4 * box.w;
      turn = nextTurn(turn);
      let at = ((q.xy + off - box.xy) / box.z * vec2f(.5, -.5) + .5) * size;
      let gap = (q.z - textureLoad(shadowMap, vec2i(at), search, 0)) * f.sunDepth + dot(slope, off);
      if (gap > .05 + box.w) { sum += gap; count += 1; }
    }
    radius = SUN_SPREAD * sum / max(count, 1);
    // A penumbra wider than a few texels comes from the next larger box, where its samples lie close together.
    level = max(level, smoothstep(2.5, 4.5, radius / f.cascades[0].w) + smoothstep(2.5, 4.5, radius / f.cascades[1].w));
  }
  let lower = min(u32(level), last);
  let more = (level - f32(lower)) * f32(TAPS);
  var light = 0.;
  var turn = FIRST_TURN;
  for (var i = 0u; i < TAPS; i++) {
    // Any order that is not the spiral's: neighbours in it differ in their box.
    let index = min(lower + u32(f32((i * 5u) % TAPS) < more), last);
    let box = f.cascades[index];
    let off = onDisc(turn, i, TAPS) * max(radius, 1.4 * box.w);
    turn = nextTurn(turn);
    let at = (q.xy + off - box.xy) / box.z * vec2f(.5, -.5) + .5;
    light += textureSampleCompareLevel(shadowMap, shadowSampler, at, index, q.z + (dot(slope, off) - .012 - .55 * box.w) / f.sunDepth);
  }
  return land * mix(1, light / f32(TAPS), known);
}
