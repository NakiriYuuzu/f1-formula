// Run from the repository root. Only this importer contacts EOX, never the game.
import { buildLayout, circuits, extras } from '../../src/supernova/circuit/catalog';
import type { BuiltTrack } from '../../src/core/types';
import { poseAt } from '../../src/track/project';
import config from '../circuits.json';
import { overpass, R_EARTH, snappedStart, type LL } from '../import-circuit';

const revision = 'fda4a2f74728fa033c81ba8d3b628966a4a095d2';
const source = await fetch(`https://raw.githubusercontent.com/bacinger/f1-circuits/${revision}/f1-circuits.geojson`);
if (!source.ok) throw Error(`Circuit origins: ${source.status}`);
const geo: { features: { properties: { id: string }; geometry: { coordinates: [number, number][] } }[] } = await source.json();
const origins = new Map(geo.features.map(f => [f.properties.id, f.geometry.coordinates[0]]));
const starts: Record<string, { startOffset?: number }> = config;
type Projection = { east: number; north: number; scale: number; bounds: ReturnType<typeof buildLayout>['bounds'] };
const previous: Record<string, Projection> = await Bun.file('tools/supernova/projections.json').json();
const projections: Record<string, Projection> = {};
const maps: Record<string, { x: number; z: number; span: number; length: number }> = {};
const rad = Math.PI / 180;

// The other routes come from another survey and sit up to 4 m from the mapped track.
const boxes = extras.map(([, source]) => {
  const [lon, lat] = origins.get(source)!;
  return `way["highway"="raceway"](${[lat - .03, lon - .04, lat + .03, lon + .04].map(n => n.toFixed(3)).join(',')});`;
}).join('');
const raceways = (await overpass(`[out:json][timeout:180];(${boxes});out tags geom;`)).map(w => w.geometry!);

/**
 * The shift (m) that lays the whole centre line on the lines it represents. One anchor point is not enough: smoothing
 * and forced straights move the start itself by up to 3.5 m. Zero where the map has no line that describes the lap.
 */
function fit(t: BuiltTrack, ways: LL[][], local: (p: LL) => [number, number]) {
  const segments: number[][] = [];
  for (const points of ways.map(way => way.map(local))) {
    for (let i = 1; i < points.length; i++) {
      const [ax, az] = points[i - 1], [bx, bz] = points[i];
      if (Math.hypot(ax, az) < 6000) segments.push([ax, az, bx - ax, bz - az, (bx - ax) ** 2 + (bz - az) ** 2 || 1]);
    }
  }
  const distances = (dx: number, dz: number) => {
    const out: number[] = [];
    for (let i = 0; i < t.count; i += 5) {
      const x = t.px[i] + dx, z = t.pz[i] + dz;
      let best = Infinity;
      for (const [ax, az, ux, uz, d2] of segments) {
        const u = Math.max(0, Math.min(1, ((x - ax) * ux + (z - az) * uz) / d2));
        best = Math.min(best, (ax + u * ux - x) ** 2 + (az + u * uz - z) ** 2);
      }
      out.push(Math.sqrt(best));
    }
    return out;
  };
  const cost = (dx: number, dz: number) => distances(dx, dz).reduce((sum, d) => sum + Math.min(d, 12), 0);
  let [dx, dz] = [0, 0], least = cost(0, 0);
  for (const step of [2, .5, .1]) {
    const [x, z] = [dx, dz];
    for (let i = -4; i <= 4; i++) for (let j = -4; j <= 4; j++) {
      const c = cost(x + i * step, z + j * step);
      if (c < least) [least, dx, dz] = [c, x + i * step, z + j * step];
    }
  }
  const median = distances(dx, dz).sort((a, b) => a - b)[Math.floor(t.count / 10)];
  return median < 1.5 ? { dx, dz } : { dx: 0, dz: 0 };
}

for (const { id } of circuits) {
  const t = buildLayout(id);
  const survey = extras.find(([key]) => key === id);
  const osm = survey ? undefined : await snappedStart(id);
  const [lon, lat] = osm ? [osm.start.lon, osm.start.lat] : origins.get(survey![1])!;
  // Imported OSM lines begin startOffset metres after the geographic anchor.
  const anchor = survey ? { x: 0, z: 0 } : poseAt(t, t.length - (starts[id].startOffset ?? 0), 0);
  const x = Math.round((Math.min(...t.px) + Math.max(...t.px)) / 2);
  const z = Math.round((Math.min(...t.pz) + Math.max(...t.pz)) / 2);
  const span = 4096;
  // Mercator units per survey metre: the centre lines are measured on a smaller sphere than Web Mercator's.
  const scale = 6378137 / (R_EARTH * Math.cos(lat * rad));
  const e = 6378137 * lon * rad, n = 6378137 * Math.asinh(Math.tan(lat * rad));
  const shift = fit(t, osm ? [osm.loop] : raceways, p => [anchor.x + (6378137 * p.lon * rad - e) / scale,
    anchor.z + (n - 6378137 * Math.asinh(Math.tan(p.lat * rad))) / scale]);
  const east = e + (x - anchor.x + shift.dx) * scale;
  const north = n - (z - anchor.z + shift.dz) * scale;
  projections[id] = { east, north, scale, bounds: t.bounds };
  const r = span * scale / 2;
  const bbox = [east - r, north - r, east + r, north + r].map(Math.round).join(',');
  const url = `https://tiles.maps.eox.at/wms?service=WMS&request=GetMap&version=1.1.1&layers=s2cloudless_3857&styles=&srs=EPSG:3857&bbox=${bbox}&width=512&height=512&format=image/jpeg`;
  const path = `public/supernova/earth/${id}.jpg`;
  const { east: e0, north: n0, scale: s0 } = previous[id] ?? {};
  if (e0 !== east || n0 !== north || s0 !== scale || !await Bun.file(path).exists()) {
    const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!response.ok || bytes[0] !== 255 || bytes[1] !== 216 || bytes.length < 3000) throw Error(`${id}: ${response.status}, ${bytes.length} bytes`);
    await Bun.write(path, bytes, { createPath: true });
  }
  maps[id] = { x, z, span, length: Math.round(t.length * 100) / 100 };
  console.log(id, `shift ${shift.dx.toFixed(1)}, ${shift.dz.toFixed(1)} m`);
}
await Bun.write('tools/supernova/projections.json', JSON.stringify(projections, null, 2) + '\n');
await Bun.write('src/supernova/circuit/earth.json', JSON.stringify(maps, null, 2) + '\n');
