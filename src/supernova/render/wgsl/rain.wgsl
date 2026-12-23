// Rain in the air, where it lands, and what runs off a car. Everything follows from the race time.
// A drop is drawn as the streak it makes while the shutter is open. It covers each point of it only for a moment, so a streak is the
// fainter the longer it is: a drop of 2 mm leaves 3 % of itself when it only falls and .3 % at 60 m/s. There the rain is a veil.
const SHUTTER = .01; // s
const GRAVITY = 9.81;
// Each drop that is drawn stands for this many, which do not all fit into a frame.
const STANDS_FOR = 6.;
const LAMP_BOX = 3.6; // edge of the box of drops at each lamp (m): farther from it none is bright enough to be seen

struct Fall {
  @builtin(position) clip: vec4f,
  @location(0) at: vec2f,
  @location(1) @interpolate(flat) light: vec4f, // premultiplied, and the share it covers
  @location(2) @interpolate(flat) crown: f32, // the seed of a splash, or less than 0: a line so many times as long as wide
}
const NOTHING = Fall(vec4f(2, 2, 2, 1), vec2f(0), vec4f(0), 0);

fn scatter(n: u32) -> vec3f {
  var h = vec3u(n, n ^ 0x5bd1e995u, n + 0x27d4eb2fu) * vec3u(0x85ebca6bu, 0xc2b2ae35u, 0x9e3779b1u);
  h = (h ^ (h >> vec3u(15))) * 0x2c1b3c6du;
  return vec3f((h ^ (h >> vec3u(12))) >> vec3u(8)) / 16777216;
}
fn ahead() -> vec3f { return vec3f(f.clip[0].w, f.clip[1].w, f.clip[2].w); }

// Water `size` metres across that moves by `way` against the eye while the shutter is open and is at `p` in the end.
// `strength`: how much of what is behind it one such drop at rest would hide. `light`: what it hands on to the eye. `crown`: the seed of a
// splash, or 0.
fn streak(vertex: u32, p: vec3f, way: vec3f, size: f32, strength: f32, light: vec3f, crown: f32) -> Fall {
  let toEye = f.eye - p;
  let distance = length(toEye);
  let look = toEye / max(distance, .01);
  let pixel = distance / (.5 * f.size.y * length(vec3f(f.clip[0].y, f.clip[1].y, f.clip[2].y)));
  // Before what is in focus it spreads as far as the lens is wide open. Behind that it is as sharp as all the rest there.
  let width = max(max(size, 1.3 * pixel), fx.focus.y * max(0, 1 - distance / fx.focus.x));
  let across = cross(way, look);
  let long = length(across); // as the eye sees it
  let side = select(normalize(cross(vec3f(0, 1, .01), look)), across / max(long, 1e-6), long > 1e-5);
  let along = select(cross(look, side), way / max(length(way), 1e-6), long > 1e-5);
  let end = f32(vertex >> 1u);
  let at = vec2f(f32(vertex & 1u), end) * 2 - 1;
  let cover = min(.9, strength * 1.77 * size * size / (width * (long + width)));
  return Fall(projectWorld(p - way * end + (side * at.x - along * at.y) * width * .5), at, vec4f(light * cover, cover), select(-1 - long / width, crown, crown > 0));
}
fn toEye(p: vec3f) -> vec3f { return normalize(f.eye - p); }
fn weaken(fall: Fall, share: f32) -> Fall { return Fall(fall.clip, fall.at, fall.light * share, fall.crown); }

@vertex fn raindrop(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Fall {
  let own = scatter(instance);
  let more = fract(own * 91.7);
  // Marshall and Palmer's sizes. Nobody sees a drop under 1 mm.
  let size = .001 * min(5., 1 - log(1 - .995 * more.x) / fx.fineness);
  let kind = u32(size > .0015) + u32(size > .0021) + u32(size > .003);
  let gust = (more.yz - .5) * 1.4;
  let way = (vec3f(fx.wind.x + gust.x, -FALLS[kind], fx.wind.y + gust.y) - fx.motion) * SHUTTER;
  if (f.night > LAMPS_ON && instance % 4 != 0) {
    // By night the eye sees the rain between itself and a lamp, however far away.
    let lamp = f.lamps[instance / 4 % LIGHTS];
    let to = f.eye - lamp.xyz;
    // Light goes on through a drop almost straight, so most of it comes from those before the lamp.
    let centre = lamp.xyz + to * min(.4, 2 / max(length(to), 1)) - vec3f(0, 1.3, 0);
    let box = fract(own + (vec3f(fx.wind.x, -FALLS[kind], fx.wind.y) * f.time - centre) / LAMP_BOX) - .5;
    let p = centre + box * LAMP_BOX;
    if (lamp.w <= 0 || dot(p - f.eye, ahead()) < 2) { return NOTHING; }
    // So close to the lamp its light is far stronger than on the road 12 m below. It shines down only, and no other light counts.
    let off = p - lamp.xyz;
    let far = length(off);
    let look = toEye(p);
    let near = LAMP_LIGHT * saturate(-2 * off.y / far) * 144 / max(far * far, 2) * onwards(dot(off / far, look));
    let share = lamp.w * smoothstep(.3, 1, near) * (1 - smoothstep(.36, .5, max(abs(box.x), max(abs(box.y), abs(box.z)))));
    let fall = streak(vertex, p, way, size, 7.5 * STANDS_FOR, ambient(-look) + vec3f(.98, .97, .92) * near, 0);
    // Nobody sees those beside its beam, nor those that a fast eye draws out. The lamp itself is no roof.
    if (fall.light.g * share < .01 || roofAt(p.xz) > lamp.y + 2) { return NOTHING; }
    return weaken(fall, share);
  }
  // The drops fill a box that goes along with the eye. How far they have moved against it comes from the race time, see fallen().
  let middle = ahead() * fx.middle / BOX;
  let local = fract(own + vec3f(fx.drift.x, fx.falls[kind], fx.drift.y) / BOX - middle) - .5;
  let offset = (local + middle) * BOX;
  let p = f.eye + offset;
  let distance = length(offset);
  if (distance < .35 || dot(offset, ahead()) < 0 || roofAt(p.xz) > p.y + .3) { return NOTHING; }
  let far = max(abs(local.x), max(abs(local.y), abs(local.z)));
  return weaken(streak(vertex, p, way, size, STANDS_FOR, waterLight(p, toEye(p), 0), 0), (1 - smoothstep(.36, .5, far)) * smoothstep(.35, .9, distance));
}

// Which splash is this one now, and how old, 0..1.
fn turnOf(instance: u32, life: f32) -> vec2f {
  let clock = f.time / life + scatter(instance + 7919u).z;
  return vec2f(floor(clock) % 8192, fract(clock));
}

// A drop that lands throws up a crown and a jet, 2 to 4 cm wide and high. They stand on whatever is highest at a place: road, kerb, wall
// or roof. A photograph on a race track in heavy rain shows 52 to 68 on a square metre.
const CROWN = .07; // s
@vertex fn crown(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Fall {
  let turn = turnOf(instance, CROWN);
  let own = vec3f(hash(vec2f(f32(instance), turn.x)), hash(vec2f(turn.x + 91.7, f32(instance))), hash(vec2f(f32(instance) * 1.7, turn.x + 13.1)));
  // On tiles of the world that go along with the eye. Each kind is 2.2 times as wide as the one before and has no more of them, the widest
  // half as many: near the eye they stand as close as in life, and farther away where a pixel holds more road, fewer.
  let tile = 5.5 * pow(2.2, f32(instance % 5 / 2));
  let forward = ahead().xz;
  let middle = (f.eye.xz + forward / max(length(forward), .01) * .46 * tile) / tile;
  let xz = (floor(middle - own.xy + .5) + own.xy) * tile;
  let aside = projectWorld(vec3f(xz.x, f.eye.y - 1, xz.y));
  if (aside.w < -.5 || abs(aside.x) > aside.w + 1) { return NOTHING; }
  let road = roadAt(xz);
  // Without shadow maps only the road is known.
  let ground = select(roofAt(xz), select(-1e6, road.x, road.y > -1.5), f.shelter.z <= 0);
  if (ground < f.eye.y - 60) { return NOTHING; }
  let size = .6 + .75 * own.z * own.z;
  let high = .01 * size;
  let wide = .046 * size * (.7 + .4 * turn.y);
  let p = vec3f(xz.x, ground + high + .5 * wide, xz.y);
  let off = p - f.eye;
  let edge = 1 - smoothstep(.38, .5, max(abs(xz.x / tile - middle.x), abs(xz.y / tile - middle.y)));
  // Grass takes the drops in.
  let soft = smoothstep(.25, .05, ground - road.x) * smoothstep(-.7, -1.6, road.y);
  let fall = streak(vertex, p, vec3f(0, high, 0) - fx.motion * SHUTTER, wide, .37, vec3f(1), own.z + .01);
  // Near an eye that moves fast it is drawn out until nothing is seen of it.
  let share = smoothstep(.08, .25, fall.light.w) * edge * (1 - .85 * soft) * min(1, 2 * sin(3.1416 * turn.y));
  if (share < .02) { return NOTHING; }
  return Fall(fall.clip, fall.at, fall.light * vec4f(waterLight(p, toEye(p), 1), 1) * share, fall.crown);
}

// The number of a car in `poses` and what one needs of it.
struct Car { model: mat4x4f, speed: f32 }
fn carOf(place: u32) -> Car {
  let pose = poses[1u + 9u * u32(max(fx.nearby[place], 0))];
  return Car(pose.model, pose.data.w);
}
// Rain on a car: crowns while it stands. At speed the air tears them off as a low mist that streams back over the body.
const MIST = .09; // s
@vertex fn onCar(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Fall {
  let place = instance % CARS;
  if (fx.nearby[place] < 0) { return NOTHING; }
  let turn = turnOf(instance, MIST);
  let own = vec3f(hash(vec2f(f32(instance), turn.x + 5.3)), hash(vec2f(turn.x + 37.7, f32(instance))), hash(vec2f(f32(instance) * 2.3, turn.x + 71.9)));
  let cell = vec2u(own.xy * vec2f(TOP_CELLS));
  let top = tops[cell.y * u32(TOP_CELLS.x) + cell.x];
  if (top <= 0) { return NOTHING; }
  let car = carOf(place);
  let fast = smoothstep(4, 30, abs(car.speed));
  let forward = car.model[2].xyz;
  // Slower than the car, so it falls back along it.
  let back = car.speed * mix(0., .45, fast);
  let local = vec3f((own.x - .5) * TOP_SIZE.x, top + .004 + (.012 + .05 * fast * own.z) * turn.y, TOP_MIDDLE + (own.y - .5) * TOP_SIZE.y);
  let p = (car.model * vec4f(local, 1)).xyz - forward * back * MIST * turn.y;
  if (length(p - f.eye) < .5 || roofAt(p.xz) > p.y + .6) { return NOTHING; }
  let velocity = forward * (car.speed - back) + vec3f(0, .5, 0);
  let size = mix(.012 + .012 * own.z, .02 + .035 * turn.y, fast);
  return weaken(streak(vertex, p, (velocity - fx.motion) * SHUTTER, size, mix(.45, .3, fast), waterLight(p, toEye(p), 1), own.z + .01), sin(3.1416 * turn.y));
}

// Water that gathers at an edge of a car: it hangs, lets go and falls. At speed the air takes it at once.
const DRIP = .16;
// Ends of the edges in the car's own frame: halo from below, front wing, mirrors, rear wing and its beam.
var<private> EDGES: array<vec3f, 16> = array(vec3f(-.3, .83, .1), vec3f(-.2, .85, .5), vec3f(-.2, .85, .5), vec3f(.2, .85, .5), vec3f(.2, .85, .5), vec3f(.3, .83, .1),
  vec3f(-.95, .24, 2.3), vec3f(-.3, .28, 2.3), vec3f(.3, .28, 2.3), vec3f(.95, .24, 2.3), vec3f(-.63, .71, .5), vec3f(.63, .71, .5),
  vec3f(-.5, .92, -2.5), vec3f(.5, .92, -2.5), vec3f(-.5, .44, -2.4), vec3f(.5, .44, -2.4));
@vertex fn drip(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Fall {
  let place = instance % CARS;
  if (fx.nearby[place] < 0) { return NOTHING; }
  let car = carOf(place);
  let turn = turnOf(instance + 40000u, DRIP);
  let own = vec2f(hash(vec2f(f32(instance), turn.x + 3.1)), hash(vec2f(turn.x + 17.9, f32(instance))));
  let edge = 2 * (instance / CARS % 8);
  let start = mix(EDGES[edge], EDGES[edge + 1], own.x);
  let age = turn.y * DRIP;
  let size = .0025 + .002 * own.y;
  // The air of driving pushes a drop of 3 mm back at 540 m/s2 when it drives at 60 m/s.
  let push = min(.15 * car.speed * car.speed, 420.) * (.6 + .5 * own.y);
  let local = start - vec3f(0, .5 * GRAVITY * age * age, .5 * push * age * age);
  let p = (car.model * vec4f(local, 1)).xyz;
  if (length(p - f.eye) < .16 || roofAt(p.xz) > p.y + .6) { return NOTHING; }
  let velocity = car.model[2].xyz * (car.speed - push * age) - vec3f(0, GRAVITY * age, 0);
  return streak(vertex, p, (velocity - fx.motion) * SHUTTER, size, 1.2, waterLight(p, toEye(p), 0), 0);
}

@fragment fn wetLine(in: Fall) -> @location(0) vec4f {
  let x = in.at.x;
  let up = in.at.y;
  if (in.crown > 0) {
    // Torn, wider at its foot, and soft: while the shutter is open its water flies as far as it is wide.
    let torn = noise(in.at * 3.2 + in.crown * vec2f(280, 120));
    let wide = .6 + .15 * up;
    let water = min(1, (1.3 - .9 * torn) * exp(-(.6 + 3 * torn) * (x * x / (wide * wide) + 2.4 * up * up)));
    return in.light * water * (1 - x * x) * (1 - up * up);
  }
  // Round at its ends.
  let end = max(0, 1 + in.crown - in.crown * abs(up));
  return in.light * saturate(1 - x * x - end * end) * (1 - up * up);
}
