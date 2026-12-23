// Smoke, dust and spray: sorted sprites lit from six sides, drawn small into a picture of their own and laid over the scene.
// Where a puff is follows from its birth (effects/recorder.ts) and the race time: no state, no step. See puffShape.wgsl.
struct Billow {
  @builtin(position) clip: vec4f,
  @location(0) at: vec2f,
  @location(1) @interpolate(flat) shape: vec4f, // sprite (negative: a lamp), optical depth, half its depth along the view, distance along the view
  @location(2) @interpolate(flat) right: vec4f, // light from each side, and in w: haze (a lamp: how soon its glow ends, 1/m)
  @location(3) @interpolate(flat) above: vec4f, // wear of the edges
  @location(4) @interpolate(flat) front: vec4f, // mip level of the sprite
  @location(5) @interpolate(flat) left: vec4f, // share that is left of it in front of the car one follows
  @location(6) @interpolate(flat) below: vec3f,
  @location(7) @interpolate(flat) behind: vec3f,
}
struct SixSides { right: vec3f, above: vec3f, front: vec3f, left: vec3f, below: vec3f, behind: vec3f }
fn shineOn(s: ptr<function, SixSides>, axes: mat3x3f, to: vec3f, light: vec3f) {
  let d = to * axes;
  let plus = max(d, vec3f(0)) * max(d, vec3f(0));
  let minus = max(-d, vec3f(0)) * max(-d, vec3f(0));
  (*s).right += light * plus.x; (*s).above += light * plus.y; (*s).front += light * plus.z;
  (*s).left += light * minus.x; (*s).below += light * minus.y; (*s).behind += light * minus.z;
}
// Drops throw light on in the direction it came: against the light spray glares, with it it is grey. The mean over all directions is 1.
fn onward(cosine: f32, mist: bool) -> f32 {
  let c = saturate(.5 + .5 * cosine);
  return select(.36 * (.9 + 1.1 * pow(c, 7)), .25 * (.55 + 4.5 * pow(c, 9)), mist);
}
// Lamps shine down on a cloud, and its upper half keeps their light from the lower one.
const LAMPS_IN_CLOUD = .4;
const LAMPS_IN_MIST = .32;
// Open sky and ground from all sides. Smoke hands on about two thirds of it, clear drops nearly all, and most of that straight on: spray
// takes the brightness of what it hangs before.
fn openLight(s: ptr<function, SixSides>, axes: mat3x3f, mist: bool) {
  let share = select(vec3f(.24), vec3f(.18, .12, .54), mist);
  (*s).right = ambient(axes[0]) * share.x; (*s).left = ambient(-axes[0]) * share.x;
  (*s).above = ambient(axes[1]) * share.x; (*s).below = ambient(-axes[1]) * share.x;
  (*s).front = ambient(axes[2]) * share.y; (*s).behind = ambient(-axes[2]) * share.z;
}
fn lampLight(s: ptr<function, SixSides>, axes: mat3x3f, c: vec3f, front: vec3f, mist: bool) {
  if (f.night <= LAMPS_ON) { return; }
  let lamps = (f.night - LAMPS_ON) / (1 - LAMPS_ON);
  let list = lampsAt(c);
  for (var k = list.x; k < list.y; k++) {
    let lamp = lampAt(floodlights.lamps[floodlights.cells[k]], c);
    shineOn(s, axes, lamp.xyz, vec3f(.98, .97, .92) * lamp.w * LAMP_LIGHT * select(LAMPS_IN_CLOUD, LAMPS_IN_MIST, mist) * lamps * onward(-dot(front, lamp.xyz), mist));
  }
}

@vertex fn puff(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Billow {
  let at = vec2f(f32(vertex & 1u), f32(vertex >> 1u)) * 2 - 1;
  let slot = order[instance];
  if (slot >= LAMP) { return glowOf(slot - LAMP, at); }
  let p = puffs[slot];
  let age = f.time - p.born;
  let radius = radiusOf(p, age);
  let c = placeOf(p, age, radius);
  let toEye = f.eye - c;
  let distance = length(toEye);
  let mist = p.look == 1;
  var out: Billow;
  let centre = projectWorld(c);
  if (age < 0 || centre.w < -radius * p.stretch) { out.clip = HIDDEN; return out; }

  let front = toEye / max(distance, .001);
  // A billow turns; spray is an egg along the stream, seen from the side long and from behind round.
  let across = normalize(cross(vec3f(0, 1, 0), front) + vec3f(1e-5, 0, 0));
  let level = cross(front, across);
  let angle = 6.283 * fract(p.seed * 3.7) + (p.seed - .5) * age * 1.1;
  var right = across * cos(angle) + level * sin(angle);
  var above = level * cos(angle) - across * sin(angle);
  var half = vec3f(radius);
  if (p.stretch > 1) {
    let egg = eggOf(p, age, radius, streamOf(p, age), front, across);
    right = egg.right;
    above = egg.above;
    half = egg.half;
  }
  let axes = mat3x3f(right, above, front);
  // Nothing sticks to the lens.
  let depth = depthOf(p, age, half.x * half.y, distance, mist) * smoothstep(.25, 2.6, distance - .3 * radius);
  // The share of it that stands in front of the car one follows, and how much of that is left: see billow(). Of spray more is to its sides.
  let before = saturate((fx.clear.x - centre.w + half.z) / (2 * half.z));
  let aside = length(cross(c - f.eye, fx.follow)) - .5 * radius;
  let kept = mix(fx.clear.y, max(fx.clear.y, .8), select(0., smoothstep(.8, 3., aside), mist));
  if (depth * (1 - before * (1 - kept)) < .008) { out.clip = HIDDEN; return out; }

  let corner = projectWorld(c + (right * at.x * half.x + above * at.y * half.y) * .93); // the clouds end inside their pictures
  // As near as the front of the cloud, so that the depth test only drops what is hidden whole.
  let nearest = max(centre.w - half.z, f.near * 1.01);
  out.clip = vec4f(corner.xy, f.near * corner.w / nearest, corner.w);

  var s: SixSides;
  openLight(&s, axes, mist);
  if (dot(skylight.sun.rgb, LUMA) > .02) {
    shineOn(&s, axes, f.sun, skylight.sun.rgb * visibility(c + vec3f(0, .3, 0), vec3f(0, 1, 0)) * onward(-dot(front, f.sun), mist));
  }
  lampLight(&s, axes, c, front, mist);
  let albedo = p.colour;
  out.at = at * .93;
  out.shape = vec4f(p.look * 4 + floor(fract(p.seed * 17.3) * 4), depth, half.z, centre.w);
  out.right = vec4f(s.right * albedo, hazeOver(distance));
  out.above = vec4f(s.above * albedo, select(.32, .12, mist) * smoothstep(.1, 1, age / p.life));
  out.front = vec4f(s.front * albedo, spriteLevel(half.y, max(centre.w, radius), fx.small.y));
  out.left = vec4f(s.left * albedo, kept);
  out.below = s.below * albedo;
  out.behind = s.behind * albedo;
  return out;
}

@fragment fn billow(in: Billow) -> @location(0) vec4f {
  let scene = f.near / max(textureLoad(smallDepth, vec2i(in.clip.xy), 0), 1e-7);
  if (in.shape.x < 0) { return glow(in, scene); }
  let uv = in.at * vec2f(.5, -.5) + .5;
  let near = textureSampleLevel(nearSprites, linearSampler, uv, u32(in.shape.x), in.front.w);
  let far = textureSampleLevel(farSprites, linearSampler, uv, u32(in.shape.x), in.front.w);
  let half = in.shape.z * sqrt(max(0, 1 - dot(in.at, in.at)));
  // Only the part of the cloud between the lens and what stands in it, and up to the car one follows little of that: it stays in
  // sight through all the spray it drives in.
  let start = max(in.shape.w - half, .3);
  let end = min(scene, in.shape.w + half);
  let inFront = saturate((end - start - (1 - in.left.w) * max(0, min(end, fx.clear.x) - start)) / max(2 * half, .02));
  let thick = max(0, near.a - in.above.w * .5) / (1 - in.above.w * .5);
  let alpha = 1 - exp(-in.shape.y * thick * inFront);
  let light = near.r * in.right.rgb + near.g * in.above.rgb + near.b * in.front.rgb + far.r * in.left.rgb + far.g * in.below + far.b * in.behind;
  return vec4f(mix(light, skylight.horizon.rgb, in.right.w) * alpha, alpha);
}

// The red lights at the back of a car, the one thing one sees of it in its own spray. The drops around a lamp hand its light on:
// along a ray that passes it at b metres they add 1 / b, less what they take away. Drawn among the puffs by its distance, so
// that the spray in front dims it.
const RAIN_LIGHTS = array(vec3f(0, .362, -2.5), vec3f(-.514, .71, -2.56), vec3f(.514, .71, -2.56));
const RAIN_LIGHT = vec3f(1, .035, .01);
const GLOW = 3.; // metres, as in effects/gather.ts
// Radiance one metre beside the lamp, and that of the lamp itself times its area (m2): 800 cd, .audit materials section 8.
const LAMP_IN_MIST = .1;
const LAMP_SHINE = .2;
fn glowOf(index: u32, at: vec2f) -> Billow {
  var out: Billow;
  out.clip = HIDDEN;
  let car = index / 3u;
  let on = poses[6u + 9u * car].data.x * step(.38, fract(f.time * 3.2));
  if (on == 0) { return out; }
  let model = poses[1u + 9u * car].model;
  let c = (model * vec4f(RAIN_LIGHTS[index % 3u], 1)).xyz;
  let toEye = f.eye - c;
  let distance = length(toEye);
  let centre = projectWorld(c);
  // The lamps look backwards.
  let beam = smoothstep(-.1, .7, dot(toEye / distance, -model[2].xyz)) * select(.25, 1., index % 3u == 0);
  if (beam <= 0 || centre.w < .5) { return out; }
  let across = normalize(cross(vec3f(0, 1, 0), toEye) + vec3f(1e-5, 0, 0));
  let above = cross(toEye / distance, across);
  let corner = projectWorld(c + (across * at.x + above * at.y) * GLOW);
  // In front of the road before the car as well: there is spray over it.
  out.clip = vec4f(corner.xy, f.near * corner.w / max(centre.w - GLOW, f.near * 1.01), corner.w);
  out.at = at * GLOW;
  let pixel = centre.w / (.5 * fx.small.y * length(vec3f(f.clip[0].y, f.clip[1].y, f.clip[2].y)));
  out.shape = vec4f(-1, max(.045, .6 * pixel), 0, centre.w);
  // The spray around the car one follows is cleared away: its lamps are seen themselves, and glow no farther than their brackets.
  let own = centre.w < fx.clear.x;
  let light = RAIN_LIGHT * (on * beam * (1 + f.night) * (1 - hazeOver(distance)));
  out.right = vec4f(light * LAMP_IN_MIST * select(1., .5 * fx.clear.y, own), select(1.2, 7., own));
  out.above = vec4f(light * LAMP_SHINE * select(1., 0., own), 0);
  return out;
}
fn glow(in: Billow, scene: f32) -> vec4f {
  let b = length(in.at);
  let wide = in.shape.y;
  let ends = smoothstep(GLOW, .3 * GLOW, b);
  let halo = in.right.rgb * (ends * exp(-in.right.w * b) / (b + wide)) * saturate((scene - in.shape.w + GLOW) / GLOW);
  let core = in.above.rgb * (exp(-.5 * b * b / (wide * wide)) / (6.283 * wide * wide)) * step(in.shape.w - .3, scene);
  return vec4f(halo + min(core, in.above.rgb * 40), 0);
}

// Depth for the small picture: by turns the nearest and the farthest of a block, so that both sides of an edge are there later.
@fragment fn shrinkDepth(@builtin(position) pos: vec4f) -> @builtin(frag_depth) f32 {
  let block = f.size / fx.small;
  let corner = vec2i((pos.xy - .5) * block);
  let step = vec2i(max(vec2f(1), block - 1));
  let a = textureLoad(sceneDepth, corner, 0);
  let b = textureLoad(sceneDepth, corner + vec2i(step.x, 0), 0);
  let c = textureLoad(sceneDepth, corner + vec2i(0, step.y), 0);
  let d = textureLoad(sceneDepth, corner + step, 0);
  let odd = ((u32(pos.x) + u32(pos.y)) & 1u) == 1u;
  return select(min(min(a, b), min(c, d)), max(max(a, b), max(c, d)), odd);
}
