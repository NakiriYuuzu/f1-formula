// Rain in the air, where it lands, and what runs off a car. Everything follows from the race time.
// A drop is drawn as the streak it makes while the shutter is open. It covers each point of it only for a moment, so a streak is the
// fainter the longer it is: a drop of 2 mm leaves 3 % of itself when it only falls and .3 % at 60 m/s. There the rain is a veil.
const SHUTTER = .01; // s
const GRAVITY = 9.81;
// Each drop that is drawn stands for this many, which do not all fit into a frame.
const STANDS_FOR = 6.;

struct Fall {
  @builtin(position) clip: vec4f,
  @location(0) at: vec2f,
  @location(1) @interpolate(flat) light: vec4f, // premultiplied, and the share it covers
}
const NOTHING = Fall(vec4f(2, 2, 2, 1), vec2f(0), vec4f(0));

fn scatter(n: u32) -> vec3f {
  var h = vec3u(n, n ^ 0x5bd1e995u, n + 0x27d4eb2fu) * vec3u(0x85ebca6bu, 0xc2b2ae35u, 0x9e3779b1u);
  h = (h ^ (h >> vec3u(15))) * 0x2c1b3c6du;
  return vec3f((h ^ (h >> vec3u(12))) >> vec3u(8)) / 16777216;
}
fn ahead() -> vec3f { return vec3f(f.clip[0].w, f.clip[1].w, f.clip[2].w); }

// Water `size` metres across that moves by `way` against the eye while the shutter is open and is at `p` in the end.
// `strength`: how much of what is behind it one such drop at rest would hide.
fn streak(vertex: u32, p: vec3f, way: vec3f, size: f32, strength: f32) -> Fall {
  let toEye = f.eye - p;
  let distance = length(toEye);
  let look = toEye / max(distance, .01);
  let pixel = distance / (.5 * f.size.y * length(vec3f(f.clip[0].y, f.clip[1].y, f.clip[2].y)));
  // Out of focus it spreads as far as the lens is wide open.
  let width = max(max(size, 1.3 * pixel), fx.focus.y * abs(1 - distance / fx.focus.x));
  let across = cross(way, look);
  let long = length(across); // as the eye sees it
  let side = select(normalize(cross(vec3f(0, 1, .01), look)), across / max(long, 1e-6), long > 1e-5);
  let along = select(cross(look, side), way / max(length(way), 1e-6), long > 1e-5);
  let end = f32(vertex >> 1u);
  let at = vec2f(f32(vertex & 1u), end) * 2 - 1;
  let cover = min(.9, strength * 1.77 * size * size / (width * (long + width)));
  return Fall(projectWorld(p - way * end + (side * at.x - along * at.y) * width * .5), at, vec4f(throughDrop(p, look) * cover, cover));
}
fn weaken(fall: Fall, share: f32) -> Fall { return Fall(fall.clip, fall.at, fall.light * share); }

@vertex fn raindrop(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Fall {
  let own = scatter(instance);
  let more = fract(own * 91.7);
  // Marshall and Palmer's sizes. Nobody sees a drop under 1 mm.
  let size = .001 * min(5., 1 - log(1 - .995 * more.x) / fx.fineness);
  let kind = u32(size > .0015) + u32(size > .0021) + u32(size > .003);
  // The drops fill a box that goes along with the eye. How far they have moved against it comes from the race time, see fallen().
  let middle = ahead() * fx.middle / BOX;
  let local = fract(own + vec3f(fx.drift.x, fx.falls[kind], fx.drift.y) / BOX - middle) - .5;
  let offset = (local + middle) * BOX;
  let p = f.eye + offset;
  let distance = length(offset);
  if (distance < .35 || dot(offset, ahead()) < 0 || roofAt(p.xz) > p.y + .3) { return NOTHING; }
  let gust = (more.yz - .5) * 1.4;
  let way = (vec3f(fx.wind.x + gust.x, -FALLS[kind], fx.wind.y + gust.y) - fx.motion) * SHUTTER;
  let far = max(abs(local.x), max(abs(local.y), abs(local.z)));
  return weaken(streak(vertex, p, way, size, STANDS_FOR), (1 - smoothstep(.36, .5, far)) * smoothstep(.35, .9, distance));
}

// Which splash is this one now, and how old, 0..1.
fn turnOf(instance: u32, life: f32) -> vec2f {
  let clock = f.time / life + scatter(instance + 7919u).z;
  return vec2f(floor(clock) % 8192, fract(clock));
}

// A drop that lands throws up a crown. They stand on whatever is highest at a place: road, kerb, wall or roof.
const CROWN = .07; // s
@vertex fn crown(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Fall {
  let turn = turnOf(instance, CROWN);
  let own = vec3f(hash(vec2f(f32(instance), turn.x)), hash(vec2f(turn.x + 91.7, f32(instance))), hash(vec2f(f32(instance) * 1.7, turn.x + 13.1)));
  // Half of them close to the eye, on tilees of the world that go along with it.
  let tile = select(30., 10., (instance & 1u) == 0u);
  let forward = ahead().xz;
  let middle = (f.eye.xz + forward / max(length(forward), .01) * .46 * tile) / tile;
  let xz = (floor(middle - own.xy + .5) + own.xy) * tile;
  let ground = roofAt(xz);
  if (ground < f.eye.y - 60) { return NOTHING; }
  let size = .5 + .9 * own.z * own.z;
  let high = .022 * size * sin(3.1416 * turn.y);
  let p = vec3f(xz.x, ground + high, xz.y);
  let off = p - f.eye;
  let edge = 1 - smoothstep(.38, .5, max(abs(xz.x / tile - middle.x), abs(xz.y / tile - middle.y)));
  if (dot(off, ahead()) < .4) { return NOTHING; }
  // Grass takes the drops in.
  let road = roadAt(xz);
  let soft = smoothstep(.25, .05, ground - road.x) * smoothstep(-.7, -1.6, road.y);
  return weaken(streak(vertex, p, vec3f(0, high, 0) - fx.motion * .3 * SHUTTER, .02 * size * (.5 + .5 * turn.y), .55), edge * (1 - .85 * soft));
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
  let size = mix(.012 + .01 * own.z, .02 + .035 * turn.y, fast);
  return weaken(streak(vertex, p, (velocity - fx.motion) * SHUTTER, size, mix(.5, .35, fast)), sin(3.1416 * turn.y));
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
  return streak(vertex, p, (velocity - fx.motion) * SHUTTER, size, 1.2);
}

@fragment fn wetLine(in: Fall) -> @location(0) vec4f { return in.light * saturate(1 - in.at.x * in.at.x) * saturate(1 - in.at.y * in.at.y); }
