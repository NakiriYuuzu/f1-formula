import { expect, test } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Box3, BoxGeometry, BufferGeometry, Float32BufferAttribute, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { CORNERS, WHEEL_RADIUS, type Part } from '../../src/supernova/contract';
import { exportModels } from '../../tools/supernova/export';
import { buildCircuit } from '../../src/supernova/circuit/scenery';
import { buildCar } from '../../src/supernova/car';
import { REAL_GRID } from '../../src/data/realGrid';

async function load(path: string) {
  const data = await Bun.file(path).arrayBuffer();
  expect(new DataView(data).getUint32(0, true)).toBe(0x46546c67); // glTF
  return new GLTFLoader().parseAsync(data, '');
}

const teams = [
  { id: 'alpha', geometry: new BoxGeometry(1, 0.3, 2).translate(0, 0.4, 0.7), color: 0xa04080 },
  { id: 'beta-gp', geometry: new BoxGeometry(0.8, 0.5, 1.7), color: 0x0876c9 },
];
const local = new BoxGeometry(0.2, 0.5, 0.5).translate(0.04, 0, 0);
const road = new BufferGeometry();
road.setAttribute('position', new Float32BufferAttribute([2, 0, 3, 2, 0, 4, 5, 0, 3], 3));
road.setAttribute('color', new Float32BufferAttribute([1, 0, 0, 0, 0.5, 0, 0, 0, 1], 3));
road.computeVertexNormals();

const models = {
  teams,
  buildCar({ geometry, color }: typeof teams[number]): Part[] {
    const hardware = { geometry: local, color: 0x444444, roughness: 0.6 };
    return [
      { name: 'Nose', group: 'body', geometry, color, roughness: 0.25, metalness: 0.7, finish: 'paint' },
      { ...hardware, name: 'Tyre', group: 'wheel', corner: 3, finish: 'rubber' },
      { ...hardware, name: 'Rim', group: 'wheel', corner: 3 },
      { ...hardware, name: 'Caliper', group: 'hub', corner: 3, finish: 'brake' },
      { ...hardware, name: 'FrontTyre', group: 'wheel', corner: 0 },
    ];
  },
  buildCircuit(): Part[] {
    return [{ name: 'Kerb', geometry: road, color: 0xffffff, roughness: 0.9, finish: 'kerb' }];
  },
};

test('each team GLB retains its own geometry, paint and named parts alongside one track', async () => {
  const temp = await mkdtemp(join(import.meta.dir, 'fixture-'));
  const out = join(temp, 'models');
  try {
    await exportModels(out, models);
    expect((await readdir(out)).sort()).toEqual(['alpha.glb', 'beta-gp.glb', 'track.glb']);
    for (const team of teams) {
      const { scene, parser } = await load(join(out, `${team.id}.glb`));
      expect(parser.json.meshes).toHaveLength(5);
      expect(parser.json.meshes).toContainEqual(expect.objectContaining({ name: 'Nose' }));
      const nose = scene.getObjectByName('Nose');
      if (!(nose instanceof Mesh) || !(nose.material instanceof MeshStandardMaterial)) throw Error('Missing nose or PBR material');
      expect(nose.parent).toBe(scene);
      expect(nose.geometry.attributes.position.array).toEqual(team.geometry.attributes.position.array);
      expect(nose.geometry.index.array).toEqual(team.geometry.index?.array);
      expect(nose.material.name).toBe('Nose');
      expect(nose.material.color.getHex()).toBe(team.color);
      expect(nose.material.roughness).toBe(0.25);
      expect(nose.material.metalness).toBe(0.7);
      expect(nose.userData.finish).toBe('paint');
      expect(nose.material.userData.finish).toBe('paint');
    }

    const { scene: track } = await load(join(out, 'track.glb'));
    const kerb = track.getObjectByName('Kerb');
    if (!(kerb instanceof Mesh)) throw Error('Missing kerb mesh');
    expect(kerb.parent).toBe(track);
    expect(kerb.geometry.index).toBeNull();
    for (const attr of ['position', 'normal', 'color']) {
      expect(kerb.geometry.attributes[attr].array).toEqual(road.attributes[attr].array);
    }
    expect(kerb.material.metalness).toBe(0);
    expect(kerb.material.vertexColors).toBe(true);
    expect(kerb.userData.finish).toBe('kerb');
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('real cars and track round-trip with distinct bodywork and movable scenery assemblies', async () => {
  const out = await mkdtemp(join(import.meta.dir, 'fixture-'));
  try {
    await exportModels(out, { teams: REAL_GRID.teams, buildCar, buildCircuit });
    expect(await readdir(out)).toHaveLength(12);
    const shapes = new Set();
    for (const team of REAL_GRID.teams) {
      const { scene } = await load(join(out, `${team.id}.glb`));
      const pod = scene.getObjectByName('sidepod-left');
      if (!(pod instanceof Mesh)) throw Error(`Missing sidepod: ${team.id}`);
      shapes.add(Bun.hash(pod.geometry.attributes.position.array));
      expect(pod.material.color.getHexString()).toBe((team.livery.parts?.sidepods ?? team.livery.primary).slice(1));
      expect(scene.children.filter(c => c.name.endsWith('_pivot'))).toHaveLength(8);
    }
    expect(shapes.size).toBe(11);
    const { scene } = await load(join(out, 'track.glb'));
    const masts = scene.children.filter(c => c.name.startsWith('Mast-'));
    expect(masts).toHaveLength(28);
    expect(scene.children.filter(c => c.name.startsWith('Grandstand-'))).toHaveLength(4);
    expect(scene.children.filter(c => c.name.startsWith('Garage-'))).toHaveLength(22);
    const lamps: number[] = [];
    const track = buildCircuit(lamps);
    const meshes = new Map<string, Mesh>();
    scene.updateMatrixWorld(true);
    scene.traverse(object => {
      if (object instanceof Mesh) meshes.set(object.material.name, object);
    });
    expect(meshes.size).toBe(track.length);
    const original = new Vector3(), restored = new Vector3();
    let maxError = 0;
    for (const { name, geometry } of track) {
      const mesh = meshes.get(name);
      if (!mesh) throw Error(`Missing track mesh: ${name}`);
      expect(Bun.hash(mesh.geometry.attributes.normal.array), name).toBe(Bun.hash(geometry.attributes.normal.array));
      const pos = geometry.attributes.position;
      expect(mesh.geometry.attributes.position.count).toBe(pos.count);
      for (let i = 0; i < pos.count; i++) {
        original.fromBufferAttribute(pos, i);
        restored.fromBufferAttribute(mesh.geometry.attributes.position, i).applyMatrix4(mesh.matrixWorld);
        maxError = Math.max(maxError, original.distanceTo(restored));
      }
    }
    expect(maxError).toBeLessThan(.0001);
    for (const mast of masts) {
      const panel = mast.children.find(c => c.userData.finish === 'lamp');
      if (!panel) throw Error(`Missing bulbs: ${mast.name}`);
      const i = Number(mast.name.slice(5)) - 1;
      const center = new Box3().setFromObject(panel, true).getCenter(new Vector3());
      expect(center.distanceTo(new Vector3().fromArray(lamps, i * 3))).toBeLessThan(.0001);
      expect(mast.position.distanceTo(center)).toBeLessThan(14);
      expect(mast.position.y).toBeCloseTo(0);
    }
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}, 20_000);

test('one team ID keeps the track and independent neutral wheel and hub pivots; unknown IDs fail', async () => {
  const out = await mkdtemp(join(import.meta.dir, 'fixture-'));
  try {
    await expect(exportModels(out, models, 'unknown')).rejects.toThrow('Unknown team ID');
    expect(await readdir(out)).toEqual([]);
    await exportModels(out, models, 'beta-gp');
    expect((await readdir(out)).sort()).toEqual(['beta-gp.glb', 'track.glb']);
    const { scene: car } = await load(join(out, 'beta-gp.glb'));
    const tyre = car.getObjectByName('Tyre');
    if (!(tyre instanceof Mesh)) throw Error('Missing tyre mesh');
    expect(tyre.geometry.attributes.position.array).toEqual(local.attributes.position.array);
    expect(tyre.parent).toBe(car.getObjectByName('Rim')?.parent);
    for (const [name, pivot, corner] of [
      ['Tyre', 'wheel_RR_pivot', 3], ['Caliper', 'hub_RR_pivot', 3], ['FrontTyre', 'wheel_FL_pivot', 0],
    ] as const) {
      const part = car.getObjectByName(name);
      expect(part?.parent?.name).toBe(pivot);
      expect(part?.position.toArray()).toEqual([0, 0, 0]);
      expect(part?.getWorldPosition(new Vector3()).toArray()).toEqual([CORNERS[corner].x, WHEEL_RADIUS, CORNERS[corner].z]);
    }
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
