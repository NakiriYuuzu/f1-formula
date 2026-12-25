/**
 * Driver telemetry cluster (festival look): a round gauge with the rpm arc, shift-light dots above it, the speed in the
 * centre, the gear in a disc, throttle / brake / ERS arcs, and under it the DRS, overtake,
 * limiter and aero-wake (tow / dirty air) pills; beside it a card: the tyre (compound, laps, wear and the carcass
 * temperature of each wheel, laid out as on the car) on top, the damage silhouette in the middle with the heat of each
 * tread and brake disc and a "—o" callout per part (its damage %), fuel and its bar (what is left of the
 * starting load; of the tank in an endurance race, where the margin over the flag gives way to by when to box) at the
 * bottom. Arcs are SVG paths with pathLength 100, filled through stroke-dashoffset.
 */
import type { AeroWake, BuiltTrack, CarEntry, DamageState, SpeedUnit, WorldState } from '../../core/types';
import { COMPOUND_INFO } from '../../core/defaults';
import { clamp01 } from '../../core/math';
import { fuelPerKm } from '../../physics/index';
import { fuelTank, lapsToGo } from '../../race/index';
import { towOver } from '../../race/wake';
import { forwardDistance } from '../../track/loop';
import { enduranceFuelCall } from './endurance';
import { AttrSlot, DashSlot, ScaleSlot, ShowSlot, TextSlot, el, svgEl } from './dom';
import { DAMAGE_PART_LABEL, ERS_LABEL, damageBand, displaySpeed, fin, gearLabel, tempBand, unitLabel } from './labels';
import { tyreWindow } from './tyreWindow';

/** The tread swings around the carcass within a lap: its colour allows for this much (°C) below and above the window. */
const TREAD_COOLER = 20;
const TREAD_HOTTER = 15;
/** Brake discs (°C) bite well between these (physics/heat.ts discBite). */
const DISC_WINDOW = { lo: 330, hi: 950 };
const LED_COLORS = ['g', 'g', 'g', 'g', 'r', 'r', 'r', 'b', 'b', 'b'] as const;
/** Fraction of the idle→shift range before the shift point where the first LED lights. */
const LED_SPAN = 0.28;
/** Aero-wake pill, shown above this speed (m/s): dirty air while cornering above WAKE_CORNER_G (g) with a front downforce
 * below DIRTY_SHOWN; else the tow, but only while it takes the car closer to the one ahead. (In a race there is some tow most
 * of the time, and the car ahead has one too: TOW_SHOWN is by how much more of its drag it takes.) */
const WAKE_MIN_SPEED = 30;
const DIRTY_SHOWN = 0.9;
const TOW_SHOWN = 0.03;
const WAKE_CORNER_G = 1.2;
/** Gauge arcs, in degrees clockwise from 3 o'clock on a 100 x 100 viewBox centred at 50,50 (y points down). */
const RPM_START = 135;
const RPM_SWEEP = 270;
/** The last stretch of the rpm arc (fraction of full scale) is drawn pink. */
const RPM_RED = 0.86;
/** Damage diagram, 1 unit = 0.1em (the card's content is 8em wide): the 40 x 84 silhouette scaled by DMG_CAR_S in the
 * middle and, per part, a "—o" callout: a ring on the part, a line out to the card edge, the damage % above the line
 * and the part's name below it. */
const DMG_W = 80;
const DMG_H = 78;
const DMG_CAR_X = 24;
const DMG_CAR_Y = 6;
const DMG_CAR_S = 0.8;
const DMG_RING_R = 1.9;
/** Each part's ring in silhouette coordinates, and the card edge its line runs to. */
const DMG_CALLOUTS: readonly { part: keyof DamageState; side: 'left' | 'right'; x: number; y: number }[] = [
  { part: 'frontWing', side: 'left', x: 5.5, y: 5.75 },
  { part: 'floor', side: 'left', x: 10, y: 47 },
  { part: 'suspension', side: 'right', x: 27, y: 21.25 },
  { part: 'rearWing', side: 'right', x: 31.5, y: 75 },
];

/** SVG arc path from angle `a0` to `a1` (degrees, clockwise-positive) at radius `r`; the sweep follows the order. */
function arcPath(r: number, a0: number, a1: number): string {
  const pt = (a: number): string => `${(50 + r * Math.cos((a * Math.PI) / 180)).toFixed(2)} ${(50 + r * Math.sin((a * Math.PI) / 180)).toFixed(2)}`;
  return `M${pt(a0)}A${r} ${r} 0 ${Math.abs(a1 - a0) > 180 ? 1 : 0} ${a1 > a0 ? 1 : 0} ${pt(a1)}`;
}

/** A dim track plus its fill path (class `fill`), both pathLength 100; returns the fill. */
function arc(parent: Element, d: string, track: string, fill: string): SVGPathElement {
  svgEl('path', { d, class: track, pathLength: 100 }, parent);
  return svgEl('path', { d, class: fill, pathLength: 100 }, parent);
}

/** Aero-wake pill content for a car with `over` (race/wake.ts towOver) more tow than the one ahead (null = nothing to tell, or slow). */
export function wakeIndicator(wake: AeroWake | undefined, over: number, speed: number, gLat: number): { state: 'tow' | 'dirty'; text: string } | null {
  if (!wake || !(fin(speed) > WAKE_MIN_SPEED)) return null;
  if (Math.abs(fin(gLat)) > WAKE_CORNER_G) return fin(wake.frontDownforce, 1) < DIRTY_SHOWN ? { state: 'dirty', text: '髒空氣' } : null;
  return fin(over) > TOW_SHOWN ? { state: 'tow', text: '吸尾流' } : null;
}

/** Measures real fuel consumption per metre from consecutive frames, and the load the car started with. */
export class FuelEstimator {
  private prevFuel = NaN;
  private prevProgress = NaN;
  private usedFuel = 0;
  private usedDist = 0;
  private startFuel = 0;

  sample(fuelKg: number, progress: number, inPit: boolean): void {
    if (!Number.isFinite(fuelKg) || !Number.isFinite(progress)) return;
    if (fuelKg > this.startFuel) this.startFuel = fuelKg;
    const dF = this.prevFuel - fuelKg;
    const dP = progress - this.prevProgress;
    if (!inPit && dP > 0 && dP < 200 && dF >= 0 && dF < 2) {
      this.usedFuel += dF;
      this.usedDist += dP;
    }
    this.prevFuel = fuelKg;
    this.prevProgress = progress;
  }

  /** kg per metre (0 when fuel use is disabled); `nominal` (the car's expected use) until 800 m are measured. */
  rate(fuelEnabled: boolean, nominal: number): number {
    if (!fuelEnabled) return 0;
    if (this.usedDist > 800) return this.usedFuel / this.usedDist;
    return nominal;
  }

  /** What is left of the starting load, 0..1 (the fuel bar: full at the start, empty when the tank is dry). */
  level(fuelKg: number): number {
    return this.startFuel > 0 ? fuelKg / this.startFuel : 0;
  }
}

export class TelemetryPanel {
  readonly el: HTMLElement;
  private readonly shift: AttrSlot;
  private readonly leds: AttrSlot[] = [];
  private readonly gear: TextSlot;
  private readonly speed: TextSlot;
  private readonly unit: TextSlot;
  private readonly rpmLow: DashSlot;
  private readonly rpmRed: DashSlot;
  private readonly throttle: DashSlot;
  private readonly brake: DashSlot;
  private readonly ersPct: TextSlot;
  private readonly ersFill: DashSlot;
  private readonly ersMode: TextSlot;
  private readonly ersState: AttrSlot;
  private readonly drsState: AttrSlot;
  private readonly otState: AttrSlot;
  private readonly limiter: ShowSlot;
  private readonly wake: ShowSlot;
  private readonly wakeText: TextSlot;
  private readonly wakeState: AttrSlot;
  private readonly tyreBadge: TextSlot;
  private readonly tyreCompound: AttrSlot;
  private readonly tyreWear: TextSlot;
  private readonly tyreLaps: TextSlot;
  /** per wheel (FL, FR, RL, RR): carcass temperature and its band, the bands of tread and disc on the silhouette */
  private readonly wheels: { temp: TextSlot; band: AttrSlot; tread: AttrSlot; disc: AttrSlot }[] = [];
  private readonly dmg: { part: keyof DamageState; shape: AttrSlot; tag: AttrSlot; pct: TextSlot }[] = [];
  private readonly fuelKg: TextSlot;
  private readonly fuelLaps: TextSlot;
  private readonly fuelMargin: TextSlot;
  private readonly fuelMarginState: AttrSlot;
  private readonly fuelFill: ScaleSlot;
  private readonly fuelBarState: AttrSlot;
  private fuelEst = new FuelEstimator();

  constructor(parent: Element) {
    this.el = el('div', 'nvh-tele', parent);

    // Left column: shift dots, the round gauge, the ERS readout and the pills.
    const col = el('div', 'nvh-gw', this.el);
    this.ersState = new AttrSlot(col, 'data-mode');
    const shift = el('div', 'nvh-shift', col);
    this.shift = new AttrSlot(shift, 'data-flash');
    for (const c of LED_COLORS) {
      const led = el('span', 'nvh-led', shift);
      led.dataset.c = c;
      this.leds.push(new AttrSlot(led, 'data-on'));
    }

    const gauge = el('div', 'nvh-gauge', col);
    const dialSvg = svgEl('svg', { viewBox: '0 0 100 100', class: 'nvh-gauge-svg', 'aria-hidden': 'true' }, gauge);
    const redAt = RPM_START + RPM_SWEEP * RPM_RED;
    const lowFill = arc(dialSvg, arcPath(44, RPM_START, redAt), 'nvh-arc-track', 'nvh-arc-fill nvh-rpm-fill');
    const redFill = arc(dialSvg, arcPath(44, redAt, RPM_START + RPM_SWEEP), 'nvh-arc-track nvh-arc-red', 'nvh-arc-fill nvh-rpm-fill nvh-rpm-red');
    this.rpmLow = new DashSlot(lowFill);
    this.rpmRed = new DashSlot(redFill);
    // throttle fills up the left side from the bottom, brake up the right side
    this.throttle = new DashSlot(arc(dialSvg, arcPath(34, 135, 225), 'nvh-arc-track nvh-arc-thin', 'nvh-arc-fill nvh-arc-thin nvh-arc-thr'));
    this.brake = new DashSlot(arc(dialSvg, arcPath(34, 45, -45), 'nvh-arc-track nvh-arc-thin', 'nvh-arc-fill nvh-arc-thin nvh-arc-brk'));
    // ERS under the gear, filling left to right
    this.ersFill = new DashSlot(arc(dialSvg, arcPath(44, 118, 62), 'nvh-arc-track nvh-arc-ers-track', 'nvh-arc-fill nvh-ers-fill'));

    const dial = el('div', 'nvh-dial', gauge);
    const spd = el('div', 'nvh-speed', dial);
    this.speed = new TextSlot(el('span', 'nvh-speed-num', spd));
    this.unit = new TextSlot(el('span', 'nvh-speed-unit', spd));
    this.gear = new TextSlot(el('div', 'nvh-gear', dial));

    const ersHead = el('div', 'nvh-ers-head', col);
    el('span', 'nvh-ers-tag', ersHead, 'ERS');
    this.ersMode = new TextSlot(el('span', 'nvh-ers-mode', ersHead));
    this.ersPct = new TextSlot(el('span', 'nvh-ers-pct', ersHead));

    const pills = el('div', 'nvh-pills', col);
    const drs = el('div', 'nvh-pill', pills, 'DRS');
    drs.dataset.k = 'drs';
    this.drsState = new AttrSlot(drs, 'data-state');
    const ot = el('div', 'nvh-pill', pills, '超車加力');
    ot.dataset.k = 'ot';
    this.otState = new AttrSlot(ot, 'data-state');
    const lim = el('div', 'nvh-pill', pills, '限速器');
    lim.dataset.k = 'lim';
    lim.dataset.state = 'on';
    this.limiter = new ShowSlot(lim);
    const wake = el('div', 'nvh-pill', pills);
    wake.dataset.k = 'wake';
    this.wake = new ShowSlot(wake);
    this.wakeText = new TextSlot(wake);
    this.wakeState = new AttrSlot(wake, 'data-state');

    // Right column: the card. Tyre on top, the damage diagram in the middle, fuel at the bottom with its bar last.
    const carRow = el('div', 'nvh-car-row nvh-panel', this.el);
    const svg = svgEl('svg', { viewBox: `0 0 ${DMG_W} ${DMG_H}`, class: 'nvh-dmg', 'aria-hidden': 'true' }, carRow);
    const car = svgEl('g', { class: 'nvh-car', transform: `translate(${DMG_CAR_X} ${DMG_CAR_Y}) scale(${DMG_CAR_S})` }, svg);
    // each tyre with its brake disc along the inner edge
    const heat = svgEl('g', { class: 'nvh-car-heat' }, car);
    const drawn = [
      [2, 14, 7, 13],
      [31, 14, 7, 13],
      [1, 55, 8, 15],
      [31, 55, 8, 15],
    ].map(([x, y, w, h], i) => ({
      tread: new AttrSlot(svgEl('rect', { x, y, width: w, height: h, rx: 2 }, heat), 'data-band'),
      disc: new AttrSlot(svgEl('rect', { x: i % 2 === 0 ? x + w - 2.4 : x - 0.2, y: y + 3, width: 2.6, height: h - 6, rx: 0.6, class: 'nvh-car-disc' }, heat), 'data-band'),
    }));
    // suspension arms (wheel to body)
    const susp = svgEl('g', { class: 'nvh-car-susp' }, car);
    for (const d of ['M9 20.5L17 22', 'M31 20.5L23 22', 'M9 62.5L14 62', 'M31 62.5L26 62']) svgEl('path', { d }, susp);
    const floor = svgEl('path', { d: 'M18 9h4l1 13 2 8 5 6v22l-4 10H14l-4-10V36l5-6 2-8z', class: 'nvh-car-body' }, car);
    svgEl('ellipse', { cx: 20, cy: 39, rx: 2.6, ry: 4.2, class: 'nvh-car-cockpit' }, car);
    const fw = svgEl('rect', { x: 5, y: 3, width: 30, height: 5.5, rx: 1.2, class: 'nvh-car-wing' }, car);
    const rw = svgEl('rect', { x: 8, y: 72, width: 24, height: 6, rx: 1.2, class: 'nvh-car-wing' }, car);
    const shapes: Record<keyof DamageState, Element> = { frontWing: fw, rearWing: rw, floor, suspension: susp };
    for (const c of DMG_CALLOUTS) {
      const x = +(DMG_CAR_X + c.x * DMG_CAR_S).toFixed(2);
      const y = +(DMG_CAR_Y + c.y * DMG_CAR_S).toFixed(2);
      const left = c.side === 'left';
      const edge = left ? 0 : DMG_W;
      const anchor = left ? 'start' : 'end';
      const tag = svgEl('g', { class: 'nvh-dmg-tag' }, svg);
      svgEl('path', { d: `M${edge} ${y}H${left ? x - DMG_RING_R : x + DMG_RING_R}`, class: 'nvh-dmg-line' }, tag);
      svgEl('circle', { cx: x, cy: y, r: DMG_RING_R, class: 'nvh-dmg-ring' }, tag);
      const pct = svgEl('text', { x: edge, y: +(y - 2).toFixed(2), 'text-anchor': anchor, class: 'nvh-dmg-pct' }, tag);
      svgEl('text', { x: edge, y: +(y + 10).toFixed(2), 'text-anchor': anchor, class: 'nvh-dmg-name' }, tag).textContent =
        DAMAGE_PART_LABEL[c.part];
      this.dmg.push({ part: c.part, shape: new AttrSlot(shapes[c.part], 'data-dmg'), tag: new AttrSlot(tag, 'data-dmg'), pct: new TextSlot(pct) });
    }

    const tyre = el('div', 'nvh-tyre', carRow);
    const set = el('div', 'nvh-tyre-set', tyre);
    const badge = el('div', 'nvh-tyre-badge', set);
    this.tyreBadge = new TextSlot(badge);
    this.tyreCompound = new AttrSlot(badge, 'data-compound');
    this.tyreLaps = new TextSlot(el('span', 'nvh-tyre-laps', set));
    const tInfo = el('div', 'nvh-tyre-info', tyre);
    const wearRow = el('div', 'nvh-kv', tInfo);
    el('span', 'nvh-k', wearRow, '磨耗');
    this.tyreWear = new TextSlot(el('span', 'nvh-v', wearRow));
    const temps = el('div', 'nvh-tyre-temps', tInfo);
    for (const wheel of drawn) {
      const temp = el('span', 'nvh-temp', temps);
      this.wheels.push({ temp: new TextSlot(temp), band: new AttrSlot(temp, 'data-band'), ...wheel });
    }

    const fuel = el('div', 'nvh-fuel', carRow);
    const fuelHead = el('div', 'nvh-kv', fuel);
    el('span', 'nvh-k', fuelHead, '燃油');
    this.fuelKg = new TextSlot(el('span', 'nvh-fuel-kg', fuelHead));
    const fuelFoot = el('div', 'nvh-kv', fuel);
    this.fuelLaps = new TextSlot(el('span', 'nvh-fuel-laps', fuelFoot));
    const margin = el('span', 'nvh-fuel-margin', fuelFoot);
    this.fuelMargin = new TextSlot(margin);
    this.fuelMarginState = new AttrSlot(margin, 'data-state');
    const bar = el('div', 'nvh-fuel-bar', fuel);
    this.fuelFill = new ScaleSlot(el('div', 'nvh-fuel-fill', bar), 'x');
    this.fuelBarState = new AttrSlot(bar, 'data-state');
  }

  /** Another car is shown from now on (spectating): measure its fuel use with `next`; returns the replaced measure. */
  swapFuelMeasure(next: FuelEstimator = new FuelEstimator()): FuelEstimator {
    const prev = this.fuelEst;
    this.fuelEst = next;
    return prev;
  }

  update(car: CarEntry, world: WorldState, units: SpeedUnit, track: BuiltTrack): void {
    const trackLength = track.length;
    const p = car.phys;
    const spec = car.spec;

    // Speed, gear, rpm, shift lights.
    this.speed.set(String(displaySpeed(p.speed, units)));
    this.unit.set(unitLabel(units));
    this.gear.set(gearLabel(p.gear));
    const rpm = Math.max(0, fin(p.rpm));
    const maxRpm = fin(spec.maxRpm) > 0 ? spec.maxRpm : 12000;
    const idle = Math.min(Math.max(0, fin(spec.idleRpm)), maxRpm * 0.6);
    const shiftRpm = fin(spec.shiftRpm) > idle && spec.shiftRpm <= maxRpm ? spec.shiftRpm : maxRpm * 0.93;
    const rpmFrac = rpm / maxRpm;
    this.rpmLow.set(rpmFrac / RPM_RED);
    this.rpmRed.set((rpmFrac - RPM_RED) / (1 - RPM_RED));
    const ledStart = shiftRpm - (shiftRpm - idle) * LED_SPAN;
    const ledFrac = shiftRpm > ledStart ? clamp01((rpm - ledStart) / (shiftRpm - ledStart)) : 0;
    const litCount = Math.round(ledFrac * LED_COLORS.length);
    for (let i = 0; i < this.leds.length; i++) this.leds[i].set(i < litCount ? '1' : null);
    const topGear = Array.isArray(spec.gearRatios) && spec.gearRatios.length > 0 ? spec.gearRatios.length : 8;
    this.shift.set(rpm >= shiftRpm && p.gear >= 1 && p.gear < topGear ? '1' : null);

    this.throttle.set(fin(p.throttle));
    this.brake.set(fin(p.brake));

    // ERS / overtake / DRS / limiter.
    const charge = clamp01(fin(p.ers.charge));
    this.ersPct.set(`${Math.round(charge * 100)}%`);
    this.ersFill.set(charge);
    this.ersMode.set(ERS_LABEL[p.ers.mode] ?? '');
    this.ersState.set(p.ers.mode);
    this.otState.set(p.ers.overtakeActive ? 'active' : p.ers.overtakeAvailable ? 'available' : 'off');
    this.drsState.set(p.drs.open ? 'open' : p.drs.available ? 'available' : p.drs.eligible ? 'eligible' : 'off');
    this.limiter.set(p.limiter);
    const racing = car.status === 'running' && car.pit.phase === 'none';
    const wake = racing ? wakeIndicator(car.race?.wake, towOver(world, track, car), p.speed, p.gLat) : null;
    this.wake.set(wake !== null);
    if (wake) {
      this.wakeText.set(wake.text);
      this.wakeState.set(wake.state);
    }

    // Tyres.
    const info = COMPOUND_INFO[p.tire.compound] ?? COMPOUND_INFO.medium;
    this.tyreBadge.set(info.letter);
    this.tyreCompound.set(p.tire.compound);
    this.tyreWear.set(`${Math.round(clamp01(fin(p.tire.wear)) * 100)}%`);
    const window = tyreWindow(p.tire.compound);
    const tread = { lo: window.lo - TREAD_COOLER, hi: window.hi + TREAD_HOTTER };
    this.wheels.forEach((w, i) => {
      const temp = fin(p.tire.carcass[i]);
      w.temp.set(`${Math.round(temp)}°`);
      w.band.set(tempBand(temp, window));
      w.tread.set(tempBand(fin(p.tire.tread[i]), tread));
      w.disc.set(tempBand(fin(p.discs[i]), DISC_WINDOW));
    });
    this.tyreLaps.set(`${Math.max(0, Math.round(fin(p.tire.laps)))} 圈`);

    // Damage.
    for (const d of this.dmg) {
      const level = p.damage[d.part];
      const band = damageBand(level);
      d.shape.set(band);
      d.tag.set(band);
      d.pct.set(`${Math.round(clamp01(fin(level)) * 100)}%`);
    }

    // Fuel.
    const fuel = Math.max(0, fin(p.fuelKg));
    const inPit = car.pit.phase !== 'none';
    this.fuelEst.sample(fuel, car.timing.progress, inPit);
    this.fuelKg.set(`${fuel.toFixed(1)} kg`);
    // an endurance race refuels: the bar is the tank
    const tank = world.session.endurance ? fuelTank(car.spec, track) : 0;
    this.fuelFill.set(tank > 0 ? clamp01(fuel / tank) : this.fuelEst.level(fuel));
    const perLap = this.fuelEst.rate(world.config.rules.fuel, fuelPerKm(car.spec) / 1000) * trackLength;
    if (perLap > 1e-6 && Number.isFinite(perLap)) {
      const laps = fuel / perLap;
      this.fuelLaps.set(`可跑 ${laps.toFixed(1)} 圈`);
      if (tank > 0 && trackLength > 0 && car.status !== 'finished' && car.status !== 'retired') {
        // the flag, or by when to box (nothing in the pit lane: the fill is coming)
        const toGo = lapsToGo(world, track, car);
        const call = car.pit.phase === 'none' ? enduranceFuelCall(laps, toGo, forwardDistance(track, car.phys.s, track.pit.entry) / trackLength) : null;
        // by when to box has the row to itself: it says the laps of fuel, and the two do not fit side by side
        if (call && laps < toGo) this.fuelLaps.set('');
        this.fuelMargin.set(call?.text ?? '');
        this.fuelMarginState.set(call?.state ?? null);
        this.fuelBarState.set(call?.state ?? null);
      } else if (world.session.kind === 'race' && trackLength > 0 && car.status !== 'finished' && car.status !== 'retired') {
        const remainDist = Math.max(0, world.session.totalLaps * trackLength - fin(car.timing.progress));
        const margin = laps - remainDist / trackLength;
        const state = margin < 0 ? 'short' : margin < 0.3 ? 'tight' : 'ok';
        this.fuelMargin.set(`${margin >= 0 ? '+' : '-'}${Math.abs(margin).toFixed(1)}`);
        this.fuelMarginState.set(state);
        this.fuelBarState.set(state);
      } else {
        this.fuelMargin.set('');
        this.fuelMarginState.set(null);
        this.fuelBarState.set(null);
      }
    } else {
      this.fuelLaps.set('不消耗');
      this.fuelMargin.set('');
      this.fuelMarginState.set(null);
      this.fuelBarState.set(null);
    }
  }
}
