// Stereographic map of the upper hemisphere. Transparent pixels retain the photographic sky.
struct ProbePoint {
  @builtin(position) clip: vec4f,
  @location(0) delta: vec3f,
  @location(1) color: vec3f,
  @location(2) uv: vec2f,
  @location(3) @interpolate(flat) kind: u32,
}
@vertex fn probeScene(v: Vertex) -> ProbePoint {
  let d = v.p - f.probe;
  let kind = u32(v.material.z);
  let light = .26 + 1.44 * saturate(dot(v.normal, f.sun));
  let color = v.color * mix(light, .105, f.night);
  let w = max(.01, length(d) + d.y);
  return ProbePoint(vec4f(.84 * d.x, -.84 * d.z, .2, w), d, color, v.material.xy, kind);
}
@fragment fn probeLight(i: ProbePoint) -> @location(0) vec4f {
  let d = length(i.delta);
  if (i.kind == ASPHALT || i.kind == GRASS || i.kind == KERB || i.kind == TERRAIN || i.delta.y < -.16 * d || d > 100) { discard; }
  var c = i.color;
  if (i.kind == LEAVES) {
    let leaves = textureSampleLevel(oak, linearSampler, i.uv, 3);
    if (leaves.a < .45) { discard; }
    c = leaves.rgb * mix(.85, .08, f.night);
  }
  if (i.kind == FACADE) {
    let pane = step(.12, fract(i.uv.x)) * step(.24, fract(i.uv.y));
    c = mix(c, vec3f(.054, .087, .13) + vec3f(.88, .6, .34) * f.night * step(.76, hash(floor(i.uv))), pane);
  }
  if (i.kind == LAMP) { c = vec3f(1, .92, .81) * (.6 + 5 * f.night); }
  let fade = 1 - smoothstep(65, 100, d);
  return vec4f(c * fade, fade);
}
