// Stereographic map of the upper hemisphere. Transparent pixels retain the sky.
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
  let color = v.color * (skylight.sun.rgb * saturate(dot(v.normal, f.sun)) * .31831 + ambient(v.normal));
  let w = max(.01, length(d) + d.y);
  return ProbePoint(vec4f(.84 * d.x, -.84 * d.z, .2, w), d, color, v.material.xy, kind);
}
@fragment fn probeLight(i: ProbePoint) -> @location(0) vec4f {
  let d = length(i.delta);
  if (i.kind == ASPHALT || i.kind == GRASS || i.kind == KERB || i.kind == TERRAIN || i.kind == GRAVEL || i.kind == SAND || i.delta.y < -.16 * d || d > 100) { discard; }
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
  if (i.kind == LAMP) { c = vec3f(1, .92, .81) * (.6 + 5 * f.night); }
  let fade = 1 - smoothstep(65, 100, d);
  return vec4f(c * fade, fade);
}
