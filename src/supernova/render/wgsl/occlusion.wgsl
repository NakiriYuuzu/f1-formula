// Ambient occlusion at half size: how much of the light from all around reaches each pixel between the horizons that the depth
// shows, after Jimenez et al., "Practical Realtime Strategies for Accurate Indirect Occlusion", 2016.

// A quarter of the depths, raw. 1 / distance, which they are, changes evenly over a flat surface in the picture.
@fragment fn halve(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  return vec4f(textureLoad(sceneDepth, vec2i(pos.xy) * 2, 0), 0, 0, 1);
}

const STEPS = 3u;
const TURN = 3.14159;
// Longest look over the picture (pixels of half size): beyond it the samples lie too far apart.
const LONGEST = 90.;
fn depthAt(at: vec2i) -> f32 { return textureLoad(halfDepth, clamp(at, vec2i(0), vec2i(textureDimensions(halfDepth)) - 1), 0).r; }
fn halfPlace(at: vec2i, depth: f32) -> vec3f { return fromEye(vec2f(at) * 2 + .5, depth); }
@fragment fn horizons(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let at = vec2i(pos.xy);
  let depth = depthAt(at);
  if (depth <= 0) { return vec4f(1); }
  let distance = f.near / depth;
  // Metres that count, more of them far away: there a barrier darkens the grass before it, here a wing the bodywork.
  let radius = clamp(.9 + .035 * distance, .9, 5);
  let pixels = radius / distance * f.size.y * .25 / length(f.unproject[1].xyz);
  if (pixels < 1.5) { return vec4f(1); }
  let long = min(pixels, LONGEST);
  let near = radius * long / pixels;
  let p = halfPlace(at, depth);
  let v = -normalize(p);
  // The normal of the surface itself, from the neighbours that lie on it.
  let l = depthAt(at - vec2i(1, 0));
  let r = depthAt(at + vec2i(1, 0));
  let t = depthAt(at - vec2i(0, 1));
  let b = depthAt(at + vec2i(0, 1));
  let sideways = select(-1, 1, abs(r - depth) < abs(depth - l));
  let down = select(-1, 1, abs(b - depth) < abs(depth - t));
  var n = normalize(cross(f32(down) * (halfPlace(at + vec2i(0, down), select(t, b, down > 0)) - p),
    f32(sideways) * (halfPlace(at + vec2i(sideways, 0), select(l, r, sideways > 0)) - p)));
  n *= select(-1., 1., dot(n, v) >= 0);

  // Each pixel of a 4 x 4 tile looks in other directions and at other distances. smoothed() takes their mean.
  let tile = at & vec2i(3);
  let first = f32((((tile.x + tile.y) & 3) << 2) + tile.x) / 16;
  let start = f32((tile.y - tile.x) & 3) / 4 + .125;
  let right = normalize(f.unproject[0].xyz);
  let up = normalize(f.unproject[1].xyz);
  var open = 0.;
  for (var slice = 0u; slice < SLICES; slice++) {
    let angle = TURN * (f32(slice) + first) / f32(SLICES);
    let way = vec2f(cos(angle), sin(angle));
    let along = right * way.x - up * way.y;
    let axis = normalize(cross(along, v));
    let leaning = n - axis * dot(n, axis);
    let share = length(leaning);
    let cosine = saturate(dot(leaning, v) / max(share, .0001));
    let tilt = select(-1., 1., dot(leaning, along - v * dot(along, v)) >= 0) * acos(cosine);
    // Cosines of the horizons ahead and behind. Nothing in the way: the surface itself.
    let bare = cos(tilt + vec2f(.5, -.5) * TURN);
    var horizon = bare;
    for (var i = 0u; i < STEPS; i++) {
      let far = (f32(i) + start) / f32(STEPS);
      let off = vec2i(round(way * (1 + far * far * long)));
      for (var side = 0; side < 2; side++) {
        let there = at + off * (1 - 2 * side);
        let seen = depthAt(there);
        if (seen <= 0) { continue; }
        let gap = halfPlace(there, seen) - p;
        let size = max(length(gap), .0001);
        horizon[side] = max(horizon[side], mix(bare[side], dot(gap, v) / size - .03, saturate(1.67 * (1 - size / near))));
      }
    }
    let ends = vec2f(1, -1) * acos(clamp(horizon, vec2f(-1), vec2f(1)));
    let arcs = cosine + 2 * ends * sin(tilt) - cos(2 * ends - tilt);
    // The formula comes out a little too dark on ground seen from low down.
    open += mix(share, 1, .05) * .25 * (arcs.x + arcs.y);
  }
  return vec4f(saturate(open / f32(SLICES)));
}

// The mean over a tile, of the pixels that lie on the same surface. Along an edge that is only a part of the tile, another one at each
// pixel, and the edge frays. The mean of these means has seen every direction.
@fragment fn smoothed(@builtin(position) pos: vec4f) -> @location(0) vec4f { return tileMean(pos, 0); }
@fragment fn smoother(@builtin(position) pos: vec4f) -> @location(0) vec4f { return tileMean(pos, -1); }
fn tileMean(pos: vec4f, first: f32) -> vec4f {
  let at = vec2i(pos.xy);
  let depth = depthAt(at);
  if (depth <= 0) { return vec4f(1); }
  let size = vec2f(textureDimensions(rawOcclusion));
  let l = depth - depthAt(at - vec2i(1, 0));
  let r = depthAt(at + vec2i(1, 0)) - depth;
  let t = depth - depthAt(at - vec2i(0, 1));
  let b = depthAt(at + vec2i(0, 1)) - depth;
  let slope = vec2f(select(l, r, abs(r) < abs(l)), select(t, b, abs(b) < abs(t)));
  var sum = 0.;
  var count = 0.;
  for (var i = 0u; i < 4; i++) {
    let step = vec2f(f32(i & 1), f32(i >> 1)) * 2 + first;
    let corner = (floor(pos.xy) + step) / size;
    // Four pixels, in the order that a gather gives them.
    let x = step.x + vec4f(-1, 0, 0, -1);
    let y = step.y + vec4f(0, 0, -1, -1);
    let flat = depth + slope.x * x + slope.y * y;
    let weight = saturate(1 - abs(textureGather(0, halfDepth, nearest, corner) - flat) / (.03 * depth)) + .0001;
    sum += dot(textureGather(0, rawOcclusion, nearest, corner), weight);
    count += dot(weight, vec4f(1));
  }
  return vec4f(sum / count);
}
