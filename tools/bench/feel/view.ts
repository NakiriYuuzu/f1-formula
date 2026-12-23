/**
 * What the player sees while he weaves: the game's own chase camera (render/cameras.ts) behind a car whose motion was
 * recorded once, tick by tick, so that only the camera and the frame times differ from run to run. A camera that lags,
 * swings past or snaps when the steering turns back is a stutter to him, however smooth the car is.
 */
import { Cockpit } from './cockpit';
import { dice, maxAbs, quantile, rate, tone } from './signal';
import { cruise, type Skill } from './skill';
import { control, DEG, type Preset, type Tree } from './tree';

type State = Record<string, any>;
/** Pixels a degree is worth in the middle of a 1440 px high picture at the default 68 degrees. */
export const PX = 720 / Math.tan(34 / DEG) / DEG;

/** Seconds of driving, one state a tick, as race/frame.ts hands them to the renderer. */
function record(tree: Tree, preset: Preset, skill: Skill, kmh: number, how: 'keys' | 'straight' | 'release' | number): State[] {
  const pad = new tree.Pad(preset, kmh, 'dry', null, 'medium'), { DT } = tree, gas = cruise(kmh / 3.6), v = kmh / 3.6, out: State[] = [];
  const step = (steer: number) => {
    pad.step(control(gas(pad.phys.speed, DT), 0, steer));
    const p = pad.phys;
    out.push({
      time: out.length * DT, carId: 0, x: p.x, y: 0, z: p.z, yaw: p.yaw, pitch: p.pitch, roll: p.roll, speed: p.speed, steerAngle: p.steerAngle,
      wheelSpin: 0, throttle: 0, brake: 0, rpm: p.rpm, gear: p.gear, drsOpen: false, compound: 'medium', impact: 0, surface: 'asphalt', visible: true, ghost: false,
      damage: { frontWing: 0, rearWing: 0 }, r: -p.yawRate,
    });
  };
  for (let i = 0; i < 1 / DT; i++) step(0);
  if (typeof how === 'string') {
    // (the key goes left and right every half second, or is held for one second and let go, or is never touched)
    const hand = { keys: (t: number) => (Math.floor(t / 0.5) % 2 ? 1 : -1), release: (t: number) => (t < 1 - 1e-6 ? 1 : 0), straight: () => 0 }[how];
    const cockpit = new Cockpit(tree, 'keys', dice(7));
    while (cockpit.t < 5) cockpit.frame(1 / 60, pad.phys.speed, { steer: hand(cockpit.t), throttle: 0, brake: 0 }, (input) => step(input.steer));
  } else {
    const size = skill.steerFor(v, (0.5 * skill.most(v)) / (v * v));
    for (let i = 0; i < 6 / DT; i++) step(size * Math.sin(2 * Math.PI * how * i * DT));
  }
  return out;
}

/** Frame times (s): even ones, or as a browser gives them: a tenth of noise and now and then a picture that comes too late. */
export function frameTimes(fps: number, uneven: boolean, seconds: number, seed = 5): number[] {
  const rng = dice(seed), out: number[] = [];
  for (let t = 0; t < seconds; t += out.at(-1)!) out.push(uneven ? (Math.max(0.4, 1 + rng.normal(0.1)) * (rng.next() < 0.03 ? 2 : 1)) / fps : 1 / fps);
  return out;
}

export async function views(tree: Tree) {
  const [{ CameraRig }, { carDims }, motion, runtime] = await Promise.all([
    tree.get('render/cameras'), tree.get('render/car/dims'), tree.maybe('supernova/motion'), Bun.file(`${tree.root}/src/app/SessionRuntime.ts`).text() as Promise<string>,
  ]);
  // (the original game draws the last tick as it is)
  const between = motion && !tree.original && runtime.includes('smoothFrame');

  function film(states: readonly State[], times: readonly number[], mode: string) {
    const rig = new CameraRig(), { DT } = tree, ctx: any = {
      settings: { ...tree.defaults.DEFAULT_SETTINGS, cameraShake: false }, time: 0, dims: carDims(), track: null, frame: null, tvSpots: [], steady: true,
    };
    const out: { t: number; view: number; tilt: number; roll: number; car: number; r: number }[] = [];
    let t = 0;
    for (const dt of times) {
      t += dt;
      const at = t / DT, i = Math.floor(at + 1e-9);
      if (i + 1 >= states.length) break;
      // the clock has run i steps; the picture lies between the last two
      const a = states[Math.max(0, i - 1)], b = states[i], u = between ? at - i : 1;
      const target: State = { ...b };
      if (between) { motion.sampleMotion(target, a, b, u); ctx.time = a.time + (b.time - a.time) * u; } else ctx.time = b.time;
      rig.update(mode, false, 0, target, 16 / 9, dt, ctx);
      const e = rig.camera.matrixWorld.elements;
      // it looks along its -z; right-positive like everything else here
      const view = -Math.atan2(-e[8], -e[10]), tilt = Math.asin(-e[9]), roll = Math.asin(Math.max(-1, Math.min(1, -e[1])));
      const px = target.x - rig.camera.position.x, pz = target.z - rig.camera.position.z;
      let car = -Math.atan2(px, pz) - view;
      car = Math.atan2(Math.sin(car), Math.cos(car));
      out.push({ t: ctx.time, view, tilt, roll, car, r: a.r + (b.r - a.r) * u });
    }
    // (angles without the jump at half a turn)
    for (let k = 1; k < out.length; k++) while (Math.abs(out[k].view - out[k - 1].view) > Math.PI) out[k].view += 2 * Math.PI * Math.sign(out[k - 1].view - out[k].view);
    return out;
  }

  return function view(preset: Preset, skill: Skill, kmh: number, mode: 'chase' | 'chaseFar' = 'chase') {
    // (a game that draws its ticks as they are has no picture between them)
    const seconds = 6, fps = between ? 480 : 120, dt = 1 / fps;
    const keys = record(tree, preset, skill, kmh, 'keys'), fine = frameTimes(fps, false, seconds);
    const still = film(keys, fine, mode).filter((x) => x.t > 1.5);
    const turn = rate(still.map((x) => x.view), dt);
    // it turns one way while the car turns the other: the world slides against the steering
    const against = turn.filter((w, k) => Math.abs(still[k].r) > 0.15 && w * still[k].r < 0).length / Math.max(1, turn.filter((_, k) => Math.abs(still[k].r) > 0.15).length);
    const follow = [0.5, 1].map((hz) => {
      const xs = film(record(tree, preset, skill, kmh, hz), frameTimes(fps, false, 7), mode).filter((x) => x.t > 3 && x.t <= 5 + 1e-9);
      const car = tone(xs.map((x) => x.r), dt, hz), of = (f: (x: (typeof xs)[number]) => number) => tone(rate([...xs.map(f), f(xs.at(-1)!)], dt), dt, hz);
      const cam = of((x) => x.view), roll = tone(xs.map((x) => x.roll), dt, hz);
      const behind = (p: number) => { let d = car.phase - p; while (d < -Math.PI) d += 2 * Math.PI; while (d > Math.PI) d -= 2 * Math.PI; return (1000 * d) / (2 * Math.PI * hz); };
      return { gain: cam.size / car.size, ms: behind(cam.phase), roll: roll.size * DEG, rollMs: Math.min(...[roll.phase, roll.phase + Math.PI].map((p) => behind(p)).filter((x) => x > -50)) };
    });
    // against the same drive filmed by a camera that never waits: how far the picture is off where it should be, in pixels
    const judder = ([60, 120] as const).map((fps) => {
      const xs = film(keys, frameTimes(fps, true, seconds), mode).filter((x) => x.t > 1.5);
      const off = xs.map((x) => {
        const k = Math.min(still.length - 2, Math.max(0, Math.floor((x.t - still[0].t) / dt))), u = (x.t - still[k].t) / dt;
        return (x.view - still[k].view - (still[k + 1].view - still[k].view) * u) * DEG * PX;
      });
      return quantile(off.slice(1).map((x, k) => x - off[k]), 0.99);
    });
    // straight on at a steady speed nothing in the picture has a reason to move
    const shiver = ([60, 120] as const).map((fps) => {
      const xs = film(record(tree, preset, skill, kmh, 'straight'), frameTimes(fps, true, seconds), mode).filter((x) => x.t > 2);
      const steps = xs.slice(1).map((x, k) => Math.hypot(x.view - xs[k].view, x.tilt - xs[k].tilt) * DEG * PX);
      return { p99: quantile(steps, 0.99), worst: maxAbs(steps) };
    });
    // full lock for a second, then let go: when does the car go straight, and when does the picture stop turning?
    const let_go = film(record(tree, preset, skill, kmh, 'release'), fine, mode), from = let_go.findIndex((x) => x.t >= 2);
    const over = (xs: number[]) => { const peak = maxAbs(xs.slice(from, from + 0.1 * fps)); return (xs.slice(from).findLastIndex((x) => Math.abs(x) > 0.05 * peak) + 1) * dt; };
    const rest = { car: over(let_go.map((x) => x.r)), view: over(rate(let_go.map((x) => x.view), dt)), roll: over(let_go.map((x) => x.roll)) };
    return { follow, against, judder, shiver, rest, roll: maxAbs(still.map((x) => x.roll)) * DEG, swing: maxAbs(still.map((x) => x.car)) * DEG };
  };
}
