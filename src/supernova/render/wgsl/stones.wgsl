// Asphalt by the millimetre, for the road and for what tyres leave on it. Reads group 3. `dx`, `dz`: slopes of the place over the picture.
fn grit(xz: vec2f, dx: vec2f, dz: vec2f, metres: f32) -> vec4f { return textureSampleGrad(gritty, tileSampler, xz / metres, dx / metres, dz / metres); }

// Stones in bitumen. Returns their height, 0..1.
fn stones(s: ptr<function, Surface>, dx: vec2f, dz: vec2f, polished: f32) -> f32 {
  let uv = (*s).p.xz;
  let near = grit(uv, dx, dz, 1.31);
  var far = vec4f(.5);
  if (FINE) { far = grit(vec2f(uv.y - uv.x * .3, uv.x + uv.y * .3), dx, dz, 4.7); }
  let lean = (near.xy - .5) * 1.2 + (far.xy - .5) * .7;
  (*s).n = normalize((*s).n + vec3f(lean.x, 0, lean.y) * (1 - .6 * polished));
  (*s).base *= clamp((near.z * 2) * (.62 + .76 * far.z), .3, 2.2);
  return near.w;
}
