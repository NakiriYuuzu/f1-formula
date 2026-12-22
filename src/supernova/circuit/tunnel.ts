import { TUNNEL_HEIGHT } from '../../render/track/landmarks';
import type { SceneryContext } from '../../render/track/context';
import { forwardDistance, indexAtS } from '../../track/loop';
import type { Part } from '../contract';
import { Batch, type Point } from './geometry';
import type { Ground } from './ground';

/** Thickness of the roof, and how far beyond the barriers it reaches (m): over the trench that ground.ts leaves around the tube. */
const ROOF = 1.2, REACH = 9;
/** How far the walls beside a portal reach (m). */
const WING = 30, WING_STEP = 2.5;

/** What of a tunnel is seen from outside: a roof level with the hill or above it, walls where it stands clear, and a face around each portal. */
export function tunnelShell({ track: t, frame: f }: SceneryContext, { heightAt }: Ground, { s0, s1 }: { s0: number; s1: number }): Part[] {
  const roof = new Batch('Tunnel roof', 0x8d8a80, .93, 'terrain'), wall = new Batch('Tunnel walls', 0xa39d90, .86, 'barrier');
  const first = indexAtS(t, s0), count = Math.round(forwardDistance(t, s0, s1) / t.spacing);
  const at = (i: number, lateral: number, y: number, along = 0): Point =>
    [t.px[i] + lateral * t.rx[i] + along * t.tx[i], y, t.pz[i] + lateral * t.rz[i] + along * t.tz[i]];
  const land = (i: number, lateral: number) => { const [x, , z] = at(i, lateral, 0); return heightAt(x, z); };
  const edge = (i: number, side: number) => side * ((side < 0 ? f.barrierL[i] : f.barrierR[i]) + REACH);
  const low = (i: number) => t.py[i] + TUNNEL_HEIGHT;
  // The edges of the roof lie on the hill where it is higher.
  const across = (i: number) => {
    const [left, right] = [-1, 1].map(side => edge(i, side));
    const [a, b] = [left, right].map(lateral => Math.max(low(i) + ROOF, land(i, lateral) + .15));
    return [0, .25, .5, .75, 1].map(q => at(i, left + (right - left) * q, a + (b - a) * q));
  };
  for (let j = 0; j < count; j++) {
    const i = (first + j) % t.count, k = (i + 1) % t.count, a = across(i), b = across(k);
    for (let q = 0; q < 4; q++) roof.quad(a[q], a[q + 1], b[q + 1], b[q]);
    for (const [side, n] of [[-1, 0], [1, 4]]) {
      const l = edge(i, side), r = edge(k, side);
      wall.quad(at(i, l, land(i, l) - 1), a[n], b[n], at(k, r, land(k, r) - 1));
    }
  }
  for (const [i, out] of [[first, -1], [(first + count) % t.count, 1]]) {
    // Just outside the tube, as a slab with a top, so that it hides the step in the ground behind it.
    const inside = (i - 3 * out + t.count) % t.count, outside = (i + 3 * out + t.count) % t.count, thick = .8;
    const crest = Math.max(...across(i).map(p => p[1])) + .9;
    const slab = (l: number, r: number, bottom: [number, number], top: [number, number]) => {
      const front = [at(i, l, bottom[0], out * thick), at(i, l, top[0], out * thick), at(i, r, top[1], out * thick), at(i, r, bottom[1], out * thick)] as const;
      const back = [at(i, l, bottom[0], -.2 * out), at(i, l, top[0], -.2 * out), at(i, r, top[1], -.2 * out), at(i, r, bottom[1], -.2 * out)] as const;
      wall.quad(...front);
      wall.quad(...back);
      wall.quad(front[1], back[1], back[2], front[2]);
      wall.quad(front[0], back[0], back[3], front[3]);
    };
    const mouth = [-f.barrierL[i] - .9, f.barrierR[i] + .9];
    slab(mouth[0], mouth[1], [low(i), low(i)], [crest, crest]);
    // Beside the opening the hill ends in walls as high as it is, down to nothing.
    for (const side of [-1, 1]) {
      const start = mouth[(side + 1) / 2], foot = (lateral: number) => Math.min(land(outside, lateral), land(i, lateral), t.py[i]) - 1;
      const height = (d: number) => d <= REACH ? crest : Math.max(foot(start + side * d), land(inside, start + side * d) + .5);
      for (let d = 0; d < WING; d += WING_STEP) {
        const l = start + side * d, r = l + side * WING_STEP, tall = [height(d), height(d + WING_STEP)] as [number, number], base = [foot(l), foot(r)] as [number, number];
        if (d > REACH && Math.max(tall[0] - base[0], tall[1] - base[1]) < 2) break;
        slab(l, r, base, tall);
      }
    }
  }
  return [roof, wall].flatMap(batch => { batch.flush('Tunnel'); return batch.parts; });
}
