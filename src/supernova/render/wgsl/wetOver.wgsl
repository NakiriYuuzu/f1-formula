// The light that the water on the road mirrors, laid over the finished picture. Reads the air stage, `water` and `streaks`.

// `place`: metres from the eye along the world's axes. `slope`: of the water against the road. `rough`: as in a Film.
// `reflection` holds the picture in a road like a mirror, and in its alpha 1 / metres to what is mirrored. A real road spreads it:
// its slopes turn the ray up and down by twice themselves, but to the sides only by that times the sine of the angle of view.
// So everything stretches towards the eye, the longer the flatter it is seen.
fn wetMirror(place: vec3f, pixel: vec2f, slope: vec2f, rough: f32) -> vec3f {
  let uv = pixel / f.size;
  let far = length(place);
  let v = -place / far;
  let nearest = 1 / max(textureSampleLevel(reflection, linearSampler, uv, 1).a, 1e-6);
  // The share of the way that lies behind the road. What touches the road is not moved and not blurred.
  let beyond = saturate(1 - far / nearest);
  // Pictures are turned over, so the ray is too.
  let ray = reflect(-v, normalize(vec3f(slope.x, 1, slope.y)));
  let q = f.clip * vec4f(ray.x, -ray.y, ray.z, 0);
  let moved = clamp((q.xy / max(q.w, .001) * vec2f(.5, -.5) + .5 - uv) * beyond, vec2f(-.15), vec2f(.15));
  // Heights of the picture for each radian.
  let scale = length(vec3f(f.clip[0].y, f.clip[1].y, f.clip[2].y)) * .5;
  let lean = max(v.y, .02);
  let spread = 1.41 * rough * rough; // of the ray, up and down (radians)
  // Of a flat view only the sides that face the eye are seen: they send the ray higher, which is lower in the picture.
  let down = min(.5 * spread * spread / lean, .8 * spread);
  let long = spread * beyond * scale;
  let to = uv + moved + vec2f(0, down * beyond * scale);
  if (long * f.size.y < .7) { return textureSampleLevel(reflection, linearSampler, to, 0).rgb; }
  let wide = vec2f(max(long * lean * f.size.y / f.size.x, .5 / f.size.x), 0);
  let tall = vec2f(0, max(long, .5 / f.size.y));
  // From steep above the sampler can stretch as far as that, flat over the road it takes two.
  if (lean > .13) { return textureSampleGrad(reflection, streaks, to, wide, 2 * tall).rgb; }
  return .5 * (textureSampleGrad(reflection, streaks, to - tall * .5, wide, tall).rgb + textureSampleGrad(reflection, streaks, to + tall * .5, wide, tall).rgb);
}

@fragment fn wetOver(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let wet = textureLoad(water, vec2i(pos.xy), 0);
  if (wet.w < .002) { discard; }
  let place = fromEye(pos.xy, max(textureLoad(sceneDepth, vec2i(pos.xy), 0), 1e-7));
  let light = wetMirror(place, pos.xy, wet.xy / wet.w, wet.z / wet.w) * wet.w;
  // Occlusion takes a share of the picture (alpha), for which the road could only guess at this light: road.wgsl. Under a car there is
  // little of it. Set right by about what the road gives by itself.
  let guess = dot(skylight.horizon.rgb, LUMA);
  let own = .07 * guess + .03 * f.night;
  return vec4f(light, 1 - (own + guess * wet.w) / (own + dot(light, LUMA)));
}
