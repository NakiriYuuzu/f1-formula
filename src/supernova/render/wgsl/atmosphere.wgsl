@fragment fn atmosphere(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let ray = viewRay(pos.xy);
  return vec4f(film(mix(horizon(), sky(ray), smoothstep(-.035, .095, ray.y))), 1);
}
