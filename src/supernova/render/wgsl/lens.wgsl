// What bends the view between the scene and the eye: hot air behind the exhausts, and drops on the lens or the visor. Drawn small;
// composite.wgsl looks through it. Red and green: where to look instead (share of the picture), blue: how blurred, alpha: how much darker.
struct Plume { p: vec3f, radius: f32, strength: f32, seed: f32, spare: vec2f }

struct Shimmer {
  @builtin(position) clip: vec4f,
  @location(0) at: vec2f,
  @location(1) @interpolate(flat) look: vec4f, // strength on the screen, depth, seed
}
@vertex fn shimmer(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Shimmer {
  let plume = plumes[instance];
  let at = vec2f(f32(vertex & 1u), f32(vertex >> 1u)) * 2 - 1;
  let front = normalize(f.eye - plume.p);
  let across = normalize(cross(vec3f(0, 1, 0), front));
  let clip = projectWorld(plume.p + (across * at.x + cross(front, across) * at.y) * plume.radius);
  var out: Shimmer;
  out.clip = clip;
  out.at = at;
  out.look = vec4f(plume.strength * .021 / max(clip.w, 1), clip.w, plume.seed, plume.radius);
  return out;
}
@fragment fn hotAir(in: Shimmer) -> @location(0) vec4f {
  let depth = textureLoad(sceneDepth, vec2i(in.clip.xy / fx.lens * f.size), 0);
  // What stands in front of the plume is seen as it is.
  if (f.near / max(depth, 1e-7) < in.look.y - .1) { discard; }
  let p = in.at * in.look.w * 7 + in.look.z * 37;
  let flow = vec2f(noise(p + vec2f(0, -f.time * 9)), noise(p.yx + vec2f(f.time * 8, 13))) - .5;
  let finer = vec2f(noise(p * 2.3 + vec2f(5, -f.time * 17)), noise(p.yx * 2.3 + vec2f(f.time * 15, 3))) - .5;
  let soft = pow(saturate(1 - dot(in.at, in.at)), 1.5);
  return vec4f((flow + .5 * finer) * soft * in.look.x * vec2f(f.size.y / f.size.x, 1) * 2, .25 * soft * min(1, in.look.x * 300), 0);
}

struct Drop { bend: vec2f, blur: f32, shade: f32 }
// One layer of drops, at most one in each cell. Each lives a while, then the next one lands somewhere else in the cell.
fn drops(p: vec2f, cells: f32, largest: f32, life: f32, amount: f32, layer: f32) -> Drop {
  let cell = floor(p * cells);
  let own = hash(cell + layer * 17.3);
  let clock = f.time / life + own * 23;
  let round = floor(clock);
  let age = fract(clock);
  let seed = cell + round * vec2f(3.7, 9.1) + layer * 31.7;
  let wanted = hash(seed + 5.5);
  if (wanted > amount) { return Drop(vec2f(0), 0, 0); }
  let place = vec2f(hash(seed), hash(seed + 71.3));
  // On a moving car the wind drives them outwards from where the car is heading; else they run down.
  let centre = (cell + .5) / cells;
  let outward = normalize(centre + vec2f(1e-4, .12));
  let way = normalize(mix(vec2f(.12 * (own - .5), 1), outward, fx.blown));
  let run = smoothstep(.45, 1, age) * (.14 + .14 * fx.blown) * step(.5, place.x + .3 * fx.blown);
  let local = fract(p * cells) - .5;
  let at = local - (place - .5) * .34 - way * (run - .1);
  let stretch = 1 + 1.1 * fx.blown + 3 * run;
  let q = vec2f(dot(at, way) / stretch, dot(at, vec2f(way.y, -way.x)));
  let radius = largest * (.45 + .55 * hash(seed + 11.9)) * smoothstep(0, .04, age) * (1 - smoothstep(.72, 1, age)) * smoothstep(0, .12, amount - wanted) / sqrt(stretch);
  let d = q / max(radius, 1e-4);
  let r = dot(d, d);
  if (r >= 1) { return Drop(vec2f(0), 0, 0); }
  // A drop is a strong lens: it shows a wide piece of the scene upside down, dark towards its rim.
  let away = (way * d.x + vec2f(way.y, -way.x) * d.y);
  let edge = smoothstep(1, .75, r) * smoothstep(.5, .44, max(abs(local.x), abs(local.y)));
  return Drop(-away * (.35 + .65 * r) * .11 * edge, .75 * edge, (.3 * r * r - .14 * smoothstep(.5, 0, length(away - vec2f(-.3, .45)))) * edge);
}
@fragment fn wetLens(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let uv = pos.xy / fx.lens - .5;
  let p = uv * vec2f(f.size.x / f.size.y, 1);
  let view = 40 * f.slot;
  let big = drops(p, 6, .17, 5.3, fx.soaked * .42, view + 1);
  let middle = drops(p + .31, 15, .19, 3.7, fx.soaked * .5, view + 2);
  let fine = drops(p + .57, 38, .22, 2.6, fx.soaked * .6, view + 3);
  var sum = big;
  if (sum.blur == 0) { sum = middle; }
  if (sum.blur == 0) { sum = fine; }
  // The film of water between the drops.
  let film = fx.soaked * (noise(p * 5 + vec2f(0, -f.time * .4)) - .5) * .0035;
  return vec4f(sum.bend * vec2f(f.size.y / f.size.x, 1) + film, max(sum.blur, .05 * fx.soaked), sum.shade);
}
