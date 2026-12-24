// The scene made ready for shutter.wgsl, at half its size: its light, and where each place goes while the shutter is open.
struct Ready {
  // The light, without what ambient occlusion takes. Alpha: how much of it comes from all around.
  @location(0) light: vec4f,
  // Path and spread, see smear(), in pixels of half size, and near / distance.
  @location(1) path: vec4f,
}
fn apart(a: f32, b: f32) -> f32 { return abs(a - b) / max(max(a, b), 1e-9); }
@fragment fn ready(@builtin(position) pos: vec4f) -> Ready {
  let at = vec2i(pos.xy);
  let depth = textureLoad(halfDepth, at, 0).r;
  let last = vec2i(f.size) - 1;
  // Of the four pixels those count that show the same thing, and no other one along their edge: a dark car must not leave a rim on the blurred
  // road. Mostly there is no edge.
  let corner = min(2 * at + 1, last);
  var sum = textureSampleLevel(scene, linearSampler, vec2f(2 * at + 1) / f.size, 0);
  if (min(sum.a, -apart(textureLoad(sceneDepth, corner, SAMPLES - 1), depth)) < -.02) {
    sum = vec4f(0);
    var weights = 0.;
    for (var i = 0; i < 4; i++) {
      let pixel = min(2 * at + vec2i(i & 1, i >> 1u), last);
      let c = textureLoad(scene, pixel, 0);
      let near = textureLoad(sceneDepth, pixel, 0);
      let weight = (1.0001 - marked(c.a)) / (.02 + apart(near, depth) + apart(near, textureLoad(sceneDepth, pixel, SAMPLES - 1)));
      sum += vec4f(min(c.rgb, vec3f(64)), max(c.a, 0)) * weight;
      weights += weight;
    }
    sum /= weights;
  }
  sum = min(sum, vec4f(64));
  var kept = 1.;
  if (OCCLUSION) { kept = 1 - saturate(sum.a / max(dot(sum.rgb, LUMA), 1e-6)) * (1 - textureLoad(openness, at, 0).r); }
  return Ready(vec4f(sum.rgb * kept, sum.a), vec4f(.5 * smear(pos.xy / vec2f(textureDimensions(halfDepth)), depth, vec3f(0)), depth));
}

// What lies in the box of a car goes the way of the car, but for the road under it.
struct Box { @builtin(position) clip: vec4f, @location(0) @interpolate(flat) car: u32 }
const HALF = vec3f(1.1, .62, 3.1);
const MIDDLE = .65;
@vertex fn box(@builtin(vertex_index) vertex: u32, @builtin(instance_index) car: u32) -> Box {
  // The faces of a cube as a strip.
  let corner = vec3f(f32((0x287Au >> vertex) & 1u), f32((0x02AFu >> vertex) & 1u), f32((0x31E3u >> vertex) & 1u)) * 2 - 1;
  return Box(projectWorld((poses[1u + car * 9u].model * vec4f(corner * HALF + vec3f(0, MIDDLE, 0), 1)).xyz), car);
}
@fragment fn driven(in: Box) -> Ready {
  let at = vec2i(in.clip.xy);
  let depth = textureLoad(halfDepth, at, 0).r;
  let model = poses[1u + in.car * 9u].model;
  let place = f.eye + fromEye(vec2f(at) * 2 + .5, depth) - model[3].xyz;
  let local = vec3f(dot(place, model[0].xyz) / dot(model[0], model[0]), dot(place, model[1].xyz), dot(place, model[2].xyz) / dot(model[2], model[2]));
  if (any(abs(local - vec3f(0, MIDDLE, 0)) > HALF)) { discard; }
  let axes = mat3x3f(normalize(f.unproject[0].xyz), normalize(f.unproject[1].xyz), normalize(cross(f.unproject[0].xyz, f.unproject[1].xyz)));
  var blur = smear((vec2f(at) + .5) / vec2f(textureDimensions(halfDepth)), depth, normalize(model[2].xyz) * axes * (poses[1u + in.car * 9u].data.w * f.exposed));
  // The camera follows one car as well as its operator can, and that one stands still in the picture.
  if (length((model[3].xyz + vec3f(0, .5, 0) - f.eye) * axes - f.subject) < 1) { blur = vec3f(0, 0, blur.z); }
  return Ready(vec4f(0), vec4f(.5 * blur, depth));
}
