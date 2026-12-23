import type { QualityLevel } from '../../core/types';
import { AdaptiveResolution } from '../../render/core/post';

/** What each graphics setting buys in the WebGPU renderer. A layer reads its own row once, when it is built. */
export interface RenderTier {
  /** most pixels the canvas may have, and its largest device pixel ratio */
  maxPixels: number;
  pixelRatio: number;
  /** smallest share of the width and height that dynamic resolution may fall to */
  minScale: number;
  /** MSAA samples of the main pass: 4, or 1 with antialiasing switched off */
  samples: 1 | 4;
  /** edge of each of the sun's shadow maps. 0: no shadows */
  shadowSize: number;
  /** half the edge of the box each of them covers (m), smallest first. At most CASCADES of frame.ts, each a whole multiple of the one before */
  shadowReach: readonly number[];
  /** shadows of the sun and the lamps grow softer with the distance to what casts them */
  softShadows: boolean;
  /** floodlights near the car that cast shadows at night */
  lampShadows: number;
  /** directions in which ambient occlusion looks for what hides the sky. 0: none, only a dark patch under each car */
  occlusionSlices: number;
  /** size of the wet-road mirror relative to the view. 0: none */
  mirrorScale: number;
  /** edge of the two maps that surfaces mirror: the sky, and what stands around the followed car */
  probeSize: number;
  /** what only shows up close: flakes in the paint, the weave of carbon, stones and ripples of the road, streaks in its mirror */
  fineSurfaces: boolean;
  /** columns of the cloud panorama */
  cloudWidth: number;
  anisotropy: number;
  /** halvings of the glow, from a quarter of the view down */
  bloomLevels: number;
  /** contrast-adaptive sharpening 0..1 */
  sharpen: number;
  /** looks at the scene for the blur of motion and of a long lens, along its path over a pixel. 0: none */
  blurTaps: number;
  /** smoke, dust and spray: metres up to which every puff is drawn, and the size of their picture relative to the view */
  puffReach: number;
  puffScale: number;
  /** stretches of tyre mark that a race keeps, and the distance they are drawn at (m) */
  marks: number;
  markReach: number;
  /** drops in the air round the eye in the heaviest rain */
  rainDrops: number;
  /** detail of people: how early they take the next finer level, and how many in the stands are bodies instead of pictures. See layers/people.ts */
  people: number;
}

const TIERS: Record<QualityLevel, RenderTier> = {
  low: { maxPixels: 1.05e6, pixelRatio: 1, minScale: .6, samples: 4, shadowSize: 1024, shadowReach: [22, 110], softShadows: false, lampShadows: 0, occlusionSlices: 0, mirrorScale: .25, probeSize: 128, fineSurfaces: false, cloudWidth: 2048, anisotropy: 2, bloomLevels: 4, sharpen: 0, blurTaps: 0, puffReach: 14, puffScale: .25, marks: 8192, markReach: 120, rainDrops: 1200, people: .4 },
  medium: { maxPixels: 2.1e6, pixelRatio: 1.5, minScale: .6, samples: 4, shadowSize: 1536, shadowReach: [15, 60, 240], softShadows: false, lampShadows: 1, occlusionSlices: 1, mirrorScale: .5, probeSize: 256, fineSurfaces: true, cloudWidth: 3072, anisotropy: 4, bloomLevels: 5, sharpen: .4, blurTaps: 6, puffReach: 25, puffScale: .33, marks: 16384, markReach: 200, rainDrops: 2500, people: .7 },
  high: { maxPixels: 2560 * 1440, pixelRatio: 1.5, minScale: .6, samples: 4, shadowSize: 2048, shadowReach: [15, 60, 240], softShadows: true, lampShadows: 2, occlusionSlices: 2, mirrorScale: .5, probeSize: 256, fineSurfaces: true, cloudWidth: 4096, anisotropy: 8, bloomLevels: 6, sharpen: .5, blurTaps: 8, puffReach: 30, puffScale: .4, marks: 32768, markReach: 300, rainDrops: 4500, people: 1 },
  ultra: { maxPixels: 3840 * 2160, pixelRatio: 2, minScale: .5, samples: 4, shadowSize: 3072, shadowReach: [15, 60, 240], softShadows: true, lampShadows: 2, occlusionSlices: 3, mirrorScale: .75, probeSize: 512, fineSurfaces: true, cloudWidth: 6144, anisotropy: 16, bloomLevels: 6, sharpen: .5, blurTaps: 14, puffReach: 70, puffScale: .5, marks: 65536, markReach: 450, rainDrops: 7000, people: 1.5 },
};

export interface GraphicsSettings { quality: QualityLevel; shadows: boolean; antialias: boolean }

export function renderTier({ quality, shadows, antialias }: GraphicsSettings): RenderTier {
  const tier = TIERS[quality] ?? TIERS.high;
  return { ...tier, samples: antialias ? 4 : 1, ...(!shadows && { shadowSize: 0, lampShadows: 0 }) };
}

/** GPU time one frame may take, for 60 frames per second with room for the browser (ms). */
const BUDGET = 13.5;
/** After a step up the frame must still be this far inside the budget, or the next sample would undo it. */
const HEADROOM = .85;
const STEP = .05;
/** Frames averaged before each decision, and discarded after a change. */
const WINDOW = 45, SETTLE = 6;

/**
 * The share of the full width and height the scene is drawn at. GPU time is proportional to pixels, so the next size can
 * be predicted instead of tried. Without a GPU timer, frame intervals drive the controller of the WebGL edition.
 */
export class DynamicResolution {
  scale = 1;
  private readonly intervals: AdaptiveResolution;
  private sum = 0;
  private count = -SETTLE;

  constructor(private readonly min: number) { this.intervals = new AdaptiveResolution(min); }

  /** GPU time of one frame (ms). */
  timed(ms: number) {
    if (++this.count <= 0) return;
    this.sum += ms;
    if (this.count < WINDOW) return;
    const average = this.sum / this.count;
    this.sum = this.count = 0;
    let next = this.scale;
    if (average > BUDGET) next = Math.min(this.scale - STEP, this.scale * Math.sqrt(HEADROOM * BUDGET / average));
    else if (average * ((this.scale + STEP) / this.scale) ** 2 < HEADROOM * BUDGET) next = this.scale + STEP;
    next = Math.min(1, Math.max(this.min, Math.floor(next / STEP + 1e-6) * STEP));
    if (Math.abs(next - this.scale) < STEP / 2) return;
    this.scale = next;
    this.count = -SETTLE;
  }

  /** Time since the last frame (s), for devices that cannot time the GPU. */
  untimed(seconds: number) {
    if (this.intervals.sample(seconds)) this.scale = this.intervals.scale;
  }
}
