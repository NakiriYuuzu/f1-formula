import { Matrix4, Vector3 } from 'three';
import { CASCADES } from './frame';

/** One box of the sun's shadow: a square seen from the sun, in the frame of `SunBoxes.view` (m). */
export interface SunBox { x: number; y: number; reach: number; texel: number }
export interface SunBoxes {
  /** world to metres across the light (x, y) and 0..1 along it, away from the sun */
  view: Matrix4;
  /** metres from 0 to 1 along the light */
  depth: number;
  boxes: SunBox[];
}
export interface SunSight {
  /** towards the sun */
  sun: Vector3;
  eye: Vector3;
  /** where the camera looks */
  ahead: Vector3;
  /** the followed car */
  focus: Vector3;
  /** half the height of the picture at the followed car (m) */
  halfHeight: number;
}

/** The ground is taken to rise or fall by this much inside the largest box (m). */
const RELIEF = 60;
/** Under a low sun a box covers ground much farther away than it is wide. Beyond this many times its reach it may miss some. */
const LONGEST = 2.2;
/** From an aerial camera the boxes grow with what is in the picture: this half height (m) is still a normal view, and this is the most. */
const CLOSE = 18, LARGEST = 8;
/** The grid of texels turns with the sun about an anchor, which follows the car at this distance (m). */
const TETHER = 96;
/** Views whose largest boxes lie this close together, as a share of their reach, use one. */
const SHARED = .3;

/**
 * Places the boxes of the sun's shadow around a view: the smallest around the followed car, each larger one reaching farther
 * ahead. All share one direction, one depth and nested texels, so a shader can go from one to the next at any point. Edges of
 * shadows stand still while the car moves: the boxes move by whole texels.
 */
export class SunCascades {
  private readonly anchors: Vector3[] = [];
  private readonly x = new Vector3();
  private readonly y = new Vector3();
  /** the largest box drawn last, for the next view of the same frame */
  private last?: SunBoxes & { sun: Vector3; anchor: Vector3; along: number; scale: number };

  constructor(private readonly reach: readonly number[], private readonly size: number) {
    if (reach.length > CASCADES) throw Error(`At most ${CASCADES} cascades`);
  }

  /** `shared`: the largest box is the one that the view before drew. */
  fit(slot: number, first: boolean, { sun, eye, ahead, focus, halfHeight }: SunSight): SunBoxes & { shared: boolean } {
    const { x, y, reach, size } = this;
    x.set(0, +(sun.y <= .9), +(sun.y > .9)).cross(sun).normalize();
    y.crossVectors(sun, x);
    const scale = Math.min(LARGEST, 2 ** Math.max(0, Math.ceil(Math.log2(halfHeight / CLOSE))));
    const far = reach[reach.length - 1] * scale;

    let anchor = this.anchors[slot];
    if (!anchor) this.anchors[slot] = anchor = focus.clone();
    const drift = focus.clone().sub(anchor);
    if (drift.length() > TETHER * scale) {
      // By whole texels of the largest box, which are whole texels of the others too.
      const step = 2 * far / size, whole = (a: Vector3) => Math.round(drift.dot(a) / step) * step;
      const right = whole(x), up = whole(y);
      anchor.addScaledVector(sun, drift.dot(sun)).addScaledVector(x, right).addScaledVector(y, up);
    }

    const level = new Vector3(ahead.x, 0, ahead.z).normalize(), distance = eye.distanceTo(focus);
    const centres = reach.map(r => distance > .8 * r * scale ? focus
      : new Vector3(eye.x, focus.y, eye.z).addScaledVector(level, .8 * r * scale));
    const offset = new Vector3(), largest = centres[centres.length - 1];

    const last = !first && this.last?.scale === scale && this.last.sun.equals(sun) ? this.last : undefined;
    if (last) {
      offset.copy(largest).sub(last.anchor);
      const box = last.boxes[last.boxes.length - 1], room = SHARED * far;
      if (Math.abs(offset.dot(x) - box.x) < room && Math.abs(offset.dot(y) - box.y) < room && Math.abs(offset.dot(sun) - last.along) < room) {
        const boxes = [...this.boxes(centres, last.anchor, scale).slice(0, -1), box];
        return { view: last.view, depth: last.depth, boxes, shared: true };
      }
    }
    const along = offset.copy(largest).sub(anchor).dot(sun);
    const half = Math.min(LONGEST, Math.sqrt(1 - sun.y * sun.y) / sun.y) * far + RELIEF * scale + SHARED * far;
    const depth = 2 * half, from = along + half;
    const view = new Matrix4().set(
      x.x, x.y, x.z, -x.dot(anchor),
      y.x, y.y, y.z, -y.dot(anchor),
      -sun.x / depth, -sun.y / depth, -sun.z / depth, (from + sun.dot(anchor)) / depth,
      0, 0, 0, 1,
    );
    const boxes = this.boxes(centres, anchor, scale);
    this.last = { view, depth, boxes, sun: sun.clone(), anchor: anchor.clone(), along, scale };
    return { view, depth, boxes, shared: false };
  }

  private boxes(centres: Vector3[], anchor: Vector3, scale: number) {
    const offset = new Vector3();
    return centres.map((centre, i): SunBox => {
      const reach = this.reach[i] * scale, texel = 2 * reach / this.size;
      offset.copy(centre).sub(anchor);
      const whole = (a: Vector3) => Math.round(offset.dot(a) / texel) * texel;
      return { x: whole(this.x), y: whole(this.y), reach, texel };
    });
  }
}

/** World to clip space of the map of one box. */
export const boxClip = ({ x, y, reach }: SunBox, view: Matrix4) => new Matrix4()
  .set(1 / reach, 0, 0, -x / reach, 0, 1 / reach, 0, -y / reach, 0, 0, 1, 0, 0, 0, 0, 1).multiply(view);
