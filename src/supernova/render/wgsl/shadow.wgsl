@vertex fn shadow(v: Vertex) -> @builtin(position) vec4f {
  if (missing(v)) { return NOWHERE; }
  return castShadow(placed(v));
}
