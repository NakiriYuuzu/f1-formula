import { Frustum, Matrix4, Sphere, Vector3, WebGPUCoordinateSystem } from 'three';
import { lampClip, LAMP_REACH, type Floodlights } from '../lamps';
import type { SceneData } from '../pose';
import { bindings } from './bindings';
import { boxClip, SunCascades } from './cascades';
import { CASCADES, FRAME, LAMP_MAPS, setFrame } from './frame';
import type { FrameView, SceneGpu, Sees, ShadowMap } from './layer';
import type { RenderTier } from './quality';
import { shared } from './shared';
import { uniformStruct } from './uniform';
import reduceSource from './wgsl/reduce.wgsl?raw';

export const SHADOW_DEPTH = 'depth32float';
/** The map a shadow pass draws: world to its clip space, and whether the light is the sun. */
const CASTER = uniformStruct('Caster', { clip: 'mat4x4f', sun: 'f32' });
/**
 * What keeps the rain off, seen from above: a closed sky leaves the maps of the sun free, so each view of a split screen takes one
 * of them for the height of the highest thing at every place. Half its edge, how far ahead of the eye its middle lies, how far that may be off before it is
 * drawn again, how far its top is above the followed car, and from there to its floor (m).
 */
const SHELTER = { reach: 80, ahead: 48, slack: 14, above: 100, depth: 200 };
export const CASTER_WGSL = `${CASTER.wgsl}
const SHELTER_DEPTH = f32(${SHELTER.depth});`;

/** World to clip space, from straight above: north is up, depth 0 at the top. */
export function shelterClip(x: number, z: number, top: number) {
  const { reach, depth } = SHELTER;
  return new Matrix4().set(1 / reach, 0, 0, -x / reach, 0, 0, -1 / reach, z / reach, 0, -1 / depth, 0, top / depth, 0, 0, 0, 1);
}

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
const LAMP_BLOCKS = vec2f(${lampShadowSize / whole}, ${lampShadowSize / 2 / whole});`;
}

/** All floodlights of the lap with the squares of ground that each of them lights, for lamps.wgsl. */
const lampTable = shared((device: GPUDevice, floodlights: Floodlights) => {
  const packed = floodlights.pack(), buffer = device.createBuffer({ label: 'floodlights', size: packed.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(buffer, 0, packed);
  return { buffer, dispose: () => buffer.destroy() };
});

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
  const floodlights = lampTable(device, data.floodlights);
  const cascades = new SunCascades(shadowReach, Math.max(1, size));
  /** What each of them held when it last was a shelter map: for which view, its middle and its top. */
  let roofs: { slot: number; x: number; z: number; top: number }[] = [];
  const values = new Float32Array(CASTER.floats);

  function drawn(map: ShadowMap, { caster, target, inputs }: typeof sun.layers[number], clip: Matrix4, sees: Sees): ShadowPass {
    CASTER.set(values, { clip: clip.elements, sun: +(map.light !== 'lamp') });
    device.queue.writeBuffer(caster, 0, values);
    return { map, sees, target, inputs };
  }

  const all = (texture: GPUTexture) => texture.createView({ dimension: '2d-array' });
  return {
    /** what group 1 of the main pass reads */
    inputs: { shadowMap: all(sun.whole), lampShadow: all(lamps.whole), shadowBlocks: all(blocks), floodlights: { buffer: floodlights.buffer } },
    /** Places the maps of a view, writes them to the frame uniform and returns the passes that fill them. */
    place({ slot, first, cut, focus, sky, floodlit, view }: Pick<FrameView, 'slot' | 'first' | 'cut' | 'focus' | 'sky' | 'floodlit' | 'view'>): ShadowPass[] {
      const { frame } = data, passes: ShadowPass[] = [];
      const places = new Array<number>(4 * CASCADES).fill(0);
      let shelter = [0, 0, 0, 0];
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
        roofs = [];
      } else if (size && 'rain' in view && view.rain) {
        const ahead = new Vector3(frame[FRAME.clip + 3], 0, frame[FRAME.clip + 11]).normalize(), { reach } = SHELTER;
        const x = frame[FRAME.eye] + ahead.x * SHELTER.ahead, z = frame[FRAME.eye + 2] + ahead.z * SHELTER.ahead, top = focus.y + SHELTER.above;
        const index = slot % levels;
        let at = roofs[index];
        if (cut || at?.slot !== slot || Math.hypot(x - at.x, z - at.z, top - at.top) > SHELTER.slack) {
          // By whole texels, so that edges stay where they are.
          const texel = 2 * reach / size, whole = (n: number) => Math.round(n / texel) * texel;
          at = roofs[index] = { slot, x: whole(x), z: whole(z), top };
          passes.push(drawn({ light: 'rain', index, texel }, sun.layers[index], shelterClip(at.x, at.z, at.top),
            (centre, radius) => Math.max(Math.abs(centre.x - at.x), Math.abs(centre.z - at.z)) < reach + radius));
        }
        shelter = [at.x, at.z, .5 / reach, at.top];
      }
      const owners = new Array<number>(LAMP_MAPS).fill(-1), strengths = new Array<number>(LAMP_MAPS).fill(0);
      if (floodlit) data.floodlights.casting(focus, lampShadows).forEach(({ lamp, index: owner, strength }, index) => {
        owners[index] = owner;
        strengths[index] = strength;
        const clip = lampClip(lamp), frustum = new Frustum().setFromProjectionMatrix(clip, WebGPUCoordinateSystem), bounds = new Sphere();
        passes.push(drawn({ light: 'lamp', index, texel: LAMP_REACH / lampShadowSize }, lamps.layers[index], clip,
          ({ x, y, z }, radius) => frustum.intersectsSphere(bounds.set(bounds.center.set(x, y, z), radius))));
      });
      setFrame(frame, { cascades: places, lampShadows: owners, lampStrength: strengths, shelter });
      return passes;
    },
    /** After the passes of place(). */
    finish(encoder: GPUCommandEncoder, passes: readonly ShadowPass[]) {
      for (const { map } of passes) if (map.light === 'lamp' || map.light === 'sun' && map.index) {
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
      floodlights.dispose();
      blocks.destroy();
      for (const { whole, layers } of [sun, lamps]) for (const resource of [whole, ...layers.map(l => l.caster)]) resource.destroy();
    },
  };
}