/** The foam markers of the run-off, for the WebGL scene (markerPieces.ts has their shape). */
import * as THREE from 'three';
import type { BuiltTrack } from '../../core/types';
import { trackMarkers } from '../../race/markers';
import type { Disposer } from '../core/disposer';
import { MARKER_PIECES, MarkerField } from './markerPieces';

const UP = new THREE.Vector3(0, 1, 0);

export class FoamMarkers {
  readonly mesh: THREE.InstancedMesh;
  private readonly field: MarkerField;
  private lastTime = Number.NaN;

  constructor(track: BuiltTrack, disposer: Disposer) {
    const places = trackMarkers(track);
    const box = disposer.add(new THREE.BoxGeometry(1, 1, 1));
    const foam = disposer.add(new THREE.MeshStandardMaterial({ roughness: 0.92 }));
    this.mesh = disposer.add(new THREE.InstancedMesh(box, foam, places.length * MARKER_PIECES));
    this.mesh.castShadow = true;
    // they stand all around the lap
    this.mesh.frustumCulled = false;
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const turn = new THREE.Quaternion();
    const size = new THREE.Vector3();
    const colors = { red: new THREE.Color(0.68, 0.06, 0.015), white: new THREE.Color(0.78, 0.78, 0.75) };
    this.field = new MarkerField(places, (block, b) => {
      this.mesh.setMatrixAt(block, matrix.compose(position.set(b.x, b.y, b.z), turn.setFromAxisAngle(UP, b.yaw), size.set(b.width, b.height, b.depth)));
      this.mesh.setColorAt(block, b.red ? colors.red : colors.white);
    });
  }

  update(broken: readonly number[] | undefined, time: number): void {
    const elapsed = time - this.lastTime;
    this.lastTime = time;
    if (this.field.update(broken ?? [], time, !(elapsed >= 0 && elapsed <= 0.5))) this.mesh.instanceMatrix.needsUpdate = true;
  }
}
