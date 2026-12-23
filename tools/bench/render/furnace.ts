/** White furnace: no surface may send out more light than reaches it. The lighting functions of light.wgsl, run in a compute shader. See README.md. */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import light from '../../../src/supernova/render/wgsl/light.wgsl?raw';
import { openDevice } from './dawn';

/** The whitest paint there is. */
const WHITE = .9;
/** The share that a rough surface mirrors comes from a formula fitted to it, this far off at most. */
const FIT = .02;
/** Everything of light.wgsl that needs no scene around it. */
const end = light.indexOf('// Everything but reflections.');
assert(end > 0, 'light.wgsl no longer has its pure part first');
interface Case { name: string; base: number; metal: number; dielectric: number; rough: number; film: number; filmRough: number; lay: number }
const cases: Case[] = [];
const add = (name: string, c: Partial<Case>) => cases.push({ name, base: c.metal === 1 ? 1 : WHITE, metal: 0, dielectric: .04, rough: .5, film: 0, filmRough: .1, lay: -1, ...c });
// As the game has them, but white: whatever colour is painted on takes light away.
for (const [finish, filmRough] of [['gloss', .06], ['satin', .22], ['matt', .33]] as const) {
  add(`${finish} paint`, { dielectric: .004, rough: .5, film: 1, filmRough });
  add(`${finish} flakes`, { dielectric: .004, metal: .62, rough: .36, film: 1, filmRough });
}
for (const lay of [-1, 0, .5, 1]) add(lay < 0 ? 'carbon from afar' : `carbon, ${lay * 100}% along`, { base: .003, dielectric: .065, rough: .39, film: 1, filmRough: .36, lay });
add('rubber, new', { rough: .5, dielectric: .045 });
add('rubber, used', { rough: .84, dielectric: .045 });
add('rubber, wet', { rough: .84, dielectric: .045, film: .8, filmRough: .34 });
add('dust', { rough: .85, dielectric: .004 });
for (const rough of [.09, .2, .35, .5, .7, .95]) { add(`metal ${rough}`, { metal: 1, rough }); add(`matt ${rough}`, { rough }); }
const ANGLES = [0, 15, 30, 45, 60, 70, 75, 80, 85];

const FLOATS = 8, source = `
struct Case { base: f32, metal: f32, dielectric: f32, rough: f32, film: f32, filmRough: f32, lay: f32, angle: f32 }
@group(0) @binding(0) var<storage, read> cases: array<Case>;
@group(0) @binding(1) var<storage, read_write> result: array<vec2f>;
${light.slice(0, end)}
const RINGS = 1024u;
const STEPS = 256u;
// Light of brightness 1 from everywhere: x what direct() and throughFilm() return of it, y what the reflections and the diffuse light of lit() do.
@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) {
  let c = cases[id.x];
  let n = vec3f(0, 1, 0);
  let v = vec3f(sin(c.angle), cos(c.angle), 0);
  var s: Surface;
  s.v = v; s.n = n; s.face = n; s.rough = c.rough; s.metal = c.metal; s.dielectric = c.dielectric; s.base = vec3f(c.base);
  if (c.lay >= 0) { s.fibre = normalize(vec3f(1, 0, .4)); s.lay = c.lay; }
  let film = Film(c.film, .045, c.filmRough, n);
  let f0 = mix(vec3f(c.dielectric), s.base, c.metal);
  let share = mirroredUnder(f0, 1 - c.film, c.rough, v.y).x;
  let base = s.base * (1 - c.metal) * (1 - share);
  // Directions in rings about the mirrored view, the closer together the nearer to it.
  let axis = reflect(-v, n);
  let side = vec3f(0, 0, 1);
  let up = cross(axis, side);
  var sum = 0.;
  for (var i = id.y; i < RINGS; i += 64u) {
    let t = (f32(i) + .5) / f32(RINGS);
    let far = 3.14159265 * t * t * t;
    let wide = 3 * 3.14159265 * t * t / f32(RINGS);
    for (var k = 0u; k < STEPS; k++) {
      let turn = 6.2831853 * (f32(k) + .5) / f32(STEPS);
      let l = axis * cos(far) + (side * cos(turn) + up * sin(turn)) * sin(far);
      if (l.y > 0) { sum += throughFilm(s, film, l, base, f0).x * sin(far) * wide * 6.2831853 / f32(STEPS); }
    }
  }
  let clear = c.film * mirrored(vec3f(.045), c.filmRough, v.y).x;
  result[id.x * 64 + id.y] = vec2f(sum, (base.x + share) * (1 - clear) + clear);
}`;

const { device, errors } = await openDevice();
const rows = cases.flatMap(c => ANGLES.map(angle => [c.base, c.metal, c.dielectric, c.rough, c.film, c.filmRough, c.lay, angle * Math.PI / 180]));
const input = device.createBuffer({ size: rows.length * FLOATS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
device.queue.writeBuffer(input, 0, new Float32Array(rows.flat()));
const size = rows.length * 64 * 8;
const output = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
const read = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: device.createShaderModule({ code: source }), entryPoint: 'main' } });
const encoder = device.createCommandEncoder(), pass = encoder.beginComputePass();
pass.setPipeline(pipeline);
pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: input } }, { binding: 1, resource: { buffer: output } }] }));
pass.dispatchWorkgroups(rows.length, 64);
pass.end();
encoder.copyBufferToBuffer(output, 0, read, 0, size);
device.queue.submit([encoder.finish()]);
await read.mapAsync(GPUMapMode.READ);
const values = new Float32Array(read.getMappedRange());
const result = cases.map((c, i) => ({ ...c, angles: ANGLES, ...Object.fromEntries((['direct', 'around'] as const).map((key, part) => [key, ANGLES.map((_, j) => {
  const o = (i * ANGLES.length + j) * 128;
  return +(part ? values[o + 1] : Array.from({ length: 64 }, (_, k) => values[o + 2 * k]).reduce((a, b) => a + b)).toFixed(3);
})])) })) as (Case & Record<'direct' | 'around', number[]>)[];
const out = process.argv[2];
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'furnace.json'), JSON.stringify(result, null, 1));
console.log('light sent out for 1 received, view', ANGLES.join(' '), 'degrees off the normal');
for (const { name, direct, around } of result) console.log(name.padEnd(24), 'sun and lamps', direct.map(v => v.toFixed(2)).join(' '), ' all around', around.map(v => v.toFixed(2)).join(' '));
assert.deepEqual(errors, []);
for (const { name, direct, around } of result) assert(Math.max(...direct, ...around) <= 1 + FIT, `${name} returns more than it gets`);
process.exit(0);
