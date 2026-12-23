// The lap seen from above, see roadMap.ts. Reads group 3.

// Height of the road beside a place, and how many metres inside its edge that lies (negative outside).
fn roadAt(xz: vec2f) -> vec2f {
  let last = vec2f(textureDimensions(roads)) - 1;
  let at = clamp((xz - roadMap.corner) * roadMap.step, vec2f(0), last);
  let i = vec2i(at);
  let far = min(i + 1, vec2i(last));
  let t = at - floor(at);
  let road = mix(mix(textureLoad(roads, i, 0), textureLoad(roads, vec2i(far.x, i.y), 0), t.x),
    mix(textureLoad(roads, vec2i(i.x, far.y), 0), textureLoad(roads, far, 0), t.x), t.y);
  return select(road.xy, road.zw, f.bridge > 0);
}
fn inWater() -> bool { return f.mirrorLevel > -1e5; }
// The height at which the wet road mirrors what stands here. Far away it is the road under the car: there the lap has turned
// away and nobody sees it, and a hill must not be mirrored at its own foot. While the road is dry it is the level of the water.
fn mirrorHeight(xz: vec2f) -> f32 {
  if (inWater()) { return f.mirrorLevel; }
  let car = f.probe;
  return mix(roadAt(xz).x, car.y - .84, smoothstep(MIRROR_NEAR, MIRROR_FAR, length(xz - car.xz)));
}
fn turnedOver(p: vec3f, road: f32) -> vec4f { return projectWorld(vec3f(p.x, 2 * road - p.y, p.z)); }
// Light from a place that lies `above` metres over the mirror. Alpha: 1 / metres from the eye to the mirrored place, which tells
// how far a rough road blurs it. 0 is the sky.
fn inMirror(light: vec3f, p: vec3f, above: f32) -> vec4f {
  let far = length(f.eye - p + vec3f(0, 2 * above, 0));
  // The atmosphere layer only sees the road the mirror lies in, so the mirrored distance takes its haze here.
  return vec4f(mix(light, skylight.horizon.rgb, hazeOver(far)), 1 / far);
}
// What the wet road shows of a surface.
fn mirroredLight(p: vec3f, n: vec3f, color: vec3f, glow: vec3f, above: f32) -> vec4f {
  let lamps = f.night * (.3 + .25 * saturate(n.y)) * (1 - smoothstep(9, 16, above));
  let light = skylight.sun.rgb * saturate(dot(n, f.sun)) * .31831 + ambient(n) + lamps;
  return inMirror(color * light + glow, p, above);
}
