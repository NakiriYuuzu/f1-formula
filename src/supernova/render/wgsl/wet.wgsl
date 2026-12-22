// What the wet road mirrors: the picture of mirror.wgsl, blurred by how rough the water lies and how far away a thing is.
// `n`: normal of the water, `level`: of the road below it.
fn wetMirror(p: vec3f, v: vec3f, pixel: vec2f, n: vec3f, level: vec3f, rough: f32) -> vec3f {
  let uv = pixel / f.size;
  let at = textureSampleLevel(reflection, linearSampler, uv, 0);
  // How much of the way from the eye to the mirrored thing lies behind the road. The nearer it is to the road the less it shifts.
  let beyond = saturate(1 - length(f.eye - p) * at.a);
  // A tilted surface looks elsewhere. The picture is turned over, so its rays are too.
  let tilted = reflect(-v, normalize(n - level + vec3f(0, 1, 0)));
  let q = f.clip * vec4f(tilted.x, -tilted.y, tilted.z, 0);
  let moved = clamp((q.xy / max(q.w, .001) * vec2f(.5, -.5) + .5 - uv) * beyond, vec2f(-.12), vec2f(.12));
  // The lobe is long towards the eye: 2 a up and down, but only 2 a sin(elevation) to the sides.
  let scale = length(vec3f(f.clip[0].y, f.clip[1].y, f.clip[2].y)) * .5;
  let lobe = rough * rough * beyond * scale;
  let long = vec2f(0, lobe * 1.5);
  let wide = max(lobe * max(v.y, .06), lobe * select(.8, .3, FINE)) * f32(textureDimensions(reflection).y);
  let blur = log2(max(1, wide));
  let to = uv + moved;
  if (!FINE) {
    // Two looks from a finer level hide its squares.
    let step = vec2f(exp2(blur) / f32(textureDimensions(reflection).x) * .5, lobe * .6);
    return (textureSampleLevel(reflection, linearSampler, to + step, blur - .6).rgb + textureSampleLevel(reflection, linearSampler, to - step, blur - .6).rgb) * .5;
  }
  return textureSampleLevel(reflection, linearSampler, to, blur).rgb * .3
    + textureSampleLevel(reflection, linearSampler, to + long * .5, blur).rgb * .22 + textureSampleLevel(reflection, linearSampler, to - long * .5, blur).rgb * .22
    + textureSampleLevel(reflection, linearSampler, to + long, blur).rgb * .13 + textureSampleLevel(reflection, linearSampler, to - long, blur).rgb * .13;
}
