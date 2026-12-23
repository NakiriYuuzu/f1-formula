// What a puff of smoke, dust or spray is and where it is by now: for puffs.wgsl and its image in the wet road.
struct Puff {
  p: vec3f, born: f32,
  v: vec3f, life: f32,
  // Spray has no colour: that is its place on the road there, metres into the lap and to the right, and the way the road goes.
  colour: vec3f, mass: f32, // of smoke and dust as it was tuned, of spray the square metres of shade it throws in all
  size: f32, growth: f32, drag: f32, rise: f32,
  ground: f32, grade: f32, stretch: f32, follow: f32,
  spare: f32, look: f32, car: f32, seed: f32,
}
const HIDDEN = vec4f(2, 2, 2, 1);
const WATER = vec3f(.97);
// An entry of the order: a puff, and how much the cars that drove through it left of it. See effects/gather.ts.
fn puffOf(entry: u32) -> Puff {
  var p = puffs[entry & 0xffffu];
  p.mass *= f32((entry >> 16u) & 255u) / 255;
  return p;
}

// How much denser the middle of a sprite of spray is than all of it on average: read from the sprites of billow.wgsl.
const MIST_PEAK = 3.2;

fn radiusOf(p: Puff, age: f32) -> f32 { return p.size + p.growth * pow(max(age, 0.), .55); }
fn placeOf(p: Puff, age: f32, radius: f32) -> vec3f {
  // Air brakes the first throw; then the puff drifts with the wind.
  let thrown = (1 - exp(-p.drag * age)) / p.drag;
  let adrift = age - thrown;
  var c = p.p + p.v * thrown + vec3f(fx.wind.x, p.rise, fx.wind.y) * adrift;
  let wander = sin(vec3f(1.7, 2.3, 1.9) * age + 6.283 * vec3f(p.seed, fract(p.seed * 7.1), fract(p.seed * 13.7)));
  c += wander * vec3f(.34, .16, .34) * (radius - p.size);
  let ground = p.ground + p.grade * length(p.v.xz) * thrown;
  c.y = max(c.y, ground + .4 * radius);
  return c;
}
// The way the air behind the car draws a puff out: from the car back to where the puff is by now.
fn streamOf(p: Puff, age: f32) -> vec3f {
  let left = exp(-p.drag * age);
  return normalize(vec3f(p.v.xz * (left - 1 / max(p.follow, .1)), p.v.y * left).xzy + vec3f(1e-4, 0, 0));
}
// Optical depth of a puff through its middle, before what lies between it and the eye is known.
fn depthOf(p: Puff, age: f32, area: f32, distance: f32, mist: bool) -> f32 {
  // What has the mass of the puff spreads as it grows. Far away fewer puffs stand for all, see effects/gather.ts.
  return p.mass * select(4.32, MIST_PEAK, mist) / (3.14159 * area) * smoothstep(0, .05, age) * (1 - smoothstep(.25, 1, age / p.life))
    / clamp(fx.thinning / distance, .3, 1);
}

// Half the axes of a puff as the eye sees it: across, up, and along the view. Spray is an egg along the stream.
struct Egg { right: vec3f, above: vec3f, half: vec3f }
fn eggOf(p: Puff, age: f32, radius: f32, stream: vec3f, front: vec3f, across: vec3f) -> Egg {
  let sidewards = stream - front * dot(stream, front);
  let long = radius * (1 + (p.stretch - 1) * exp(-.7 * age));
  let right = normalize(sidewards + across * 1e-3) * select(-1., 1., fract(p.seed * 5.3) < .5);
  let wide = sqrt(radius * radius + (long * long - radius * radius) * dot(sidewards, sidewards));
  return Egg(right, cross(front, right), vec3f(wide, radius, radius * long / wide));
}
// How much of the spray at this distance along the view gives way for the car one follows: none behind its rear tyres, where the road can be hidden.
fn givesWay(along: f32) -> f32 { return smoothstep(fx.clear.x - 8.2, fx.clear.x - 5, along); }
// Drops have no colour, and in the thick of them light from the sky, the grass and the city has been mixed to grey.
fn colourless(light: vec3f) -> vec3f { return vec3f(dot(light, LUMA)); }
// The mip level at which a sprite of this radius (m) is as fine as a picture so many pixels high.
fn spriteLevel(radius: f32, distance: f32, high: f32) -> f32 {
  let pixels = radius / distance * high * length(vec3f(f.clip[0].y, f.clip[1].y, f.clip[2].y));
  return log2(max(1, f32(textureDimensions(nearSprites).x) / max(pixels, 1)));
}
