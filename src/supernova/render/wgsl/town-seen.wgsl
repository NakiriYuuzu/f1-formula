// The town in the shadow maps, in the wet road and in the paint of the cars.
@vertex fn shadowWall(@builtin(vertex_index) id: u32, wall: Wall) -> @builtin(position) vec4f { return castShadow(wallCorner(id, wall).p); }
@vertex fn shadowSolid(v: Solid) -> @builtin(position) vec4f { return castShadow(v.p); }

@vertex fn mirroredWall(@builtin(vertex_index) id: u32, wall: Wall) -> WallPoint {
  var out = wallCorner(id, wall);
  out.clip = turnedOver(out.p, mirrorHeight(out.p.xz));
  return out;
}
@fragment fn reflectedWall(in: WallPoint) -> @location(0) vec4f {
  let above = in.p.y - mirrorHeight(in.p.xz);
  if (above < .025) { discard; }
  return inMirror(glance(in), in.p, above);
}
@vertex fn mirroredSolid(v: Solid) -> SolidPoint {
  var out = solidPoint(v);
  out.clip = turnedOver(out.p, mirrorHeight(out.p.xz));
  return out;
}
@fragment fn reflectedSolid(in: SolidPoint) -> @location(0) vec4f {
  let above = in.p.y - mirrorHeight(in.p.xz);
  if (above < .025) { discard; }
  return inMirror(seenPlain(in.p, in.n, in.colour, in.kind), in.p, above);
}

// The same map of the sky-facing half as probe.wgsl.
fn aroundCar(p: vec3f) -> vec4f {
  let d = p - f.probe;
  return vec4f(.84 * d.x, -.84 * d.z, .2, max(.01, length(d) + d.y));
}
fn faded(colour: vec3f, p: vec3f) -> vec4f {
  let d = length(p - f.probe);
  let fade = 1 - smoothstep(65, 100, d);
  return vec4f(colour * fade, fade);
}
@vertex fn wallAround(@builtin(vertex_index) id: u32, wall: Wall) -> WallPoint {
  var out = wallCorner(id, wall);
  out.clip = aroundCar(out.p);
  return out;
}
@fragment fn probedWall(in: WallPoint) -> @location(0) vec4f {
  if (distance(in.p, f.probe) > 100) { discard; }
  return faded(glance(in), in.p);
}
@vertex fn solidAround(v: Solid) -> SolidPoint {
  var out = solidPoint(v);
  out.clip = aroundCar(out.p);
  return out;
}
@fragment fn probedSolid(in: SolidPoint) -> @location(0) vec4f {
  if (distance(in.p, f.probe) > 100) { discard; }
  return faded(seenPlain(in.p, in.n, in.colour, in.kind), in.p);
}
