// For the shadow stage: where a point of the world lies in the map being drawn. Reads group 1 of the stage.
fn castShadow(world: vec3f) -> vec4f {
  var p = caster.clip * vec4f(world, 1);
  // Whatever stands between the sun and its box throws a shadow into it, however far away: flatten it onto the near side.
  if (caster.sun > 0) { p.z = max(p.z, 0); }
  return p;
}
