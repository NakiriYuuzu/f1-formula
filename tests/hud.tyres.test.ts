/** The tyre card of the telemetry cluster: the temperature of each wheel, laid out and coloured per wheel (ui/hud/telemetry.ts). */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { SessionConfig } from '../src/core/types';
import { buildQuickStart } from '../src/meta/sessionBuilder';
import { getLayout } from '../src/data/tracks/index';
import { createWorld } from '../src/race/index';
import { TelemetryPanel } from '../src/ui/hud/telemetry';

class FakeEl {
  className = '';
  textContent = '';
  style = { setProperty: (): void => {} } as Record<string, unknown>;
  dataset: Record<string, string> = {};
  attrs = new Map<string, string>();
  children: FakeEl[] = [];
  classList = { toggle: (): void => {}, add: (): void => {}, remove: (): void => {} };
  constructor(readonly tag: string) {}
  appendChild(c: FakeEl): FakeEl {
    this.children.push(c);
    return c;
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  /** every descendant with this class (HTML className or SVG class attribute) */
  all(cls: string): FakeEl[] {
    const own = `${this.className} ${this.attrs.get('class') ?? ''}`.split(' ').includes(cls) ? [this as FakeEl] : [];
    return [...own, ...this.children.flatMap((c) => c.all(cls))];
  }
}

const g = globalThis as unknown as { document?: unknown };
let saved: unknown;
beforeAll(() => {
  saved = g.document;
  g.document = { createElement: (tag: string) => new FakeEl(tag), createElementNS: (_ns: string, tag: string) => new FakeEl(tag) };
});
afterAll(() => {
  g.document = saved;
});

test('each wheel shows its own carcass temperature; the silhouette its tread and brake disc', () => {
  const { config } = buildQuickStart({ kind: 'race', layoutId: 'monza', laps: 3, seed: 7, safetyCar: 'off' });
  const track = getLayout('monza');
  const world = createWorld(config as SessionConfig, track);
  const car = world.cars[0]!;
  car.phys.tire.compound = 'medium';
  car.phys.tire.carcass = [97.4, 50, 121, 135];
  car.phys.tire.tread = [95, 30, 160, 95];
  car.phys.discs = [600, 120, 600, 1100];
  const root = new FakeEl('div');
  const panel = new TelemetryPanel(root as unknown as HTMLElement);
  panel.update(car, world, 'kmh', track);
  const temps = root.all('nvh-tyre-temps')[0]!.children;
  expect(temps.map((t) => t.textContent)).toEqual(['97°', '50°', '121°', '135°']);
  expect(temps.map((t) => t.attrs.get('data-band'))).toEqual(['optimal', 'cold', 'warm', 'hot']);
  const heat = root.all('nvh-car-heat')[0]!.children;
  const discs = heat.filter((r) => r.attrs.get('class') === 'nvh-car-disc');
  const treads = heat.filter((r) => r.attrs.get('class') !== 'nvh-car-disc');
  expect(treads.map((r) => r.attrs.get('data-band'))).toEqual(['optimal', 'cold', 'hot', 'optimal']);
  expect(discs.map((r) => r.attrs.get('data-band'))).toEqual(['optimal', 'cold', 'optimal', 'hot']);
  // drawn as on the car: front axle above the rear one, left wheels on the left
  const at = (r: FakeEl, k: string): number => Number(r.attrs.get(k));
  expect(at(treads[0]!, 'x')).toBeLessThan(at(treads[1]!, 'x'));
  expect(at(treads[0]!, 'y')).toBeLessThan(at(treads[2]!, 'y'));
  car.phys.tire.carcass[1] = 90;
  panel.update(car, world, 'kmh', track);
  expect(temps[1]!.textContent).toBe('90°');
  expect(temps[1]!.attrs.get('data-band')).toBe('optimal');
});
