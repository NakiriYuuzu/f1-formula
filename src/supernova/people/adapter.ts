/**
 * Until the choreography of the stop moves these people itself: the pit crew as render/track/pitCrew.ts poses it for the WebGL edition, on the shared
 * skeleton. To be deleted when film/look-pit-motion arrives, with its one use in racing.ts.
 */
import { InstancedMesh, Matrix4, Quaternion, Vector3 } from 'three';
import type { PitCrew } from '../../render/track/pitCrew';
import { SEGMENTS } from '../../render/track/pitCrewRig';
import { grip } from './hands';
import type { Gather, Kit, Person } from './person';
import { fromSegments, type Segments } from './segments';
import { createFigure, type Figure } from './skeleton';

export function crewPeople(crew: PitCrew, kits: readonly { colour: readonly [number, number, number]; kit: Kit }[]): Gather {
  const meshes = Object.fromEntries(SEGMENTS.map(name => [name, crew.group.children.find((m): m is InstancedMesh => m instanceof InstancedMesh && m.name === `crewRig-${name}`)!]));
  const carried = crew.group.children.filter((m): m is InstancedMesh => m instanceof InstancedMesh && ['crewTyres', 'crewGuns', 'crewJacks'].includes(m.name));
  const m = new Matrix4(), back = new Matrix4(), at = new Vector3(), turn = new Quaternion(), size = new Vector3(), ahead = new Vector3(), thing = new Vector3();
  const figures: Figure[] = [];
  return () => {
    if (!crew.group.visible || !meshes.torso) return [];
    const things = carried.flatMap(mesh => Array.from({ length: mesh.count }, (_, i) => { mesh.getMatrixAt(i, m); return [m.elements[12], m.elements[13], m.elements[14]] as const; }));
    return Array.from({ length: meshes.torso.count }, (_, i): Person => {
      meshes.torso.getMatrixAt(i, m);
      m.decompose(at, turn, size);
      const scale = size.y;
      ahead.set(0, 0, 1).applyQuaternion(turn);
      const yaw = Math.atan2(ahead.x, ahead.z), x = at.x, z = at.z;
      // The ground is under the lower ankle, which the rig holds 95 mm over it.
      let y = Infinity;
      for (const s of [0, 1]) { meshes.shin.getMatrixAt(2 * i + s, m); y = Math.min(y, m.elements[13] + m.elements[5] * .42 - .095 * scale); }
      let figure: Person['figure'] | undefined;
      const colour = meshes.torso.instanceColor?.array.subarray(3 * i, 3 * i + 3) ?? [1, 1, 1];
      let kit: Kit | undefined, least = Infinity;
      for (const { colour: [r, g, b], kit: own } of kits) { const off = Math.abs(r - colour[0]) + Math.abs(g - colour[1]) + Math.abs(b - colour[2]); if (off < least) { least = off; kit = own; } }
      return { x, y, z, yaw, scale, outfit: 'crew', seed: (i * .61803399 + .071) % 1, kit,
        // Worked out only for those who are seen.
        get figure() {
          if (figure) return figure;
          back.makeRotationY(yaw).scale(size.setScalar(scale)).setPosition(x, y, z).invert();
          const own = (mesh: InstancedMesh, n: number) => { const out = new Matrix4(); mesh.getMatrixAt(n, out); return out.premultiply(back); };
          const segments: Segments = { torso: own(meshes.torso, i), head: own(meshes.head, i), upperArm: [own(meshes.upperArm, 2 * i), own(meshes.upperArm, 2 * i + 1)], foreArm: [own(meshes.foreArm, 2 * i), own(meshes.foreArm, 2 * i + 1)],
            thigh: [own(meshes.thigh, 2 * i), own(meshes.thigh, 2 * i + 1)], shin: [own(meshes.shin, 2 * i), own(meshes.shin, 2 * i + 1)] };
          figure = fromSegments(figures[i] ??= createFigure(), segments);
          const holds = things.some(([tx, ty, tz]) => thing.set(tx - x, ty - y, tz - z).length() < 1.25);
          for (const s of ['L', 'R'] as const) grip(figure, s, holds ? .8 : .3);
          return figure;
        } };
    });
  };
}
