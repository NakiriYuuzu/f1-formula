/** Marshals at their posts: the motion of effects/marshal.ts on the shared skeleton. */
import { Matrix4, Vector3 } from 'three';
import { BONE } from '../../render/track/pitCrewPose';
import { marshal, type Task } from '../effects/marshal';
import { grasp, grip } from './hands';
import { fromSegments, type Segments } from './segments';
import { createFigure, type Figure } from './skeleton';

const start = new Vector3(), end = new Vector3(), way = new Vector3(), elbow = new Vector3();
export function marshalFigure(task: Task, time: number, seed: number): Figure {
  const { segments, pole, board } = marshal(task, time, seed), all = (name: string) => segments.filter(([own]) => own === name).map(([, m]) => m) as unknown as readonly [Matrix4, Matrix4];
  const parts: Segments = { torso: all('torso')[0], head: all('head')[0], upperArm: all('upperArm'), foreArm: all('foreArm'), thigh: all('thigh'), shin: all('shin') };
  const figure = fromSegments(createFigure(), parts);
  (['L', 'R'] as const).forEach((side, i) => {
    if (!pole && !board) { grip(figure, side, .35); return; }
    end.set(0, BONE.foreArm, 0).applyMatrix4(parts.foreArm[i]);
    start.setFromMatrixPosition(parts.foreArm[i]);
    elbow.copy(start).sub(way.setFromMatrixPosition(parts.upperArm[i]).lerp(end, .5));
    // Around the pole, or around the edge of the board.
    if (pole) way.set(0, 1, 0).transformDirection(pole); else way.set(0, 1, 0);
    start.subVectors(end, start);
    grasp(figure, side, [end.x, end.y, end.z], [way.x, way.y, way.z], board ? [i ? .3 : -.3, 0, 1] : [start.x, start.y, start.z], [elbow.x, elbow.y, elbow.z], board ? .7 : 1);
  });
  return figure;
}
