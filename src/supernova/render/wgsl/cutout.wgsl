// The car of the time trial's ghost.
@fragment fn ghost(in: Fragment) -> Drawn {
  let color = mix(carLight(in, WHOLE).rgb, vec3f(.13, .62, 1.1), .6);
  // Without MSAA alpha does nothing: leave every other pixel to what is behind.
  if (SAMPLES == 1 && ((u32(in.clip.x) + u32(in.clip.y)) & 1) == 1) { discard; }
  return Drawn(vec4f(color, .45), vec4f(0));
}
