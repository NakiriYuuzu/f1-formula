@vertex fn shadow(v: Vertex) -> @builtin(position) vec4f {
  return f.lightClip * (poses[poseIndex(v)].model * vec4f(articulated(v, v.p, 1), 1));
}
