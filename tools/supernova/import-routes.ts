/** Rebuild Supernova's extra routes. Run with Bun; only the importer needs network access. */
import { REAL_TRACK_DEFS } from '../../src/data/tracks';

const revision = 'fda4a2f74728fa033c81ba8d3b628966a4a095d2';
const url = `https://raw.githubusercontent.com/bacinger/f1-circuits/${revision}/f1-circuits.geojson`;
const cache = process.argv[2] ?? '/tmp/nova-real/supernova';
async function cached(name: string, remote: string) {
  const file = Bun.file(`${cache}/${name}`);
  if (!await file.exists()) {
    const response = await fetch(remote);
    if (!response.ok) throw Error(`${name}: HTTP ${response.status}`);
    await Bun.write(file, await response.text(), { createPath: true });
  }
  return file;
}

const input = await cached('f1-circuits.geojson', url);
if (new Bun.CryptoHasher('sha256').update(await input.arrayBuffer()).digest('hex') !==
    '71b8ca6b456994c34320f39c1f5682a09cab87f632e4eb3f5b318106ba609c63') throw Error('Unexpected route dataset');
const known = new Set(['bh-2002', 'cn-2004', 'mc-1929', 'gb-1948', 'be-1925', 'it-1922', 'sg-2008',
  'jp-1962', 'us-2012', 'br-1940', 'ae-2009', 'my-1999', 'us-2023']);
const entries: string[] = [];
for (const { properties, geometry } of (await input.json()).features) {
  const { id } = properties;
  if (known.has(id)) continue;
  const ll: [number, number][] = geometry.coordinates;
  const [lon, lat] = ll[0];
  if (ll.at(-1)?.[0] !== lon || ll.at(-1)?.[1] !== lat) throw Error(`${id}: open loop`);
  const east = 111195 * Math.cos(lat * Math.PI / 180);
  const points = ll.map(([x, y]) => [(x - lon) * east, (lat - y) * 111195]);
  const dist = [0];
  for (let i = 1; i < points.length; i++) {
    const [x, z] = points[i];
    dist.push(dist[i - 1] + Math.hypot(x - points[i - 1][0], z - points[i - 1][1]));
  }
  let j = 1;
  const locations = Array.from({ length: 96 }, (_, i) => {
    const s = dist.at(-1)! * i / 96;
    while (dist[j] < s) j++;
    const f = (s - dist[j - 1]) / (dist[j] - dist[j - 1]);
    const [x, y] = ll[j - 1];
    return `${(y + f * (ll[j][1] - y)).toFixed(6)},${(x + f * (ll[j][0] - x)).toFixed(6)}`;
  });
  const file = Bun.file(`${cache}/${id}.json`);
  if (!await file.exists()) {
    await Bun.sleep(1100); // OpenTopoData public API: one request per second.
    const result = await fetch(`https://api.opentopodata.org/v1/srtm30m?locations=${locations.join('%7C')}`);
    if (!result.ok) throw Error(`${id}: HTTP ${result.status}`);
    const data = await result.json();
    await Bun.write(file, JSON.stringify(data.results.map((r: {elevation: number}) => r.elevation)));
  }
  const h: number[] = await file.json();
  if (h.length !== locations.length || !h.every(Number.isFinite)) throw Error(`${id}: missing heights`);
  points.pop();
  // Preserve the line and order. Paul Ricard is traced in reverse in the source.
  if (id === 'fr-1969') {
    points.push(...points.splice(1).reverse());
    h.push(...h.splice(1).reverse());
  }
  const xy = points.flatMap(([x, z]) => [Math.round(x * 100), Math.round(z * 100)]);
  entries.push(`  "${id}": ${JSON.stringify({ xy, h })}`);
}
if (entries.length + REAL_TRACK_DEFS.length !== 40) throw Error('Incomplete registry');
await Bun.write(new URL('../../src/supernova/circuit/routes.json', import.meta.url), `{
${entries.join(',\n')}
}\n`);
