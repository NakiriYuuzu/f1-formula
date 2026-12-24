/** The car of the race (src/supernova/car) for the menus: three.js meshes, one per material, standing still on its wheels. */
import {
  BufferAttribute, BufferGeometry, Color, DoubleSide, Group, Matrix4, Mesh, MeshPhysicalMaterial, MeshStandardMaterial,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { COMPOUND_INFO } from '../core/defaults';
import type { Livery, TeamDef } from '../core/types';
import { FILM_GRID } from '../data/filmGrid';
import { buildCar, type Lod } from '../supernova/car';
import { rearNumber } from '../supernova/car/aero';
import { cameraBar, noseNumber } from '../supernova/car/body';
import { buildHelmet } from '../supernova/car/cockpit';
import { carbon, DETAILS } from '../supernova/car/geometry';
import { livery } from '../supernova/car/livery';
import { CORNERS, TYRES, WHEEL_RADIUS, type Part } from '../supernova/contract';

export interface ShowCar {
  livery: Livery;
  number: number;
  teamShort: string;
  /** team (TeamDef.id): picks the body design */
  teamId?: string;
  helmet: Livery;
}

/** A wing is bare carbon outside its painted field: `field` tells how far inside it a place lies (m). */
function paintedField(material: MeshPhysicalMaterial): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.bare = { value: new Color(carbon.color) };
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nattribute float field;\nvarying float vField;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvField = field;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nuniform vec3 bare;\nvarying float vField;')
      .replace('#include <color_fragment>', '#include <color_fragment>\nfloat edge = max(fwidth(vField), 1e-5);\ndiffuseColor.rgb = mix(bare, diffuseColor.rgb, smoothstep(-edge, edge, vField));');
  };
  material.customProgramCacheKey = () => 'painted-field';
}

function materialOf({ name, color, roughness, metalness = 0, finish, painted }: Part): MeshStandardMaterial {
  if (name.includes('-compound-')) return new MeshStandardMaterial({ color: COMPOUND_INFO.soft.color, roughness: 0.8, side: DoubleSide });
  if (finish === 'paint' || finish === 'carbon' || painted) {
    // The finish of a paint is that of its lacquer, and its metalness the share of flakes below.
    const lacquer = finish === 'carbon' ? { roughness, clearcoat: 0.6, clearcoatRoughness: 0.28 } : { roughness: 0.5, clearcoat: 1, clearcoatRoughness: roughness };
    const material = new MeshPhysicalMaterial({ color, metalness, side: DoubleSide, ...lacquer });
    if (painted) paintedField(material);
    return material;
  }
  return new MeshStandardMaterial({ color, roughness, metalness, side: DoubleSide });
}

/** From the coordinates of the part's group to those of the car. */
function placeOf({ group, corner }: Part): Matrix4 | undefined {
  if (!group || group === 'body' || corner === undefined) return undefined;
  const { x, z } = CORNERS[corner], { camber } = corner < 2 ? TYRES.front : TYRES.rear, side = Math.sign(x);
  return new Matrix4().makeRotationZ(side * camber).setPosition(x - side * Math.sin(camber) * WHEEL_RADIUS, WHEEL_RADIUS, z);
}

function geometryOf(part: Part): BufferGeometry {
  const { geometry, painted } = part, position = geometry.getAttribute('position');
  const out = new BufferGeometry();
  out.setAttribute('position', position.clone());
  out.setAttribute('normal', geometry.getAttribute('normal').clone());
  if (painted) {
    out.setAttribute('field', new BufferAttribute(Float32Array.from({ length: position.count }, (_, i) => painted(position.getX(i), position.getY(i), position.getZ(i))), 1));
  }
  out.setIndex(new BufferAttribute(geometry.index ? Uint32Array.from(geometry.index.array) : Uint32Array.from({ length: position.count }, (_, i) => i), 1));
  const place = placeOf(part);
  return place ? out.applyMatrix4(place) : out;
}

export function buildShowCar({ livery: colours, number, teamShort, teamId, helmet }: ShowCar, lod: Lod): Group {
  const team: TeamDef = { ...FILM_GRID.teams[0], id: teamId ?? teamShort, livery: colours }, paint = livery(team);
  // The body comes with a helmet in the colours of the team.
  const parts = [...buildCar(team, false, lod).filter(({ name }) => !name.startsWith('helmet')),
    noseNumber(number, paint), rearNumber(number, paint), ...cameraBar(false), ...buildHelmet(helmet, DETAILS[lod])];
  const batches = new Map<string, Part[]>();
  for (const part of parts) {
    const { name, color, roughness, metalness, finish, painted } = part;
    const key = [color, roughness, metalness, finish, !!painted, name.includes('-compound-')].join();
    batches.set(key, [...batches.get(key) ?? [], part]);
  }
  const car = new Group();
  car.name = 'show-car';
  for (const batch of batches.values()) {
    const pieces = batch.map(geometryOf), mesh = new Mesh(mergeGeometries(pieces), materialOf(batch[0]));
    for (const piece of pieces) piece.dispose();
    mesh.castShadow = mesh.receiveShadow = true;
    car.add(mesh);
  }
  for (const { geometry } of parts) geometry.dispose();
  return car;
}

export function disposeShowCar(car: Group): void {
  for (const mesh of car.children as Mesh<BufferGeometry, MeshStandardMaterial>[]) {
    mesh.geometry.dispose();
    mesh.material.dispose();
  }
  car.removeFromParent();
}
