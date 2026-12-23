import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Box3, Group, Matrix4, Mesh, MeshStandardMaterial, Scene } from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { CORNERS, WHEEL_RADIUS, type Part } from '../../src/supernova/contract';

// For texture-free GLBs, this is the only FileReader operation Three needs from Bun.
class BinaryReader {
  result?: ArrayBuffer;
  onloadend?: () => void;

  async readAsArrayBuffer(blob: Blob) {
    this.result = await blob.arrayBuffer();
    this.onloadend?.();
  }
}

function assemble(parts: Part[]) {
  const scene = new Scene();
  const pivots = new Map<string, Group>();
  const assemblies = new Map<string, Group>();
  for (const part of parts) {
    const { name, geometry, color, roughness, metalness = 0, finish, group, corner } = part;
    const material = new MeshStandardMaterial({
      name, color, roughness, metalness, vertexColors: geometry.hasAttribute('color'),
    });
    const mesh = new Mesh(geometry, material);
    mesh.name = name;
    if (finish) mesh.userData.finish = material.userData.finish = finish;

    if (part.assembly) {
      let root = assemblies.get(part.assembly);
      if (!root) {
        root = new Group();
        root.name = part.assembly;
        assemblies.set(part.assembly, root);
        scene.add(root);
      }
      root.add(mesh);
      continue;
    }
    if (!group || group === 'body') {
      scene.add(mesh);
      continue;
    }
    if (corner === undefined) throw Error(`${name} 缺少輪位`);
    const key = `${group}_${['FL', 'FR', 'RL', 'RR'][corner]}_pivot`;
    let pivot = pivots.get(key);
    if (!pivot) {
      const { x, z } = CORNERS[corner];
      pivot = new Group();
      pivot.name = key;
      pivot.position.set(x, WHEEL_RADIUS, z);
      pivots.set(key, pivot);
      scene.add(pivot);
    }
    pivot.add(mesh);
  }
  // Give each structure a local origin at its base without changing the source meshes.
  for (const root of assemblies.values()) {
    const box = new Box3().setFromObject(root);
    box.getCenter(root.position);
    root.position.y = box.min.y;
    const { x, y, z } = root.position;
    const local = new Matrix4().makeTranslation(-x, -y, -z);
    for (const child of root.children) {
      if (!(child instanceof Mesh)) continue;
      // BufferGeometry.translate would also renormalise the normals.
      const geometry = child.geometry.clone();
      geometry.getAttribute('position').applyMatrix4(local);
      geometry.boundingBox = geometry.boundingSphere = null;
      child.geometry = geometry;
    }
  }
  return scene;
}

export async function exportModels<T extends { id: string }>(
  outDir: string,
  models: { teams: readonly T[]; buildCar(team: T): Part[]; buildCircuit(): Part[] },
  teamId?: string,
) {
  const teams = models.teams.filter(team => teamId === undefined || team.id === teamId);
  if (!teams.length) throw Error(`Unknown team ID: ${teamId}. Choose: ${models.teams.map(t => t.id).join(', ')}`);

  const exporter = new GLTFExporter();
  // Three names the object node but not Blender's mesh data block.
  exporter.register(() => ({ writeMesh(mesh, def) { def.name = mesh.name; } }));
  async function write(name: string, parts: Part[]) {
    const scene = assemble(parts);
    scene.name = name;
    const glb = await exporter.parseAsync(scene, { binary: true, trs: true });
    if (!(glb instanceof ArrayBuffer)) throw Error(`Expected binary GLB for ${name}`);
    await Bun.write(join(outDir, `${name}.glb`), glb, { createPath: true });
  }

  const needsReader = typeof FileReader === 'undefined';
  if (needsReader) Object.assign(globalThis, { FileReader: BinaryReader });
  try {
    for (const team of teams) await write(team.id, models.buildCar(team));
    await write('track', models.buildCircuit());
  } finally {
    if (needsReader) Reflect.deleteProperty(globalThis, 'FileReader');
  }
}

if (import.meta.main) {
  const { positionals, values } = parseArgs({ args: process.argv.slice(2), allowPositionals: true, options: { track: { type: 'string' } } });
  const [outDir, teamId, ...extra] = positionals;
  const trackId = values.track;
  if (!outDir || extra.length || trackId === '') {
    throw Error('Usage: bun run tools/supernova/export.ts OUT_DIR [TEAM_ID] [--track=ID]');
  }
  const { FILM_GRID } = await import('../../src/data/filmGrid');
  const { buildCar } = await import('../../src/supernova/car');
  const { buildCircuit } = await import('../../src/supernova/circuit/scenery');
  let circuit = buildCircuit;
  if (trackId && trackId !== 'coast') {
    const { buildLayout } = await import('../../src/supernova/circuit/catalog');
    const { buildWorld } = await import('../../src/supernova/circuit/world');
    const layout = buildLayout(trackId);
    const { makeLand } = await import('../../src/supernova/circuit/loadGround'), { groundOf } = await import('../../src/supernova/circuit/ground');
    const { data } = await makeLand(layout, new URL('../../public/', import.meta.url).href);
    circuit = () => buildWorld(layout, 'practice', groundOf(data));
  }
  await exportModels(outDir, { teams: FILM_GRID.teams, buildCar, buildCircuit: circuit }, teamId);
}
