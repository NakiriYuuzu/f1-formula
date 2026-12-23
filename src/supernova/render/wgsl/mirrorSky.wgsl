// Behind everything in the mirror: the sky, turned over.
@fragment fn mirroredSky(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let ray = viewRay(pos.xy / MIRROR_SCALE);
  return vec4f(sky(vec3f(ray.x, abs(ray.y), ray.z), .1), 0);
}
