import { expect, test } from 'bun:test';
import { smoothstep } from '../../src/core/math';
import type { BuiltTrack } from '../../src/core/types';
import { getLayout, LAYOUTS } from '../../src/data/tracks';
import { layoutFeatures } from '../../src/render/track/features';
import { TrackFrame } from '../../src/render/track/trackFrame';
import type { Ground } from '../../src/supernova/circuit/ground';
import { sites } from '../../src/supernova/circuit/sites';
import { buildWorld } from '../../src/supernova/circuit/world';
import { Floodlights, FLOODLIGHTS_WGSL, garageRow, type Floodlight } from '../../src/supernova/lamps';
import { inRangeS } from '../../src/track/loop';
import { useSeasonTracks } from '../seasonFixture';

useSeasonTracks();
/** The masts stand on the lap's own heights, so any land will do. */
const LEVEL = { heightAt: () => 0, data: { quays: [] } } as unknown as Ground;
const constant = (name: string) => +new RegExp(`${name} = f32\\((.+?)\\)`).exec(FLOODLIGHTS_WGSL)![1];
const [ALONG, BEHIND, ACROSS, CELL, FAR] = ['BEAM_ALONG', 'BEAM_BEHIND', 'BEAM_ACROSS', 'LAMP_CELL', 'LAMP_FAR'].map(constant);
const LAMPS = +/lamps: array<Floodlight, (\d+)>/.exec(FLOODLIGHTS_WGSL)![1], GARAGES = +/garages: array<Garage, (\d+)>/.exec(FLOODLIGHTS_WGSL)![1];
const PIT_BITS = 2 ** +/PIT_BITS = (\d+)u/.exec(FLOODLIGHTS_WGSL)![1], PIT_REACH = +/PIT_REACH = vec2f\((\d+)/.exec(FLOODLIGHTS_WGSL)![1];

/** As floodlight() and lampBeam() in wgsl/lamps.wgsl: 1 on the road below the mast. */
function light(lamp: Floodlight, x: number, y: number, z: number) {
  const below = lamp.y - y;
  if (below < .8) return 0;
  const u = ((z - lamp.z) * lamp.aimX - (x - lamp.x) * lamp.aimZ) / below, v = ((x - lamp.x) * lamp.aimX + (z - lamp.z) * lamp.aimZ) / below;
  return (1 - smoothstep(ALONG * .3, ALONG, Math.abs(u))) * smoothstep(-BEHIND, 0, v) * (1 - smoothstep(ACROSS * .5, ACROSS, v)) * (1 - smoothstep(FAR * .7, FAR, below));
}
function lit(track: BuiltTrack) {
  const positions: number[] = [];
  buildWorld(track, 'race', LEVEL, positions);
  const { lamps } = new Floodlights(positions, track), table = new Floodlights(positions, track).pack(), words = new Uint32Array(table.buffer);
  const [left, top] = table, [width] = words.subarray(2), cells = words.subarray(4 + 8 * (LAMPS + GARAGES));
  const sum = (list: Iterable<Floodlight>, x: number, y: number, z: number) => { let all = 0; for (const lamp of list) all += light(lamp, x, y, z); return all; };
  return {
    all: (x: number, y: number, z: number) => sum(lamps, x, y, z),
    /** as lampsAt() finds them */
    listed(x: number, y: number, z: number) {
      const list = cells[Math.floor((z - top) / CELL) * width + Math.floor((x - left) / CELL)] % PIT_BITS;
      return sum(Array.from(cells.subarray(list >>> 8, (list >>> 8) + (list & 255)), index => lamps[index]), x, y, z);
    },
  };
}

// In reverse the masts stand in other places. Those of the races that start in the dark are looked at too.
for (const { id, reverse } of LAYOUTS) if (!reverse || getLayout(id).def.timeOfDay !== 'day') {
  test(`${id}: the table of floodlights leaves no light out, and no part of the lap and its pit lane lies dark`, () => {
    const track = getLayout(id), { all, listed } = lit(track), { inPit, pitLane } = new TrackFrame(track);
    const tunnels = layoutFeatures(track, sites[track.def.id]).filter(({ kind }) => kind === 'tunnel');
    let left = 0, darkest = Infinity, darkestPit = Infinity;
    for (let i = 0; i < track.count; i++) for (const side of [-2, -.9, 0, .9, 2, pitLane[i] / track.halfWidth[i]]) {
      const off = side * track.halfWidth[i], x = track.px[i] + off * track.rx[i], z = track.pz[i] + off * track.rz[i];
      // The road, and what lies lower or stands beside it.
      for (const y of [track.py[i], track.py[i] - 5, track.py[i] + 3]) left = Math.max(left, Math.abs(all(x, y, z) - listed(x, y, z)));
      if (tunnels.some(({ s0, s1 }) => inRangeS(track, track.s[i], s0 - 20, s1 + 20))) continue;
      if (!side) darkest = Math.min(darkest, all(x, track.py[i], z));
      if (inPit[i] && off === pitLane[i]) darkestPit = Math.min(darkestPit, all(x, track.py[i], z));
    }
    expect(left).toBeLessThan(1e-9);
    expect(darkest).toBeGreaterThan(.5);
    expect(darkestPit).toBeGreaterThan(.3);
  });
}

test('the garages that light the pits stand beside the pit lane, and each part of the lane finds one near it', () => {
  for (const { id } of LAYOUTS) {
    const track = getLayout(id), frame = new TrackFrame(track), garages = garageRow(track, frame);
    const positions: number[] = [];
    buildWorld(track, 'race', LEVEL, positions);
    const all = new Floodlights(positions, track, garages).pack(), table = all.subarray(4 + 8 * LAMPS), width = Math.hypot(garages[1].x - garages[0].x, garages[1].z - garages[0].z);
    const [left, top] = all, words = new Uint32Array(all.buffer), [breadth] = words.subarray(2), cells = words.subarray(4 + 8 * (LAMPS + GARAGES));
    expect(garages.length).toBe(GARAGES);
    garages.forEach(({ x, y, z, outX, outZ, depth, before, after }, i) => {
      expect([...table.subarray(8 * i, 8 * i + 8)]).toEqual([x, y, z, depth, outX, outZ, before, after].map(Math.fround));
      // How far the row goes on, to either side.
      const past = garages.map(other => (other.x - x) * -outZ + (other.z - z) * outX);
      expect(Math.abs(before + Math.min(...past) - width / 2)).toBeLessThan(8);
      expect(Math.abs(after - Math.max(...past) - width / 2)).toBeLessThan(8);
      expect(depth).toBeGreaterThan(2);
      let lane = Infinity, out = 0;
      for (let k = 0; k < track.count; k++) if (frame.inPit[k]) {
        const px = track.px[k] + frame.pitLane[k] * track.rx[k] - x, pz = track.pz[k] + frame.pitLane[k] * track.rz[k] - z;
        if (Math.hypot(px, pz) < lane) [lane, out] = [Math.hypot(px, pz), px * outX + pz * outZ];
      }
      expect(out).toBeGreaterThan(2);
      expect(out).toBeLessThan(16);
      // Every cell in their light names one whose door is in line with this one.
      for (let off = -width / 2; off <= width / 2; off++) for (let far = -depth; far < PIT_REACH; far++) {
        const cell = Math.floor((z + far * outZ + off * outX - top) / CELL) * breadth + Math.floor((x + far * outX - off * outZ - left) / CELL);
        const own = garages[Math.floor(cells[cell] / PIT_BITS) - 1], out = own && (x - own.x) * own.outX + (z - own.z) * own.outZ;
        if (!own || Math.abs(out) > .5) throw Error(`${id}: garage ${i}, ${far} m before its door: ${out}`);
      }
    });
  }
});

test('a lamp on a hill lights neither the road at its foot nor takes a shadow map there', () => {
  const lights = new Floodlights([0, 40, 0, 60, 12, 0, 100, 12, 0]);
  expect(light(lights.lamps[0], 0, 0, 0)).toBe(0);
  expect(lights.casting({ x: 5, y: 0, z: 0 }, 1).map(({ index }) => index)).toEqual([1]);
  expect(lights.casting({ x: 5, y: 28, z: 0 }, 1).map(({ index }) => index)).toEqual([0]);
});
