/**
 * Pit plans A, B and C of a car (RULEBOOK.plans.abc): plain data, built from the race-time model (strategy.ts planRace) on
 * the grid and reviewed once a lap with what the tyres have shown. The AI drives by its plan, the briefing and the pit
 * wall show the player's three, and the radio reminds the player of their windows.
 * - A: the quickest race by the model.
 * - B: another number of stops, or (when that costs far too much) the same number on other tyres.
 * - C: the gamble. It stays out past plan A's window: a safety car brings it in as soon as the cheap stop pays, else it
 *   stops late and attacks on newer, softer tyres.
 */
import type { PlanId, TireCompound } from '../core/types';
import type { PlanResult, StintPlans } from './strategy';
import { COMPOUND_INFO } from '../core/defaults';
import { RULEBOOK } from '../data/rulebook';

/** Box at the end of a lap `from`..`to` (race laps, 1-based) for `compound`. */
export interface PlanStop {
  from: number;
  to: number;
  compound: TireCompound;
}

export interface StopPlan {
  id: PlanId;
  /** the stops still to make, in order */
  stops: PlanStop[];
  /** race time (s) the model gives away to the quickest plan */
  loss: number;
  /** plan C: what goes on when a safety car comes out (null: a plan that does not wait for one) */
  chance: TireCompound | null;
  /** plan B on other tyres: the compound it does without (null: it differs by its number of stops) */
  without: TireCompound | null;
}

const { slack: SLACK, reach: REACH, gamble: GAMBLE } = RULEBOOK.plans.abc.value;
/** Plan B may cost this much (s) more than plan A as another number of stops; beyond it, other tyres. */
const OTHER_MAX = 14;
/** Plan A keeps its number of stops unless another one is this much (s) quicker by now. */
const REPLAN = 3;

/** What a review needs besides the model's result. */
export interface PlanReview {
  /** the current lap (1-based) and the laps after it */
  lap: number;
  after: number;
  /** race laps, for the length of a window */
  total: number;
  /** the model again without a compound for the stops */
  without(compound: TireCompound): PlanResult;
  /** the softest set in the garage that reaches the flag over this many laps */
  lasting(laps: number): TireCompound;
}

/** Laps either side of the best one a window reaches at most. */
const reachOf = (total: number): number => Math.max(1, Math.round(total * REACH));

/** The laps around the best stop that cost at most SLACK s more. */
function windowOf(r: StintPlans, o: PlanReview): [number, number] {
  const { stay, cost } = r.best!;
  const reach = reachOf(o.total);
  const near = (k: number): boolean => (r.byStay[k] ?? Infinity) <= cost + SLACK;
  let from = stay;
  let to = stay;
  while (stay - from < reach && near(from - 1)) from--;
  while (to - stay < reach && near(to + 1)) to++;
  return [o.lap + from, o.lap + to];
}

/** The stops of a result: the first one's window from the costs of every lap, the later ones' around their best lap. */
function stopsOf(r: StintPlans, o: PlanReview): PlanStop[] {
  const best = r.best!;
  const out: PlanStop[] = [];
  let at = o.lap + best.stay;
  best.stints.forEach((compound, i) => {
    if (i === 0) {
      const [from, to] = windowOf(r, o);
      out.push({ from, to, compound });
      return;
    }
    at += best.stintLaps[i - 1];
    const from = Math.max(out[i - 1].to + 1, at - reachOf(o.total));
    out.push({ from, to: Math.max(from, Math.min(o.lap + o.after - 1, at + reachOf(o.total))), compound });
  });
  return out;
}

/** A window that is open stays as it was announced, and only ever closes earlier; once missed it is a new one. */
function settle(old: StopPlan | undefined, stops: PlanStop[], lap: number): PlanStop[] {
  const was = old?.stops[0];
  const now = stops[0];
  if (!was || !now || lap < was.from || lap > was.to) return stops;
  return [{ ...now, from: was.from, to: Math.max(lap, Math.min(was.to, now.to)) }, ...stops.slice(1)];
}

/** The result with `count` stops, or the nearest number above it that can be driven. */
function withStops(all: PlanResult, count: number): StintPlans | undefined {
  for (let n = count; n < all.byStops.length; n++) if (all.byStops[n]?.best) return all.byStops[n];
  return undefined;
}

/** Plan B from scratch: another number of stops, else other tyres, else no plan B. */
function other(all: PlanResult, a: StintPlans, o: PlanReview): { r: StintPlans; without: TireCompound | null } | null {
  const stops = a.best!.stints.length;
  let r: StintPlans | null = null;
  all.byStops.forEach((x, n) => {
    if (x?.best && n !== stops && (!r?.best || x.best.cost < r.best.cost)) r = x;
  });
  const found = r as StintPlans | null;
  if (found && (stops === 0 || found.best!.cost - a.best!.cost <= OTHER_MAX)) return { r: found, without: null };
  const first = a.best!.stints[0];
  const tyres = first ? o.without(first).byStops[stops] : undefined;
  if (tyres?.best) return { r: tyres, without: first };
  return found && { r: found, without: null };
}

/**
 * The three plans as they stand now, and the model's result behind each: `old` are the ones of the last review (none:
 * built from scratch). Empty when the model has no plan (rain tyres, the last lap).
 */
export function reviewPlans(old: readonly StopPlan[], all: PlanResult, o: PlanReview): { plans: StopPlan[]; behind: Partial<Record<PlanId, StintPlans>> } {
  if (!all.best) return { plans: [], behind: {} };
  const was = (id: PlanId): StopPlan | undefined => old.find((p) => p.id === id);
  const quickest = all.best.cost;
  const loss = (cost: number): number => Math.max(0, cost - quickest);

  const kept = was('A') && withStops(all, was('A')!.stops.length);
  const a = kept?.best && kept.best.cost <= quickest + REPLAN ? kept : all.byStops[all.best.stints.length]!;
  const aStops = settle(was('A'), stopsOf(a, o), o.lap);
  const plans: StopPlan[] = [{ id: 'A', stops: aStops, loss: loss(a.best!.cost), chance: null, without: null }];
  const behind: Partial<Record<PlanId, StintPlans>> = { A: a };

  const oldB = was('B');
  const again = oldB && (oldB.without && oldB.stops.length > 0 ? o.without(oldB.without).byStops[oldB.stops.length] : withStops(all, oldB.stops.length));
  const b = again?.best ? { r: again, without: oldB!.stops.length > 0 ? oldB!.without : null } : other(all, a, o);
  if (b) {
    plans.push({ id: 'B', stops: settle(oldB, stopsOf(b.r, o), o.lap), loss: loss(b.r.best!.cost), chance: null, without: b.without });
    behind.B = b.r;
  }

  // plan C: plan A's first stop put off as long as the gamble may cost
  const late: PlanStop[] = [];
  let cost = a.best!.cost;
  if (aStops.length > 0) {
    let k = Math.max(0, Math.min(o.after - 1, aStops[0].to - o.lap));
    while ((a.byStay[k + 1] ?? Infinity) <= a.best!.cost + GAMBLE && k + 1 < o.after) k++;
    const to = o.lap + k;
    cost = Math.max(cost, a.byStay[k] ?? cost);
    late.push({ from: Math.min(to, aStops[0].to + 1), to, compound: aStops.length === 1 ? o.lasting(o.after - k) : aStops[0].compound });
    for (const s of aStops.slice(1)) {
      const from = Math.max(late[late.length - 1].to + 1, s.from);
      late.push({ ...s, from, to: Math.max(from, s.to) });
    }
  }
  plans.push({ id: 'C', stops: settle(was('C'), late, o.lap), loss: loss(cost), chance: o.lasting(o.after), without: null });
  behind.C = a;
  return { plans, behind };
}

/** A stop has been made: every plan goes on from the next one. */
export function planStopMade(plans: readonly StopPlan[]): StopPlan[] {
  return plans.map((p) => ({ ...p, stops: p.stops.slice(1) }));
}

/**
 * The plan an AI car starts on: mostly A; B when it costs little; C more often from the back of the grid and with an
 * aggressive driver, who has less to lose. `u`: 0..1, `back`: 0 on pole .. 1 last.
 */
export function aiPlan(plans: readonly StopPlan[], u: number, aggression: number, back: number): PlanId {
  const { share, cost } = RULEBOOK.plans.ai.value;
  const c = share.c * 2 * back * (0.5 + aggression / 2);
  const id: PlanId = u < c ? 'C' : u < c + share.b ? 'B' : 'A';
  const plan = plans.find((p) => p.id === id);
  return plan && plan.loss <= cost ? id : 'A';
}

// ───────────────────────────── text (zh-TW) ─────────────────────────────

const label = (c: TireCompound): string => COMPOUND_INFO[c].label;
const COUNT = ['不停', '一停', '兩停', '三停', '四停'];

export const windowText = (s: PlanStop): string => (s.from === s.to ? `第 ${s.from} 圈` : `第 ${s.from}–${s.to} 圈`);

/**
 * One line per plan, e.g. 一停・第 27–33 圈換硬胎; `made`: the car has stopped already, so the stops are the ones left;
 * `shown`: how many of them to spell out.
 */
export function planText(plan: StopPlan, made = false, shown = Infinity): string {
  const n = plan.stops.length;
  const next = plan.stops.slice(0, shown).map((s) => `${windowText(s)}換${label(s.compound)}`);
  const count = made ? (n === 0 ? '不再進站' : `再${COUNT[n] ?? `${n} 停`}`) : (COUNT[n] ?? `${n} 停`);
  if (plan.chance) return n === 0 ? `${count}・安全車出動就換${label(plan.chance)}` : `等安全車，否則${next.join('、')}`;
  return [count, ...next].join('・');
}
