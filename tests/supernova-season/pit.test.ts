import { expect, test } from 'bun:test';
import { DoubleSide, Mesh, MeshBasicMaterial, Raycaster, Vector3 } from 'three';
import { isSupernova2025, setSupernova2025 } from '../../src/data/championship2025';
import { pitLaneOffsetAt, pitWallRange, pitZoneLength } from '../../src/track/pit';
import { poseAt, projectToTrack } from '../../src/track/project';
import { indexAtS } from '../../src/track/loop';

const previous = isSupernova2025();
setSupernova2025(true);
const { buildLayout } = await import('../../src/supernova/circuit/catalog');
const { buildWorld } = await import('../../src/supernova/circuit/world');
const { gridSlot } = await import('../../src/race/gridPark');
const { BOX_SLOTS, BOX_SPACING } = await import('../../src/race/world');
setSupernova2025(previous);

function scene(id: string, racing: boolean) {
  const enabled = isSupernova2025();
  setSupernova2025(racing);
  try {
    const t = buildLayout(id);
    return { t, parts: buildWorld(t) };
  } finally {
    setSupernova2025(enabled);
  }
}

test('practice retains its original grid and garages without the race-only pit divider', () => {
  const { parts } = scene('monaco', false);
  const assemblies = new Set(parts.map(p => p.assembly));
  expect(assemblies.has('Grid-22')).toBe(true);
  expect(assemblies.has('Grid-23')).toBe(false);
  expect(assemblies.has('Pit-wall')).toBe(false);
  expect(parts.some(p => p.assembly?.startsWith('Pit-bay-'))).toBe(true);
});

for (const id of ['monaco', 'suzuka', 'baku', 'singapore']) {
  test(`${id}: pit ramps, fast lane and all service positions are paved and unobstructed`, () => {
    const { t, parts } = scene(id, true);
    const { side, entry, laneOffset, wallOffset, box } = t.pit;
    const material = new MeshBasicMaterial({ side: DoubleSide });
    const meshes = parts.map(p => Object.assign(new Mesh(p.geometry, material), { name: p.name }));
    const road = meshes.filter((_, i) => parts[i].finish === 'asphalt');
    const down = new Vector3(0, -1, 0);
    const cast = (s: number, lat: number, targets = meshes) => {
      const { x, y, z } = poseAt(t, s, lat);
      return new Raycaster(new Vector3(x, y + 2.1, z), down, 0, 2.15).intersectObjects(targets, false)[0];
    };
    const check = (s: number, lat: number) => {
      const ground = cast(s, lat, road);
      expect(ground, `missing road at ${s}, ${lat}`).toBeDefined();
      expect(ground.distance).toBeCloseTo(2.1, 2);
      const top = cast(s, lat);
      expect(top.distance, `obstruction at ${s}, ${lat}: ${top.object.name}`).toBeGreaterThan(2.03);
    };
    for (let d = 1; d < pitZoneLength(t); d += 11) {
      const s = entry + d;
      const lane = pitLaneOffsetAt(t, s);
      if (lane === null) throw Error(`No lane at ${s}`);
      check(s, lane);
      const { x, z } = poseAt(t, s, lane);
      expect(['asphalt', 'pitlane']).toContain(projectToTrack(t, x, z, indexAtS(t, s)).surface);
    }
    for (let i = 0; i < BOX_SLOTS; i++) {
      const s = box + (i - (BOX_SLOTS - 1) / 2) * BOX_SPACING;
      const lat = laneOffset + side * 4;
      check(s, lat);
      expect(cast(s, lat).object.name).toContain(`Pit-box-${i + 1} `);
      const { x, y, z, yaw } = poseAt(t, s, lat);
      const out = new Vector3(-side * Math.cos(yaw), 0, side * Math.sin(yaw));
      const rear = new Raycaster(new Vector3(x, y + .8, z), out, 0, 35).intersectObjects(meshes, false)[0];
      expect(rear.object.name).toContain(`Pit-bay-${i + 1} `);
      expect(rear.distance).toBeGreaterThan(5);
    }
    const limits = pitWallRange(t);
    if (id === 'monaco') check(0, side * (t.halfWidth[0] + 2));
    for (const s of [limits.start, limits.end]) expect(cast(s, laneOffset).object.name).toContain('Pit-limit');
    expect(cast(box, wallOffset).distance).toBeLessThan(1.3);
    for (const s of [limits.start - 5, limits.end + 5]) check(s, wallOffset);
    const pole = gridSlot(t, 0);
    expect(cast(pole.s + 3, pole.lateral).object.name).toContain('Grid-1 ');
    const line = cast(-.15, .1).object.name;
    expect(line).toContain('Timing');
    expect(cast(.15, .1).object.name).not.toBe(line);
    expect(cast(.15, -.1).object.name).toBe(line);
    expect(parts.some(p => p.assembly === 'Pit-entry')).toBe(true);
    for (const [i, zone] of t.drsZones.entries()) {
      expect(cast(zone.detection, 0).object.name).toContain('DRS');
      expect(cast(zone.activation + .35, 0).object.name).toContain('DRS');
      expect(parts.some(p => p.assembly === `DRS-activation-${i + 1}`)).toBe(true);
    }
    expect(parts.some(p => p.assembly?.startsWith('Braking-'))).toBe(true);
  });
}
