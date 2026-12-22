// The town in the wet road and in the paint of the cars.
fn inRoad(p: vec3f) -> vec4f { return projectWorld(p - f.roadPlane.xyz * (2 * dot(f.roadPlane, vec4f(p, 1)))); }
fn throughAir(colour: vec3f, p: vec3f) -> vec4f { return vec4f(mix(colour, skylight.horizon.rgb, hazeOver(length(f.eye - p))), 1); }
@vertex fn mirroredWall(@builtin(vertex_index) id: u32, wall: Wall) -> WallPoint {
  var out = wallCorner(id, wall);
  out.clip = inRoad(out.p);
  return out;
}
@fragment fn reflectedWall(in: WallPoint) -> @location(0) vec4f {
  if (dot(f.roadPlane, vec4f(in.p, 1)) < .025) { discard; }
  return throughAir(glance(in), in.p);
}
@vertex fn mirroredSolid(v: Solid) -> SolidPoint {
  var out = solidPoint(v);
  out.clip = inRoad(out.p);
  return out;
}
@fragment fn reflectedSolid(in: SolidPoint) -> @location(0) vec4f {
  if (dot(f.roadPlane, vec4f(in.p, 1)) < .025) { discard; }
  return throughAir(seenPlain(in.p, in.n, in.colour, in.kind), in.p);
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
