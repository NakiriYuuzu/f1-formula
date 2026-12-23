/**
 * Render quality presets: maps Settings.quality to concrete budgets (shadow map + softness, prop density,
 * particle pools, terrain resolution, texture sizes, surface detail maps, scenery reflection probe,
 * post-processing chain incl. ambient occlusion and aerial perspective).
 */
import { knobsOf, percentLevels, webglLevel, type GraphicsTable, type Made } from '../../core/graphics';
import type { QualityLevel, QualityPreset, Settings } from '../../core/types';

/**
 * Camera far plane (m) of every race view. Large real circuits (2.6 × 2 km, laps up to 7 km) put the farthest scenery
 * (backdrop ring, mountains) ~5 km from a camera on the opposite side of the circuit.
 */
export const CAMERA_FAR = 6500;

export interface QualityProfile {
  level: QualityLevel;
  /** 0 = shadows off; edge of the near sun cascade (core/shadowCascades.ts) */
  shadowMapSize: number;
  /** edge of the far, static-only sun cascade (0 = one cascade only; rendered on demand, not every frame) */
  shadowFarMapSize: number;
  /** PCF filter radius of the sun shadow in shadow-map texels (soft penumbra; 1 = three's default) */
  shadowRadius: number;
  /** fraction of the full prop / crowd density (0..1) */
  propDensity: number;
  /** pooled smoke + spray particles */
  smokeParticles: number;
  /** pooled spark particles */
  sparkParticles: number;
  /** rain streaks around each camera */
  rainStreaks: number;
  /** terrain grid cell edge (m) */
  terrainCell: number;
  /** livery atlas edge (px) */
  liveryTexSize: number;
  /** trackside board atlas edge (px) */
  boardTexSize: number;
  /** texture anisotropy (clamped to the GPU maximum) */
  anisotropy: number;
  /** road asphalt colour map edge (px); its detail normal / roughness maps tile 4 × finer */
  asphaltTexSize: number;
  /** normal + roughness detail maps on road, kerbs, run-off, walls and terrain */
  surfaceDetail: boolean;
  /** car / glass reflections show the real circuit (PMREM of the scenery) instead of the sky alone */
  sceneProbe: boolean;
  /** post chain (bloom + grade + vignette) for single full-screen views; false = direct render */
  post: boolean;
  /** bloom render-target scale relative to the drawing buffer (UnrealBloomPass halves it again internally) */
  bloomScale: number;
  /** screen-edge vignette in the post chain */
  vignette: boolean;
  /** ambient-occlusion (GTAO) resolution relative to the drawing buffer; 0 = off */
  aoScale: number;
  /**
   * aerial perspective in the post chain (height-falloff haze from the scene depth, blue far veil, sun forward scatter)
   * instead of the scene's linear fog; split-screen and direct rendering keep the fog
   */
  aerialHaze: boolean;
  /** SMAA after tone mapping in the post chain (on top of MSAA: shading, alpha-tested foliage, thin wires) */
  smaa: boolean;
  /** screen-space reflections on wet track surfaces in the post chain (else the reflection probe alone) */
  wetReflections: boolean;
  /**
   * real spot lights from the trackside lamps nearest each view (core/lampLights.ts; dusk / night only; a fixed count
   * per scene, so no shader recompiles); 0 = the lamps only glow and paint their pools
   */
  lampLights: number;
  /** cap of the device pixel ratio the canvas draws at (drawing buffer = CSS size × min(DPR, cap) × resolution scale) */
  maxPixelRatio: number;
  /**
   * MSAA of the canvas's own framebuffer, fixed when the WebGL context is created (the post chain's scene target has its
   * own samples). It only matters for direct rendering: the low tier and split-screen.
   */
  canvasMsaa: boolean;
  /** scene.environment: the PMREM every PBR material samples for ambient light and reflections */
  ibl: boolean;
  /** factor on the hemisphere light, the scene's ambient fill: where `ibl` is off it stands in for the environment map's ambient light */
  hemiGain: number;
  /** lowest fraction of the pixel ratio the adaptive resolution may drop to */
  adaptiveMinScale: number;
  /** pit crew bodies are articulated rigs (walk cycle, kneeling, hands on the gear); false = three rigid instanced poses */
  crewRig: boolean;
  /** sides of a mechanic's limbs (rig and rigid poses alike); the head and gloves follow it. Fewer sides = fewer triangles per person */
  crewRadial: number;
  /** a crew that is only waiting at its garage is not drawn while every camera is farther than this (m); crews at work always are */
  crewDrawDistance: number;
}

const PROFILES: Record<QualityLevel, QualityProfile> = {
  low: {
    level: 'low',
    shadowFarMapSize: 0,
    shadowMapSize: 0,
    shadowRadius: 1,
    propDensity: 0.25,
    smokeParticles: 192,
    sparkParticles: 48,
    rainStreaks: 500,
    terrainCell: 16,
    liveryTexSize: 512,
    boardTexSize: 1024,
    anisotropy: 1,
    asphaltTexSize: 512,
    surfaceDetail: false,
    sceneProbe: false,
    post: false,
    bloomScale: 0,
    vignette: false,
    aoScale: 0,
    aerialHaze: false,
    smaa: false,
    wetReflections: false,
    lampLights: 0,
    maxPixelRatio: 1,
    canvasMsaa: false,
    ibl: false,
    hemiGain: 2.5,
    adaptiveMinScale: 0.5,
    crewRig: false,
    crewRadial: 4,
    crewDrawDistance: 90,
  },
  medium: {
    level: 'medium',
    shadowFarMapSize: 1024,
    shadowMapSize: 1024,
    shadowRadius: 1.5,
    propDensity: 0.5,
    smokeParticles: 384,
    sparkParticles: 96,
    rainStreaks: 1000,
    terrainCell: 12,
    liveryTexSize: 512,
    boardTexSize: 1024,
    anisotropy: 2,
    asphaltTexSize: 512,
    surfaceDetail: true,
    sceneProbe: true,
    post: true,
    bloomScale: 0.5,
    vignette: true,
    aoScale: 0,
    aerialHaze: true,
    smaa: false,
    wetReflections: false,
    lampLights: 0,
    maxPixelRatio: 2,
    canvasMsaa: true,
    ibl: true,
    hemiGain: 1,
    adaptiveMinScale: 0.6,
    crewRig: true,
    crewRadial: 6,
    crewDrawDistance: Infinity,
  },
  high: {
    level: 'high',
    shadowFarMapSize: 2048,
    shadowMapSize: 2048,
    shadowRadius: 2.5,
    propDensity: 0.8,
    smokeParticles: 768,
    sparkParticles: 192,
    rainStreaks: 1800,
    terrainCell: 8,
    liveryTexSize: 1024,
    boardTexSize: 2048,
    anisotropy: 4,
    asphaltTexSize: 1024,
    surfaceDetail: true,
    sceneProbe: true,
    post: true,
    bloomScale: 1,
    vignette: true,
    aoScale: 0.5,
    aerialHaze: true,
    smaa: true,
    wetReflections: false,
    lampLights: 4,
    maxPixelRatio: 2,
    canvasMsaa: true,
    ibl: true,
    hemiGain: 1,
    adaptiveMinScale: 0.6,
    crewRig: true,
    crewRadial: 8,
    crewDrawDistance: Infinity,
  },
  ultra: {
    level: 'ultra',
    shadowFarMapSize: 2048,
    shadowMapSize: 4096,
    shadowRadius: 3,
    propDensity: 1,
    smokeParticles: 1200,
    sparkParticles: 320,
    rainStreaks: 2800,
    terrainCell: 6,
    liveryTexSize: 1024,
    boardTexSize: 2048,
    anisotropy: 8,
    asphaltTexSize: 1024,
    surfaceDetail: true,
    sceneProbe: true,
    post: true,
    bloomScale: 1,
    vignette: true,
    aoScale: 0.75,
    aerialHaze: true,
    smaa: true,
    wetReflections: true,
    lampLights: 6,
    maxPixelRatio: 2,
    canvasMsaa: true,
    ibl: true,
    hemiGain: 1,
    adaptiveMinScale: 0.6,
    crewRig: true,
    crewRadial: 10,
    crewDrawDistance: Infinity,
  },
};

/** Per-level overrides of the table above, set only by the benchmark mode (src/app/bench) to compare one field at a time. */
const TUNED = new Map<QualityLevel, QualityProfile>();

export function qualityProfile(preset: QualityPreset): QualityProfile {
  const level = webglLevel(preset);
  return TUNED.get(level) ?? PROFILES[level] ?? PROFILES.high;
}

/** Benchmark A/B: override fields of one level (callers re-apply the settings so scenes pick it up). */
export function tuneQuality(level: QualityLevel, patch: Partial<QualityProfile>): void {
  TUNED.set(level, { ...qualityProfile(level), ...patch, level });
}

export function resetQualityTuning(): void {
  TUNED.clear();
}

/** The untuned profile of a level (the shipped table), for benchmark parameter validation. */
export function baseQualityProfile(level: QualityLevel): QualityProfile {
  return PROFILES[level] ?? PROFILES.high;
}

/** What the player may set apart from the tier in the WebGL edition. */
export interface WebglKnobs {
  /** share of the pixel ratio the canvas is drawn at */
  resolutionScale: number;
  /** frames per second that the adaptive resolution holds; 0: always the full size */
  frameRate: number;
  antialias: boolean;
  /** strength 0..1 of the radial blur that grows with the followed car's speed (post chain only: medium+, single view) */
  speedBlur: number;
  shadows: boolean;
}

/** The items this renderer honours: the panel shows no others. The rest of a tier is in PROFILES. */
export const WEBGL_GRAPHICS = {
  scale: {
    group: 'image', label: '解析度比例', note: '畫面的寬與高各縮小到幾成再放大；越低越快，也越模糊',
    presets: ['100%', '100%', '100%', '100%', '100%'],
    levels: percentLevels(50, 5, (resolutionScale) => ({ resolutionScale })),
  },
  frameRate: {
    group: 'image', label: '動態解析度', note: '顯示卡跟不上這個幀率時，暫時降低解析度',
    presets: ['60 FPS', '60 FPS', '60 FPS', '60 FPS', '60 FPS'],
    levels: { off: { frameRate: 0 }, '30 FPS': { frameRate: 30 }, '60 FPS': { frameRate: 60 } },
  },
  antialias: {
    group: 'image', label: '反鋸齒', note: '讓邊緣平順；重新整理頁面後生效',
    presets: ['4x', '4x', '4x', '4x', '4x'],
    levels: { off: { antialias: false }, '4x': { antialias: true } },
  },
  motionBlur: {
    group: 'image', label: '動態模糊', note: '速度越快，畫面周圍越模糊（「中」以上畫質；分割畫面不套用）',
    presets: ['50%', '50%', '50%', '50%', '50%'],
    levels: percentLevels(0, 5, (speedBlur) => ({ speedBlur })),
  },
  sunShadows: {
    group: 'light', label: '太陽陰影', note: '日光與月光下的影子（「中」以上畫質）',
    presets: ['on', 'on', 'on', 'on', 'on'],
    levels: { off: { shadows: false }, on: { shadows: true } },
  },
} satisfies GraphicsTable<WebglKnobs>;

export const webglKnobs = (settings: Pick<Settings, 'quality' | 'graphics'>): WebglKnobs =>
  knobsOf<Made<WebglKnobs, typeof WEBGL_GRAPHICS>>(WEBGL_GRAPHICS, settings);

/** Effective shadow map size: 0 when shadows are disabled in the settings or by quality. */
export function shadowSizeFor(settings: Pick<Settings, 'quality' | 'graphics'>): number {
  return webglKnobs(settings).shadows ? qualityProfile(settings.quality).shadowMapSize : 0;
}
