// The scene as still water mirrors it: everything is turned over at the level of the water.
@vertex fn mirrorScene(v: Vertex) -> Fragment {
  var out = transform(v);
  out.clip = turnedOver(out.p);
  out.local = vec3f(out.p.y - f.mirrorLevel, 0, 0);
  if (out.kind == RAIN_LIGHT) { out.signals.x = 1 + lampMean(out.signals.x); }
  return out;
}
@fragment fn reflected(in: Fragment) -> @location(0) vec4f {
  if (in.local.x < .025) { discard; }
  return mirroredLight(in.p, normalize(in.normal), in.color, emission(in), in.local.x);
}
