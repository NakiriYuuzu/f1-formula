// The sky as light source and background. Reads group 1.
fn horizon() -> vec3f {
  return mix(mix(vec3f(1.14, .92, .68), vec3f(.61, .70, .80), f.wet), vec3f(.068, .086, .15), f.night);
}
fn sky(ray: vec3f) -> vec3f {
  let sun = max(0.0, dot(ray, f.sun));
  let angle = atan2(ray.z, ray.x) - atan2(f.sun.z, f.sun.x);
  let uv = vec2f(fract(.59 + angle * .159155), 1 - asin(saturate(ray.y)) * .63662);
  let photograph = textureSampleLevel(panorama, linearSampler, uv, 0).rgb;
  let overcast = vec3f(.48, .54, .61) * (.48 + photograph.g);
  let daylight = mix(photograph, overcast, f.wet);
  let skyColor = mix(daylight, vec3f(.003, .007, .026) + photograph * .023, f.night);
  let glare = vec3f(1, .75, .43) * (pow(sun, 12) * .48 + pow(sun, 180) + pow(sun, 3400) * 12);
  return skyColor + glare * (1 - f.wet * .94) * (1 - f.night);
}
