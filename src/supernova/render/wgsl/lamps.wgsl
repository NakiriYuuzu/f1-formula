// The floodlights of the whole circuit, from the tables of lamps.ts. Reads group 1.

// Light on a surface that faces the lens, straight below it.
const LAMP_LIGHT = 2.6;
// The lens is this long along the road and this wide across it (m).
const LENS = vec2f(4.16, 1.65);

// The heads are made to light the road evenly from mast to mast. The beam ends in soft edges, along the road, behind the mast
// and on the far verge. `slopes`: metres along and across the road for each metre below the lens.
fn lampBeam(slopes: vec2f) -> f32 {
  return smoothstep(BEAM_ALONG, BEAM_ALONG * .3, abs(slopes.x)) * smoothstep(-BEAM_BEHIND, 0, slopes.y) * smoothstep(BEAM_ACROSS, BEAM_ACROSS * .5, slopes.y);
}
// The four lamps that may reach a place, as bytes. 255: none.
fn lampsAt(p: vec3f) -> u32 {
  let cell = vec2i(floor((p.xz - floodlights.corner) / LAMP_CELL));
  if (any(cell < vec2i(0)) || cell.x >= i32(floodlights.width) || cell.y >= i32(floodlights.depth)) { return 0xffffffffu; }
  return floodlights.cells[u32(cell.y) * floodlights.width + u32(cell.x)];
}
// The share of the lens that a point sees. A lens 4 m long and 12 m up throws no sharp shadows.
fn lampVisibility(map: u32, lamp: Floodlight, place: vec3f, n: vec3f) -> f32 {
  // Light grazes a wall. Look in front of it, so far that no sample falls behind it.
  let p = place + n * (.6 * (1 - abs(n.y)));
  let along = vec2f(-lamp.aim.y, lamp.aim.x);
  let off = p - lamp.at.xyz;
  let below = -off.y;
  let window = vec2f(2 * BEAM_ALONG, BEAM_BEHIND + BEAM_ACROSS);
  let slopes = (vec2f(dot(off.xz, along), dot(off.xz, lamp.aim.xy)) / below + vec2f(BEAM_ALONG, BEAM_BEHIND)) / window;
  let at = vec2f(slopes.x, 1 - slopes.y);
  let scale = LAMP_FAR / (LAMP_FAR - LAMP_NEAR);
  // Is there anything in the light within 4 texels? See reduce.wgsl.
  if (textureSampleCompareLevel(lampBlocks, shadowSampler, at, map, scale * (1 - LAMP_NEAR / (below - .12))) >= 1) { return 1.; }
  // How the surface falls for each metre along and across the road.
  var fall = vec2f(dot(n.xz, along), dot(n.xz, lamp.aim.xy)) / max(n.y, .001);
  fall *= min(1, 4 / max(length(fall), .001));
  let size = vec2f(textureDimensions(lampShadow));
  let texel = window / size * below; // metres
  let tilt = vec2f(1, -1) / (below * window);
  // Mean height above the surface of what stands in the light.
  let reach = max(LENS * .1, 1.5 * texel);
  var sum = 0.;
  var count = 0.;
  var turn = FIRST_TURN;
  for (var k = 0u; k < 8; k++) {
    let off = onDisc(turn, k, 8) * reach;
    turn = nextTurn(turn);
    let gap = below + dot(fall, off) - LAMP_NEAR / (1 - textureLoad(lampShadow, vec2i((at + off * tilt) * size), map, 0) / scale);
    if (gap > .1) { sum += gap; count += 1; }
  }
  let gap = sum / max(count, 1);
  let radius = clamp(.5 * LENS * gap / max(below - gap, 1), 1.3 * texel, max(3.5 * texel, reach));
  var light = 0.;
  turn = FIRST_TURN;
  for (var k = 0u; k < 8; k++) {
    let off = onDisc(turn, k, 8) * radius;
    turn = nextTurn(turn);
    light += textureSampleCompareLevel(lampShadow, shadowSampler, at + off * tilt, map, scale * (1 - LAMP_NEAR / (below + dot(fall, off) - .05)));
  }
  return light / 8;
}
// All of them on one surface. `face`: its normal without bumps.
fn floodlight(p: vec3f, n: vec3f, v: vec3f, face: vec3f, diffuse: vec3f, f0: vec3f, rough: f32) -> vec3f {
  var sum = vec3f(0);
  // The light of the two lamps that have a shadow map.
  var first = vec3f(0);
  var second = vec3f(0);
  var list = lampsAt(p);
  for (var k = 0; k < 4 && (list & 255) != 255; k++) {
    let index = list & 255;
    list >>= 8;
    let lamp = floodlights.lamps[index];
    let off = lamp.at.xyz - p;
    let slopes = -vec2f(off.z * lamp.aim.x - off.x * lamp.aim.y, dot(off.xz, lamp.aim.xy)) / max(off.y, .8);
    let power = lampBeam(slopes);
    if (power <= 0 || off.y < .8) { continue; }
    // The same light on every metre of level road: a head shines the brighter to a side, the farther it has to reach.
    let light = direct(n, v, normalize(off), diffuse, f0, rough) * power * sqrt(1 + dot(slopes, slopes));
    sum += light;
    first += light * f32(f.lampShadows.x == f32(index));
    second += light * f32(f.lampShadows.z == f32(index));
  }
  for (var map = 0u; map < 2; map++) {
    let light = select(first, second, map > 0);
    if (dot(light, LUMA) <= .02 * dot(sum, LUMA)) { continue; }
    let owner = select(f.lampShadows.xy, f.lampShadows.zw, map > 0);
    sum -= light * owner.y * (1 - lampVisibility(map, floodlights.lamps[u32(owner.x)], p, face));
  }
  return sum * LAMP_LIGHT * vec3f(.98, .97, .92);
}
