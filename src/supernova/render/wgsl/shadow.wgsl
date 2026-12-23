struct ShadowPoint { @builtin(position) p: vec4f, @location(0) uv: vec2f }
@vertex fn shadow(v: Vertex) -> ShadowPoint {
  return ShadowPoint(castShadow((poses[poseIndex(v)].model * vec4f(articulated(v, v.p, 1), 1)).xyz), v.material.xy);
}
@fragment fn shadowLeaves(point: ShadowPoint) {
  if (textureSampleLevel(oak, linearSampler, point.uv, 2).a < .45) { discard; }
}
