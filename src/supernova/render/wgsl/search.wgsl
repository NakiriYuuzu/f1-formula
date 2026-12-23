// What the wet road mirrors, looked for in the picture itself: from each place on the road a ray goes over the depths of the view
// until it passes behind something. Steps over empty squares are long: `ranges` holds the nearest and the farthest depth in each.

const COARSEST = 7;
// What a ray passes by more than this behind (m, and as a share of the distance) hides it instead of ending it.
const DEEP = vec2f(.9, .02);
// So far beyond its sides, as a share of its width, the picture goes on as it ends: a wall seldom stops there.
const BESIDE = .12;

fn rangeAt(cell: vec2i, level: i32) -> vec2f {
  if (level == 0) { return textureLoad(halfDepth, clamp(cell, vec2i(0), vec2i(textureDimensions(halfDepth)) - 1), 0).rr; }
  return textureLoad(ranges, clamp(cell, vec2i(0), vec2i(textureDimensions(ranges, level - 1)) - 1), level - 1).rg;
}
const FOUND = 0;
const SKY_ONLY = 1; // the ray ends without having met anything
const HIDDEN = 2; // it passed behind something, first at `at`
const LEFT = 3; // it left the picture
// `at`: place in the picture and raw depth. `behind`: 0 the ray came upon it from the front, 1 it came out far behind it.
struct Found { at: vec3f, what: i32, behind: f32 }
// `start`: pixel of half size and raw depth. `goal`: the same of the far end of the ray, which is a straight line in both.
fn follow(start: vec3f, goal: vec3f) -> Found {
  let size = vec2f(textureDimensions(halfDepth));
  var way = goal - start;
  // A level eye sees most rays go straight up in the picture.
  way = select(way, vec3f(1e-6), abs(way) < vec3f(1e-6, 1e-6, 0));
  let step = max(max(abs(way.x), abs(way.y)), 1e-3);
  let inverse = 1 / way.xy;
  let edges = (select(vec2f(-BESIDE * size.x, 0), size + vec2f(BESIDE * size.x, 0), way.xy > vec2f(0)) - start.xy) * inverse;
  let last = min(1, min(edges.x, edges.y));
  var level = 0;
  var hidden = 0.;
  var u = 1.3 / step;
  for (var i = 0; i < LOOKS && u < last; i++) {
    let square = f32(1 << u32(level));
    let cell = floor((start.xy + way.xy * u) / square);
    let out = ((cell + select(vec2f(0), vec2f(1), way.xy > vec2f(0))) * square - start.xy) * inverse;
    let next = min(min(out.x, out.y) + .02 / step, last);
    let ends = start.z + way.z * vec2f(u, next);
    let near = max(ends.x, ends.y);
    let far = min(ends.x, ends.y);
    let range = rangeAt(vec2i(cell), level);
    // In front of all that is there.
    if (far > range.x) { u = next; level = min(level + 1, COARSEST); continue; }
    // Behind all of it.
    let back = f.near / max(range.y, 1e-9);
    if (f.near / near > back + DEEP.x + DEEP.y * back) { hidden = select(hidden, u, hidden == 0); u = next; level = min(level + 1, COARSEST); continue; }
    if (level > 0) { level--; continue; }
    let met = clamp((range.x - start.z) / select(way.z, -1e-9, abs(way.z) < 1e-9), u, next);
    let at = start + way * met;
    return Found(at, FOUND, (f.near / at.z - back) / (DEEP.x + DEEP.y * back));
  }
  if (hidden > 0) { return Found(start + way * hidden, HIDDEN, 1); }
  return Found(goal, select(LEFT, SKY_ONLY, u >= 1), 0);
}

// Where the ray leaves the picture, and in alpha 1 / metres: what stands around the followed car, from the map that its paint mirrors
// (probe.wgsl), and the sky over it. Good enough for a road near the car, where a tunnel or a stand hides the sky.
fn unseen(ray: vec3f, place: vec3f) -> vec4f {
  let near = 1 - smoothstep(15, 45, length(place + f.eye - f.probe));
  let around = near * textureSampleLevel(surroundings, linearSampler, .5 + .42 * ray.xz / max(.5, 1 + ray.y), AROUND_CAR, 1);
  return vec4f(around.rgb + sky(ray, .1) * (1 - around.a), around.a / (length(place) + 10));
}

// The smoke and spray that the eye sees at a place in the picture lies before what the road mirrors there too.
fn throughMist(light: vec3f, uv: vec2f) -> vec3f {
  let mist = textureSampleLevel(mist, linearSampler, uv, 0);
  return light * (1 - mist.a) + mist.rgb;
}
// A pixel of the scene without the red lamp of a car.
fn unlit(here: vec4f) -> vec3f {
  let grey = max(here.g, here.b);
  return mix(here.rgb, vec3f(grey), select(0., smoothstep(1, 2, here.r - grey), here.a < 0));
}
// The light of a place in the picture that is so many metres from the road. Lamps are brighter than they look, the red ones of the cars too.
// Those shine only backwards, and on the road without flashing: with the mean of their light. Alpha tells where they are.
fn lightAt(uv: vec2f, far: f32, behind: f32) -> vec3f {
  let here = textureSampleLevel(scene, linearSampler, uv, 0);
  let lamp = rearLamp(here.a);
  var light = mix(unlit(here), RAIN_LIGHT_COLOUR * (RAIN_LIGHT_LUMINANCE * f.candela), lamp);
  let white = min(light.r, min(light.g, light.b));
  if (f.night > 0) { light *= mix(1, lensBeyond(far), smoothstep(1.5, 3.5, white)); }
  let colour = max(light.r, max(light.g, light.b)) - white;
  return throughMist(light * mix(1, clamp(LENS_TRUTH * 5 / colour, 1, LENS_TRUTH), smoothstep(4, 8, colour)) * (1 - lamp * mix(.5, 1, behind)), uv);
}

@compute @workgroup_size(8, 8) fn search(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(written);
  if (any(id.xy >= size)) { return; }
  let uv = (vec2f(id.xy) + .5) / vec2f(size);
  let pixel = floor(uv * f.size);
  let depth = textureLoad(sceneDepth, vec2i(pixel), 0);
  let place = fromEye(pixel + .5, max(depth, 1e-7));
  let wet = textureLoad(water, vec2i(pixel), 0).w;
  var shown: vec4f;
  // What is not road is only for the blurs beside it: where a thing stands on the road, its image begins with itself, and flat land shows the sky.
  if (wet > 0) {
    shown = vec4f(sky(normalize(place * vec3f(1, -1, 1)), .1), 0);
  } else {
    shown = vec4f(unlit(textureSampleLevel(scene, linearSampler, uv, 0)), 1 / length(place));
  }
  if (wet > .005) {
    let on = ((place.xz + f.eye.xz - roadMap.corner) * roadMap.step + .5) / vec2f(textureDimensions(tilts));
    let tilts = textureSampleLevel(tilts, linearSampler, on, 0);
    let tilt = select(tilts.xy, tilts.zw, f.bridge > 0);
    let ray = reflect(normalize(place), normalize(vec3f(-tilt.x, 1, -tilt.y)));
    let a = f.clip * vec4f(place, 0);
    let b = f.clip * vec4f(ray, 0);
    // Where the ray ends in the picture: infinitely far, or shortly before it comes to the eye.
    let long = select(1e5, .9 * a.w / max(-b.w, 1e-6), b.w < 1e-4);
    let end = a + b * long;
    let start = vec3f((pixel + .5) * .5, depth);
    let goal = vec3f((end.xy / end.w * vec2f(.5, -.5) + .5) * f.size * .5, f.near / end.w);
    let found = follow(start, goal);
    if (found.what == SKY_ONLY) { shown = vec4f(throughMist(sky(ray, .1), goal.xy / (f.size * .5)), 0); } else { shown = unseen(ray, place); }
    if (found.what == FOUND || found.what == HIDDEN) {
      let hit = found.at.xy / (f.size * .5);
      let far = length(fromEye(found.at.xy * 2, found.at.z) - place);
      // Two looks over the rows that this one stands for, or a thin stripe comes and goes. None lower: there the road begins.
      let behind = smoothstep(.1, .5, found.behind);
      var light = .5 * (lightAt(hit, far, behind) + lightAt(hit - vec2f(0, .5 / f32(size.y)), far, behind));
      // From behind it meets the side that the view does not show, mostly the dark one under a car.
      light *= mix(1, .25, behind);
      light = mix(light, skylight.horizon.rgb, hazeOver(far));
      // Things fade out where the picture ends.
      let sure = smoothstep(0, .03, hit.y) * (1 - smoothstep(.25, 1, max(-hit.x, hit.x - 1) / BESIDE));
      shown = mix(shown, vec4f(light, 1 / (length(place) + far)), sure);
    }
  }
  textureStore(written, id.xy, shown);
}
