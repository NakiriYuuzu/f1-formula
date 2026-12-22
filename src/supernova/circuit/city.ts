import { ShapeUtils, Vector2 } from 'three';
import type { SceneryContext } from '../../render/track/context';
import type { Part } from '../contract';
import { Batch, type Point } from './geometry';
import type { Ground } from './ground';

/** Every building this near the lap is built, and those of some height as far as the second distance (m). */
const NEAR = 450, FAR = 2600, TALL = 14;

export function buildCity({ track, frame, exclusions }: SceneryContext, { data: { buildings, scale }, heightAt }: Ground): Part[] {
  const { minX, maxX, minZ, maxZ } = track.bounds;
  const walls = [0x9d9789, 0xbfb7a9, 0xd2cfc6, 0x819099, 0xb68e76].map(c => new Batch('Facade', c, .78, 'facade'));
  const roofs = [0x667078, 0xb1ac9f, 0x884d39].map(c => new Batch('Rooftop', c, .88));
  const trim = new Batch('Roof coping', 0xccc7ba, .74);
  const plant = new Batch('Service rooms', 0x888984, .68);
  const balconies = new Batch('Balcony glass', 0x48616c, .22, 'glass', .4);
  for (const { height: mapped, base: underside, source, kind, ring: outline } of buildings) {
    const away = Math.max(minX - outline[0] / scale, outline[0] / scale - maxX, minZ - outline[1] / scale, outline[1] / scale - maxZ);
    // Grandstands have no windows: world.ts builds those of the circuit.
    if (kind === 'stand' || away > (mapped < TALL ? NEAR : FAR)) continue;
    const ring: Vector2[] = [];
    let x = 0, z = 0;
    for (let i = 0; i < outline.length; i += 2) {
      const point = new Vector2(outline[i] / scale, outline[i + 1] / scale);
      x += point.x;
      z += point.y;
      ring.push(point);
    }
    x /= ring.length;
    z /= ring.length;
    // Kiosks take the height of the towers around them for want of a better guess.
    const height = source === 'estimate' ? Math.min(mapped, 5 * Math.sqrt(Math.abs(ShapeUtils.area(ring)))) : mapped;
    const free = (x: number, z: number) => frame.isClear(x, z, 4) && !exclusions.some(e => Math.hypot(x - e.x, z - e.z) < e.r);
    const clear = ring.every((p, i) => {
      const next = ring[(i + 1) % ring.length], steps = Math.ceil(p.distanceTo(next) / 6);
      for (let k = 0; k < steps; k++) if (!free(p.x + (next.x - p.x) * k / steps, p.y + (next.y - p.y) * k / steps)) return false;
      return true;
    });
    if (!clear || !free(x, z)) continue;
    const base = ring.map(p => heightAt(p.x, p.y));
    const lowest = Math.min(...base), highest = Math.max(...base);
    const top = Math.max((lowest + highest) / 2 + height, highest + 2.5), bottom = underside ? highest + underside : lowest - 1;
    const seed = Math.abs(Math.round(x * 7 + z * 17));
    const wall = walls[seed % walls.length], roof = roofs[seed % (height > 12 ? 2 : 3)];
    const rim: Point[] = ring.map(p => [p.x, top, p.y]);
    const residential = height >= 10 && height < 65 && seed % 3 !== 0 && frame.nearestWithin(x, z, 140);
    const outward = Math.sign(ShapeUtils.area(ring));
    for (let i = 0; i < rim.length; i++) {
      const a = rim[i], b = rim[(i + 1) % rim.length];
      wall.quad([a[0], bottom, a[2]], [b[0], bottom, b[2]], b, a);
      if (height > 12) trim.quad(a, b, [b[0], top + .45, b[2]], [a[0], top + .45, a[2]]);
      const length = Math.hypot(b[0] - a[0], b[2] - a[2]);
      if (!residential || length < 7) continue;
      const dx = outward * (b[2] - a[2]) / length, dz = outward * (a[0] - b[0]) / length;
      for (let y = top - 3.3; y > top - height + 2; y -= 3.3) {
        const left: Point = [a[0] + dx, y, a[2] + dz], right: Point = [b[0] + dx, y, b[2] + dz];
        trim.quad([a[0], y, a[2]], [b[0], y, b[2]], right, left);
        trim.beam(left, right, .13, .2);
        balconies.quad(left, right, [right[0], y + .89, right[2]], [left[0], y + .89, left[2]]);
      }
    }
    const faces = ShapeUtils.triangulateShape(ring, []);
    let largest = 0;
    let centre: Point | undefined;
    for (const [a, b, c] of faces) {
      roof.tri(rim[a], rim[c], rim[b]);
      const area = Math.abs(ShapeUtils.area([ring[a], ring[b], ring[c]]));
      if (area > largest) {
        largest = area;
        centre = [(rim[a][0] + rim[b][0] + rim[c][0]) / 3, top + .8, (rim[a][2] + rim[b][2] + rim[c][2]) / 3];
      }
    }
    if (centre && largest > 120 && height > 12) plant.box(...centre, 3, 1.6, 4);
  }
  return [...walls, ...roofs, trim, plant, balconies].flatMap(batch => {
    batch.flush('City');
    return batch.parts;
  });
}
