import { blockedAt, type SceneryContext } from '../../render/track/context';
import { indexAtS, inRangeS, sampleAt } from '../../track/loop';
import { poseAt } from '../../track/project';
import type { Part } from '../contract';
import { foamBoards } from './furniture';
import { Batch, frame } from './geometry';

// Five rows of three bits. Solid runs form one outward-facing quad, without a canvas atlas.
export const glyphs: Record<string, number[]> = {
  '0': [7, 5, 5, 5, 7], '1': [2, 6, 2, 2, 7], '2': [7, 1, 7, 4, 7], '5': [7, 4, 7, 1, 7],
  D: [6, 5, 5, 5, 6], R: [6, 5, 6, 5, 5], S: [7, 4, 7, 1, 7],
  P: [7, 5, 7, 4, 4], I: [7, 2, 2, 2, 7], T: [7, 2, 2, 2, 2],
};

export function markerBoards(ctx: SceneryContext): Part[] {
  const { track: t, frame: f } = ctx;
  const white = new Batch('White', 0xfafafa, .58);
  const dark = new Batch('Ink', 0x10151c, .64);
  const green = new Batch('Green', 0x00864c, .57);
  const red = new Batch('Red', 0xd02737, .57);
  const steel = new Batch('Frame', 0x45505a, .42, undefined, .43);
  const all = [white, dark, green, red, steel];
  function board(name: string, text: string, s: number, side: number, bg: Batch, ink: Batch) {
    const k = indexAtS(t, s);
    if (blockedAt(ctx, k, 4)) return;
    if (f.inPit[k] && side === f.pitSign) side = -side;
    const offset = f.barrierAt(k, side) + .27;
    const { x, y, z, yaw } = poseAt(t, s, side * offset);
    if (!f.isClearOfOther(x, z, 1.35, k, 60)) return;
    const at = frame(x, z, yaw);
    steel.beam(at(0, y - 1.5, .11), at(0, y + 2.3, .11), .13);
    steel.box(x, y + 2, z, 2.23, 1.19, .14, yaw);
    bg.box(...at(0, y + 2, -.08), 2.14, 1.1, .04, yaw);
    for (let i = 0; i < text.length; i++) {
      for (const [row, mask] of glyphs[text[i]].entries()) {
        const top = y + 2.4 - row * .16;
        for (let col = 0; col < 3; col++) {
          if (!(mask & (4 >> col))) continue;
          const left = .88 - (4 * i + col) * .16;
          while (col < 2 && mask & (2 >> col)) col++;
          const right = .88 - (4 * i + col + 1) * .16;
          ink.quad(at(left, top - .16, -.108), at(right, top - .16, -.108), at(right, top, -.108), at(left, top, -.108));
        }
      }
    }
    for (const m of all) m.flush(name);
  }

  board('Pit-entry', 'PIT', t.pit.entry - 70, f.pitSign, red, white);
  const detections = new Set<number>();
  for (const [i, zone] of t.drsZones.entries()) {
    if (!detections.has(zone.detection)) {
      board(`DRS-detection-${i + 1}`, 'DRS', zone.detection, -f.pitSign, white, green);
      detections.add(zone.detection);
    }
    board(`DRS-activation-${i + 1}`, 'DRS', zone.activation, -f.pitSign, green, white);
  }
  const foam = foamBoards(t, ctx.tunnels);
  for (const [i, corner] of t.corners.entries()) {
    // The second part of a chicane has no braking zone of its own.
    if (t.corners.some(c => c !== corner && inRangeS(t, c.apexS, corner.startS - 150, corner.startS))) continue;
    let approach = 0;
    for (let d = 40; d <= 320; d += 20) approach = Math.max(approach, sampleAt(t, t.speedProfile, corner.startS - d));
    if (approach - corner.minSpeed <= 18) continue;
    for (const d of [200, 150, 100]) {
      if (foam.some(({ corner: n, metres }) => n === i && metres === d)) continue;
      board(`Braking-${i + 1}-${d}`, String(d), corner.startS - d, -corner.direction, white, dark);
    }
  }
  return all.flatMap(m => m.parts);
}
