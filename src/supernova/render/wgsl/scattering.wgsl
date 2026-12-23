// The two tables the sky and the haze are read from. Reads `through` and `around`.
fn aroundAt(height: f32, up: f32) -> vec3f { return textureSampleLevel(around, linearSampler, aroundCoord(height, up), 0).rgb; }

// Light turned towards the eye per kilometre: sun, moon, the lit underside of a cloud deck, and the lamps on the ground.
fn turned(m: Medium, height: f32, sun: f32, moon: f32, molecular: f32, droplet: f32, up: f32) -> vec3f {
  let all = m.molecules + m.droplets;
  let day = lightThrough(height, sun) * (m.molecules * molecular + m.droplets * droplet) + aroundAt(height, sun) * all;
  let night = (lightThrough(height, moon) / (4 * PI) + aroundAt(height, moon)) * all;
  // Less than half the light under a deck comes from above and little from the ground. In rain it goes from drop to drop until it comes from everywhere.
  let below = a.deck * mix(.34, .72, saturate(a.mist));
  return (a.solar * day + a.lunar * night) * (1 - a.overcast) + all * (below + a.glow * exp(-height / 3));
}
struct March { light: vec3f, passed: vec3f, at: f32 }
fn advance(m: ptr<function, March>, ray: vec3f, end: f32, forward: f32) {
  // The sun stands over +x, as in skyRay(). The moon goes in as an even glow: the tables are symmetric about the sun.
  let cosine = ray.x * length(a.sun.xz) + ray.y * a.sun.y;
  let length = end - (*m).at;
  let t = (*m).at + .5 * length;
  let height = heightAlong(EYE, ray.y, t);
  let air = mediumAt(height);
  let r = floorRadius();
  let light = turned(air, height, (a.sun.y * r + t * cosine) / (r + height), a.moon.y,
    molecularPhase(cosine), dropletPhase(cosine, forward), ray.y);
  let step = exp(-air.lost * length);
  (*m).light += (*m).passed * light * (1 - step) / air.lost;
  (*m).passed *= step;
  (*m).at = end;
}

@compute @workgroup_size(8, 8) fn skyTable(@builtin(global_invocation_id) id: vec3u) {
  let ray = skyRay(outset((vec2f(id.xy) + .5) / SKY_VIEW, SKY_VIEW));
  let floor = distanceToFloor(EYE, ray.y);
  let far = select(floor, distanceToTop(EYE, ray.y), floor < 0);
  var m = March(vec3f(0), vec3f(1), 0);
  for (var i = 1; i <= 40; i++) {
    let share = f32(i) / 40;
    advance(&m, ray, far * share * share, .78);
  }
  textureStore(skyTarget, id.xy, vec4f(m.light, 1));
}
@compute @workgroup_size(8, 8) fn hazeTable(@builtin(global_invocation_id) id: vec3u) {
  let ray = skyRay(outset((vec2f(id.xy) + .5) / HAZE.xy, HAZE.xy));
  var m = March(vec3f(0), vec3f(1), 0);
  for (var i = 0u; i < u32(HAZE.z); i++) {
    let last = m.at;
    let share = (f32(i) + .5) / HAZE.z;
    let end = REACH * share * share;
    // Land that hides the sun shades the air in front of it as well, so the glow around the sun is weaker there.
    advance(&m, ray, .5 * (last + end), .62);
    advance(&m, ray, end, .62);
    textureStore(hazeTarget, vec3u(id.xy, i), vec4f(m.light, dot(m.passed, vec3f(1. / 3))));
  }
}
