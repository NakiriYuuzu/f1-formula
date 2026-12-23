// Smoke, dust and spray: sorted sprites lit from six sides, drawn small into a picture of their own and laid over the scene.
// Where a puff is follows from its birth (effects/recorder.ts) and the race time: no state, no step.
struct Puff {
  p: vec3f, born: f32,
  v: vec3f, life: f32,
  colour: vec3f, mass: f32,
  size: f32, growth: f32, drag: f32, rise: f32,
  ground: f32, grade: f32, left: f32, height: f32,
  swirl: f32, look: f32, car: f32, seed: f32,
}
struct Billow {
  @builtin(position) clip: vec4f,
  @location(0) at: vec2f,
  @location(1) @interpolate(flat) shape: vec4f, // sprite, optical depth, radius, distance along the view
  @location(2) @interpolate(flat) right: vec4f, // light from each side, and in w: haze, wear of the edges
  @location(3) @interpolate(flat) above: vec4f,
  @location(4) @interpolate(flat) front: vec3f,
  @location(5) @interpolate(flat) left: vec3f,
  @location(6) @interpolate(flat) below: vec3f,
  @location(7) @interpolate(flat) behind: vec3f,
}

fn placeOf(p: Puff, age: f32, radius: f32) -> vec3f {
  // Air brakes the first throw; then the puff drifts with the wind.
  let thrown = (1 - exp(-p.drag * age)) / p.drag;
  let adrift = age - thrown;
  var c = p.p + p.v * thrown + vec3f(fx.wind.x, p.rise, fx.wind.y) * adrift;
  if (p.swirl > 0) {
    // The tips of the rear wing leave two vortices that lift the middle of the wake and fold it outwards.
    let side = select(-1., 1., p.left > 0);
    let core = vec2f(side * (.7 + .16 * age), 1.05 + 1.5 * (1 - exp(-1.2 * age)));
    let offset = vec2f(p.left, p.height) - vec2f(side * .7, 1.05);
    let turn = -side * p.swirl * (1 - exp(-1.5 * age)) / (.45 + dot(offset, offset));
    let rolled = vec2f(offset.x * cos(turn) - offset.y * sin(turn), offset.x * sin(turn) + offset.y * cos(turn)) * (1 + .3 * age);
    let place = core + rolled;
    let along = normalize(p.v.xz);
    c += vec3f(along.y * place.x, max(.15, place.y), -along.x * place.x);
  }
  let wander = sin(vec3f(1.7, 2.3, 1.9) * age + 6.283 * vec3f(p.seed, fract(p.seed * 7.1), fract(p.seed * 13.7)));
  c += wander * vec3f(.34, .16, .34) * (radius - p.size);
  let ground = p.ground + p.grade * length(p.v.xz) * thrown;
  c.y = max(c.y, ground + .4 * radius);
  return c;
}

struct SixSides { right: vec3f, above: vec3f, front: vec3f, left: vec3f, below: vec3f, behind: vec3f }
fn shineOn(s: ptr<function, SixSides>, axes: mat3x3f, to: vec3f, light: vec3f) {
  let d = to * axes;
  let plus = max(d, vec3f(0)) * max(d, vec3f(0));
  let minus = max(-d, vec3f(0)) * max(-d, vec3f(0));
  (*s).right += light * plus.x; (*s).above += light * plus.y; (*s).front += light * plus.z;
  (*s).left += light * minus.x; (*s).below += light * minus.y; (*s).behind += light * minus.z;
}
// Drops throw light on in the direction it came: against the light, thin spray glares.
fn onward(cosine: f32, mist: bool) -> f32 {
  let c = saturate(.5 + .5 * cosine);
  return select(.9 + 1.1 * pow(c, 7), .78 + 3.2 * pow(c, 9), mist);
}
// Lamps shine down on a cloud, and its upper half keeps their light from the lower one.
const LAMPS_IN_CLOUD = .4;
const RAIN_LIGHT_AT = vec4f(0, .36, -2.5, 1);

@vertex fn puff(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Billow {
  let p = puffs[order[instance]];
  let age = f.time - p.born;
  let radius = p.size + p.growth * pow(max(age, 0.), .55);
  let c = placeOf(p, age, radius);
  let toEye = f.eye - c;
  let distance = length(toEye);
  let mist = p.look == 1;
  var out: Billow;
  // What has the mass of the puff spreads as it grows. Far away fewer puffs stand for all, see effects/gather.ts.
  var depth = p.mass * 1.35 / (3.14159 * radius * radius) * smoothstep(0, .05, age) * (1 - smoothstep(.25, 1, age / p.life));
  depth *= 1 / clamp(fx.thinning / distance, .3, 1);
  // Nothing sticks to the lens.
  depth *= smoothstep(.25, 2.6, distance - .3 * radius);
  let centre = projectWorld(c);
  // The share of it that stands in front of the car one follows, see billow().
  let before = saturate((fx.clear.x - centre.w + radius) / (2 * radius));
  if (age < 0 || depth * (1 - before * (1 - fx.clear.y)) < .006 || centre.w < -radius) { out.clip = vec4f(2, 2, 2, 1); return out; }

  let front = toEye / max(distance, .001);
  let across = normalize(cross(vec3f(0, 1, 0), front) + vec3f(1e-5, 0, 0));
  let angle = 6.283 * fract(p.seed * 3.7) + (p.seed - .5) * age * 1.1;
  let level = cross(front, across);
  let right = across * cos(angle) + level * sin(angle);
  let above = level * cos(angle) - across * sin(angle);
  let axes = mat3x3f(right, above, front);
  let at = (vec2f(f32(vertex & 1u), f32(vertex >> 1u)) * 2 - 1) * .93; // the clouds end inside their pictures
  let corner = projectWorld(c + (right * at.x + above * at.y) * radius);
  // As near as the front of the cloud, so that the depth test only drops what is hidden whole.
  let nearest = max(centre.w - radius, f.near * 1.01);
  out.clip = vec4f(corner.xy, f.near * corner.w / nearest, corner.w);

  var s: SixSides;
  // Open sky and ground from all sides. Clear drops hand on nearly all of it, smoke about two thirds.
  let scattered = select(.24, .3, mist);
  for (var i = 0; i < 3; i++) {
    let up = ambient(axes[i]) * scattered;
    let down = ambient(-axes[i]) * scattered;
    if (i == 0) { s.right = up; s.left = down; } else if (i == 1) { s.above = up; s.below = down; } else { s.front = up; s.behind = down; }
  }
  shineOn(&s, axes, f.sun, skylight.sun.rgb * visibility(c + vec3f(0, .3, 0), vec3f(0, 1, 0)) * .36 * onward(-dot(front, f.sun), mist));
  if (f.night > LAMPS_ON) {
    let lamps = (f.night - LAMPS_ON) / (1 - LAMPS_ON);
    let list = lampsAt(c);
    for (var k = list.x; k < list.y; k++) {
      let lamp = lampAt(floodlights.lamps[floodlights.cells[k]], c);
      shineOn(&s, axes, lamp.xyz, vec3f(.98, .97, .92) * lamp.w * LAMP_LIGHT * LAMPS_IN_CLOUD * lamps * .36 * onward(-dot(front, lamp.xyz), mist));
    }
  }
  // The red lights at the back of the cars, the one thing one sees of a car in its own spray.
  if (mist) {
    let blink = flash();
    for (var i = 0u; i < u32(f.cars); i++) {
      let on = poses[6u + 9u * i].data.x * blink;
      if (on == 0) { continue; }
      let delta = (poses[1u + 9u * i].model * RAIN_LIGHT_AT).xyz - c;
      let square = dot(delta, delta);
      if (square > 25) { continue; }
      let l = delta * inverseSqrt(square + .01);
      // The lamp looks backwards.
      let beam = smoothstep(-.1, .6, dot(l, poses[1u + 9u * i].model[2].xyz));
      shineOn(&s, axes, l, RAIN_LIGHT_COLOUR * (RAIN_LIGHT_CANDELA * f.candela * .36) * beam / (.1 + square) * (1 - square / 25) * onward(-dot(front, l), true));
    }
  }
  let albedo = p.colour;
  out.at = at;
  out.shape = vec4f(p.look * 4 + floor(fract(p.seed * 17.3) * 4), depth, radius, centre.w);
  out.right = vec4f(s.right * albedo, hazeOver(distance));
  out.above = vec4f(s.above * albedo, .32 * smoothstep(.1, 1, age / p.life));
  out.front = s.front * albedo;
  out.left = s.left * albedo;
  out.below = s.below * albedo;
  out.behind = s.behind * albedo;
  return out;
}

@fragment fn billow(in: Billow) -> @location(0) vec4f {
  let uv = in.at * vec2f(.5, -.5) + .5;
  let near = textureSample(nearSprites, linearSampler, uv, u32(in.shape.x));
  let far = textureSample(farSprites, linearSampler, uv, u32(in.shape.x));
  let half = in.shape.z * sqrt(max(0, 1 - dot(in.at, in.at)));
  let scene = f.near / max(textureLoad(smallDepth, vec2i(in.clip.xy), 0), 1e-7);
  // Only the part of the cloud between the lens and what stands in it, and up to the car one follows little of that: it stays in
  // sight through all the spray it drives in.
  let start = max(in.shape.w - half, .3);
  let end = min(scene, in.shape.w + half);
  let inFront = saturate((end - start - (1 - fx.clear.y) * max(0, min(end, fx.clear.x) - start)) / max(2 * half, .02));
  let thick = max(0, near.a - in.above.w * .5) / (1 - in.above.w * .5);
  let alpha = 1 - exp(-3.2 * in.shape.y * thick * inFront);
  let light = near.r * in.right.rgb + near.g * in.above.rgb + near.b * in.front + far.r * in.left + far.g * in.below + far.b * in.behind;
  return vec4f(mix(light, skylight.horizon.rgb, in.right.w) * alpha, alpha);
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
