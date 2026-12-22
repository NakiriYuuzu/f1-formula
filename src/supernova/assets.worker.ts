import { buildModels } from './assets';
import { buildLayout, circuits } from './circuit/catalog';
import { buffersOf, makeLand } from './circuit/loadGround';

onmessage = async ({ data }: MessageEvent<{ id: string; includeCars: boolean; base: string }>) => {
  const id = circuits.some(c => c.id === data.id) ? data.id : 'coast';
  try {
    const models = buildModels(id, data.includeCars, id === 'coast' ? undefined : await makeLand(buildLayout(id), data.base));
    postMessage(models, { transfer: [...buffersOf(models)] });
  } catch (reason) {
    postMessage({ error: reason instanceof Error ? reason.message : String(reason) });
  }
};
