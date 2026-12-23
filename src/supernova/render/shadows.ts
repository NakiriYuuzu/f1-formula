import { Frustum, Sphere, Vector3, WebGPUCoordinateSystem, type Matrix4 } from 'three';
import { lampClip, LAMP_REACH } from '../lamps';
import type { SceneData } from '../pose';
import { bindings } from './bindings';
import { boxClip, SunCascades } from './cascades';
import { CASCADES, FRAME, LAMP_MAPS, setFrame } from './frame';
import type { FrameView, SceneGpu, Sees, ShadowMap } from './layer';
import type { RenderTier } from './quality';
import { uniformStruct } from './uniform';
import reduceSource from './wgsl/reduce.wgsl?raw';

export const SHADOW_DEPTH = 'depth32float';
/** The map a shadow pass draws: world to its clip space, and whether the light is the sun. */
const CASTER = uniformStruct('Caster', { clip: 'mat4x4f', sun: 'f32' });
export const CASTER_WGSL = CASTER.wgsl;

/** Edge of a layer of the shadow blocks: an eighth of the largest map. A smaller one fills a corner of its layer. */
const blockEdge = ({ shadowSize, lampShadows, lampShadowSize }: RenderTier) => Math.max(8, shadowSize, lampShadows && lampShadowSize) / 8;
/** What shadows.wgsl and lamps.wgsl know about the maps. */
export function shadowConstants(tier: RenderTier) {
  const { shadowSize, shadowReach, shadowTaps, lampShadows, lampShadowSize } = tier, whole = 8 * blockEdge(tier);
  return `const CASCADES = ${shadowReach.length}u;
const TAPS = ${shadowTaps}u;
const SOFT = ${shadowTaps > 8};
const SUN_BLOCKS = f32(${shadowSize / whole});
const LAMP_MAPS = ${lampShadows}u;
alias OfLampMaps = array<vec3f, ${Math.max(1, lampShadows)}>;
const LAMP_BLOCKS = vec2f(${lampShadowSize / whole}, ${lampShadowSize / 2 / whole});`;
}

/** One shadow pass: the map with what it shows. */
export interface ShadowPass { map: ShadowMap; sees: Sees; target: GPUTextureView; inputs: GPUBindGroup }

/**
 * The shadow maps: a stack of boxes for the sun, or the moon, and one map for each floodlight near the car that casts shadows.
 * They belong to one view at a time, because every view is submitted before the next one is drawn.
 */
export async function createShadows(gpu: SceneGpu, data: SceneData) {
  const { device, tier, casting } = gpu;
  const { shadowSize: size, shadowReach, lampShadows, lampShadowSize } = tier;
  const input = bindings(device, 1, 'shadow blocks', { whole: 'texture_depth_2d', texels: 'nearest sampler' });
  const module = gpu.module('shadow blocks', input.wgsl, reduceSource);
  const reduce = await device.createRenderPipelineAsync({ label: 'shadow blocks', layout: gpu.layout('shadow blocks', input.layout),
    vertex: { module, entryPoint: 'fullscreen' }, fragment: { module, entryPoint: 'reduce', targets: [] },
    depthStencil: { format: SHADOW_DEPTH, depthWriteEnabled: true, depthCompare: 'always' } });
  const texels = device.createSampler();
  const stack = (label: string, width: number, height: number, count: number) => device.createTexture({ label, size: [Math.max(1, width), Math.max(1, height), Math.max(1, count)],
    format: SHADOW_DEPTH, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
  const layer = (texture: GPUTexture, baseArrayLayer: number) => texture.createView({ dimension: '2d', baseArrayLayer, arrayLayerCount: 1 });
  const levels = shadowReach.length;
  // The blocks of the lamps follow those of the sun.
  const blocks = stack('shadow blocks', blockEdge(tier), blockEdge(tier), levels + lampShadows);
  const maps = (label: string, width: number, height: number, count: number, first: number) => {
    const whole = stack(label, width, height, count);
    return { whole, layers: Array.from({ length: count }, (_, i) => {
      const caster = device.createBuffer({ label, size: CASTER.floats * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const target = layer(whole, i);
      return { caster, target, inputs: casting.bind({ caster: { buffer: caster } }), blocks: layer(blocks, first + i), reduced: input.bind({ whole: target, texels }) };
    }) };
  };
  const sun = maps('shadow sun', size, size, size ? levels : 0, 0), lamps = maps('shadow lamp', lampShadowSize, lampShadowSize / 2, lampShadows, levels);
  const packed = data.floodlights.pack();
  const floodlights = device.createBuffer({ label: 'floodlights', size: packed.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(floodlights, 0, packed);
  const cascades = new SunCascades(shadowReach, Math.max(1, size));
  const values = new Float32Array(CASTER.floats);

  function drawn(map: ShadowMap, { caster, target, inputs }: typeof sun.layers[number], clip: Matrix4, sees: Sees): ShadowPass {
    CASTER.set(values, { clip: clip.elements, sun: +(map.light === 'sun') });
    device.queue.writeBuffer(caster, 0, values);
    return { map, sees, target, inputs };
  }

  const all = (texture: GPUTexture) => texture.createView({ dimension: '2d-array' });
  return {
    /** what group 1 of the main pass reads */
    inputs: { shadowMap: all(sun.whole), lampShadow: all(lamps.whole), shadowBlocks: all(blocks), floodlights: { buffer: floodlights } },
    /** Places the maps of a view, writes them to the frame uniform and returns the passes that fill them. */
    place({ slot, first, focus, sky, floodlit }: Pick<FrameView, 'slot' | 'first' | 'focus' | 'sky' | 'floodlit'>): ShadowPass[] {
      const { frame } = data, passes: ShadowPass[] = [];
      const places = new Array<number>(4 * CASCADES).fill(0);
      // Under a closed deck of cloud nothing casts a shadow.
      if (size && sky.overcast < .995) {
        const eye = new Vector3().fromArray(frame, FRAME.eye), car = new Vector3(focus.x, focus.y, focus.z);
        const ahead = new Vector3(frame[FRAME.clip + 3], frame[FRAME.clip + 7], frame[FRAME.clip + 11]);
        // Column 1 of `unproject` is as long as half the picture is high, one metre away.
        const halfHeight = eye.distanceTo(car) * new Vector3().fromArray(frame, FRAME.unproject + 4).length();
        const { view, depth, boxes, shared } = cascades.fit(slot, first, { sun: new Vector3(...sky.light), eye, ahead, focus: car, halfHeight });
        setFrame(frame, { sunView: view.elements, sunDepth: depth });
        boxes.forEach((box, index) => {
          // By night the floodlights drown the shadows of the moon on the road. The land around it needs no box as fine as the first.
          const drowned = !index && sky.night > .9;
          places.splice(4 * index, 4, box.x, box.y, drowned ? 0 : box.reach, box.texel);
          if (drowned || (shared && index === boxes.length - 1)) return;
          const p = new Vector3();
          passes.push(drawn({ light: 'sun', index, texel: box.texel }, sun.layers[index], boxClip(box, view), (centre, radius) => {
            p.set(centre.x, centre.y, centre.z).applyMatrix4(view);
            return Math.max(Math.abs(p.x - box.x), Math.abs(p.y - box.y)) < box.reach + radius && p.z * depth < depth + radius;
          }));
        });
      }
      const owners = new Array<number>(LAMP_MAPS).fill(-1), strengths = new Array<number>(LAMP_MAPS).fill(0);
      if (floodlit) data.floodlights.casting(focus, lampShadows).forEach(({ lamp, index: owner, strength }, index) => {
        owners[index] = owner;
        strengths[index] = strength;
        const clip = lampClip(lamp), frustum = new Frustum().setFromProjectionMatrix(clip, WebGPUCoordinateSystem), bounds = new Sphere();
        passes.push(drawn({ light: 'lamp', index, texel: LAMP_REACH / lampShadowSize }, lamps.layers[index], clip,
          ({ x, y, z }, radius) => frustum.intersectsSphere(bounds.set(bounds.center.set(x, y, z), radius))));
      });
      setFrame(frame, { cascades: places, lampShadows: owners, lampStrength: strengths });
      return passes;
    },
    /** After the passes of place(). */
    finish(encoder: GPUCommandEncoder, passes: readonly ShadowPass[]) {
      for (const { map } of passes) if (map.light === 'lamp' || map.index) {
        const { blocks, reduced } = (map.light === 'sun' ? sun : lamps).layers[map.index];
        const pass = gpu.screenPass(encoder, { label: 'shadow blocks', colorAttachments: [],
          depthStencilAttachment: { view: blocks, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' } });
        pass.setPipeline(reduce);
        pass.setBindGroup(1, reduced);
        pass.draw(3);
        pass.end();
      }
    },
    dispose() {
      for (const resource of [floodlights, blocks]) resource.destroy();
      for (const { whole, layers } of [sun, lamps]) for (const resource of [whole, ...layers.map(l => l.caster)]) resource.destroy();
    },
  };
}
