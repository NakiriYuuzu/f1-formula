import { LENGTH, pointAt, project } from './circuit';
import type { Simulation } from './simulation';

export function mapFor(sim: Simulation) {
  const t = sim.route?.track;
  const points = t ? Array.from(t.px, (x, i) => ({ x, z: t.pz[i] }))
    : Array.from({ length: 240 }, (_, i) => pointAt(i * LENGTH / 240));
  const x = points.map(p => p.x), z = points.map(p => p.z);
  const minX = Math.min(...x), maxX = Math.max(...x), minZ = Math.min(...z), maxZ = Math.max(...z);
  const scale = Math.min(162 / (maxX - minX), 98 / (maxZ - minZ));
  const sx = (value: number) => (90 + scale * (value - (maxX + minX) / 2)).toFixed(2);
  const sz = (value: number) => (58 + scale * (value - (maxZ + minZ) / 2)).toFixed(2);
  const length = t?.length ?? LENGTH;
  const marker = document.querySelector('#map circle')!;
  const progress = document.querySelector('#progress')!;
  document.querySelector('#distance')!.textContent = `${(length / 1000).toFixed(3)} km`;
  document.querySelector('#map path')!.setAttribute('d', `M${points.map(p => `${sx(p.x)},${sz(p.z)}`).join(' ')}Z`);
  return () => {
    const car = sim.cars[0];
    const { s } = sim.route?.project(car) ?? project(car.x, car.z);
    marker.setAttribute('cx', sx(car.x));
    marker.setAttribute('cy', sz(car.z));
    progress.textContent = `${Math.floor(s / length * 100)}%`;
  };
}
