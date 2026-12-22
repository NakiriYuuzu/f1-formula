/**
 * The seam between the frame graph (../renderer.ts) and what is drawn.
 *
 * A SceneLayer is one subject: the meshes of circuit and cars, the sky, the spray. It owns its shaders, pipelines and
 * buffers, and the graph only calls it. To add one:
 *   1. write layers/<name>.ts exporting a LayerFactory, with its WGSL in wgsl/<name>.wgsl,
 *   2. add one line to layers/index.ts. Layers draw in that order within a stage.
 *
 * One view is encoded like this. A layer implements the hooks it needs:
 *
 *   before(encoder)       compute work and buffer copies: simulation, culling, look-up tables
 *   draw.probe            256 px map of the sky-facing surroundings, for the car paint
 *   draw.shadow           depth from the sun, into the map visibility() reads
 *   draw.mirror           the scene mirrored in the wet road, half resolution. Wet views only
 *   draw.opaque           main pass, MSAA. No discard: this is what makes the hidden surfaces free
 *   draw.cutout           main pass, alpha to coverage: leaves, wire mesh, crowds
 *   draw.sky              main pass, only where nothing was drawn
 *   draw.transparent      main pass, premultiplied blend, depth tested but not written
 *
 * Bind groups. The graph sets 0 and 1 for every stage, a layer sets 2 and 3 and must leave 0 and 1 alone:
 *   0  `f` (frame.ts), `poses` and the shared samplers: declared in every module
 *   1  what earlier passes produced (SceneGpu.lighting for the main pass, empty in the others)
 *   2  the layer's own, from bindings()
 *   3  the layer's own, for what changes between draws
 *
 * Shaders. gpu.module() puts the shared declarations and wgsl/common.wgsl in front of the given sources. Add LIGHTING
 * (shaders.ts) to light a surface like the rest of the scene: fill a Surface and return shade(). Position vertices with
 * projectWorld(), which keeps millimetres apart kilometres from the origin and reverses depth (near 1, far 0).
 *
 * Rules
 *   - A layer lives for one race at one quality tier. Read gpu.tier once, in the factory.
 *   - The same layer draws up to four split-screen views per frame, one after the other. Step a simulation only when
 *     view.first, and index state that belongs to a view with view.slot.
 *   - The same input must give the same picture: use view.time, never a clock or Math.random().
 *   - Label every pass. The render checks (tools/bench/render) report GPU time by label.
 *   - Free every buffer and texture in dispose(). The render checks fail on what is left.
 */
import type { Models } from '../mesh';
import type { crewInstances } from '../crew';
import type { DrawCar, RaceView, SceneData, View } from '../pose';
import type { Bindings } from './bindings';

export type Stage = 'probe' | 'shadow' | 'mirror' | 'opaque' | 'cutout' | 'sky' | 'transparent';
/** Does a sphere (world metres) touch what this stage of this view shows? */
export type Sees = (center: { x: number; y: number; z: number }, radius: number) => boolean;

/** One of up to four views of a frame. */
export interface FrameView {
  readonly slot: number;
  /** the first view of the frame */
  readonly first: boolean;
  /** time jumped: a seek in a replay, or the first frame */
  readonly seek: boolean;
  /** pixels the scene is drawn at */
  readonly width: number;
  readonly height: number;
  readonly cars: readonly DrawCar[];
  /** the followed car */
  readonly focus: DrawCar;
  /** time, dt, weather, night and camera as the caller gave them */
  readonly view: View | RaceView;
}

export interface SceneLayer {
  before?(encoder: GPUCommandEncoder, view: FrameView): void;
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
}

/** The device with everything the layers share. */
export interface SceneGpu {
  readonly device: GPUDevice;
  /** group 1 of the main pass */
  readonly lighting: Bindings<'shadowMap' | 'reflection' | 'surroundings' | 'panorama'>;
  /** Joint transforms, POSE_FLOATS each. The cars' come first, see pose.ts. */
  readonly poses: GPUBuffer;
  module(label: string, ...sources: string[]): GPUShaderModule;
  /** A render pipeline with the targets, depth test and sample count of the stage. */
  pipeline(stage: Stage, options: PipelineOptions): Promise<GPURenderPipeline>;
  /** Bind groups as in a render stage: group 0 is shared, group 1 empty, `groups` follow. */
  compute(options: Pick<PipelineOptions, 'label' | 'module' | 'groups'> & { entry: string }): Promise<GPUComputePipeline>;
  /** Begins a labelled compute pass with groups 0 and 1 set. */
  computePass(encoder: GPUCommandEncoder, label: string): GPUComputePassEncoder;
}
