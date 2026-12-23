/** Native Dawn render check. Run outside the app dependency tree, see README.md. */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { FILM_GRID } from '../../../src/data/filmGrid';
import { buildModels } from '../../../src/supernova/assets';
import { createRenderer } from '../../../src/supernova/renderer';
import { renderTier } from '../../../src/supernova/render/quality';
import { VERTEX_FLOATS } from '../../../src/supernova/mesh';
import { Simulation } from '../../../src/supernova/simulation';
import type { Camera } from '../../../src/supernova/pose';
import { openDevice } from '../render/dawn';

const dir = process.argv[2];
if (!dir) throw Error('Pass an output directory');
mkdirSync(dir, { recursive: true });
const { adapter, device, errors } = await openDevice();
// Every shader the renderer compiles passes through here, so that the negative controls can break one.
const compile = device.createShaderModule.bind(device);
const sources: string[] = [];
let sabotage = (code: string) => code;
device.createShaderModule = descriptor => {
  sources.push(descriptor.code);
  return compile({ ...descriptor, code: sabotage(descriptor.code) });
};
const width = 1280, height = 720, bytesPerRow = width * 4;
const format = 'rgba8unorm';
const tier = renderTier({ quality: 'high', graphics: {} });
const models = buildModels();
console.log(adapter.info.vendor, adapter.info.architecture, 'teams', models.teams.length, 'masts', models.lamps.length / 3);
assert.equal(models.teams.length, FILM_GRID.teams.length);
assert.equal(models.lamps.length, 28 * 3);
const target = device.createTexture({ size: [width, height], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
const buffer = device.createBuffer({size: bytesPerRow * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ});
const simulation = new Simulation();
const empty = { steer: 0, throttle: 0, brake: 0 };

function difference(a: Buffer, b: Buffer) {
  assert.equal(a.length, width * height * 4);
  assert.equal(a.length, b.length);
  let different = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 15) different++;
  }
  return different;
}

async function capture(name?: string) {
  const copy = device.createCommandEncoder();
  copy.copyTextureToBuffer({ texture: target }, { buffer, bytesPerRow }, [width, height]);
  device.queue.submit([copy.finish()]);
  await buffer.mapAsync(GPUMapMode.READ);
  const pixels = Buffer.from(new Uint8Array(buffer.getMappedRange()));
  buffer.unmap();
  if (name) {
    const image = new PNG({ width, height });
    image.data = pixels;
    writeFileSync(join(dir, `${name}.png`), PNG.sync.write(image));
  }
  return pixels;
}

try {
  device.pushErrorScope('validation');
  // Reuse one number and material across the grid: only geometry can distinguish these renders.
  const grey = models.teams.map(({ car }) => {
    const vertices = car.vertices.slice();
    for (let i = 0; i < vertices.length; i += VERTEX_FLOATS) {
      vertices.fill(.37, i + 6, i + 10);
      vertices.fill(0, i + 10, i + 12);
    }
    return { car: { ...car, vertices }, numbers: models.teams[0].numbers };
  });
  const shape = await createRenderer(device, format, { ...models, teams: grey }, tier);
  const clay: Buffer[] = [];
  let least = width * height;
  for (const team of grey.keys()) {
    shape(target, simulation.cars, { team, camera: 'front', night: false, wet: false, dt: 0, time: 0 });
    const photo = await capture();
    for (const other of clay) least = Math.min(least, difference(photo, other));
    clay.push(photo);
  }
  assert(least > 100, 'Duplicate bodywork after removing all livery and number differences');
  console.log('Minimum changed pixels among unpainted pairs:', least);
  const draw = await createRenderer(device, format, models, tier);
  for (const code of new Set(sources)) {
    device.pushErrorScope('validation');
    compile({ code: code + '\nfn deliberate_error() -> f32 { return vec3f(0); }' });
    assert.match((await device.popErrorScope())?.message ?? '', /return type/);
  }
  const render = (team: number, camera: Camera, night = false, dt = 0) => draw(target, simulation.cars,
    { team, camera, wet: simulation.wet, night, dt, time: simulation.ticks / 120 });
  const shots: Buffer[] = [];
  for (const [i, team] of FILM_GRID.teams.entries()) {
    render(i, 'front');
    const photo = await capture(team.id);
    assert.equal(difference(photo, photo), 0);
    for (const previous of shots) assert(difference(photo, previous) > 500, `Duplicate or missing ${team.name} body`);
    shots.push(photo);
  }
  for (const camera of ['quarter', 'side', 'onboard', 'chase'] as const) {
    render(0, camera);
    const pixels = await capture(camera);
    assert(difference(pixels, shots[0]) > width * height * .1, `Unchanged camera: ${camera}`);
  }
  render(1, 'chase');
  const solo = await capture('solo');
  let twenty: Buffer | undefined;
  for (const count of [20, 22] as const) {
    simulation.reset(count);
    render(1, 'chase');
    const field = await capture(`grid-${count}`);
    assert(difference(field, solo) > 800, `Missing field: ${count}`);
    if (twenty) assert(difference(field, twenty) > 0, 'The last pair did not render');
    else twenty = field;
    simulation.wet = true;
    render(1, 'chase');
    const wet = await capture(`wet-${count}`);
    assert(difference(field, wet) > width * height * .1, 'Wet pass missing');
    if (count === 22) {
      let changes = 0;
      sabotage = code => code.replace('return vec4f(light, 1 - (own', () => { changes++; return 'return vec4f(light * 0.0, 1 - (own'; });
      const noMirror = await createRenderer(device, format, models, tier);
      assert(changes, 'The reflection term was not found');
      sabotage = code => code;
      noMirror(target, simulation.cars, { team: 1, camera: 'chase', night: false, wet: true, dt: 0, time: 0 });
      const changed = difference(wet, await capture());
      console.log('Pixels changed by reflections alone:', changed);
      assert(changed > 100, 'No reflection on wet asphalt');
    }
    for (let i = 0; i < 24; i++) {
      simulation.advance(1 / 60, empty);
      render(1, 'chase', true, 1 / 60);
    }
    const spray = await capture(`night-${count}`);
    render(1, 'chase', true);
    assert.equal(difference(spray, await capture(`paused-${count}`)), 0, 'Paused particles drifted');
    // A renderer that did not see them drive knows of no spray. After a cut both take their exposure at once.
    render(1, 'front', true);
    render(1, 'chase', true);
    const settled = await capture();
    // (what has happened belongs to the models: a renderer built anew for other settings goes on with it)
    const late = await createRenderer(device, format, { ...models }, tier);
    late(target, simulation.cars, { team: 1, camera: 'chase', night: true, wet: true, dt: 0, time: simulation.ticks / 120 });
    const changed = difference(settled, await capture(`no-spray-${count}`));
    console.log(`${count} cars: pixels changed by spray alone`, changed);
    assert(changed > 5000, 'Missing wet wheel spray');
    simulation.wet = false;
  }
  // Exposure follows the light slowly, but a camera cut or a jump in time takes the new one at once.
  simulation.reset(20);
  const fresh = await createRenderer(device, format, models, tier);
  const look = (renderer: typeof draw, camera: Camera, night: boolean, time: number) =>
    renderer(target, simulation.cars, { team: 0, camera, night, wet: false, dt: 1 / 60, time });
  look(fresh, 'front', true, 100);
  const night = await capture();
  look(draw, 'chase', false, 100);
  look(draw, 'front', true, 100);
  assert.equal(difference(night, await capture()), 0, 'A camera cut kept the old exposure');
  look(draw, 'chase', false, 100);
  look(draw, 'front', false, 100);
  look(draw, 'front', true, 99);
  assert.equal(difference(night, await capture()), 0, 'A seek kept the old exposure');
  look(draw, 'chase', false, 100);
  look(draw, 'front', false, 100);
  look(draw, 'front', true, 100);
  const adapting = difference(night, await capture());
  console.log('Pixels changed while the exposure adapts:', adapting);
  assert(adapting > 1000, 'The exposure does not adapt over time');
  const validation = await device.popErrorScope();
  assert(!validation, validation?.message);
  assert.deepEqual(errors, []);
  console.log('PASS: native render, negative control, teams, camera, fields, wet surface, compute spray, pause, exposure');
} finally {
  device.destroy();
}
