struct ShadowPoint { @builtin(position) p: vec4f, @location(0) uv: vec2f }
@vertex fn shadow(v: Vertex) -> ShadowPoint {
  if (missing(v)) { return ShadowPoint(NOWHERE, vec2f(0)); }
  return ShadowPoint(f.lightClip * vec4f(placed(v), 1), v.material.xy);
}
@fragment fn shadowLeaves(point: ShadowPoint) {
  if (textureSampleLevel(oak, linearSampler, point.uv, 2).a < .45) { discard; }
}
