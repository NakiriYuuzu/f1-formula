/**
 * The seam between the frame graph (../renderer.ts) and what is drawn.
 *
 * A SceneLayer is one subject: the meshes of circuit and cars, the spray, the sky with its haze. It owns its shaders,
 * pipelines and buffers, and the graph only calls it. To add one:
 *   1. write layers/<name>.ts exporting a LayerFactory, with its WGSL in wgsl/<name>.wgsl,
 *   2. add one line to layers/index.ts. Layers draw in that order within a stage.
 *
 * One view is encoded like this. A layer implements the hooks it needs:
 *
 *   before(encoder)       compute work and buffer copies: simulation, culling, look-up tables
 *   draw.probe            map of the sky-facing surroundings, for the car paint
 *   draw.shadow           depth from the sun, into the map visibility() reads. Not with shadows switched off
 *   draw.mirror           the scene mirrored in the wet road, or in the water a dry view sees: about f.roadPlane, reduced size
 *   draw.opaque           main pass, MSAA. No discard: this is what makes hidden surfaces free
 *   draw.cutout           main pass, alpha to coverage: wire mesh, crowds, plants. With tier.samples 1 alpha does nothing: discard
 *   draw.sky              main pass, only where nothing was drawn
 *   draw.transparent      main pass, blended over, depth tested but not written
 *   after(encoder, depth) own passes that need the depth of the main pass: occlusion, froxels, reflections
 *   draw.air              blended over the resolved picture, no depth test, with the depth readable: haze, soft particles,
 *                         full-screen effects. Lose light with (0, 0, 0, share), add it with (colour, 0)
 *
 * Then post.ts makes the glow, the exposure and the canvas. Every colour before that is linear light, unbounded: 1 is
 * white paper in the sun, lamps are 5 to 10. Do not tone-map, do not add fog: the atmosphere layer does it once for all.
 * Blending is premultiplied: colour * alpha, alpha.
 *
 * Bind groups. The graph sets 0 and 1 for every stage, a layer sets 2 and 3 and must leave 0 and 1 alone:
 *   0  `f` (frame.ts), `poses` and the shared samplers: declared in every module
 *   1  what earlier passes produced: gpu.lighting for the main pass, gpu.air for the air stage, empty in the others
 *   2  the layer's own, from bindings()
 *   3  the layer's own, for what changes between draws
 *
 * Shaders. gpu.module() puts the shared declarations and wgsl/common.wgsl in front of the given sources; anything a
 * module names must be among them. To light a surface like the rest of the scene, give it gpu.lighting.wgsl and LIGHTING
 * (shaders.ts), fill a Surface and return vec4f(shade(s), 1). Position vertices with projectWorld(), which keeps
 * millimetres apart kilometres from the origin and reverses depth (near 1, far 0). In the air stage, gpu.air.wgsl and AIR
 * give distanceAt().
 *
 * Light comes from ../daylight.ts: one Sky per frame, from place, date, hour and weather, with the camera's exposure for that
 * hour in it. layers/atmosphere.ts turns it into the uniform `skylight` (skylight.ts, group 0) and the texture `dome`. Do not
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
 *   - Free every buffer and texture in dispose(). The render checks fail on what is left.
 */
import type { Sky } from '../daylight';
import type { Models } from '../mesh';
import type { crewInstances } from '../crew';
import type { DrawCar, RaceView, SceneData, View } from '../pose';
import type { Bindings } from './bindings';
import type { RenderTier } from './quality';

export type Stage = 'probe' | 'shadow' | 'mirror' | 'opaque' | 'cutout' | 'sky' | 'transparent' | 'air';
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

export interface SceneLayer {
  before?(encoder: GPUCommandEncoder, view: FrameView): void;
  /** `depth` is what gpu.air declares as sceneDepth: multisampled at tier.samples 4. */
  after?(encoder: GPUCommandEncoder, view: FrameView, depth: GPUTextureView): void;
  /** Height of the still water this view should mirror the scene in. Asked while the road is dry and needs no mirror itself. */
  mirrorLevel?(view: FrameView, sees: Sees): number | undefined;
  readonly draw: Partial<Record<Stage, (pass: GPURenderPassEncoder, view: FrameView, sees: Sees) => void>>;
  dispose(): void;
}

/** What a layer is built from. */
export interface SceneSource {
  readonly models: Models;
  readonly data: SceneData;
  readonly crew?: ReturnType<typeof crewInstances>;
}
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
  primitive?: GPUPrimitiveState;
  /** write the depth in the transparent stage too: the air and what is drawn later end here */
  solid?: boolean;
}

/** A pass that fills its target from textures: groups 0 and `input`, no depth. */
export interface ScreenOptions extends Pick<PipelineOptions, 'label' | 'module' | 'vertex'> {
  fragment: string;
  input: GPUBindGroupLayout;
}
export type LightingInput = 'shadowMap' | 'reflection' | 'surroundings' | 'dome' | 'horizon';

/** The device with everything the layers share. */
export interface SceneGpu {
  readonly device: GPUDevice;
  readonly tier: RenderTier;
  /** group 1 of the main pass */
  readonly lighting: Bindings<LightingInput>;
  /** group 1 of the air stage: the same, and the depth of the main pass */
  readonly air: Bindings<LightingInput | 'sceneDepth'>;
  /** Joint transforms, POSE_FLOATS each. The cars' come first, see pose.ts. */
  readonly poses: GPUBuffer;
  /** What the sky gives to surfaces, see skylight.ts, and the sky they reflect. layers/atmosphere.ts writes both. */
  readonly skylight: GPUBuffer;
  readonly dome: GPUTexture;
  /** How high the hills towards the sun stand, for wgsl/light.wgsl: near land, horizon. layers/terrain.ts fills it. */
  readonly horizon: GPUTexture;
  /** Photographed ground, one layer per kind, for wgsl/tiles.wgsl. layers/terrain.ts fills both. */
  readonly tiles: GPUTexture;
  readonly tileRelief: GPUTexture;
  module(label: string, ...sources: string[]): GPUShaderModule;
  /** A render pipeline with the targets, depth test and sample count of the stage. */
  pipeline(stage: Stage, options: PipelineOptions): Promise<GPURenderPipeline>;
  /** Bind groups as in a render stage: group 0 is shared, group 1 empty, `groups` follow. */
  compute(options: Pick<PipelineOptions, 'label' | 'module' | 'groups'> & { entry: string }): Promise<GPUComputePipeline>;
  /** Begins a labelled compute pass with groups 0 and 1 set. */
  computePass(encoder: GPUCommandEncoder, label: string): GPUComputePassEncoder;
  /** For own render passes in after() and in post.ts. */
  screen(options: ScreenOptions, target: GPUColorTargetState): Promise<GPURenderPipeline>;
  /** Begins a render pass with group 0 set. */
  screenPass(encoder: GPUCommandEncoder, descriptor: GPURenderPassDescriptor): GPURenderPassEncoder;
}
