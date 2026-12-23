import type { BuiltTrack } from '../../../core/types';
import { poseAt } from '../../../track/project';
import { bindings } from '../bindings';
import { FRAME } from '../frame';
import type { FrameView, SceneGpu } from '../layer';
import { LIGHTING } from '../shaders';
import { uniformStruct } from '../uniform';
import finaleSource from '../wgsl/finale.wgsl?raw';
import type { EffectsUniform } from './effects';

const FINALE = uniformStruct('Finale', {
  place: 'vec3f', since: 'f32', // the middle of the line, and seconds since the flag
  ahead: 'vec3f', half: 'f32', // along the lap; half the width of the road
  right: 'vec3f', grade: 'f32',
});
/** Shells go up in groups of three: how many, stars of each, seconds between two groups and the longest that a shell takes. */
const SHELLS = 150, STARS = 180, SALVO = 1.7, SHELL = 7;
/** Confetti: shots of a volley, pieces of each, seconds between two volleys, and until the last piece is gone. */
const VOLLEYS = 3, CANNONS = 8, PIECES = 700, VOLLEY = 4.5, CLEAN = 46;
const COUNTS = `const STARS = ${STARS}u; const SALVO = ${SALVO}; const PIECES = ${PIECES}u; const CANNONS = ${CANNONS}u; const VOLLEY = ${VOLLEY};\n`;
/** Fireworks need so much of the night (share of the floodlights in the light). */
const DARK = .3;

/** Confetti over the line for the winner, and fireworks when a race ends in the dark. */
export async function createFinale(gpu: SceneGpu, track: BuiltTrack, frame: Float32Array, fx: EffectsUniform) {
  const { device } = gpu;
  const uniform = device.createBuffer({ label: 'finale', size: FINALE.floats * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const seen = bindings(device, 2, 'finale', { fx: 'uniform Fx', finale: 'uniform Finale' });
  const module = gpu.module('finale', fx.wgsl, FINALE.wgsl, gpu.lighting.wgsl, seen.wgsl, LIGHTING, COUNTS, finaleSource);
  const strip = (label: string, vertex: string, fragment: string) =>
    ({ label, module, vertex, fragment, groups: [seen.layout], primitive: { topology: 'triangle-strip' as const } });
  const [stars, slips] = await Promise.all([gpu.pipeline('transparent', strip('fireworks', 'star', 'burning')), gpu.litPipelines('transparent', strip('confetti', 'slip', 'paper'))]);
  const group = seen.bind({ fx: fx.resource, finale: { buffer: uniform } });
  const home = poseAt(track, 0, 0), beside = poseAt(track, 0, 1), on = poseAt(track, 60, 0), values = new Float32Array(FINALE.floats);
  FINALE.set(values, { place: [home.x, home.y, home.z], ahead: [Math.sin(home.yaw), 0, Math.cos(home.yaw)], half: track.halfWidth[0],
    right: [beside.x - home.x, 0, beside.z - home.z], grade: (on.y - home.y) / 60 });
  let since = -1;
  return {
    update({ view }: FrameView) {
      const flag = 'control' in view ? view.control?.chequered : undefined;
      since = flag === undefined ? -1 : view.time - flag;
      if (since < 0) return;
      FINALE.set(values, { since });
      device.queue.writeBuffer(uniform, 0, values);
    },
    transparent(pass: GPURenderPassEncoder, { floodlit }: FrameView) {
      if (since < 0) return;
      const volleys = Math.min(VOLLEYS, Math.floor(since / VOLLEY) + 1);
      const first = 3 * Math.max(0, Math.floor((since - SHELL) / SALVO)), last = Math.min(SHELLS, 3 * (Math.floor(since / SALVO) + 1));
      if (since < CLEAN) {
        pass.setPipeline(slips[+floodlit]);
        pass.setBindGroup(2, group);
        pass.draw(4, volleys * CANNONS * PIECES);
      }
      if (frame[FRAME.night] < DARK || first >= last) return;
      pass.setPipeline(stars);
      pass.setBindGroup(2, group);
      pass.draw(4, (last - first) * STARS, 0, first * STARS);
    },
    dispose() { uniform.destroy(); },
  };
}
