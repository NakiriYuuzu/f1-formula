// What an open shutter and a long lens make of the scene, at half its size. First the picture is made ready: paths.wgsl. Then it is drawn
// out along the path of each place, and that picture once more over the disc of the lens and the gaps between the looks of the first.
// Two passes of a few looks see what one with the product of both would, so no noise has to hide the gaps. After McGuire et al., "A
// reconstruction filter for plausible motion blur" (2012), and Jimenez, "Next generation post processing in Call of Duty" (2014).
//
// A place that is blurred itself looks along its own path and passes over what stands sharp before it. One that is sharp takes only
// what passes before it: `most` tells whether something near can. All lengths are in pixels of half size.

struct Way { along: vec2f, looks: f32, blurred: bool }
// Shorter than that is as good as sharp, and beyond twice as much nothing is left of the sharp picture.
const STILL = .75;
fn openTo(path: vec4f) -> f32 { return smoothstep(STILL, 2 * STILL, max(length(path.xy), path.z)); }
fn lightAt(place: vec2f) -> vec4f { return textureSampleLevel(light, linearSampler, place / vec2f(textureDimensions(paths)), 0); }
fn wayOf(own: vec4f, most: vec4f) -> Way {
  let blurred = max(length(own.xy), own.z) > STILL;
  let along = select(most.xy, own.xy, blurred);
  return Way(along, clamp(ceil(length(along) * .6), 3, f32(BLUR_TAPS)), blurred);
}
fn mostAt(at: vec2i) -> vec4f { return textureLoad(reach, at / ((vec2i(textureDimensions(paths)).x + i32(SQUARES) - 1) / i32(SQUARES)), 0); }
// How far a place at `there` lies before one at `here`, 0..1, by near / distance.
fn before(there: f32, here: f32) -> f32 { return saturate(12 * (there / max(here, 1e-9) - 1) - .5); }

@compute @workgroup_size(8, 8) fn moving(@builtin(global_invocation_id) pixel: vec3u) { textureStore(written, pixel.xy, drawnOut(vec2i(pixel.xy))); }
@compute @workgroup_size(8, 8) fn spread(@builtin(global_invocation_id) pixel: vec3u) { textureStore(written, pixel.xy, spreadOut(vec2i(pixel.xy))); }

// Alpha: how much this picture counts for more than the sharp one.
fn drawnOut(at: vec2i) -> vec4f {
  let pos = vec2f(at) + .5;
  let last = vec2i(textureDimensions(paths)) - 1;
  let here = textureLoad(light, at, 0);
  let own = textureLoad(paths, at, 0);
  let way = wayOf(own, mostAt(at));
  let open = openTo(own);
  let long = length(way.along);
  if (long < STILL) { return vec4f(here.rgb, open); }
  var sum = vec4f(0);
  var met = 0.;
  for (var t = .5 / way.looks - .5; t < .5; t += 1 / way.looks) {
    let place = pos + way.along * t;
    let path = textureLoad(paths, clamp(vec2i(place), vec2i(0), last), 0);
    let far = .5 * length(path.xy);
    let passes = select(0., saturate(far - abs(t) * long + .5), far > .5 * STILL);
    let weight = mix(f32(way.blurred), passes, before(path.w, own.w));
    sum += lightAt(place) * weight;
    met += weight;
  }
  if (!way.blurred) { return vec4f(mix(here.rgb, sum.rgb / max(met, 1e-4), met / way.looks), saturate(3 * met / way.looks)); }
  if (met < .01) { return vec4f(here.rgb, open); }
  sum /= met;
  // The shadow of the followed car goes along with it, the road under it does not: near the car only the stones and the paint of the road
  // are drawn out, which is what its light from all around tells, and the light on them stays.
  let ray = vec3f((pos / vec2f(last + 1) * vec2f(2, -2) + vec2f(-1, 1)) * f.halfView, -1);
  let shadowed = 1 - smoothstep(2.8, 4.6, length(ray * f.near / max(own.w, 1e-7) - f.subject));
  if (shadowed <= 0 || here.a <= 1e-6) { return vec4f(sum.rgb, open); }
  // What stands in the water and spray before the road go with the car as well. So much of the light here comes from the road itself:
  let sun = dot(skylight.sun.rgb, LUMA) * max(f.sun.y, 0) * .31831;
  let road = saturate(here.a * (1 + (sun + f.night * LAMPS) / dot(ambient(vec3f(0, 1, 0)), LUMA)) / max(dot(here.rgb, LUMA), 1e-6));
  return vec4f(mix(sum.rgb, here.rgb * (1 + (clamp(sum.a / here.a, .3, 3) - 1) * road), shadowed), open);
}
// About what floodlights add to the light of the sky on level ground, see lamps.wgsl.
const LAMPS = .9;

fn spreadOut(at: vec2i) -> vec4f {
  let pos = vec2f(at) + .5;
  let last = vec2i(textureDimensions(paths)) - 1;
  let here = textureLoad(light, at, 0);
  let own = textureLoad(paths, at, 0);
  let most = mostAt(at);
  let way = wayOf(own, most);
  let gap = select(vec2f(0), way.along / way.looks, length(way.along) > STILL);
  let wide = select(most.z, own.z, way.blurred);
  let size = max(length(gap), wide);
  if (max(length(gap) - 1, wide) < .75) { return here; }
  // Of so many both the spiral and the steps along the gap are even: Fibonacci numbers.
  let looks = select(select(select(5., 8., size > 3), 13., wide > 5), 21., wide > 9 && BLUR_TAPS > 10);
  var sum = vec4f(0);
  var met = 0.;
  // A spiral, each look the golden angle on from the last.
  var out = vec2f(1, 0);
  for (var i = .5; i < looks; i += 1) {
    let off = out * (.5 * wide * sqrt(i / looks)) + gap * (fract(i * .618034) - .5);
    out = vec2f(-.73737 * out.x - .67549 * out.y, .67549 * out.x - .73737 * out.y);
    let path = textureLoad(paths, clamp(vec2i(pos + off), vec2i(0), last), 0);
    let far = .5 * max(path.z, length(path.xy) / way.looks);
    let passes = select(0., saturate(far - length(off) + .5), far > .25 * STILL);
    let weight = mix(f32(way.blurred), passes, before(path.w, own.w));
    sum += lightAt(pos + off) * weight;
    met += weight;
  }
  if (!way.blurred) { return vec4f(mix(here.rgb, sum.rgb / max(met, 1e-4), met / looks), max(here.a, saturate(3 * met / looks))); }
  return vec4f(select(here.rgb, sum.rgb / met, met > .01), here.a);
}
