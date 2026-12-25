import { blockedAt, type SceneryContext } from '../../render/track/context';
import { indexAtS, inRangeS, sampleAt } from '../../track/loop';
import { pitWallRange } from '../../track/pit';
import { poseAt } from '../../track/project';
import type { Part } from '../contract';
import { foamBoards } from './furniture';
import { Batch, frame } from './geometry';
import { inscribe } from './signs';

export function markerBoards(ctx: SceneryContext): Part[] {
  const { track: t, frame: f } = ctx;
  const white = new Batch('White', 0xfafafa, .58);
  const dark = new Batch('Ink', 0x10151c, .64);
  const green = new Batch('Green', 0x00864c, .57);
  const red = new Batch('Red', 0xd02737, .57);
  const steel = new Batch('Frame', 0x45505a, .42, undefined, .43);
  const all = [white, dark, green, red, steel];
  function board(name: string, text: string, s: number, side: number, bg: Batch, ink: Batch, wide = 2.14) {
    const k = indexAtS(t, s);
    if (blockedAt(ctx, k, 4)) return;
    if (f.inPit[k] && side === f.pitSign) side = -side;
    const offset = f.barrierAt(k, side) + .27;
    const { x, y, z, yaw } = poseAt(t, s, side * offset);
    if (!f.isClearOfOther(x, z, 1.35, k, 60)) return;
    const at = frame(x, z, yaw);
    steel.beam(at(0, y - 1.5, .11), at(0, y + 2.3, .11), .13);
    steel.box(x, y + 2, z, wide + .09, 1.19, .14, yaw);
    bg.box(...at(0, y + 2, -.08), wide, 1.1, .04, yaw);
    inscribe(ink, text, .74, (right, up) => at(-right, y + 1.63 + up, -.108), wide - .16);
    for (const m of all) m.flush(name);
  }

  /** A round speed-limit sign on a pole, towards the cars that come. */
  function limitSign(s: number, lat: number) {
    const { x, y, z, yaw } = poseAt(t, s, lat), at = frame(x, z, yaw);
    steel.beam(at(0, y - .5, 0), at(0, y + 2, 0), .09);
    for (const [ink, radius, out] of [[red, .6, .06], [white, .47, .07]] as const) for (let i = 0; i < 32; i++) {
      const rim = (k: number) => at(radius * Math.cos(k * Math.PI / 16), y + 2 + radius * Math.sin(k * Math.PI / 16), -out);
      ink.tri(at(0, y + 2, -out), rim(i + 1), rim(i));
    }
    inscribe(dark, String(Math.round(t.pit.speedLimit * 3.6)), .46, (right, up) => at(-right, y + 1.77 + up, -.08), .7);
  }

  board('Pit-entry', 'PIT', t.pit.entry - 70, f.pitSign, red, white);
  // Where the pit lane's speed limit begins: on the end of the pit wall, and on the barrier across the lane from it.
  const { start } = pitWallRange(t), line = indexAtS(t, start);
  for (const lat of [t.pit.wallOffset, f.pitSign * (f.barrierAt(line, f.pitSign) - .2)]) limitSign(start - .5, lat);
  for (const m of all) m.flush('Pit-limit-sign');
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
    // Its number, on the outside, where cars turn in.
    board(`Corner-${i + 1}`, String(i + 1), corner.startS + 4, -corner.direction, dark, white, 1.2);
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
