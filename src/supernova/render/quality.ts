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
  /** edge of the sun's shadow map. 0: no shadows */
  shadowSize: number;
  /** size of the wet-road mirror relative to the view. 0: none */
  mirrorScale: number;
  /** edge of the map of the surroundings that car paint reflects */
  probeSize: number;
  /** columns of the cloud panorama, and edge of the sky that surfaces reflect */
  cloudWidth: number;
  domeSize: number;
  anisotropy: number;
  /** pieces of ground from the eye to where they double in size */
  landDetail: number;
  /** blades on a sample of the lap by a metre of verge, right before the eye. 0: none */
  grassBlades: number;
  /** how far trees are drawn whole, simplified and as pictures (m), and the edge of such a picture */
  treeDetail: readonly [number, number, number];
  treePicture: number;
  /** halvings of the glow, from a quarter of the view down */
  bloomLevels: number;
  /** contrast-adaptive sharpening 0..1 */
  sharpen: number;
}

const TIERS: Record<QualityLevel, RenderTier> = {
  low: { maxPixels: 1.05e6, pixelRatio: 1, minScale: .6, samples: 4, shadowSize: 1024, mirrorScale: .25, probeSize: 128, cloudWidth: 2048, domeSize: 128, anisotropy: 2, landDetail: 4, grassBlades: 0, treeDetail: [18, 55, 1300], treePicture: 64, bloomLevels: 4, sharpen: 0 },
  medium: { maxPixels: 2.1e6, pixelRatio: 1.5, minScale: .6, samples: 4, shadowSize: 1024, mirrorScale: .5, probeSize: 256, cloudWidth: 3072, domeSize: 256, anisotropy: 4, landDetail: 6, grassBlades: 0, treeDetail: [28, 85, 1900], treePicture: 96, bloomLevels: 5, sharpen: .4 },
  high: { maxPixels: 2560 * 1440, pixelRatio: 1.5, minScale: .6, samples: 4, shadowSize: 2048, mirrorScale: .5, probeSize: 256, cloudWidth: 4096, domeSize: 256, anisotropy: 8, landDetail: 8, grassBlades: 700, treeDetail: [42, 110, 2600], treePicture: 128, bloomLevels: 6, sharpen: .5 },
  ultra: { maxPixels: 3840 * 2160, pixelRatio: 2, minScale: .5, samples: 4, shadowSize: 4096, mirrorScale: .75, probeSize: 512, cloudWidth: 6144, domeSize: 512, anisotropy: 16, landDetail: 10, grassBlades: 1100, treeDetail: [65, 190, 3400], treePicture: 160, bloomLevels: 6, sharpen: .5 },
};

export interface GraphicsSettings { quality: QualityLevel; shadows: boolean; antialias: boolean }

export function renderTier({ quality, shadows, antialias }: GraphicsSettings): RenderTier {
  const tier = TIERS[quality] ?? TIERS.high;
  return { ...tier, samples: antialias ? 4 : 1, shadowSize: shadows ? tier.shadowSize : 0 };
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
