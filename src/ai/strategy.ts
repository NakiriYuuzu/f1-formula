/**
 * AI race strategy, decided once per lap 120–700 m before the pit entry: whether the car boxes and on which compound,
 * its pace mode for the coming lap and team orders.
 * - Weather: the crossover (inters > 0.35 wetness, wets > 0.7, slicks < 0.2, debounced) read against the forecast —
 *   rain tyres a lap early when they will be quicker over the lap after the stop, no new rain tyre when the track dries
 *   within two laps, never a compound the next lap would not suit. Front-wing repair.
 * - Race-time model (dry): remaining race time of no stop / one stop / two stops over the dry compounds (mandatory
 *   different-compound stop; no stint past the wear limits) from the measured wear rate and wearGrip → when to stop and
 *   on what. The wear and mandatory backstops of the earlier fixed rules stay.
 * - The plan the car runs (plans.ts: A, B or C, the objects the pit wall shows): the model's answer for its number of stops,
 *   or for plan C a wait for the safety car and a late stop.
 * - Undercut / overcut / cover against the cars around it; the cheaper stop under a (virtual) safety car (not stacked
 *   behind a team-mate in the box unless the tyres are gone).
 * - Pace mode (push / standard / conserve) and team orders (let a quicker team-mate by; hold position late on).
 * The model costs O(laps²) once per car and lap. Pure logic on WorldState; mutates only `car.ai`.
 */
import type { BuiltTrack, CarEntry, TireCompound, WeatherKind, WorldState } from '../core/types';
import type { AIPaceMode, AIPitCall } from './types';
import { DRY_COMPOUNDS } from '../core/defaults';
import { RULEBOOK } from '../data/rulebook';
import { clamp, clamp01, nextRandom } from '../core/math';
import { COMPOUND_PARAMS, fuelPerKm, wearGrip, wetGrip } from '../physics/index';
import { predictWetness } from '../race/weather';
import { freshestSet, setLapsDue, setLapsLeft } from '../race/tyreSets';
import { reviewPlans } from './plans';
import { BURN_FACTOR, FILL_MARGIN, FILL_RESERVE_LAPS, fuelFor, fuelTank } from '../race/endurance';
import { forwardDistance } from '../track/track';
import { estimatedPace } from './traffic';

/**
 * PIT_WEAR: wear the strategy aims to pit before (just ahead of the grip cliff at 0.7). FINISH_WEAR: a last stint may run to
 * this wear (backstop: a car projected beyond it boxes once its next lap passes PIT_WEAR). MAX_STOPS: the most stops the
 * race-time model plans (planRace; under a safety car a stop now may be worth one more).
 */
export const { stopWear: PIT_WEAR, finishWear: FINISH_WEAR, max: MAX_STOPS } = RULEBOOK.plans.stops.value;
/** No plan takes a set beyond this wear (grip cliff: −14.5 % grip at 0.85). */
export const CLIFF_WEAR = 0.85;
/**
 * Lap-time sensitivity to tyre grip (relative lap time per unit of grip lost): lap time ≈ reference × (1 +
 * GRIP_SENSITIVITY × (1 − compound grip × wearGrip)). Measured with one AI car on frozen wear (soft at 0 / 0.35 / 0.7 /
 * 0.8 wear, fresh medium and hard): 0.27–0.50 by circuit, 0.35 on average, since only corners and braking zones are
 * grip-limited.
 */
export const GRIP_SENSITIVITY = 0.35;
/** Approximate wear per metre at race pace for each compound (fresh estimate before any lap data). */
const WEAR_PER_METER: Record<TireCompound, number> = {
  soft: 1.15e-5,
  medium: 0.75e-5,
  hard: 0.53e-5,
  inter: 1.05e-5,
  wet: 0.42e-5,
};
/** Weather mismatch must persist this long (s) before an AI reacts. */
const WEATHER_DEBOUNCE = 5;
/** Pit loss (s) when the race runtime gives none. */
const DEFAULT_PIT_LOSS = 22;
/** Suspension bend (0..1, 1 = broken) at which an AI car boxes to have it straightened. */
const DAMAGE_STOP_SUSPENSION = 0.5;

/**
 * Undercut: the car ahead within UNDERCUT_GAP s — or nearer once it holds us up (within UNDERCUT_GAP[0] s of the same
 * car at the last evaluation and now, a lap without getting by on the road, and its lap slower than ours by more than
 * HELD_EDGE: a driver's race rhythm swings lap time by up to ±0.4 % (controller.ts), so a smaller edge is no edge) — on
 * a set no fresher than ours (SIMILAR_WEAR), and it must stop too. Box now when what the stop gains on it over
 * UNDERCUT_LAPS laps, less what stopping now costs over the best plan, beats the gap by UNDERCUT_MARGIN s. The gain: the
 * fresh set against its old one at our pace, plus (held) the time a lap behind it costs us, less the time lost behind the
 * cars we come out behind (FOLLOW s back from each).
 */
const UNDERCUT_GAP: readonly [number, number] = [1, 2.5];
const SIMILAR_WEAR = 0.03;
const UNDERCUT_LAPS = 2;
const UNDERCUT_MARGIN = 0.4;
const FOLLOW = 0.5;
const HELD_EDGE = 0.004;
/**
 * Overcut: the car ahead (within OVERCUT_GAP s) has just pitted, we have clean air (no car within CLEAN_AIR s) and a lap
 * on our old set is no slower than its out-lap (fresh set + its OUTLAP_WARMUP s off the blankets): stay out up to
 * OVERCUT_MAX laps, costing at most OVERCUT_SLACK s a lap over stopping now in the model.
 */
const OVERCUT_GAP = 3;
const CLEAN_AIR = 1.5;
const OUTLAP_WARMUP: Record<TireCompound, number> = { soft: 0.05, medium: 0.3, hard: 0.6, inter: 0, wet: 0 };
const OVERCUT_MAX = 3;
const OVERCUT_SLACK = 1;
/** Cover: the car behind (within COVER_GAP s) has just pitted and its fresh set would take the place — box now if that
 * costs at most COVER_SLACK s over the best plan. */
const COVER_GAP = 2;
const COVER_SLACK = 3;
/**
 * (Virtual) safety car: the model again with the cheaper stop, on a set worn beyond NEUTRAL_MIN_WEAR with at least
 * NEUTRAL_MIN_LAPS laps left (the earlier fixed rule, kept as the lower bound: a fresh set is not thrown away on a
 * measured rate that is still settling) — or for the stop the plan makes within NEUTRAL_SOON laps anyway. Without a
 * plan the earlier fixed rule itself.
 */
const NEUTRAL_MIN_LAPS = 3;
const NEUTRAL_MIN_WEAR = 0.3;
const NEUTRAL_SOON = 2;
/** Plan C takes the cheap stop from this wear on. */
const GAMBLE_MIN_WEAR = 0.15;
/** Waiting behind the team-mate in the shared box (s): its service plus the gap. Taken anyway past BAD_WEAR. */
const QUEUE_LOSS = 4;
const BAD_WEAR = 0.6;
/**
 * Forecast: rain falling or due within FORECAST_RAIN s — rain tyres a lap early once the track at our pit exit nears the
 * crossover (NEAR_CROSSOVER wetness) and they are quicker over the lap after the stop; no dry stop while the track is
 * to cross to rain tyres within RAIN_HOLD_LAPS laps of the pit exit (a new slick set would be changed again at once —
 * only the wear backstop overrides). No new rain tyre when the track dries below DRY_WETNESS within DRYING_LAPS laps.
 * WINDOW_SAMPLES predictions over the lap after a stop.
 */
const FORECAST_RAIN = 180;
const NEAR_CROSSOVER = 0.1;
const RAIN_HOLD_LAPS = 2;
const DRY_WETNESS = 0.2;
const DRYING_LAPS = 2;
const WINDOW_SAMPLES = 5;
/** Pace mode: conserve when the planned stint ends within STRETCH_MARGIN of its wear limit, or the fuel left is below
 * the measured burn × laps to go × (1 + FUEL_MARGIN). */
const STRETCH_MARGIN = 0.06;
const FUEL_MARGIN = 0.02;
/**
 * Pace mode push in the last PUSH_FINAL_LAPS laps (at most the last PUSH_FINAL_SHARE of the race, at least one) when
 * the set reaches the flag under PIT_WEAR at PUSH_WEAR × the wear rate and the fuel at PUSH_FUEL × the burn; only on a
 * dry track (below PUSH_WET wetness). The controller applies it in clean air only. Pushing while attacking is the
 * controller's chase push, step by step: a lap-long push mode set for an attack outlasts it (−6 % overtakes in 32
 * races), and both at once brake into the car ahead.
 */
const PUSH_FINAL_LAPS = 3;
const PUSH_FINAL_SHARE = 0.2;
const PUSH_WEAR = 1.1;
const PUSH_FUEL = 1.03;
const PUSH_WET = 0.15;
/**
 * Team orders: the team-mate right behind within TEAM_GAP s, quicker by TEAM_PACE s a lap (an AI team-mate: the pace
 * estimates on the current tyres; a human: its measured clean laps — AIState.cleanLap — and its estimate, the slower,
 * against our quicker of estimate / clean laps) at TEAM_LAPS evaluations in a row once TEAM_MIN_LAPS laps are done (the
 * standing-start lap tells nothing), on another strategy (compound / stops) or with a car ahead of us within TEAM_CHASE s → let it by within
 * YIELD_TIME s (traffic.ts), then not race it for YIELD_HOLD evaluations (no swapping straight back). Hold position: the
 * last HOLD_LAPS laps (in a short race its last HOLD_SHARE — a 5-lap race is not all "late"), two AI team-mates in the
 * points (top POINTS_PLACES) within HOLD_GAP s of each other.
 */
export const TEAM_GAP = 1.5;
export const TEAM_PACE = 0.35;
export const TEAM_LAPS = 2;
const TEAM_MIN_LAPS = 1;
const TEAM_CHASE = 2;
export const YIELD_TIME = RULEBOOK.orders.yieldSec.value;
export const YIELD_HOLD = 3;
const { laps: HOLD_LAPS, share: HOLD_SHARE } = RULEBOOK.orders.hold.value;
const POINTS_PLACES = RULEBOOK.points.race.value.length;
const HOLD_GAP = 1.5;

const fin = (v: number, fallback: number): number => (Number.isFinite(v) ? v : fallback);

export const isDry = (c: TireCompound): boolean => c === 'soft' || c === 'medium' || c === 'hard';

const rainy = (k: WeatherKind): boolean => k === 'lightRain' || k === 'heavyRain';

/** Compound the weather calls for, or null if the current one is still right (with hysteresis). */
export function weatherCompound(current: TireCompound, wetness: number): 'inter' | 'wet' | 'dry' | null {
  const w = Number.isFinite(wetness) ? wetness : 0;
  if (isDry(current)) {
    if (w > 0.7) return 'wet';
    if (w > 0.35) return 'inter';
    return null;
  }
  if (current === 'inter') {
    if (w > 0.7) return 'wet';
    if (w < 0.2) return 'dry';
    return null;
  }
  if (w < 0.2) return 'dry';
  if (w < 0.5) return 'inter';
  return null;
}

/**
 * Per-lap wear estimate for the car's current set: measured over the distance driven on it once that is a lap (the
 * strategy decides late in a lap — counting completed laps only overstated the rate by the part lap: 1.8× a lap into
 * a stint).
 */
export function wearPerLap(car: CarEntry, track: BuiltTrack): number {
  const ai = car.ai;
  const laps = (car.timing.progress - ai.stintStartProgress) / Math.max(1, track.length);
  const measured = laps >= 1 ? (car.phys.tire.wear - ai.stintWear) / laps : NaN;
  const estimate = WEAR_PER_METER[car.phys.tire.compound] * track.length;
  return Number.isFinite(measured) && measured > 0 ? Math.max(measured, estimate * 0.4) : estimate;
}

/**
 * Softest dry compound with a set in the garage expected to last `laps` laps (given the current per-lap wear), avoiding
 * `exclude`; if none does, the one that lasts longest.
 */
export function chooseDryCompound(
  car: CarEntry,
  track: BuiltTrack,
  laps: number,
  exclude: readonly TireCompound[] = [],
): TireCompound {
  const current = car.phys.tire.compound;
  const base = isDry(current)
    ? wearPerLap(car, track) / COMPOUND_PARAMS[current].wearRate
    : WEAR_PER_METER.soft * track.length / COMPOUND_PARAMS.soft.wearRate;
  const stocked = DRY_COMPOUNDS.filter((c) => car.race.sets === null || freshestSet(car, c) !== null);
  const options = stocked.filter((c) => !exclude.includes(c));
  let longest: TireCompound = 'hard';
  let most = -Infinity;
  for (const c of options.length > 0 ? options : stocked) {
    const rate = base * COMPOUND_PARAMS[c].wearRate;
    const lasts = rate > 0 ? (PIT_WEAR - newWear(car, c)) / rate : Infinity;
    if (lasts >= laps + 0.5) return c;
    if (lasts > most) {
      most = lasts;
      longest = c;
    }
  }
  return longest;
}

/** Wear of the set a stop now would fit. */
const newWear = (car: CarEntry, compound: TireCompound): number => freshestSet(car, compound)?.wear ?? 0;

// ───────────────────────────── race-time model (C1) ─────────────────────────────

/** Relative lap time on a dry compound at a wear level (1 = fresh softs). */
export function tyreLapFactor(compound: TireCompound, wear: number): number {
  return 1 + GRIP_SENSITIVITY * (1 - COMPOUND_PARAMS[compound].dryGrip * wearGrip(wear));
}

export interface PlanInput {
  /** laps still to drive after the current one */
  laps: number;
  /** lap time (s) on fresh softs */
  base: number;
  /** current (dry) compound and its wear at the end of the current lap */
  compound: TireCompound;
  wear: number;
  /** wear a lap of a set with wearRate 1 (each compound: × COMPOUND_PARAMS wearRate) */
  rate: number;
  /** time lost by a stop (s), and by one at the end of the current lap (SC / VSC, queueing; default pitLoss) */
  pitLoss: number;
  nowLoss?: number;
  /** mandatory different-compound stop still open: the plan must fit a dry compound not in `used` */
  mandatory: boolean;
  used: readonly TireCompound[];
  /**
   * laps after the current one the current set may run: as far as the fuel in the tank (an endurance race) or the
   * circuit's limit on a set allows; laps a full tank lasts (no stint longer); undefined = no limit
   */
  fuelStay?: number;
  tankLaps?: number;
  /** dry sets in the garage; undefined = new ones of every compound for every stop */
  sets?: readonly PlanSet[];
}

/** A set the plan may fit: its wear and the laps the circuit still allows it (undefined = no limit). */
export interface PlanSet {
  compound: TireCompound;
  wear: number;
  laps?: number;
}

export interface RacePlan {
  /** remaining race time (s) after the current lap: stints + stops */
  cost: number;
  /** laps the current set still runs after this one before the first stop (all laps left: no stop) */
  stay: number;
  /** compounds fitted at the stops, in order (empty: no stop), and the laps run on each */
  stints: TireCompound[];
  stintLaps: number[];
}

export interface PlanResult extends StintPlans {
  /** the same for exactly n stops (index n; none where no such plan exists) */
  byStops: (StintPlans | undefined)[];
}

export interface StintPlans {
  best: RacePlan | null;
  /** best plan stopping at the end of the current lap / best plan stopping later or not at all */
  now: RacePlan | null;
  later: RacePlan | null;
  /** best cost for each number of laps the current set still runs (Infinity: no plan) */
  byStay: number[];
}

/** Prefix sums of a stint's lap times [0, lap 1, laps 1–2, …] for `laps` laps from `wear` at `rate` a lap. */
function stintTimes(base: number, compound: TireCompound, wear: number, rate: number, laps: number): Float64Array {
  const out = new Float64Array(laps + 1);
  for (let j = 1; j <= laps; j++) out[j] = out[j - 1] + base * tyreLapFactor(compound, wear + rate * (j - 0.5));
  return out;
}

/** Laps a set at `wear` may still run at `rate` a lap without passing `limit` (-1: already past it). */
function lapsTo(wear: number, rate: number, limit: number): number {
  if (wear > limit) return -1;
  return rate > 0 ? Math.floor((limit - wear) / rate + 1e-9) : Infinity;
}

/** a beats b: quicker; on a tie the later first stop, then fewer stops */
function beats(cost: number, stay: number, stops: number, b: RacePlan | null): boolean {
  if (!b) return true;
  if (cost < b.cost - 1e-9) return true;
  if (cost > b.cost + 1e-9) return false;
  return stay > b.stay || (stay === b.stay && stops < b.stints.length);
}

/** One stint after a stop: the set (index in the plan's sets) and its laps. */
interface Stint {
  set: number;
  laps: number;
}

/**
 * C1: remaining race time after the current lap for every plan of no stop up to MAX_STOPS stops on the sets in the garage,
 * the first stop after any number of laps on the current set: a lap costs base × tyreLapFactor at its mid-lap wear, a stop
 * pitLoss. A set that stops runs at most to PIT_WEAR, the last stint to FINISH_WEAR (both short of CLIFF_WEAR — the
 * backstop rules' limits); with the mandatory stop open a compound not yet used must be fitted.
 *
 * Which sets, and how many laps on each, is a knapsack: every set is taken at most once. The order of the stints does not
 * change the time, so the set run past PIT_WEAR goes last and the others go softest first.
 */
export function planRace(input: PlanInput): PlanResult {
  const n = Math.max(0, Math.floor(fin(input.laps, 0)));
  const none = (): StintPlans => ({ best: null, now: null, later: null, byStay: new Array<number>(n + 1).fill(Infinity) });
  const res: PlanResult = { ...none(), byStops: [] };
  const base = fin(input.base, 0);
  if (!(base > 0) || !isDry(input.compound)) return res;
  const unit = Math.max(0, fin(input.rate, 0));
  const rateOf = (c: TireCompound): number => unit * COMPOUND_PARAMS[c].wearRate;
  const w0 = clamp01(fin(input.wear, 0));
  const rc = rateOf(input.compound);
  const loss = Math.max(0, fin(input.pitLoss, DEFAULT_PIT_LOSS));
  const lossNow = Math.max(0, fin(input.nowLoss ?? loss, loss));
  const cur = stintTimes(base, input.compound, w0, rc, n);
  const fuelStay = input.fuelStay ?? Infinity;
  const tankLaps = input.tankLaps ?? Infinity;

  const offer = (cost: number, stay: number, picks: () => Stint[], stops: number): void => {
    let made: RacePlan | null = null;
    const now = stay === 0 && stops > 0;
    for (const r of [res, (res.byStops[stops] ??= none())]) {
      if (cost < r.byStay[stay]) r.byStay[stay] = cost;
      const winBest = beats(cost, stay, stops, r.best);
      const winSlot = beats(cost, stay, stops, now ? r.now : r.later);
      if (!winBest && !winSlot) continue;
      if (!made) {
        const order = picks();
        made = { cost, stay, stints: order.map((x) => sets[x.set].compound), stintLaps: order.map((x) => x.laps) };
      }
      if (winBest) r.best = made;
      if (winSlot) {
        if (now) r.now = made;
        else r.later = made;
      }
    }
  };

  // (stints no longer than a tank may need more stops than MAX_STOPS)
  const maxStops = Math.min(n, Math.max(MAX_STOPS, Math.ceil(n / tankLaps) + 1));
  const sets: readonly PlanSet[] = [...(input.sets ?? DRY_COMPOUNDS.flatMap((compound) => new Array<PlanSet>(maxStops).fill({ compound, wear: 0 })))].sort(
    (a, b) => DRY_COMPOUNDS.indexOf(a.compound) - DRY_COMPOUNDS.indexOf(b.compound) || a.wear - b.wear,
  );

  if (!input.mandatory && lapsTo(w0, rc, FINISH_WEAR) >= n && fuelStay >= n) offer(cur[n], n, () => [], 0);
  const maxStay = Math.min(n - 1, Math.max(0, Math.min(lapsTo(w0, rc, PIT_WEAR), fuelStay)));
  if (maxStops < 1 || sets.length === 0) return res;

  // quickest[s][q][r]: r laps in s stints on some of the sets seen so far. q bit 0: one of them is a compound not used
  // yet; bit 1: one runs past PIT_WEAR (only the last stint may). from[i] remembers, for each set, the laps it took there
  // and the q before it (laps × 4 + q; 0: not taken)
  const width = n + 1;
  const at = (s: number, q: number, r: number): number => (s * 4 + q) * width + r;
  const quickest = new Float64Array(at(maxStops + 1, 0, 0)).fill(Infinity);
  quickest[at(0, 0, 0)] = 0;
  const from: Int32Array[] = [];
  const reach: { stop: number; end: number }[] = [];
  sets.forEach((set, i) => {
    const rate = rateOf(set.compound);
    const most = Math.min(tankLaps, set.laps ?? Infinity);
    const end = Math.min(n, lapsTo(set.wear, rate, FINISH_WEAR), most);
    const stop = Math.min(end, lapsTo(set.wear, rate, PIT_WEAR));
    reach.push({ stop, end });
    const taken = new Int32Array(quickest.length);
    from.push(taken);
    if (end < 1) return;
    const times = stintTimes(base, set.compound, set.wear, rate, end);
    const isNew = !input.mandatory || !input.used.includes(set.compound) ? 1 : 0;
    // (most stints first: what this set improves is not read again for the same set)
    for (let s = Math.min(maxStops, i + 1); s >= 1; s--) {
      for (let q = 0; q < 4; q++) {
        for (let m = 1; m <= end; m++) {
          const long = m > stop ? 2 : 0;
          if (long & q) break;
          const read = at(s - 1, q, -m);
          const write = at(s, q | isNew | long, 0);
          const t = times[m];
          for (let r = m + s - 1; r <= n; r++) {
            const cost = quickest[read + r] + t;
            if (cost < quickest[write + r]) {
              quickest[write + r] = cost;
              taken[write + r] = m * 4 + q;
            }
          }
        }
      }
    }
  });

  const picksOf = (stops: number, bits: number, laps: number): Stint[] => {
    const out: Stint[] = [];
    let s = stops;
    let q = bits;
    let r = laps;
    for (let i = sets.length - 1; i >= 0 && s > 0; i--) {
      const x = from[i][at(s, q, r)];
      if (x === 0) continue;
      out.push({ set: i, laps: x >> 2 });
      s--;
      q = x & 3;
      r -= x >> 2;
    }
    const long = (x: Stint): number => (x.laps > reach[x.set].stop ? 1 : 0);
    const softness = (x: Stint): number => DRY_COMPOUNDS.indexOf(sets[x.set].compound);
    return out.sort((a, b) => long(a) - long(b) || softness(a) - softness(b) || a.set - b.set);
  };
  for (let s = 1; s <= maxStops; s++) {
    for (let k = 0; k <= maxStay; k++) {
      for (let q = input.mandatory ? 1 : 0; q < 4; q += input.mandatory ? 2 : 1) {
        const tail = quickest[at(s, q, n - k)];
        if (tail < Infinity) offer(cur[k] + (k === 0 ? lossNow : loss) + (s - 1) * loss + tail, k, () => picksOf(s, q, n - k), s);
      }
    }
  }
  return res;
}

/** The model wants the stop at the end of this lap. */
const stopsNow = (r: StintPlans): boolean => r.now !== null && (r.later === null || r.now.cost < r.later.cost);

// ───────────────────────────── decision ─────────────────────────────

export interface StrategyContext {
  /** dry compounds this car has used so far (race runtime bookkeeping) */
  usedCompounds: readonly TireCompound[];
  /** mandatory-stop rule applies to this car right now */
  mandatoryOpen: boolean;
  /** green-flag pit-stop loss (s) on this track (race/pitlane estimatePitLoss) */
  pitLoss?: number;
  /** share of that loss a stop right now costs (< 1 under a safety car / VSC; race/pitlane pitLossFactor) */
  lossFactor?: number;
  /** the mandatory-stop rule is still open for another car (must a rival stop too) */
  mandatoryFor?: (car: CarEntry) => boolean;
}

interface Call {
  compound: TireCompound;
  reason: AIPitCall;
}

interface Evaluation {
  call: Call | null;
  /** race-time model (dry races; null when not run) */
  plan: StintPlans | null;
  /** current set: wear a lap and wear at the end of this lap */
  rate: number;
  wearEnd: number;
  /** staying out on an overcut */
  overcut: boolean;
}

/** Expected flying lap (s) of a car on fresh softs: the AI estimate (a human's best lap when known). */
function basePace(car: CarEntry, track: BuiltTrack): number {
  if (car.playerIndex !== -1 && car.timing.bestLap !== null && car.timing.bestLap > 0) return car.timing.bestLap;
  return car.ai.paceTime > 0 ? car.ai.paceTime : track.referenceLapTime;
}

/** The car `offset` places ahead (-1) / behind (+1) in the classification, on the same lap. */
function neighbour(world: WorldState, car: CarEntry, offset: -1 | 1): CarEntry | null {
  const order = world.race.order;
  const i = order.indexOf(car.id);
  const o = i >= 0 ? world.cars[order[i + offset]] : undefined;
  return o && o.status !== 'retired' && o.timing.lapsDown === car.timing.lapsDown ? o : null;
}

/** A stop requested or under way. A player's that is over is not: the car may stand in the box for as long as its driver likes. */
const stopping = (o: CarEntry): boolean =>
  o.pit.requested || (o.pit.phase !== 'none' && !(o.playerIndex >= 0 && o.pit.phase === 'lane' && o.race.pitStopTotal > 0));

/** Stops made, counting one requested or under way. */
const stopsOf = (o: CarEntry): number => o.pit.stops + (stopping(o) ? 1 : 0);

/** Compound a car that is stopping (or just stopped) leaves on. */
const newSet = (o: CarEntry): TireCompound => (o.pit.requested || o.pit.phase !== 'none' ? o.pit.nextCompound : o.phys.tire.compound);

const teammateBusy = (world: WorldState, car: CarEntry): boolean =>
  world.cars.some((o) => o !== car && o.teamId === car.teamId && stopping(o));

/** Time (s) a `fresh` set (from `freshWear`) gains over the worn `old` one in the next UNDERCUT_LAPS laps. */
function freshGain(base: number, old: TireCompound, oldWear: number, oldRate: number, fresh: TireCompound, freshWear: number, freshRate: number): number {
  let gain = 0;
  for (let j = 1; j <= UNDERCUT_LAPS; j++) {
    gain += base * (tyreLapFactor(old, oldWear + oldRate * (j - 0.5)) - tyreLapFactor(fresh, freshWear + freshRate * (j - 0.5)));
  }
  return gain;
}

/** Time (s) a car drives the next `laps` laps on its current set at its own pace. */
function lapsOnSet(o: CarEntry, track: BuiltTrack, laps: number): number {
  return stintTimes(basePace(o, track), o.phys.tire.compound, o.phys.tire.wear, wearPerLap(o, track), laps)[laps];
}

/**
 * Time (s) the traffic where a stop now comes back out costs over the next UNDERCUT_LAPS laps on a set that would run
 * them in `free` s: we rejoin `loss` s back, held FOLLOW s behind each car then ahead of us (not boxing itself).
 */
function rejoinDelay(world: WorldState, car: CarEntry, track: BuiltTrack, loss: number, free: number): number {
  const order = world.race.order;
  const from = order.indexOf(car.id);
  if (from < 0) return 0;
  let end = free;
  let behind = 0;
  for (let i = from + 1; i < order.length; i++) {
    const o = world.cars[order[i]];
    behind += fin(o.timing.interval, Infinity);
    if (!(behind < loss)) break;
    if (o.status !== 'running' || o.pit.requested || o.pit.phase !== 'none') continue;
    end = Math.max(end, lapsOnSet(o, track, UNDERCUT_LAPS) - (loss - behind) + FOLLOW);
  }
  return end - free;
}

/** Laps a race car still drives after the current one, by its own count: a lapped car takes the flag lapsDown laps early. */
function lapsAfter(world: WorldState, car: CarEntry): number {
  return Math.max(0, world.session.totalLaps - car.timing.lapsDown - car.timing.lapsCompleted - 1);
}

/** A rival still has to stop: the mandatory stop, or its set will not reach the flag. */
function mustStop(world: WorldState, o: CarEntry, track: BuiltTrack, ctx: StrategyContext): boolean {
  if (ctx.mandatoryFor?.(o)) return true;
  const left = lapsAfter(world, o) + 1;
  return o.phys.tire.wear + wearPerLap(o, track) * left > FINISH_WEAR;
}

/** Wetness predicted over the lap after a stop now (from the pit exit ≈ the entry + the pit loss). */
function wetWindow(world: WorldState, car: CarEntry, toEntry: number, lapTime: number, loss: number): number[] {
  const t0 = toEntry / Math.max(20, car.phys.speed) + loss;
  const out: number[] = [];
  for (let i = 0; i < WINDOW_SAMPLES; i++) out.push(predictWetness(world.weather, world.time, t0 + (lapTime * i) / (WINDOW_SAMPLES - 1)));
  return out;
}

/**
 * Compound for a weather stop: the most grip over the lap after it among `cands`, leaving out one that the wetness at
 * the end of that lap would already call to change (the quickest anyway if none qualifies).
 */
function weatherPick(cands: readonly TireCompound[], ws: readonly number[]): TireCompound {
  const end = ws[ws.length - 1] ?? 0;
  let any = cands[0];
  let anyGrip = -Infinity;
  let suited: TireCompound | null = null;
  let suitedGrip = -Infinity;
  for (const c of cands) {
    let g = 0;
    for (const w of ws) g += wetGrip(c, w);
    if (g > anyGrip) {
      anyGrip = g;
      any = c;
    }
    if (weatherCompound(c, end) === null && g > suitedGrip) {
      suitedGrip = g;
      suited = c;
    }
  }
  return suited ?? any;
}

/** weatherCall: rain tyres are due soon after a stop now — no dry stop this lap (the backstops still may). */
const HOLD_DRY = 'holdDry';

/**
 * Weather (C4): a Call, null (hold: no stop this lap), HOLD_DRY (on slicks: no dry stop, the track crosses to rain tyres
 * within RAIN_HOLD_LAPS laps of the pit exit) or undefined (not a weather matter: the dry strategy decides). The
 * debounced crossover picks the compound from the predicted wetness; on slicks the forecast brings rain tyres a lap
 * early; on rain tyres a drying track within DRYING_LAPS laps means no new rain tyre.
 */
function weatherCall(
  world: WorldState,
  car: CarEntry,
  track: BuiltTrack,
  ctx: StrategyContext,
  want: 'inter' | 'wet' | 'dry' | null,
  after: number,
  toEntry: number,
  loss: number,
): Call | null | undefined | typeof HOLD_DRY {
  const w = world.weather;
  const cur = car.phys.tire.compound;
  const dry = isDry(cur);
  const now = world.time;
  const rainAhead = rainy(w.kind) || w.forecast.some((f) => rainy(f.kind) && f.time - now <= FORECAST_RAIN);
  if (dry && !want && !rainAhead && !(w.wetness > 0)) return undefined;
  const lap = basePace(car, track);
  const debounced = want !== null && car.ai.weatherTimer >= WEATHER_DEBOUNCE;
  const dryPick = (): TireCompound => chooseDryCompound(car, track, after, ctx.mandatoryOpen ? ctx.usedCompounds : []);
  if (debounced) {
    if (!dry && want !== 'dry' && predictWetness(w, now, DRYING_LAPS * lap) < DRY_WETNESS) return null;
    const ws = wetWindow(world, car, toEntry, lap, loss);
    const c = weatherPick(['inter', 'wet', dry ? cur : dryPick()], ws);
    if (c === cur || (dry && isDry(c))) return dry ? undefined : null;
    return { compound: c, reason: 'weather' };
  }
  if (dry && rainAhead) {
    const ws = wetWindow(world, car, toEntry, lap, loss);
    if (ws[0] >= NEAR_CROSSOVER) {
      const c = weatherPick(['inter', 'wet', cur], ws);
      if (!isDry(c)) return { compound: c, reason: 'forecast' };
    }
    // a new slick set now would be changed for rain tyres again at once
    const exit = toEntry / Math.max(20, car.phys.speed) + loss;
    for (let i = 0; i <= RAIN_HOLD_LAPS * 2; i++) {
      if (weatherCompound(cur, predictWetness(w, now, exit + (lap * i) / 2)) !== null) return HOLD_DRY;
    }
  }
  return dry ? undefined : null;
}

/**
 * Overcut (C2): the car ahead has just pitted (or is boxing this lap) — laps (0–OVERCUT_MAX) to stay out while clean
 * air and our old set are worth it.
 */
function overcutLaps(world: WorldState, car: CarEntry, track: BuiltTrack, plan: StintPlans, ev: Evaluation, base: number): number {
  const ai = car.ai;
  const rival = ai.aheadId >= 0 ? world.cars[ai.aheadId] : undefined;
  if (!rival || !plan.now || ai.aheadGap > OVERCUT_GAP || stopsOf(rival) <= ai.aheadStops) return 0;
  if (!cleanAir(world, car)) return 0;
  const theirs = newSet(rival);
  if (!isDry(theirs)) return 0;
  const ours = base * tyreLapFactor(car.phys.tire.compound, ev.wearEnd + ev.rate * 0.5);
  const outLap = basePace(rival, track) * tyreLapFactor(theirs, 0) + OUTLAP_WARMUP[theirs];
  if (ours > outLap) return 0;
  // the longest stay out that the model prices within the slack (a plan's cost is lumpy: one lap more can force an
  // extra stop where two laps more do not)
  let d = 0;
  for (let k = 1; k <= OVERCUT_MAX; k++) if ((plan.byStay[k] ?? Infinity) - plan.now.cost <= OVERCUT_SLACK * k) d = k;
  return d;
}

/** No car within CLEAN_AIR s ahead on the road (cars boxing this lap do not count). */
function cleanAir(world: WorldState, car: CarEntry): boolean {
  let gap = fin(car.timing.interval, Infinity);
  let o = neighbour(world, car, -1);
  while (o && (o.pit.requested || o.pit.phase !== 'none')) {
    gap += fin(o.timing.interval, Infinity);
    o = neighbour(world, o, -1);
  }
  return o === null || !(gap > 0) || gap > CLEAN_AIR;
}

/**
 * A rival's dummy box call (race/pitWall.ts) right ahead or behind: whether this car goes in with it, less likely with
 * every one that driver has made. (A draw only while one is on, so other races keep their random stream.)
 */
function fallsForBluff(world: WorldState, car: CarEntry): boolean {
  const { reach, chance } = RULEBOOK.plans.bluff.value;
  for (const side of [-1, 1] as const) {
    const o = neighbour(world, car, side);
    const gap = side < 0 ? car.timing.interval : (o?.timing.interval ?? 0);
    if (!o?.race.bluff || o.teamId === car.teamId || !(gap > 0) || gap > reach) continue;
    if (nextRandom(car.ai.rng) >= chance / o.race.bluffs) continue;
    o.race.bluff.fell = car.id;
    return true;
  }
  return false;
}

/** What the race-time model needs to know about a car on slicks, from the end of this lap on. */
function planInput(world: WorldState, car: CarEntry, track: BuiltTrack, ctx: StrategyContext, after: number, toEntry: number): PlanInput {
  const { tire } = car.phys;
  const rate = wearPerLap(car, track);
  return {
    laps: after,
    base: basePace(car, track),
    compound: tire.compound,
    wear: tire.wear + rate * clamp01(toEntry / Math.max(1, track.length)),
    rate: rate / COMPOUND_PARAMS[tire.compound].wearRate,
    pitLoss: Math.max(0, fin(ctx.pitLoss ?? DEFAULT_PIT_LOSS, DEFAULT_PIT_LOSS)),
    mandatory: ctx.mandatoryOpen,
    used: ctx.usedCompounds,
    ...stintLimits(world, car, track, toEntry),
  };
}

/** Bring a car's plans A, B and C up to date (plans.ts); returns the model's result behind the one it runs. */
function review(world: WorldState, car: CarEntry, track: BuiltTrack, ctx: StrategyContext, input: PlanInput, all: PlanResult): StintPlans {
  const r = car.race;
  const { plans, behind } = reviewPlans(r.plans, all, {
    lap: Math.max(1, car.timing.lap),
    after: input.laps,
    total: world.session.totalLaps,
    without: (c) => {
      const sets = input.sets ?? DRY_COMPOUNDS.flatMap((compound) => new Array<PlanSet>(MAX_STOPS).fill({ compound, wear: 0 }));
      return planRace({ ...input, sets: sets.filter((set) => set.compound !== c) });
    },
    lasting: (laps) => chooseDryCompound(car, track, laps, ctx.mandatoryOpen ? ctx.usedCompounds : []),
  });
  r.plans = plans;
  return behind[r.plan] ?? behind.A ?? all;
}

/**
 * The plans of a car that is not deciding a stop of its own: on the grid (every car), and a player's once a lap. On rain
 * tyres there are none: the weather decides.
 */
export function updatePlans(world: WorldState, car: CarEntry, track: BuiltTrack, ctx: StrategyContext): void {
  const after = lapsAfter(world, car);
  if (!isDry(car.phys.tire.compound) || after < 1) {
    car.race.plans = [];
    return;
  }
  const input = planInput(world, car, track, ctx, after, forwardDistance(track, car.phys.s, track.pit.entry));
  review(world, car, track, ctx, input, planRace(input));
}

/** C1–C3 in a dry race (and damage in any session): the call, with the model kept for the pace mode. */
function evaluate(
  world: WorldState,
  car: CarEntry,
  track: BuiltTrack,
  ctx: StrategyContext,
  want: 'inter' | 'wet' | 'dry' | null,
  after: number,
  toEntry: number,
): Evaluation {
  const ai = car.ai;
  const p = car.phys;
  const cur = p.tire.compound;
  const rate = wearPerLap(car, track);
  const ev: Evaluation = { call: null, plan: null, rate, wearEnd: p.tire.wear + rate * clamp01(toEntry / Math.max(1, track.length)), overcut: false };
  const loss = Math.max(0, fin(ctx.pitLoss ?? DEFAULT_PIT_LOSS, DEFAULT_PIT_LOSS));
  const stop = (compound: TireCompound, reason: AIPitCall): Evaluation => {
    ev.call = { compound, reason };
    return ev;
  };

  const weather = weatherCall(world, car, track, ctx, want, after, toEntry, loss);
  // rain tyres due soon after a stop now: only the backstops (damage, wear, mandatory) may stop on slicks
  const rainHold = weather === HOLD_DRY;
  if (weather !== undefined && weather !== HOLD_DRY) {
    ev.call = weather;
    return ev;
  }
  if (!isDry(cur)) {
    car.race.plans = [];
    return ev;
  }
  const exclude = ctx.mandatoryOpen ? ctx.usedCompounds : [];
  // the repair stop also serves the mandatory stop (a compound not used yet); a badly bent suspension is straightened
  // at the stop too (partly: race/pitlane.ts)
  const repairDue = p.damage.frontWing > 0.4 || p.damage.suspension > DAMAGE_STOP_SUSPENSION;
  if (repairDue && after >= 2) return stop(chooseDryCompound(car, track, after, exclude), 'damage');
  if (world.config.kind !== 'race') return ev;

  const busy = teammateBusy(world, car);
  // queueing behind the team-mate in the shared box
  const input: PlanInput = { ...planInput(world, car, track, ctx, after, toEntry), nowLoss: loss + (busy ? QUEUE_LOSS : 0) };
  const { base } = input;
  const all = planRace(input);
  // the plan the car runs (A, B or C): the planned stop is the model's answer for its number of stops
  const plan = all.best ? review(world, car, track, ctx, input, all) : all;
  const gamble = all.best && car.race.plan === 'C' ? car.race.plans.find((x) => x.id === 'C') : undefined;
  if (!all.best) car.race.plans = [];
  ev.plan = plan;
  ai.planStops = plan.best ? plan.best.stints.length : -1;
  ai.planStay = plan.best && plan.best.stints.length > 0 ? plan.best.stay : -1;
  const pick = (r: StintPlans): TireCompound => r.now?.stints[0] ?? chooseDryCompound(car, track, after, exclude);

  // backstops of the fixed rules: never into the cliff (the wear at the flag counted from the end of this lap, as
  // planRace counts it); the mandatory stop with two laps to go at the latest
  const wear = p.tire.wear;
  if (ev.wearEnd + rate * after > FINISH_WEAR && wear + rate > PIT_WEAR) {
    if (busy && wear + rate < CLIFF_WEAR) return ev;
    return stop(pick(plan), 'wear');
  }
  // a lapped car may take the flag a lap early again (its own count shrinks): by half distance at the latest; the same
  // when the model has no plan at all
  const half = car.timing.lapsCompleted >= world.session.totalLaps / 2;
  if (ctx.mandatoryOpen && (after <= 2 || (half && (car.timing.lapsDown > 0 || !plan.best)))) {
    // this stop has to be the one on a compound not used yet
    const c = pick(plan);
    return stop(ctx.usedCompounds.includes(c) ? chooseDryCompound(car, track, after, exclude) : c, 'mandatory');
  }
  if (rainHold) return ev;

  // C3: under a (virtual) safety car the model again with the cheaper stop
  const factor = clamp(fin(ctx.lossFactor ?? 1, 1), 0, 1);
  if (factor < 1) {
    const worn = wear > NEUTRAL_MIN_WEAR;
    if (!plan.best) {
      // no plan (sets that wear too quickly even for MAX_STOPS): the earlier fixed rule
      return worn && after >= NEUTRAL_MIN_LAPS ? stop(chooseDryCompound(car, track, after, exclude), 'neutral') : ev;
    }
    // the lower bound: a stop the race needs anyway on a worn set or within NEUTRAL_SOON laps; an extra one on a worn
    // set with NEUTRAL_MIN_LAPS laps left — a fresh set is not thrown away on a wear rate that is still settling
    const needed = plan.best.stints.length > 0;
    // (plan C has waited for just this)
    const soon = needed && (plan.best.stay <= NEUTRAL_SOON || (gamble !== undefined && wear > GAMBLE_MIN_WEAR));
    if (!(worn && (needed || after >= NEUTRAL_MIN_LAPS)) && !soon) return ev;
    const cheap = planRace({ ...input, nowLoss: loss * factor + (busy ? QUEUE_LOSS : 0) });
    if (stopsNow(cheap)) return stop(pick(cheap), 'neutral');
    // stacked behind the team-mate it does not pay — unless the tyres are gone
    if (busy && wear > BAD_WEAR) {
      const alone = planRace({ ...input, nowLoss: loss * factor });
      if (stopsNow(alone)) return stop(pick(alone), 'neutral');
    }
    return ev;
  }

  // plan C stays out for a safety car, whoever stops around it, until its late stop is due
  if (gamble) {
    const due = gamble.stops[0];
    return due && car.timing.lap >= due.to ? stop(due.compound, 'plan') : ev;
  }

  // C2 overcut: staying out after the car ahead pitted
  if (ai.overcutLaps > 0) {
    ai.overcutLaps--;
    if (plan.byStay[1] !== undefined && plan.byStay[1] < Infinity && cleanAir(world, car)) {
      ev.overcut = true;
      return ev;
    }
    ai.overcutLaps = 0;
  }
  if (stopsNow(plan)) {
    const d = overcutLaps(world, car, track, plan, ev, base);
    if (d > 0) {
      ai.overcutLaps = d - 1;
      ai.overcuts++;
      ev.overcut = true;
      return ev;
    }
    return stop(pick(plan), 'plan');
  }
  // a stop off the plan may change how many follow it: the best of them all counts
  if (!all.now || !plan.best || plan.best.stints.length === 0) return ev;
  const extra = all.now.cost - plan.best.cost;
  const next = all.now.stints[0];
  const nextRate = input.rate * COMPOUND_PARAMS[next].wearRate;
  const nextWear = newWear(car, next);

  // C2 undercut: the car ahead within reach, or holding us up (a lap within UNDERCUT_GAP[0] s of it, and its lap slower
  // than ours by `lost`, more than HELD_EDGE), on a set as old as ours, and it has to stop too
  const a = neighbour(world, car, -1);
  const gap = car.timing.interval;
  const near = a !== null && ai.aheadId === a.id && ai.aheadGap < UNDERCUT_GAP[0] && gap < UNDERCUT_GAP[0];
  const lapA = a && near ? lapsOnSet(a, track, 1) : 0;
  const lost = lapA > 0 ? Math.max(0, lapA - lapsOnSet(car, track, 1)) : 0;
  if (a && a.status === 'running' && a.pit.phase === 'none' && !a.pit.requested && (gap >= UNDERCUT_GAP[0] || lost > HELD_EDGE * lapA) && gap <= UNDERCUT_GAP[1]) {
    const t = a.phys.tire;
    if (isDry(t.compound) && wear >= t.wear - SIMILAR_WEAR && mustStop(world, a, track, ctx)) {
      // a stop into clean air also wins back on it the time lost a lap behind it, until it stops
      const fresh = stintTimes(base, next, nextWear, nextRate, UNDERCUT_LAPS)[UNDERCUT_LAPS];
      const gain =
        freshGain(base, t.compound, t.wear, wearPerLap(a, track), next, nextWear, nextRate) + lost * UNDERCUT_LAPS - rejoinDelay(world, car, track, input.nowLoss ?? loss, fresh);
      if (gain - extra > gap + UNDERCUT_MARGIN) return stop(next, 'undercut');
    }
  }
  // C2 cover: the car behind has just pitted and its fresh set would take the place (if it has not already: still
  // behind us now)
  const b = ai.behindId >= 0 ? world.cars[ai.behindId] : undefined;
  const stillBehind = b !== undefined && b.timing.position > car.timing.position && b.timing.lapsDown === car.timing.lapsDown;
  if (b && stillBehind && ai.behindGap <= COVER_GAP && stopsOf(b) > ai.behindStops && extra <= COVER_SLACK) {
    const theirs = newSet(b);
    if (isDry(theirs)) {
      const threat = freshGain(base, cur, ev.wearEnd, ev.rate, theirs, b.phys.tire.wear, input.rate * COMPOUND_PARAMS[theirs].wearRate);
      if (threat > ai.behindGap) return stop(next, 'cover');
    }
  }
  if (extra <= RULEBOOK.plans.bluff.value.slack && fallsForBluff(world, car)) return stop(next, 'bluff');
  return ev;
}

/** The fuel left is short of the measured burn (× `factor`) to the flag. */
function fuelShort(world: WorldState, car: CarEntry, track: BuiltTrack, after: number, factor: number): boolean {
  const ai = car.ai;
  if (!world.config.rules.fuel || !(ai.fuelPerLap > 0)) return false;
  const left = after + forwardDistance(track, car.phys.s, 0) / Math.max(1, track.length);
  return car.phys.fuelKg < ai.fuelPerLap * factor * left * (1 + FUEL_MARGIN);
}

/** Fuel burnt a lap, from the fuel at consecutive green-flag evaluations. */
function measureFuel(world: WorldState, car: CarEntry): void {
  const ai = car.ai;
  const lap = car.timing.lap;
  const green = world.session.control.mode === 'green';
  if (green && ai.fuelMarkLap >= 0 && lap > ai.fuelMarkLap) {
    const burn = (ai.fuelMark - car.phys.fuelKg) / (lap - ai.fuelMarkLap);
    if (burn > 0 && Number.isFinite(burn)) ai.fuelPerLap = ai.fuelPerLap > 0 ? 0.5 * (ai.fuelPerLap + burn) : burn;
  }
  ai.fuelMark = car.phys.fuelKg;
  ai.fuelMarkLap = green ? lap : -1;
}

// ───────────────────────────── fuel (endurance race) ─────────────────────────────

/** Fuel (kg) a lap: the measured burn once known, else BURN_FACTOR × the car's nominal use. */
function burnPerLap(car: CarEntry, track: BuiltTrack): number {
  return car.ai.fuelPerLap > 0 ? car.ai.fuelPerLap : (fuelPerKm(car.spec) * track.length * BURN_FACTOR) / 1000;
}

/** Laps `kg` of fuel lasts at `burn` a lap, less the fill's margins (race/endurance.ts fuelFor). */
const lapsOn = (kg: number, burn: number): number => (kg - FILL_RESERVE_LAPS * burn) / (burn * (1 + FILL_MARGIN));

/**
 * Endurance race: the race-time model's fuel limits. The current set stays out only as long as the fuel in the tank
 * reaches a pit entry, and no stint runs longer than a full tank (no limits in any other race).
 */
function fuelLimits(world: WorldState, car: CarEntry, track: BuiltTrack, toEntry: number): Pick<PlanInput, 'fuelStay' | 'tankLaps'> {
  if (!world.session.endurance) return {};
  const burn = burnPerLap(car, track);
  return {
    fuelStay: Math.floor(lapsOn(car.phys.fuelKg, burn) - toEntry / Math.max(1, track.length)),
    tankLaps: Math.floor(lapsOn(fuelTank(car.spec, track), burn)),
  };
}

/** What ends a stint besides wear: the fuel in an endurance race, a circuit's lap limit on a set; and the sets to choose from. */
function stintLimits(world: WorldState, car: CarEntry, track: BuiltTrack, toEntry: number): Pick<PlanInput, 'fuelStay' | 'tankLaps' | 'sets'> {
  const fuel = fuelLimits(world, car, track, toEntry);
  const left = (laps: number): number => setLapsLeft(world.config, laps);
  return {
    fuelStay: Math.min(fuel.fuelStay ?? Infinity, left(car.phys.tire.laps + 1)),
    tankLaps: fuel.tankLaps,
    sets: car.race.sets?.filter((set) => isDry(set.compound)).map((set) => ({ ...set, laps: left(set.laps) })),
  };
}

/**
 * Endurance race, the fuel backstop for a lap no other rule stopped on (a wet race has no plan; a held stop, a team-mate
 * in the box): the fuel does not reach the pit entry a lap later, so the car boxes now — the plan's set, the rain tyre
 * it runs, or a dry set that lasts.
 */
function fuelCall(world: WorldState, car: CarEntry, track: BuiltTrack, ctx: StrategyContext, ev: Evaluation, after: number, toEntry: number): Call | null {
  const stay = fuelLimits(world, car, track, toEntry).fuelStay;
  if (stay === undefined || stay >= 1) return null;
  const cur = car.phys.tire.compound;
  const compound = !isDry(cur) ? cur : (ev.plan?.now?.stints[0] ?? chooseDryCompound(car, track, after, ctx.mandatoryOpen ? ctx.usedCompounds : []));
  return { compound, reason: 'fuel' };
}

/**
 * Endurance race: the tank (kg) after the stop the strategy called — fuel for the planned next stint, else for the laps
 * to go over the fewest tanks (-1 in any other race: the automatic fill).
 */
function fuelTargetFor(world: WorldState, car: CarEntry, track: BuiltTrack, ev: Evaluation, after: number): number {
  if (!world.session.endurance) return -1;
  return fuelFor(ev.plan?.now?.stintLaps[0] ?? after, burnPerLap(car, track), fuelTank(car.spec, track));
}

/**
 * A3 pace mode for the coming lap: conserve when short of fuel or the set must stretch to its planned stop; push on the
 * in- and out-lap of an undercut / cover, while overcutting and in the last laps when the tyres and fuel allow;
 * otherwise standard (always under a neutralisation). The controller applies push only in clean air.
 */
function paceModeFor(world: WorldState, car: CarEntry, track: BuiltTrack, ev: Evaluation, after: number): AIPaceMode {
  if (world.session.control.mode !== 'green') return 'standard';
  if (car.race.teamOrder?.kind === 'holdUp') return 'hold';
  // (an endurance race refuels instead)
  if (!world.session.endurance && fuelShort(world, car, track, after, 1)) return 'conserve';
  const reason = ev.call?.reason;
  if (reason === 'undercut' || reason === 'cover' || ev.overcut) return 'push';
  if (ev.call) return 'standard';
  const best = ev.plan?.best;
  if (best) {
    const limit = best.stints.length > 0 ? PIT_WEAR : FINISH_WEAR;
    if (ev.wearEnd + ev.rate * best.stay > limit - STRETCH_MARGIN) return 'conserve';
  }
  const w = world.weather.wetness;
  if (!isDry(car.phys.tire.compound) || w > PUSH_WET) return 'standard';
  const finalLaps = Math.min(PUSH_FINAL_LAPS, Math.max(1, Math.floor(world.session.totalLaps * PUSH_FINAL_SHARE)));
  if (after <= finalLaps && ev.wearEnd + ev.rate * PUSH_WEAR * after <= PIT_WEAR && !fuelShort(world, car, track, after, PUSH_FUEL)) {
    return 'push';
  }
  return 'standard';
}

/**
 * C5 team orders to AI cars by themselves (what the pit wall asks of a human, and a human of its team-mate:
 * race/pitWall.ts): let the quicker team-mate right behind by —
 * it has been quicker by TEAM_PACE s a lap at TEAM_LAPS evaluations in a row and runs another strategy, or a car ahead of
 * us is within reach — and in the last laps two AI team-mates in the points hold position.
 */
function teamOrders(world: WorldState, car: CarEntry): void {
  const ai = car.ai;
  if (ai.noRaceLaps > 0) ai.noRaceLaps--;
  if (ai.noRaceLaps <= 0) ai.noRaceFor = -1;
  const mate = world.cars.find((o) => o !== car && o.teamId === car.teamId && o.status !== 'retired');
  if (!mate) {
    ai.teamFaster = 0;
    ai.holdFor = -1;
    return;
  }
  const t = car.timing;
  const m = mate.timing;
  const total = world.session.totalLaps;
  const racing = (o: CarEntry): boolean => o.status === 'running' && o.pit.phase === 'none';
  const sameLap = m.lapsDown === t.lapsDown;
  const gap = m.position === t.position + 1 ? m.interval : m.position === t.position - 1 ? t.interval : Infinity;
  // the order given at the evaluation before the last holdLaps laps
  const holdLaps = Math.min(HOLD_LAPS, Math.floor(total * HOLD_SHARE));
  const late = holdLaps > 0 && total - t.lapsCompleted - 1 <= holdLaps;
  const hold =
    mate.playerIndex === -1 && late && sameLap && racing(car) && racing(mate) && t.position <= POINTS_PLACES && m.position <= POINTS_PLACES && gap > 0 && gap < HOLD_GAP;

  const behind = m.position === t.position + 1 && sameLap && racing(car) && racing(mate) && m.interval > 0 && m.interval <= TEAM_GAP;
  if (behind) {
    const w = world.weather.wetness;
    let mine = estimatedPace(car, w);
    let theirs = estimatedPace(mate, w);
    if (mate.playerIndex !== -1) {
      // a human behind: quicker only on its measured clean laps and by what its car does on its tyres (a fast estimate
      // never makes a slow human look fast; no clean lap yet: no order) — against our best of estimate / clean laps
      const lap = mate.ai.cleanLap;
      theirs = lap > 0 ? Math.max(lap, theirs) : 0;
      if (ai.cleanLap > 0) mine = mine > 0 ? Math.min(mine, ai.cleanLap) : ai.cleanLap;
    }
    // the standing-start lap tells nothing about pace
    const counts = t.lapsCompleted >= TEAM_MIN_LAPS && m.lapsCompleted >= TEAM_MIN_LAPS;
    ai.teamFaster = counts && mine > 0 && theirs > 0 && mine - theirs > TEAM_PACE ? ai.teamFaster + 1 : 0;
    const ahead = neighbour(world, car, -1);
    const chasing = ahead !== null && t.interval > 0 && t.interval < TEAM_CHASE;
    const differs = mate.phys.tire.compound !== car.phys.tire.compound || mate.pit.stops !== car.pit.stops;
    if (ai.teamFaster >= TEAM_LAPS && ai.yieldFor < 0 && (chasing || (differs && !hold))) {
      ai.yieldFor = mate.id;
      ai.yieldTimer = YIELD_TIME;
      ai.teamFaster = 0;
      // once by, it is not raced straight back
      ai.noRaceFor = mate.id;
      ai.noRaceLaps = YIELD_HOLD;
    }
  } else {
    ai.teamFaster = 0;
  }
  ai.holdFor = hold && ai.yieldFor !== mate.id && mate.ai.yieldFor !== car.id ? mate.id : -1;
}

/** The cars around at this evaluation (for the next one: has the one ahead / behind pitted since?). */
function rememberRivals(world: WorldState, car: CarEntry): void {
  const ai = car.ai;
  const a = neighbour(world, car, -1);
  const b = neighbour(world, car, 1);
  ai.aheadId = a ? a.id : -1;
  ai.aheadStops = a ? stopsOf(a) : 0;
  ai.aheadGap = a ? fin(car.timing.interval, Infinity) : Infinity;
  ai.behindId = b ? b.id : -1;
  ai.behindStops = b ? stopsOf(b) : 0;
  ai.behindGap = b ? fin(b.timing.interval, Infinity) : Infinity;
}

/** The moment of the lap the strategy looks at a car: once, 120–700 m before the pit entry. */
function onTheWay(car: CarEntry, track: BuiltTrack): boolean {
  const toEntry = forwardDistance(track, car.phys.s, track.pit.entry);
  if (toEntry > 700 || toEntry < 120 || car.ai.strategyLap === car.timing.lap) return false;
  car.ai.strategyLap = car.timing.lap;
  return true;
}

/** A player's car, once a lap where an AI car decides its stop (true then): the pit wall reviews its plans. */
export function reviewPlayer(world: WorldState, car: CarEntry, track: BuiltTrack, ctx: StrategyContext): boolean {
  if (world.config.kind !== 'race' || world.session.phase !== 'running' || car.status !== 'running' || car.pit.phase !== 'none') return false;
  if (!onTheWay(car, track)) return false;
  updatePlans(world, car, track, ctx);
  return true;
}

/**
 * Decide whether an AI car boxes at the coming pit entry. Returns the compound to fit, or null.
 * Updates the weather debounce every call; the decision (with the pace mode and team orders) happens once per lap,
 * 120–700 m before the entry.
 */
export function decidePitStop(
  world: WorldState,
  car: CarEntry,
  track: BuiltTrack,
  dt: number,
  ctx: StrategyContext,
): TireCompound | null {
  const ai = car.ai;
  const p = car.phys;
  if (car.playerIndex !== -1 || car.status !== 'running' || car.pit.phase !== 'none' || car.pit.requested) return null;
  if (world.config.kind === 'timeTrial' || world.session.phase !== 'running') return null;
  const want = weatherCompound(p.tire.compound, world.weather.wetness);
  ai.weatherTimer = want ? ai.weatherTimer + (Number.isFinite(dt) ? dt : 0) : 0;

  if (!onTheWay(car, track)) return null;
  const toEntry = forwardDistance(track, p.s, track.pit.entry);

  const race = world.config.kind === 'race';
  // laps still to drive after this stop (the current lap ends in the pit lane), by the car's own count
  const after = race ? lapsAfter(world, car) : 99;
  const ev: Evaluation =
    after >= 1 ? evaluate(world, car, track, ctx, want, after, toEntry) : { call: null, plan: null, rate: 0, wearEnd: p.tire.wear, overcut: false };
  if (!ev.call && after >= 1 && setLapsDue(world, car)) {
    const cur = p.tire.compound;
    const compound = isDry(cur) ? chooseDryCompound(car, track, after, ctx.usedCompounds) : cur;
    ev.call = { compound, reason: 'mandatory' };
  }
  if (!ev.call && after >= 1) ev.call = fuelCall(world, car, track, ctx, ev, after, toEntry);
  if (race) {
    measureFuel(world, car);
    ai.paceMode = paceModeFor(world, car, track, ev, Math.max(0, after));
    teamOrders(world, car);
    rememberRivals(world, car);
  }
  if (!ev.call) return null;
  ai.pitCall = ev.call.reason;
  ai.fuelTarget = fuelTargetFor(world, car, track, ev, after);
  return ev.call.compound;
}
