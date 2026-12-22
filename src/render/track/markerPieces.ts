/**
 * The foam markers of src/race/markers.ts as blocks: twelve pieces that stand as one post until a car runs through it, then
 * lie scattered down the road. Both renderers draw them from here.
 */
import { forwardX, forwardZ, rightX, rightZ } from '../../core/math';
import type { TrackMarker } from '../../race/markers';

export const MARKER_PIECES = 12;
/** One piece of a whole marker (m): two side by side, six courses. */
const WIDE = 0.3;
const HIGH = 0.16;
const DEEP = 0.3;
/** Seconds until the pieces lie still. */
const FLIGHT = 1.6;

export interface MarkerPiece {
  x: number;
  y: number;
  z: number;
  yaw: number;
  width: number;
  height: number;
  depth: number;
  /** a red-orange course, else a white one */
  red: boolean;
}

/** A fixed number in 0..1 for one property of one piece. */
function chance(marker: number, piece: number, property: number): number {
  const v = Math.sin(marker * 127.1 + piece * 311.7 + property * 74.7) * 43758.5453;
  return v - Math.floor(v);
}

/** Piece `piece` of the marker with this index, `since` seconds after it broke (below 0: whole). */
function markerPiece(m: TrackMarker, index: number, piece: number, since: number): MarkerPiece {
  const course = Math.floor(piece / 2);
  const across = ((piece % 2) - 0.5) * WIDE;
  const base = (course + 0.5) * HIGH;
  const red = course === 2 || course === 3;
  if (since < 0) {
    return { x: m.x + rightX(m.yaw) * across, y: m.y + base, z: m.z + rightZ(m.yaw) * across, yaw: m.yaw, width: WIDE, height: HIGH, depth: DEEP, red };
  }
  const r = (property: number): number => chance(index, piece, property);
  const t = Math.min(since, FLIGHT);
  const slide = 1 - ((1 - t / FLIGHT) ** 3);
  const along = (1.5 + 13 * r(1) ** 2) * slide;
  // some of it always ends up on the road
  const aside = across + ((r(2) - 0.5) * 7 - Math.sign(m.lateral) * 2) * slide;
  const height = HIGH * (0.55 + 0.45 * r(3));
  return {
    x: m.x + forwardX(m.yaw) * along + rightX(m.yaw) * aside,
    y: m.y + Math.max(height / 2, base + (1 + 3.5 * r(4)) * t - 4.9 * t * t),
    z: m.z + forwardZ(m.yaw) * along + rightZ(m.yaw) * aside,
    yaw: m.yaw + (r(5) * 9 - 4.5) * slide,
    width: WIDE * (0.5 + 0.5 * r(6)),
    height,
    depth: DEEP * (0.4 + 0.6 * r(7)),
    red,
  };
}

/** The pieces of every marker of a track. `put` receives each piece that moved, under its number in the whole track. */
export class MarkerField {
  /** when each broken marker broke, in race time */
  private readonly brokenAt = new Map<number, number>();
  private readonly places: readonly TrackMarker[];
  private readonly put: (block: number, piece: MarkerPiece) => void;

  constructor(places: readonly TrackMarker[], put: (block: number, piece: MarkerPiece) => void) {
    this.places = places;
    this.put = put;
    places.forEach((_, i) => this.place(i, -1));
  }

  isBroken(index: number): boolean {
    return this.brokenAt.has(index);
  }

  /** `seek`: the clock jumped, so what is broken by now has long come to rest. Returns true if a piece moved. */
  update(broken: readonly number[], time: number, seek: boolean): boolean {
    const reset = this.brokenAt.size > 0 && (seek || broken.length < this.brokenAt.size);
    if (reset) {
      for (const i of this.brokenAt.keys()) this.place(i, -1);
      this.brokenAt.clear();
    }
    let moved = reset;
    for (const i of broken) if (i < this.places.length && !this.brokenAt.has(i)) this.brokenAt.set(i, seek || reset ? time - FLIGHT : time);
    for (const [i, at] of this.brokenAt) {
      // one more after the flight, for the frame that ends it
      if (time - at > FLIGHT + 0.5) continue;
      this.place(i, time - at);
      moved = true;
    }
    return moved;
  }

  private place(index: number, since: number): void {
    for (let i = 0; i < MARKER_PIECES; i++) this.put(index * MARKER_PIECES + i, markerPiece(this.places[index], index, i, since));
  }
}
