// Stereographic map of what stands around the followed car: the upper hemisphere and a little below the horizon. Transparent
// pixels retain the sky and the ground.
struct ProbePoint {
  @builtin(position) clip: vec4f,
  @location(0) delta: vec3f,
  @location(1) color: vec3f,
  @location(2) uv: vec2f,
  @location(3) @interpolate(flat) kind: u32,
}
fn onProbe(v: Vertex, p: vec3f, n: vec3f, tint: vec3f) -> ProbePoint {
  let d = p - f.probe;
  let kind = u32(v.material.z);
  // The floodlights stand on both sides and above.
  let lamps = f.night * (.3 + .25 * saturate(n.y)) * (1 - smoothstep(9, 16, d.y));
  let color = tint * (skylight.sun.rgb * saturate(dot(n, f.sun)) * .31831 + ambient(n) + lamps);
  let w = max(.01, length(d) + d.y);
  return ProbePoint(vec4f(.84 * d.x, -.84 * d.z, .2, w), d, color, v.material.xy, kind);
}
@vertex fn probeScene(v: Vertex) -> ProbePoint { return onProbe(v, v.p, v.normal, v.color); }
@vertex fn probeCar(v: Vertex) -> ProbePoint {
  let seen = transform(v);
  return onProbe(v, seen.p, normalize(seen.normal), seen.color);
}
@fragment fn probeLight(i: ProbePoint) -> @location(0) vec4f {
  let d = length(i.delta);
  if (i.kind == ASPHALT || i.kind == GRASS || i.kind == KERB || i.kind == TERRAIN || i.delta.y < -.16 * d || d > 100) { discard; }
  var c = i.color;
  if (i.kind == LEAVES) {
    let leaves = textureSampleLevel(oak, linearSampler, i.uv, 3);
    if (leaves.a < .45) { discard; }
    c = leaves.rgb * (skylight.sun.rgb * .2 + ambient(vec3f(0, 1, 0))) * .8;
  }
  if (i.kind == FACADE) {
    let pane = step(.12, fract(i.uv.x)) * step(.24, fract(i.uv.y));
    c = mix(c, skylight.horizon.rgb * .12 + vec3f(.88, .6, .34) * f.night * step(.76, hash(floor(i.uv))), pane);
  }
  // The paint adds the nearest lenses itself, sharper than this map could show them. See car.wgsl.
  if (i.kind == LAMP) { c = vec3f(1, .92, .81) * (.6 + 5 * f.night * smoothstep(30, 60, d)); }
  if (i.kind == RAIN_LIGHT) { c = vec3f(1.2, .02, .002); }
  let fade = 1 - smoothstep(65, 100, d);
  return vec4f(c * fade, fade);
}
