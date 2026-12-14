/** Native Dawn render check. Run outside the app dependency tree, see README.md. */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { create, globals } from 'webgpu';
import { PNG } from 'pngjs';
import { REAL_GRID } from '../../../src/data/realGrid';
import { buildModels } from '../../../src/supernova/assets';
import { createRenderer } from '../../../src/supernova/renderer';
import { VERTEX_FLOATS } from '../../../src/supernova/mesh';
import { Simulation } from '../../../src/supernova/simulation';
import type { Camera } from '../../../src/supernova/pose';

const dir = process.argv[2];
if (!dir) throw Error('Pass an output directory');
mkdirSync(dir, { recursive: true });
Object.assign(globalThis, globals);
const gpu = create([]);
const adapter = await gpu.requestAdapter();
assert(adapter && !adapter.info.isFallbackAdapter, 'No hardware WebGPU device');
const device = await adapter.requestDevice();
const code = ['race', 'spray'].map(name => readFileSync(`src/supernova/${name}.wgsl`, 'utf8')).join('\n');
const width = 1280, height = 720, bytesPerRow = width * 4;
const format = 'rgba8unorm';
const errors: string[] = [];
device.addEventListener('uncapturederror', e => errors.push(e.error.message));
const models = buildModels();
console.log(adapter.info.vendor, adapter.info.architecture, 'teams', models.teams.length, 'masts', models.lamps.length / 3);
assert.equal(models.teams.length, REAL_GRID.teams.length);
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
  device.createShaderModule({ code: code + '\nfn deliberate_error() -> f32 { return vec3f(0); }' });
  assert.match((await device.popErrorScope())?.message ?? '', /return type/);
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
  const shape = await createRenderer(device, format, { ...models, teams: grey }, code);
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
  const draw = await createRenderer(device, format, models, code);
  const render = (team: number, camera: Camera, night = false, dt = 0) => draw(target, simulation.cars,
    { team, camera, wet: simulation.wet, night, dt, time: simulation.ticks / 120 });
  const shots: Buffer[] = [];
  for (const [i, team] of REAL_GRID.teams.entries()) {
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
      const control = code.replace('image.a * wet', 'image.a * wet * 0.0');
      assert.notEqual(control, code);
      const noMirror = await createRenderer(device, format, models, control);
      noMirror(target, simulation.cars, { team: 1, camera: 'chase', night: false, wet: true, dt: 0, time: 0 });
      const changed = difference(wet, await capture());
      console.log('Pixels changed by reflections alone:', changed);
      assert(changed > 100, 'No planar reflection on wet asphalt');
    }
    for (let i = 0; i < 24; i++) {
      simulation.advance(1 / 60, empty);
      render(1, 'chase', true, 1 / 60);
    }
    const spray = await capture(`night-${count}`);
    render(1, 'chase', true);
    assert.equal(difference(spray, await capture(`paused-${count}`)), 0, 'Paused particles drifted');
    simulation.wet = false;
    render(1, 'chase', true);
    simulation.wet = true;
    render(1, 'chase', true);
    const noSpray = await capture(`no-spray-${count}`);
    const changed = difference(spray, noSpray);
    console.log(`${count} cars: pixels changed by spray alone`, changed);
    assert(changed > 50, 'Missing wet wheel spray');
    simulation.wet = false;
  }
  const validation = await device.popErrorScope();
  assert(!validation, validation?.message);
  assert.deepEqual(errors, []);
  console.log('PASS: native render, negative control, teams, camera, fields, wet surface, compute spray, pause');
} finally {
  device.destroy();
}
