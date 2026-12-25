/**
 * The seam between the frame graph (../renderer.ts) and what is drawn.
 *
 * A SceneLayer is one subject: the meshes of circuit and cars, their smoke and spray, the sky with its haze. It owns its shaders,
 * pipelines and buffers, and the graph only calls it. To add one:
 *   1. write layers/<name>.ts exporting a LayerFactory, with its WGSL in wgsl/<name>.wgsl,
 *   2. add one line to layers/index.ts. Layers draw in that order within a stage.
 *
 * One view is encoded like this. A layer implements the hooks it needs:
 *
 *   before(encoder)       compute work and buffer copies: simulation, culling, look-up tables
 *   draw.probe            map of what stands and drives around the followed car, for car paint. probe.ts blurs it into levels
 *   draw.shadow           depth into one shadow map of the sun or of a floodlight, several times a view. See Shadows below
 *   draw.mirror           the scene turned over in the still water that a view sees (mirrorLevel below), reduced size. Turn things over
 *                         with turnedOver() (roadMap.wgsl) and return inMirror(), which keeps 1 / distance in alpha: mirror.ts then
 *                         adds the sky and blurred levels. The wet road does not use it: see reflections.ts
 *   behind                the same for the mirrors of the car, while the picture comes from its driver's eyes (behind.ts)
 *   draw.opaque           main pass, MSAA. No discard: this is what makes hidden surfaces free
 *   draw.road             main pass: the lap itself and the land, behind everything that stands on them. The road writes a second picture,
 *                         what the water on it is like (waterOf() in wet.wgsl). Only pipelines that say `water: true` write it
 *   draw.cutout           main pass, alpha to coverage: leaves, crowds, plants. With tier.samples 1 alpha does nothing: discard. They hide the
 *                         road behind them, so they say `water: true` and return 0 there (Drawn in light.wgsl)
 *   draw.sky              main pass, only where nothing was drawn
 *   draw.transparent      main pass, blended over, depth tested but not written (unless `solid`). The haze takes it for as far away as what is behind it,
 *                         so this is only for what lies on a surface
 *   draw.occlusion        darkens the ambient occlusion where the depth cannot show what hides the sky. Only on tiers with occlusionSlices
 *   after(encoder, depth) own passes that need the depth of the main pass: froxels
 *   (reflections.ts)      looks for what the wet road mirrors in the picture as it is now, with the smoke and spray over it
 *   draw.air              blended over the resolved picture, no depth test, with the depth readable: haze, wire mesh, soft particles,
 *                         full-screen effects. Lose light with (0, 0, 0, share), add it with (colour, 0). The haze comes first
 *                         (layers/index.ts): what stands in front of something compares its depth with sceneDepth and mixes in
 *                         skylight.horizon by hazeOver(distance) itself, like `fence` in barriers.wgsl
 *   draw.near             as draw.air, and after that of every layer: what is so close to the eye that haze and spray are behind it
 *
 * Then post.ts makes the glow, the exposure and the canvas. Every colour before that is linear light, unbounded: 1 is
 * white paper in the sun, lamps are 5 to 10. Do not tone-map, do not add fog: the atmosphere layer does it once for all.
 * Blending is premultiplied: colour * alpha, alpha.
 *
 * Bind groups. The graph sets 0 and 1 for every stage, a layer sets 2 and 3 and must leave 0 and 1 alone:
 *   0  `f` (frame.ts), `poses` and the shared samplers: declared in every module
 *   1  what earlier passes produced: gpu.lighting for the main pass, gpu.air for the air stage, empty in the others
 *   2  the layer's own, from bindings()
 *   3  the layer's own, for what changes between draws, or source.lap: roadAt() in roadMap.wgsl reads it
 *
 * Textures. A shader stage may read 16, on every device, and all of a pipeline's groups count, used or not. Group 1 takes 6 in the main
 * pass, 7 in the air stage and 1 in the occlusion stage. That leaves the groups 2 and 3 of a layer together
 *   10  opaque, road, cutout, sky, transparent
 *    9  air, near: also for a layer that shares one table of materials between the air stage and others
 *   15  occlusion
 *   16  probe, shadow and compute
 * tests/supernova-textures.test.ts counts them for every pipeline. Maps of one size and format go into one array texture.
 *
 * Shaders. gpu.module() puts the shared declarations and wgsl/common.wgsl in front of the given sources; anything a
 * module names must be among them. To light a surface like the rest of the scene, give it gpu.lighting.wgsl and LIGHTING
 * (shaders.ts), fill a Surface, return lit(s), and build the pipeline with gpu.litPipelines(). Position vertices with projectWorld(), which keeps
 * millimetres apart kilometres from the origin and reverses depth (near 1, far 0). In the air stage, gpu.air.wgsl and AIR
 * give distanceAt().
 *
 * What the meshes are made of is in wgsl/: surface.wgsl for the verges and the pits, barriers.wgsl for what lines the lap,
 * road.wgsl for the lap and car.wgsl for the cars. The last two have pipelines of their own, because they carry a clear layer
 * (varnish, water) with its own reflection: a Film over the Surface, see light.wgsl. Meshes of the lap tell their shader where
 * they lie, by the attributes roadUV and roadState (mesh.ts).
 *
 * Shadows. draw.shadow() is called once for each map that must be drawn: two or three boxes around the view for the sun or the
 * moon, and at night one map for each of the strongest floodlights near the car. `sees` culls against the map in hand, whose
 * `texel` says what is too small to show. Under a closed sky, and with shadows switched off, there are no maps of the sun. The
 * vertex shader returns castShadow(world), from gpu.casting.wgsl and CASTING (shaders.ts); a fragment shader is only for holes. An
 * instanced layer that culls on the GPU does it in before(), with reachesBox(centre, radius, box) in wgsl/common.wgsl and one
 * indirect draw per box; map.index is that box. Boxes grow by at least 4 times, so draw simpler models into the larger ones.
 *
 * Under a closed sky the maps of the sun are free. While it rains one of them holds the highest thing at every place around each
 * view: map.light 'rain'. It is kept until the eye has moved on, so draw only what stands still, with the ground. roofAt() in
 * wgsl/shelter.wgsl (LIGHTING) reads it: no rain falls and nothing splashes under a roof. That the road is drier there does not end
 * with the rain: circuit/shelter.ts wrote it into the mesh.
 *
 * Mountains are too large for these maps. layers/terrain.ts keeps in gpu.horizon how steeply the sun must stand over the hills to
 * reach each place, and sets the frame field `land` to where that map lies. visibility() multiplies it in for every surface.
 *
 * Ambient occlusion (occlusion.ts) darkens only light that comes from all around, and only at the end, in composite.wgsl. The
 * alpha of the opaque stage is the amount of such light in the colour, so return lit(s) as it is: 0 is for what gives off light. The
 * cutout stage spends its alpha on coverage and takes no occlusion. The occlusion stage draws at half size without a depth test,
 * returns the share of that light which is left, and the darkest of all that is drawn there counts.
 *
 * Light comes from ../daylight.ts: one Sky per frame, from place, date, hour and weather, with the camera's exposure for that
 * hour in it. layers/atmosphere.ts turns it into the uniform `skylight` (skylight.ts, group 0) and the first layer of `surroundings`. Do not
 * invent sky colours. A shader that does its own lighting takes the sun's from skylight.sun.rgb, diffuse sky light from
 * ambient(n), what a surface mirrors from sky(ray, roughness) (reflect.wgsl, in LIGHTING), and for blended things
 * hazeOver(distance) with skylight.horizon. `f.night` is the share of the floodlights, for lamps and windows only.
 *
 * Time a new shader (tools/bench/render): a branch in the wrong place has cost 40% of the main pass.
 *
 * Rules
 *   - A layer lives for one race at one quality tier. Changed graphics settings build a new renderer.
 *   - The same layer draws up to four split-screen views per frame, one after the other. Step a simulation only when
 *     view.first, keep state that belongs to a view by view.slot, forget it when view.cut, and hold textures of the
 *     size of a view in perSize().
 *   - The same input must give the same picture: use view.time, never a clock or Math.random().
 *   - Label every pass. The render checks report GPU time by label.
 *   - What the circuit or the cars alone decide goes through shared() (shared.ts): the renderer that follows takes it over, where
 *     making or uploading it anew would hold up the race.
 *   - Free every buffer and texture in dispose(). The render checks fail on what is left.
 */
import type { Sky } from '../daylight';
import type { Models } from '../mesh';
import type { crewInstances } from '../crew';
import type { DrawCar, RaceView, SceneData, View } from '../pose';
import type { Bindings } from './bindings';
import type { PeopleSource } from './layers/people';
import type { RenderTier } from './quality';
import type { RoadInputs } from './roadInputs';

export type Stage = 'probe' | 'shadow' | 'mirror' | 'opaque' | 'road' | 'cutout' | 'sky' | 'transparent' | 'occlusion' | 'air' | 'near';
/** Does a sphere (world metres) touch what this stage of this view shows? */
export type Sees = (center: { x: number; y: number; z: number }, radius: number) => boolean;

/** One of up to four views of a frame. */
export interface FrameView {
  readonly slot: number;
  /** the first view of the frame */
  readonly first: boolean;
  /** the clock jumped: a seek in a replay, or a new session */
  readonly seek: boolean;
  /** this view shows something else than a moment ago: a seek, another camera or another car */
  readonly cut: boolean;
  /** pixels the scene is drawn at */
  readonly width: number;
  readonly height: number;
  /** the floodlights are on */
  readonly floodlit: boolean;
  readonly cars: readonly DrawCar[];
  /** the followed car */
  readonly focus: DrawCar;
  /** the camera */
  readonly eye: { readonly x: number; readonly y: number; readonly z: number };
  /** sun, moon, weather and haze of this moment */
  readonly sky: Sky;
  /** time, dt and camera as the caller gave them */
  readonly view: View | RaceView;
}

/** One shadow map, as draw.shadow() gets it. */
export interface ShadowMap {
  /** the sun or the moon, a floodlight seen from its lens, or the rain, which falls from straight above on what stands still */
  readonly light: 'sun' | 'lamp' | 'rain';
  /** which box of the sun, smallest first; which lamp; which box of the sun the map of the rain takes the place of */
  readonly index: number;
  /** metres on the ground that one texel covers */
  readonly texel: number;
}
type Draw = (pass: GPURenderPassEncoder, view: FrameView, sees: Sees) => void;

export interface SceneLayer {
  before?(encoder: GPUCommandEncoder, view: FrameView): void;
  /** `depth` is what gpu.air declares as sceneDepth: multisampled at tier.samples 4. `inputs` is gpu.air, bound: group 1 for own passes. */
  after?(encoder: GPUCommandEncoder, view: FrameView, depth: GPUTextureView, inputs: GPUBindGroup): void;
  /** Height of the still water that this view should mirror the scene in. */
  mirrorLevel?(view: FrameView, sees: Sees): number | undefined;
  readonly draw: Partial<Record<Exclude<Stage, 'shadow'>, Draw>> & { shadow?(pass: GPURenderPassEncoder, view: FrameView, sees: Sees, map: ShadowMap): void };
  /** What the driver sees in his mirrors, a pass for each (behind.ts): as draw.mirror, with pipelines of that stage. */
  behind?: Draw;
  dispose(): void;
}

/** What a layer is built from. */
export interface SceneSource {
  readonly models: Models;
  readonly data: SceneData;
  readonly crew?: ReturnType<typeof crewInstances>;
  /** who is there, see layers/people.ts */
  readonly people?: PeopleSource;
  /** group 3 for what lies on the road or is mirrored in it: the lap from above, and asphalt by the millimetre */
  readonly lap: RoadInputs;
}
/** A pipeline of the main pass without and with floodlights, by the constant FLOODLIT of LIGHTING: by day their code costs time, even unused. */
export type LitPipelines = readonly [day: GPURenderPipeline, night: GPURenderPipeline];
export type LayerFactory = (gpu: SceneGpu, source: SceneSource) => Promise<SceneLayer>;

export interface PipelineOptions {
  label: string;
  module: GPUShaderModule;
  vertex: string;
  /** leave out for depth only */
  fragment?: string;
  buffers?: GPUVertexBufferLayout[];
  /** bind groups 2 and 3 */
  groups?: GPUBindGroupLayout[];
  /** values for WGSL's `override` declarations */
  constants?: Record<string, number>;
  primitive?: GPUPrimitiveState;
  /** write the depth in the transparent stage too: the air and what is drawn later end here */
  solid?: boolean;
  /** the fragment shader also returns location 1, the water on the road: see Drawn in wgsl/light.wgsl */
  water?: boolean;
  /** in place of the stage's own */
  blend?: GPUBlendState;
}

/** A pass that fills its target from textures: groups 0 and `input`, without MSAA, and without depth unless given. */
export interface ScreenOptions extends Pick<PipelineOptions, 'label' | 'module' | 'vertex' | 'groups' | 'primitive'> {
  fragment: string;
  input: GPUBindGroupLayout;
  depthStencil?: GPUDepthStencilState;
}
export type LightingInput = 'shadowMap' | 'lampShadow' | 'shadowBlocks' | 'floodlights' | 'horizon' | 'reflection' | 'surroundings';

/** The device with everything the layers share. */
export interface SceneGpu {
  readonly device: GPUDevice;
  readonly tier: RenderTier;
  /** WGSL type of the depth of the main pass: multisampled at tier.samples 4 */
  readonly depthType: string;
  /** group 1 of the main pass */
  readonly lighting: Bindings<LightingInput>;
  /** group 1 of the air stage: the same, and the depth of the main pass */
  readonly air: Bindings<LightingInput | 'sceneDepth'>;
  /** group 1 of the shadow stage: the map being drawn */
  readonly casting: Bindings<'caster'>;
  /** group 1 of the occlusion stage: the raw depth of every other pixel, see fromEye() */
  readonly occlusion: Bindings<'halfDepth'>;
  /** Joint transforms, POSE_FLOATS each. The cars' come first, see pose.ts. */
  readonly poses: GPUBuffer;
  /** What the sky gives to surfaces, see skylight.ts. layers/atmosphere.ts writes it, and the first layer of `surroundings`. */
  readonly skylight: GPUBuffer;
  /** What surfaces mirror, blurred level by level: the sky, and what stands around the followed car (probe.ts). */
  readonly surroundings: GPUTexture;
  /** What the driver sees in his mirrors: the left and the right one of each view of a split screen, see behind.ts. */
  readonly behind: GPUTexture;
  /** What the finished view is seen through, see wgsl/lens.wgsl. A layer may set it in after(), for one view. */
  readonly lens: { view?: GPUTextureView };
  /** The smoke and spray of a view, premultiplied, for what the wet road mirrors. layers/puffs.ts sets it in after(). */
  readonly mist: { view?: GPUTextureView };
  /** How high the hills towards the sun stand, for wgsl/light.wgsl: near land, horizon. layers/terrain.ts fills it. */
  readonly horizon: GPUTexture;
  /** Photographed ground, one layer per kind, for wgsl/tiles.wgsl. layers/terrain.ts fills both. */
  readonly tiles: GPUTexture;
  readonly tileRelief: GPUTexture;
  /**
   * Resolves in a task of its own for each call. When the graphics settings change in a race, the old renderer draws on while the new one is
   * built: whatever takes milliseconds waits here before it begins, so that a frame has its turn between two such pieces.
   */
  turn(): Promise<void>;
  module(label: string, ...sources: string[]): GPUShaderModule;
  /** Group 0 and the given ones: for pipelines that no function here makes. */
  layout(label: string, ...groups: GPUBindGroupLayout[]): GPUPipelineLayout;
  /** A render pipeline with the targets, depth test and sample count of the stage. */
  pipeline(stage: Stage, options: PipelineOptions): Promise<GPURenderPipeline>;
  /** The same twice, for shaders that call lit(). Draw with [+view.floodlit]. */
  litPipelines(stage: Stage, options: PipelineOptions): Promise<LitPipelines>;
  /** Bind groups as in a render stage: group 0 is shared, group 1 empty, `groups` follow. */
  compute(options: Pick<PipelineOptions, 'label' | 'module' | 'groups'> & { entry: string }): Promise<GPUComputePipeline>;
  /** Begins a labelled compute pass with groups 0 and 1 set. */
  computePass(encoder: GPUCommandEncoder, label: string): GPUComputePassEncoder;
  /** For own render passes in after() and in post.ts. */
  screen(options: ScreenOptions, target?: GPUColorTargetState): Promise<GPURenderPipeline>;
  /** Begins a render pass with group 0 set. */
  screenPass(encoder: GPUCommandEncoder, descriptor: GPURenderPassDescriptor): GPURenderPassEncoder;
}