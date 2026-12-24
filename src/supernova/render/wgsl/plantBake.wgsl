// Takes the pictures of a plant: one instance for each of the 64 directions, all into one square. Reads `bake`.
struct Baked { @builtin(position) clip: vec4f, @location(0) n: vec3f, @location(1) uv: vec2f, @location(2) open: f32, @location(3) @interpolate(flat) kind: vec2u }
fn towards(cell: vec2f) -> vec3f {
  let e = cell / (VIEWS - 1) * 2 - 1;
  let p = vec2f(e.x + e.y, e.x - e.y) * .5;
  return normalize(vec3f(p.x, 1 - abs(p.x) - abs(p.y), p.y));
}
@vertex fn pose(@location(0) p: vec3f, @location(1) n: vec4f, @location(2) uv: vec2f, @location(3) looks: vec4f, @builtin(instance_index) view: u32) -> Baked {
  let cell = vec2f(f32(view % u32(VIEWS)), f32(view / u32(VIEWS)));
  let d = towards(cell);
  let right = normalize(vec3f(d.z, 0, -d.x) + vec3f(.00001, 0, 0));
  let q = p - vec3f(0, bake.x, 0);
  let at = vec2f(dot(q, right), dot(q, cross(d, right))) / bake.y; // -1 to 1
  let place = (cell + vec2f(at.x, -at.y) * .5 + .5) / VIEWS;
  return Baked(vec4f(place * vec2f(2, -2) + vec2f(-1, 1), .5 - .24 * dot(q, d) / bake.y, 1), n.xyz, uv * UV_REACH, n.w * .5 + .5, vec2u(u32(round(looks.x * 255)), u32(looks.w > .3)));
}
// Slope east and south, brightness (wood below .2, leaves from .25), all times coverage.
@fragment fn develop(in: Baked) -> @location(0) vec4f {
  let picture = textureSample(foliage, pictureSampler, in.uv, in.kind.x);
  // From here a leaf is smaller than a pixel. Its share of a pixel decides how many of them it takes: a limit made solid blobs of the sprays.
  let dice = fract(sin(dot(floor(in.clip.xy), vec2f(12.9898, 78.233))) * 43758.5453);
  if (picture.a * 1.25 < .12 + .76 * dice) { discard; }
  var n = normalize(in.n);
  if (n.y < 0) { n = normalize(vec3f(n.x, 0, n.z)); }
  let light = dot(picture.rgb, vec3f(.2126, .7152, .0722)) / .214;
  let shade = select(.2 * saturate(light * .6), .25 + .75 * saturate(light * in.open * .5), in.kind.y == 1);
  return vec4f(n.xz * .5 + .5, shade, 1);
}
