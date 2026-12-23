// Roofs of the town and what stands on them or hangs on the walls: the mesh of city/solid.ts. Its materials are drawn from world metres.
struct Solid { @location(0) p: vec3f, @location(1) n: vec4f, @location(2) paint: vec4f }
struct SolidPoint {
  @builtin(position) clip: vec4f,
  @location(0) p: vec3f,
  @location(1) n: vec3f,
  @location(2) @interpolate(flat) colour: vec3f,
  @location(3) @interpolate(flat) kind: u32,
}
fn solidPoint(v: Solid) -> SolidPoint { return SolidPoint(vec4f(0), v.p, v.n.xyz, v.paint.rgb * v.paint.rgb, u32(v.paint.a * 255 + .5)); }
@vertex fn solid(v: Solid) -> SolidPoint {
  var out = solidPoint(v);
  out.clip = projectWorld(out.p);
  return out;
}
@vertex fn shadowSolid(v: Solid) -> @builtin(position) vec4f { return f.lightClip * vec4f(v.p, 1); }

fn seenPlain(p: vec3f, normal: vec3f, colour: vec3f, kind: u32) -> vec3f {
  let n = normalize(normal);
  var glow = vec3f(0);
  if (kind == NEON) { glow = colour * 3 * f.night; }
  return colour * (skylight.sun.rgb * saturate(dot(n, f.sun)) * .31831 + ambient(n)) + glow;
}
