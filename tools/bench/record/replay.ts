/**
 * Drives a recording again: its keys, its picture times and what it told the session go through the input, the clock and
 * the physics of a source tree, and after every step the car is laid over the recorded one. The same keys take another
 * car somewhere else within seconds, so it can also start again every few seconds from a recorded state.
 */
import type { Note, Recording } from '../../../src/app/record/format';
import { Play, type Game } from './game';

/** One stretch from a state both cars share. */
export interface Stretch {
  /** steps of the recording */
  from: number;
  to: number;
  /** largest distance (m) between the cars and difference in heading (rad), and both at its end */
  far: number;
  turned: number;
  endFar: number;
  endTurned: number;
}

export interface Replay {
  steps: number;
  /** distance (m), heading (rad, + = more to the right than recorded) after every step, and what this car did */
  far: Float64Array;
  turned: Float64Array;
  here: Record<'steer' | 'wheel' | 'yawRate' | 'slip' | 'speed' | 'x' | 'z' | 'yaw', Float64Array>;
  stretches: Stretch[];
  /** pictures in which this tree ran another number of steps than the game did */
  otherSteps: number;
  /** largest difference in the steering asked for */
  steer: number;
  /** recorded full states, and how many of them this car was in, bit for bit, when it got there by itself */
  states: number;
  same: number;
  /** parts of the car's state that only one of the two trees has */
  unknown: string[];
  marks: Note[];
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;

/** Puts the recorded state into the car. What only this tree has stays as it is, unless a fresh car does not have it (a wreck). */
function put(car: Record<string, unknown>, was: Record<string, unknown>, fresh: unknown, unknown: Set<string>, path = ''): void {
  for (const key of Object.keys(car)) {
    if (key in was) continue;
    if (isObject(fresh) && key in fresh) unknown.add(`${path}${key} (not recorded)`);
    else delete car[key];
  }
  for (const [key, value] of Object.entries(was)) {
    const mine = car[key], first = isObject(fresh) ? fresh[key] : undefined;
    if (isObject(value) && isObject(mine)) put(mine, value, first, unknown, `${path}${key}.`);
    else car[key] = value;
  }
}

const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

/** `window`: seconds after which the car is put back into the recorded state; 0: never. */
export function replay(game: Game, recording: Recording, window = 0): Replay {
  const { header, tables: { frame, step }, notes } = recording;
  if (header.side !== 'alone') throw new Error('an online race cannot be driven again: half of it came over the network (see online.ts)');
  const n = step.n, clock = { now: header.at as number }, column = () => new Float64Array(n);
  const settings = { ...game.modules.defaults.DEFAULT_SETTINGS, ...header.settings };
  const play = new Play(game, header.config, settings, { clock });
  const fresh = structuredClone(play.car.phys), unknown = new Set<string>();
  const out: Replay = {
    steps: n, far: column(), turned: column(), stretches: [], otherSteps: 0, steer: 0, states: 0, same: 0, unknown: [], marks: [],
    here: { steer: column(), wheel: column(), yawRate: column(), slip: column(), speed: column(), x: column(), z: column(), yaw: column() },
  };
  const f4 = Math.fround;
  let k = 0, first = 0, picture = 0, from = 0, asked = 0, strayed = false;

  const getControl = play.input.getControl.bind(play.input);
  play.input.getControl = (player: number) => {
    const control = getControl(player);
    if (player === 0) asked = control.steer;
    return control;
  };
  // the session offers its replay recorder a picture after every step, in every tree: the moment to look at the car
  play.session.recorder.maybeRecord = () => {
    if (k < n) look(k);
    k++;
    return false;
  };

  function look(i: number): void {
    const p = play.car.phys, { here } = out;
    here.steer[i] = asked;
    here.wheel[i] = p.steerAngle;
    here.yawRate[i] = p.yawRate;
    here.slip[i] = p.speed > 1 ? Math.atan2(p.vLat, p.vLong) : 0;
    here.speed[i] = p.speed;
    here.x[i] = p.x;
    here.z[i] = p.z;
    here.yaw[i] = p.yaw;
    // (the recording has single precision: about a quarter of a millimetre at the far end of a circuit)
    out.far[i] = Math.hypot(f4(p.x) - step.x[i]!, f4(p.z) - step.z[i]!);
    out.turned[i] = -wrap(f4(p.yaw) - step.yaw[i]!);
    out.steer = Math.max(out.steer, Math.abs(f4(asked) - step.steer[i]!));
  }

  function close(to: number): void {
    if (to <= from) return;
    let far = 0, turned = 0;
    for (let i = from; i < to; i++) {
      far = Math.max(far, out.far[i]!);
      turned = Math.max(turned, Math.abs(out.turned[i]!));
    }
    out.stretches.push({ from, to, far, turned, endFar: out.far[to - 1]!, endTurned: Math.abs(out.turned[to - 1]!) });
    from = to;
  }

  function again(note: Note): void {
    switch (note.e) {
      case 'down': case 'again': play.key('keydown', note.code as string, note.e === 'again', note.made as number); break;
      case 'up': play.key('keyup', note.code as string, false, note.made as number); break;
      case 'release': play.input.core.releaseKeyboard(); break;
      case 'reset': if (!note.in) play.input.reset(note.keep); break;
      case 'settings':
        Object.assign(settings, note.settings);
        play.input.applySettings(settings);
        play.session.applySettings(settings);
        break;
      case 'did': {
        const what = note.what as string, args = note.args as unknown[];
        // (a flashback leads back to where this car has been, not the recorded one: a window with one in it does not count)
        if (what === 'flashback') strayed = window > 0;
        if (what in play.session) play.session[what](...args);
        else play.orders[what]!(...args);
        break;
      }
      case 'mark': out.marks.push(note); break;
      case 'state': {
        const { phys } = play.car, same = JSON.stringify(phys) === JSON.stringify(note.phys);
        out.states++;
        if (same) out.same++;
        if (window > 0 && (strayed || (note.s - from) * game.step >= window - 1e-6)) {
          if (strayed) from = note.s;
          else close(note.s);
          strayed = false;
          put(phys, note.phys as Record<string, unknown>, fresh, unknown);
          // how fast a steering key turns the wheel goes by the speed of the car: where another one has brought it goes too
          const keys = play.input.core.players[0];
          if (!same && typeof keys.steerKb === 'number') Object.assign(keys, { steerKb: step.steer[note.s - 1] ?? 0, speed: step.speed[picture - 1] ?? 0 });
        }
        break;
      }
    }
  }

  let next = 0;
  for (let f = 0; f < frame.n; f++) {
    // keys and orders before this picture; what the keys made of it in the middle comes after it: nothing there steps the car
    while (next < notes.length && notes[next]!.f <= f && !(notes[next]!.in && notes[next]!.f === f)) again(notes[next++]!);
    clock.now = frame.at[f]!;
    k = picture = first;
    play.frame(frame.sim[f]!, []);
    first += frame.steps[f]!;
    if (k !== first) out.otherSteps++;
    while (next < notes.length && notes[next]!.f === f) again(notes[next++]!);
  }
  if (!strayed) close(n);
  out.unknown = [...unknown];
  return out;
}
