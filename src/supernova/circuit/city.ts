import { ShapeUtils, Vector2 } from 'three';
import type { SceneryContext } from '../../render/track/context';
import { Batch, type Point } from './geometry';
import earth from './earth.json';

// Height, then the open exterior ring in survey metres (east, south).
export type Footprint = [number, ...number[]];

export interface City {
  buildings: Footprint[];
  occupied: Uint8Array;
}

export async function loadCity(id: string): Promise<City | undefined> {
  if (!Object.hasOwn(earth, id)) return;
  const path = `../supernova/city/${id}`;
  const [data, land] = await Promise.all([fetch(`${path}.json`), fetch(`${path}.png`)]);
  if (!data.ok || !land.ok) throw Error(`無法載入 ${id} 建築資料`);
  const buildings: Footprint[] = await data.json();
  const image = await createImageBitmap(await land.blob());
  const context = new OffscreenCanvas(512, 512).getContext('2d')!;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, 512, 512);
  image.close();
  const map = earth[id as keyof typeof earth];
  context.fillStyle = 'white';
  for (const ring of buildings) {
    context.beginPath();
    for (let i = 1; i < ring.length; i += 2) context.lineTo(256 + (ring[i] - map.x) / 8, 256 + (ring[i + 1] - map.z) / 8);
    context.fill();
  }
  const pixels = context.getImageData(0, 0, 512, 512).data;
  const occupied = new Uint8Array(512 * 512);
  for (let i = 0; i < occupied.length; i++) occupied[i] = pixels[4 * i];
  return { buildings, occupied };
}

export function buildCity(ctx: SceneryContext, ground: (x: number, z: number) => number, buildings: Footprint[]) {
  const { track, frame } = ctx;
  const map = earth[track.def.id as keyof typeof earth];
  if (!map || !buildings.length) return [];
  const scale = track.length / map.length;
  const walls = [0x9d9789, 0xbfb7a9, 0xd2cfc6, 0x819099, 0xb68e76].map(c => new Batch('Facade', c, .78, 'facade'));
  const roofs = [0x667078, 0xb1ac9f, 0x884d39].map(c => new Batch('Rooftop', c, .88));
  const trim = new Batch('Roof coping', 0xccc7ba, .74);
  const plant = new Batch('Service rooms', 0x888984, .68);
  const balconies = new Batch('Balcony glass', 0x48616c, .22, 'glass', .4);
  for (const footprint of buildings) {
    const ring: Vector2[] = [];
    let x = 0, z = 0;
    for (let i = 1; i < footprint.length; i += 2) {
      const point = new Vector2(footprint[i] * scale, footprint[i + 1] * scale);
      x += point.x;
      z += point.y;
      ring.push(point);
    }
    x /= ring.length;
    z /= ring.length;
    let radius = 0;
    for (const p of ring) radius = Math.max(radius, Math.hypot(p.x - x, p.y - z));
    if (!frame.isClear(x, z, radius + 3) || ctx.exclusions.some(e => Math.hypot(x - e.x, z - e.z) < radius + e.r)) continue;
    const base = ring.map(p => ground(p.x, p.y));
    const top = Math.max(...base) + footprint[0], bottom = Math.min(...base) - 1;
    const seed = Math.abs(Math.round(x * 7 + z * 17));
    const wall = walls[seed % walls.length], roof = roofs[seed % (footprint[0] > 12 ? 2 : 3)];
    const rim: Point[] = ring.map(p => [p.x, top, p.y]);
    const residential = footprint[0] >= 10 && footprint[0] < 65 && seed % 3 !== 0 && frame.nearestWithin(x, z, 140);
    const outward = Math.sign(ShapeUtils.area(ring));
    for (let i = 0; i < rim.length; i++) {
      const a = rim[i], b = rim[(i + 1) % rim.length];
      wall.quad([a[0], bottom, a[2]], [b[0], bottom, b[2]], b, a);
      if (footprint[0] > 12) trim.quad(a, b, [b[0], top + .45, b[2]], [a[0], top + .45, a[2]]);
      const length = Math.hypot(b[0] - a[0], b[2] - a[2]);
      if (!residential || length < 7) continue;
      const dx = outward * (b[2] - a[2]) / length, dz = outward * (a[0] - b[0]) / length;
      for (let y = top - 3.3; y > top - footprint[0] + 2; y -= 3.3) {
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
    if (centre && largest > 120 && footprint[0] > 12) plant.box(...centre, 3, 1.6, 4);
  }
  return [...walls, ...roofs, trim, plant, balconies].flatMap(batch => {
    batch.flush('City');
    return batch.parts;
  });
}
