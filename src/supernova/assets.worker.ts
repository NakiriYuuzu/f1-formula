import type { City } from './circuit/city';
import { buildModels } from './assets';
import { circuits } from './circuit/catalog';

onmessage = ({ data }: MessageEvent<{ id: string; includeCars: boolean; city?: City }>) => {
  const id = circuits.some(c => c.id === data.id) ? data.id : 'coast';
  const models = buildModels(id, data.includeCars, data.city);
  const cars = models.teams.flatMap(team => [team.car, ...team.numbers]);
  const transfer = [models.track, ...cars].flatMap(mesh => [mesh.vertices.buffer, mesh.indices.buffer]);
  transfer.push(models.lamps.buffer);
  postMessage(models, { transfer });
};
