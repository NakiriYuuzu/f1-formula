import { knobsOf, percentLevels, type GraphicsTable, type Made } from '../../core/graphics';
import type { Settings } from '../../core/types';
import { AdaptiveResolution } from '../../render/core/post';

/** What the graphics settings buy in the WebGPU renderer. A layer reads its knobs once, when it is built; LIVE names those that are read in every frame. */
export interface RenderTier {
  /** most pixels the canvas may have, and its largest device pixel ratio */
  maxPixels: number;
  pixelRatio: number;
  /** smallest share of the width and height that dynamic resolution may fall to */
  minScale: number;
  /** share of the width and height of the canvas that the scene is drawn at */
  scale: number;
  /** frames per second that dynamic resolution holds. 0: always the full size */
  frameRate: number;
  /** MSAA samples of the main pass: 4, or 1 without antialiasing */
  samples: 1 | 4;
  /** halvings of the glow, from a quarter of the view down. The exposure reads the smallest */
  bloomLevels: number;
  /** strength of the glow */
  glow: number;
  /** contrast-adaptive sharpening 0..1 */
  sharpen: number;
  /** strength of the blur of what moves while the shutter is open, .5 as long as on television, and how often it and the blur of a long lens look at the scene along their path over a pixel. 0: none */
  motionBlur: number;
  blurTaps: number;
  /** drops on the lens or the visor, and the shimmer of hot air behind exhausts */
  lensDrops: boolean;
  heatHaze: boolean;
  /** edge of each of the sun's shadow maps. 0: no shadows */
  shadowSize: number;
  /** half the edge of the box each of them covers (m), smallest first. At most CASCADES of frame.ts, each a whole multiple of the one before */
  shadowReach: readonly number[];
  /** samples of these maps at each point. With more than 8 a shadow grows softer with the distance to what casts it */
  shadowTaps: number;
  /** floodlights near the car that cast shadows at night, at most LAMP_MAPS of frame.ts, and the length of the map of each */
  lampShadows: number;
  lampShadowSize: number;
  /** directions in which ambient occlusion looks for what hides the sky. 0: none, only a dark patch under each car */
  occlusionSlices: number;
  /** how finely the wet road looks for what it mirrors in the finished picture, as a share of its width. 0: it only mirrors the sky and what stands around the car */
  searchScale: number;
  /** size of the picture that still water mirrors, relative to the view. 0: none */
  mirrorScale: number;
  /** edge of the two maps that surfaces mirror: the sky, and what stands around the followed car */
  probeSize: number;
  /** columns of the cloud panorama */
  cloudWidth: number;
  /** what only shows up close: flakes in the paint, the weave of carbon, stones and ripples of the road, streaks in its mirror */
  fineSurfaces: boolean;
  anisotropy: number;
  /** pieces of ground from the eye to where they double in size, and how far away buildings keep their details */
  landDetail: number;
  /** blades on a sample of the lap by a metre of verge, right before the eye. 0: none */
  grassBlades: number;
  /** how far trees are drawn whole, simplified and as pictures (m), and the edge of such a picture */
  treeDetail: readonly [number, number, number];
  treePicture: number;
  /** smoke, dust and spray: metres up to which every puff is drawn, and the size of their picture relative to the view */
  puffReach: number;
  puffScale: number;
  /** in the heaviest rain: drops in the air round the eye, and splashes on what they land on */
  rainDrops: number;
  splashes: number;
  /** stretches of tyre mark that a race keeps, and the distance they are drawn at (m) */
  marks: number;
  markReach: number;
  /** how far lost parts, marshals and boards are drawn, as a share of what REACH in layers/props.ts says */
  debrisReach: number;
  /** detail of people: how early they take the next finer level, and how many in the stands are bodies instead of pictures. See layers/people.ts */
  people: number;
}

/** Costs are measured: see the table in docs/FEATURES.md, and measure again (tools/bench/render, `sweep`) when a knob changes. */
export const WEBGPU_GRAPHICS = {
  resolution: {
    group: 'image', label: '解析度上限', note: '畫面最多畫多少像素；螢幕比它小時沒有差別', cost: 'heavy',
    presets: ['768p', '1080p', '1224p', '4K', '4K'],
    levels: {
      '768p': { maxPixels: 1.05e6, pixelRatio: 1, minScale: .6 },
      '1080p': { maxPixels: 2.1e6, pixelRatio: 1.5, minScale: .6 },
      // 85 % of the width and height of 1440p
      '1224p': { maxPixels: 2176 * 1224, pixelRatio: 1.5, minScale: .6 },
      '1440p': { maxPixels: 2560 * 1440, pixelRatio: 1.5, minScale: .6 },
      '4K': { maxPixels: 3840 * 2160, pixelRatio: 2, minScale: .5 },
    },
  },
  scale: {
    group: 'image', label: '解析度比例', note: '畫面的寬與高各縮小到幾成再放大；越低越快，也越模糊', cost: 'heavy',
    presets: ['100%', '100%', '100%', '100%', '100%'],
    levels: percentLevels(50, 5, scale => ({ scale })),
  },
  frameRate: {
    group: 'image', label: '動態解析度', note: '顯示卡跟不上這個幀率時，暫時降低解析度', cost: 'light',
    presets: ['60 FPS', '60 FPS', '60 FPS', '60 FPS', '60 FPS'],
    levels: { off: { frameRate: 0 }, '30 FPS': { frameRate: 30 }, '60 FPS': { frameRate: 60 }, '120 FPS': { frameRate: 120 } },
  },
  antialias: {
    group: 'image', label: '反鋸齒', note: '讓車身、圍欄與電線的邊緣平順', cost: 'medium',
    presets: ['4x', '4x', '4x', '4x', '4x'],
    levels: { off: { samples: 1 }, '4x': { samples: 4 } },
  },
  bloom: {
    group: 'image', label: '光暈', note: '燈光、太陽與反光周圍的柔光', cost: 'light',
    presets: ['low', 'medium', 'high', 'high', 'high'],
    levels: { off: { bloomLevels: 4, glow: 0 }, low: { bloomLevels: 4, glow: 1 }, medium: { bloomLevels: 5, glow: 1 }, high: { bloomLevels: 6, glow: 1 } },
  },
  sharpen: {
    group: 'image', label: '銳化', note: '加強柏油與車身的細部對比', cost: 'light',
    presets: ['off', 'medium', 'high', 'high', 'high'],
    levels: { off: { sharpen: 0 }, low: { sharpen: .2 }, medium: { sharpen: .4 }, high: { sharpen: .5 }, ultra: { sharpen: .8 } },
  },
  motionBlur: {
    group: 'image', label: '動態模糊', note: '速度越快，近處路面與追拍的背景越模糊；50% 接近電視轉播', cost: 'light',
    presets: ['50%', '50%', '50%', '50%', '50%'],
    levels: percentLevels(0, 5, motionBlur => ({ motionBlur })),
  },
  blur: {
    group: 'image', label: '模糊的細緻度', note: '動態模糊與電視長鏡頭的景深有多平滑；關閉時兩者都沒有', cost: 'medium',
    presets: ['off', 'medium', 'high', 'ultra', 'extreme'],
    levels: { off: { blurTaps: 0 }, medium: { blurTaps: 8 }, high: { blurTaps: 13 }, ultra: { blurTaps: 18 }, extreme: { blurTaps: 24 } },
  },
  lens: {
    group: 'image', label: '鏡頭效果', note: '鏡頭與面罩上的水珠、排氣管後的熱浪', cost: 'light',
    presets: ['full', 'full', 'full', 'full', 'full'],
    levels: { off: { lensDrops: false, heatHaze: false }, heat: { lensDrops: false, heatHaze: true }, full: { lensDrops: true, heatHaze: true } },
  },
  sunShadows: {
    group: 'light', label: '太陽陰影', note: '日光與月光下影子的清晰度、柔邊與範圍', cost: 'medium',
    presets: ['low', 'medium', 'high', 'ultra', 'extreme'],
    levels: {
      off: { shadowSize: 0, shadowReach: [22, 110], shadowTaps: 8 },
      low: { shadowSize: 1024, shadowReach: [22, 110], shadowTaps: 8 },
      medium: { shadowSize: 1536, shadowReach: [15, 60, 240], shadowTaps: 8 },
      high: { shadowSize: 2048, shadowReach: [15, 60, 240], shadowTaps: 16 },
      ultra: { shadowSize: 3072, shadowReach: [15, 60, 240], shadowTaps: 16 },
      extreme: { shadowSize: 4096, shadowReach: [15, 60, 240], shadowTaps: 24 },
    },
  },
  lampShadows: {
    group: 'light', label: '夜間燈光陰影', note: '夜賽時，車子附近有幾盞燈會投下影子', cost: 'heavy',
    presets: ['off', 'medium', 'medium', 'ultra', 'extreme'],
    levels: {
      off: { lampShadows: 0, lampShadowSize: 512 },
      medium: { lampShadows: 1, lampShadowSize: 768 },
      high: { lampShadows: 2, lampShadowSize: 1024 },
      ultra: { lampShadows: 2, lampShadowSize: 1536 },
      extreme: { lampShadows: 4, lampShadowSize: 2048 },
    },
  },
  occlusion: {
    group: 'light', label: '環境光遮蔽', note: '縫隙、輪艙與護欄底部的暗處', cost: 'medium',
    presets: ['off', 'low', 'low', 'high', 'ultra'],
    levels: { off: { occlusionSlices: 0 }, low: { occlusionSlices: 1 }, medium: { occlusionSlices: 2 }, high: { occlusionSlices: 3 }, ultra: { occlusionSlices: 4 } },
  },
  reflections: {
    group: 'light', label: '反射', note: '濕路面與水面的倒影，以及車漆映出的周圍景物', cost: 'medium',
    presets: ['low', 'medium', 'medium', 'high', 'ultra'],
    levels: {
      off: { searchScale: 0, mirrorScale: 0, probeSize: 128 },
      low: { searchScale: .375, mirrorScale: .25, probeSize: 128 },
      medium: { searchScale: .375, mirrorScale: .5, probeSize: 256 },
      high: { searchScale: .5, mirrorScale: .75, probeSize: 512 },
      ultra: { searchScale: .75, mirrorScale: 1, probeSize: 512 },
    },
  },
  sky: {
    group: 'light', label: '體積雲與天空', note: '雲層的細節', cost: 'light',
    presets: ['low', 'medium', 'high', 'ultra', 'extreme'],
    levels: { low: { cloudWidth: 2048 }, medium: { cloudWidth: 3072 }, high: { cloudWidth: 4096 }, ultra: { cloudWidth: 6144 }, extreme: { cloudWidth: 8192 } },
  },
  materials: {
    group: 'scene', label: '材質細節與過濾', note: '近看的漆片、碳纖紋與柏油石粒，遠處路面的清晰度', cost: 'light',
    presets: ['low', 'medium', 'high', 'ultra', 'ultra'],
    levels: {
      low: { fineSurfaces: false, anisotropy: 2 },
      medium: { fineSurfaces: true, anisotropy: 4 },
      high: { fineSurfaces: true, anisotropy: 8 },
      ultra: { fineSurfaces: true, anisotropy: 16 },
    },
  },
  land: {
    group: 'scene', label: '地形與建築', note: '山坡的起伏，以及遠處建築保留多少細部', cost: 'medium',
    presets: ['low', 'medium', 'high', 'ultra', 'extreme'],
    levels: { low: { landDetail: 4 }, medium: { landDetail: 6 }, high: { landDetail: 8 }, ultra: { landDetail: 10 }, extreme: { landDetail: 13 } },
  },
  trees: {
    group: 'scene', label: '樹木', note: '多遠以內畫出整棵樹，更遠的以圖片代替', cost: 'medium',
    presets: ['low', 'medium', 'high', 'ultra', 'extreme'],
    levels: {
      low: { treeDetail: [18, 55, 1300], treePicture: 64 },
      medium: { treeDetail: [28, 85, 1900], treePicture: 96 },
      high: { treeDetail: [42, 110, 2600], treePicture: 128 },
      ultra: { treeDetail: [65, 190, 3400], treePicture: 160 },
      extreme: { treeDetail: [90, 280, 4400], treePicture: 192 },
    },
  },
  grass: {
    group: 'scene', label: '草葉', note: '賽道旁一根一根的草', cost: 'medium',
    presets: ['off', 'off', 'high', 'ultra', 'extreme'],
    levels: { off: { grassBlades: 0 }, high: { grassBlades: 700 }, ultra: { grassBlades: 1100 }, extreme: { grassBlades: 1600 } },
  },
  people: {
    group: 'scene', label: '人物', note: '技師、旗手與看台觀眾的細緻度，以及看台上多少人是立體的', cost: 'medium',
    presets: ['low', 'medium', 'high', 'ultra', 'extreme'],
    levels: { low: { people: .4 }, medium: { people: .7 }, high: { people: 1 }, ultra: { people: 1.5 }, extreme: { people: 2 } },
  },
  smoke: {
    group: 'effects', label: '煙霧與水霧', note: '輪胎煙、塵土與雨天水霧的細緻度', cost: 'medium',
    presets: ['low', 'medium', 'high', 'ultra', 'extreme'],
    levels: {
      low: { puffReach: 14, puffScale: .25 },
      medium: { puffReach: 25, puffScale: .33 },
      high: { puffReach: 30, puffScale: .4 },
      ultra: { puffReach: 70, puffScale: .5 },
      extreme: { puffReach: 110, puffScale: .6 },
    },
  },
  rain: {
    group: 'effects', label: '雨', note: '空中雨滴與落地水花的數量', cost: 'light',
    presets: ['low', 'medium', 'high', 'ultra', 'extreme'],
    levels: {
      low: { rainDrops: 1200, splashes: 900 },
      medium: { rainDrops: 2500, splashes: 3000 },
      high: { rainDrops: 3600, splashes: 6000 },
      ultra: { rainDrops: 7000, splashes: 8000 },
      extreme: { rainDrops: 12000, splashes: 10000 },
    },
  },
  marks: {
    group: 'effects', label: '胎痕', note: '整場保留多少胎痕，畫到多遠', cost: 'light',
    presets: ['low', 'medium', 'high', 'ultra', 'extreme'],
    levels: {
      low: { marks: 8192, markReach: 120 },
      medium: { marks: 16384, markReach: 200 },
      high: { marks: 32768, markReach: 300 },
      ultra: { marks: 65536, markReach: 450 },
      extreme: { marks: 131072, markReach: 700 },
    },
  },
  debris: {
    group: 'effects', label: '碎片與路旁物件', note: '掉落的零件、旗手與號誌牌畫到多遠', cost: 'light',
    presets: ['low', 'medium', 'high', 'ultra', 'extreme'],
    levels: { low: { debrisReach: .4 }, medium: { debrisReach: .67 }, high: { debrisReach: 1 }, ultra: { debrisReach: 1.5 }, extreme: { debrisReach: 2 } },
  },
} satisfies GraphicsTable<RenderTier>;

/** Knobs that are read in every frame. A change of any other one builds a new renderer. */
export const LIVE: ReadonlySet<string> = new Set<keyof RenderTier>(['maxPixels', 'pixelRatio', 'minScale', 'scale', 'frameRate', 'glow', 'sharpen', 'motionBlur', 'lensDrops', 'heatHaze',
  'puffReach', 'rainDrops', 'splashes', 'markReach', 'debrisReach']);

export const renderTier = (settings: Pick<Settings, 'quality' | 'graphics'>): RenderTier =>
  knobsOf<Made<RenderTier, typeof WEBGPU_GRAPHICS>>(WEBGPU_GRAPHICS, settings);

/** Share of the time between two frames that the GPU may take, with room for the browser: 13.5 ms at 60 frames per second. */
const BUDGET = .81;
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
  private min = 1;
  /** GPU time that a frame may take (ms). Infinity: whatever it takes */
  private budget = Infinity;
  private readonly intervals = new AdaptiveResolution();
  private sum = 0;
  private count = -SETTLE;

  constructor(limits: Pick<RenderTier, 'minScale' | 'frameRate'>) { this.follow(limits); }

  /** Changed settings. */
  follow({ minScale, frameRate }: Pick<RenderTier, 'minScale' | 'frameRate'>) {
    this.min = frameRate ? minScale : 1;
    this.budget = frameRate ? BUDGET * 1000 / frameRate : Infinity;
    this.scale = Math.max(this.min, this.scale);
    this.intervals.minScale = this.min;
    // A display of 60 Hz looks like a GPU that cannot do more.
    this.intervals.frameRate = Math.min(60, frameRate || 60);
  }

  /** GPU time of one frame (ms). */
  timed(ms: number) {
    if (++this.count <= 0) return;
    this.sum += ms;
    if (this.count < WINDOW) return;
    const average = this.sum / this.count, { budget } = this;
    this.sum = this.count = 0;
    let next = this.scale;
    if (average > budget) next = Math.min(this.scale - STEP, this.scale * Math.sqrt(HEADROOM * budget / average));
    else if (average * ((this.scale + STEP) / this.scale) ** 2 < HEADROOM * budget) next = this.scale + STEP;
    next = Math.min(1, Math.max(this.min, Math.floor(next / STEP + 1e-6) * STEP));
    if (Math.abs(next - this.scale) < STEP / 2) return;
    this.scale = next;
    this.count = -SETTLE;
  }

  /** Time since the last frame (s), for devices that cannot time the GPU. */
  untimed(seconds: number) {
    if (this.intervals.sample(seconds)) this.scale = Math.max(this.min, this.intervals.scale);
  }
}