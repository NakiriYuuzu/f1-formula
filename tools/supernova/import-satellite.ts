// Run from the repository root. Only this importer contacts EOX, never the game.
import { buildLayout, circuits, extras } from '../../src/supernova/circuit/catalog';
import { poseAt } from '../../src/track/project';
import config from '../circuits.json';

const revision = 'fda4a2f74728fa033c81ba8d3b628966a4a095d2';
const source = await fetch(`https://raw.githubusercontent.com/bacinger/f1-circuits/${revision}/f1-circuits.geojson`);
if (!source.ok) throw Error(`Circuit origins: ${source.status}`);
const geo: { features: { properties: { id: string }; geometry: { coordinates: [number, number][] } }[] } = await source.json();
const origins = new Map(geo.features.map(f => [f.properties.id, f.geometry.coordinates[0]]));
const starts: Record<string, { start: number[]; startOffset?: number }> = config;
const projections: Record<string, { east: number; north: number; scale: number; bounds: ReturnType<typeof buildLayout>['bounds'] }> = {};
const maps: Record<string, { x: number; z: number; span: number; length: number }> = {};
for (const { id } of circuits) {
  const t = buildLayout(id);
  const survey = extras.find(([key]) => key === id);
  const [lon, lat] = survey ? origins.get(survey[1])! : [starts[id].start[1], starts[id].start[0]];
  // Imported OSM lines begin startOffset metres after the geographic anchor.
  const anchor = survey ? { x: 0, z: 0 } : poseAt(t, t.length - (starts[id].startOffset ?? 0), 0);
  const x = Math.round((Math.min(...t.px) + Math.max(...t.px)) / 2);
  const z = Math.round((Math.min(...t.pz) + Math.max(...t.pz)) / 2);
  const span = 4096;
  const rad = Math.PI / 180, scale = 1 / Math.cos(lat * rad);
  const east = 6378137 * lon * rad + (x - anchor.x) * scale;
  const north = 6378137 * Math.asinh(Math.tan(lat * rad)) - (z - anchor.z) * scale;
  projections[id] = { east, north, scale, bounds: t.bounds };
  const r = span * scale / 2;
  const bbox = [east - r, north - r, east + r, north + r].map(Math.round).join(',');
  const url = `https://tiles.maps.eox.at/wms?service=WMS&request=GetMap&version=1.1.1&layers=s2cloudless_3857&styles=&srs=EPSG:3857&bbox=${bbox}&width=512&height=512&format=image/jpeg`;
  const path = `public/supernova/earth/${id}.jpg`;
  if (!await Bun.file(path).exists()) {
    const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!response.ok || bytes[0] !== 255 || bytes[1] !== 216 || bytes.length < 3000) throw Error(`${id}: ${response.status}, ${bytes.length} bytes`);
    await Bun.write(path, bytes, { createPath: true });
  }
  maps[id] = { x, z, span, length: Math.round(t.length * 100) / 100 };
  console.log(id);
}
await Bun.write('tools/supernova/projections.json', JSON.stringify(projections, null, 2) + '\n');
await Bun.write('src/supernova/circuit/earth.json', JSON.stringify(maps, null, 2) + '\n');
