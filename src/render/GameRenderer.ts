/**
 * GameRenderer: owns the single WebGLRenderer bound to the game canvas. ACES filmic tone mapping,
 * sRGB output, PCF shadows by quality, pixel ratio = min(devicePixelRatio, the tier's maxPixelRatio) × resolutionScale × adaptive scale,
 * full-viewport sizing on window resize / fullscreen changes, and WebGL context-loss tolerance
 * (rendering is skipped while the context is lost; three.js re-uploads buffers / textures afterwards, and scenes
 * watch `contextVersion` to regenerate GPU-only content such as PMREM environment maps).
 * Also owns the shared post-processing chain (postPipeline(): rebuilt after a context restore, resized with the
 * drawing buffer) and the adaptive resolution controller fed by beginFrame() (race views only).
 */
import * as THREE from 'three';
import type { Settings } from '../core/types';
import { clamp } from '../core/math';
import { AdaptiveResolution, POST_MSAA_SAMPLES } from './core/post';
import { PostPipeline } from './core/postPipeline';
import { qualityProfile, shadowSizeFor, webglKnobs, type QualityProfile, type WebglKnobs } from './core/quality';

/** What the last race frame cost, written by the scene for the benchmark panel (window.render_debug_info users too). */
export interface FrameCost {
  /** lights in the scene graph (each adds a loop pass to every lit material, intensity 0 or not) */
  lights: number;
  /** lights currently rendering a shadow map */
  shadowLights: number;
  /** scene.environment is set: every PBR material samples the PMREM */
  ibl: boolean;
  /** shadow-map renders triggered this frame (near cascade + far cascade) */
  shadowRenders: number;
  /** enabled post passes after the scene pass (0 = direct render) */
  fullscreenPasses: number;
  /** pixels the post passes write per frame, summed over passes (0 = direct render) */
  postFillPixels: number;
  /** MSAA samples of the target the scene is drawn into (canvas or HDR target) */
  sceneSamples: number;
}

/** A fixed canvas for the benchmark: CSS size and device pixel ratio instead of the window's. */
export interface BenchView {
  width: number;
  height: number;
  /** null = the display's devicePixelRatio */
  dpr: number | null;
}

export class GameRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly canvas: HTMLCanvasElement;
  settings: Settings;
  quality: QualityProfile;
  /** what the player set apart from it */
  knobs: WebglKnobs;
  /** incremented on every applySettings(); scenes re-sync lazily when it changes */
  settingsVersion = 0;
  /** incremented whenever the drawing buffer is resized */
  sizeVersion = 0;
  /** incremented on every WebGL context restore (render-target contents are lost and must be rebuilt) */
  contextVersion = 0;
  readonly frameCost: FrameCost = { lights: 0, shadowLights: 0, ibl: false, shadowRenders: 0, fullscreenPasses: 0, postFillPixels: 0, sceneSamples: 0 };
  private benchView: BenchView | null = null;
  /** The race stays too slow even at the lowest resolution scale (or crawls): the owner may step the quality tier down. */
  onStarved: (() => void) | null = null;
  /** MSAA samples of the canvas's own framebuffer (0 = none), read once while the default framebuffer is bound */
  readonly canvasSamples: number;
  private contextLost = false;
  private disposed = false;
  private widthCss = 1;
  private heightCss = 1;
  /** the GPU can render to half-float targets (required by the HDR post chain) */
  private readonly postSupported: boolean;
  private post: PostPipeline | null = null;
  /** contextVersion | samples | bloom scale | AO scale | haze | SMAA | wet reflections the current chain was built for */
  private postKey = '';
  /** sizeVersion the current chain was sized for */
  private postSizeVersion = -1;
  private readonly bufferSize = new THREE.Vector2();
  private readonly adaptive: AdaptiveResolution;
  /** whether the last beginFrame() asked for adaptive resolution (race) or the user's fixed choice (menus) */
  private adaptiveActive = false;
  private lastFrameAt = Number.NaN;
  private readonly onResize = (): void => this.resize();
  private readonly onLost = (): void => {
    this.contextLost = true;
  };
  private readonly onRestored = (): void => {
    this.contextLost = false;
    this.contextVersion++;
    this.resize();
  };

  constructor(canvas: HTMLCanvasElement, settings: Settings) {
    this.canvas = canvas;
    this.settings = settings;
    this.quality = qualityProfile(settings.quality);
    this.knobs = webglKnobs(settings);
    this.adaptive = new AdaptiveResolution(this.quality.adaptiveMinScale, this.knobs.frameRate || 60);
    // listeners first so a loss during creation is tracked
    canvas.addEventListener('webglcontextlost', this.onLost, false);
    canvas.addEventListener('webglcontextrestored', this.onRestored, false);
    try {
      this.renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: this.knobs.antialias && this.quality.canvasMsaa,
        alpha: false,
        stencil: false,
        powerPreference: 'high-performance',
        preserveDrawingBuffer: false,
      });
    } catch (err) {
      canvas.removeEventListener('webglcontextlost', this.onLost, false);
      canvas.removeEventListener('webglcontextrestored', this.onRestored, false);
      throw err;
    }
    const r = this.renderer;
    const gl = r.getContext();
    this.canvasSamples = gl.getContextAttributes()?.antialias ? Number(gl.getParameter(gl.SAMPLES)) || 0 : 0;
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.shadowMap.enabled = shadowSizeFor(settings) > 0;
    r.shadowMap.autoUpdate = false;
    r.autoClear = false;
    r.setClearColor(0x06080d, 1);
    this.postSupported = r.extensions.has('EXT_color_buffer_float') || r.extensions.has('EXT_color_buffer_half_float');
    if (!canvas.style.display) canvas.style.display = 'block';
    window.addEventListener('resize', this.onResize);
    document.addEventListener('fullscreenchange', this.onResize);
    this.resize();
  }

  /** Re-apply the quality tier and the player's own items. (antialias can only change on the next page load.) */
  applySettings(settings: Settings): void {
    if (this.disposed) return;
    this.settings = settings;
    this.quality = qualityProfile(settings.quality);
    this.knobs = webglKnobs(settings);
    this.adaptive.minScale = this.quality.adaptiveMinScale;
    this.adaptive.frameRate = this.knobs.frameRate || 60;
    this.renderer.shadowMap.enabled = shadowSizeFor(settings) > 0;
    if (!this.postEnabled) this.releasePost();
    this.settingsVersion++;
    this.resize();
  }

  /**
   * Match the drawing buffer to the viewport size × devicePixelRatio (≤ the tier's cap) × resolutionScale × the adaptive
   * resolution scale (1 outside races).
   */
  resize(): void {
    if (this.disposed) return;
    const bv = this.benchView;
    const w = bv ? bv.width : Math.max(1, Math.floor(window.innerWidth || this.canvas.clientWidth || 1));
    const h = bv ? bv.height : Math.max(1, Math.floor(window.innerHeight || this.canvas.clientHeight || 1));
    const pr = Math.min(bv?.dpr ?? (window.devicePixelRatio || 1), this.quality.maxPixelRatio) * this.knobs.resolutionScale * this.adaptiveScale;
    if (w === this.widthCss && h === this.heightCss && Math.abs(this.renderer.getPixelRatio() - pr) < 1e-6 && this.sizeVersion > 0) return;
    this.widthCss = w;
    this.heightCss = h;
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, true);
    this.sizeVersion++;
  }

  /**
   * Call once per drawn frame (by the scene that draws it). `adaptive` = race views: the real frame time (time
   * between calls) feeds the adaptive resolution controller, which resizes the drawing buffer in ~10 % steps
   * between 60 % and 100 % of the user's choice. Menus pass false and always render at the user's choice.
   */
  beginFrame(adaptive: boolean): void {
    if (this.disposed || this.benchView) return;
    const now = performance.now();
    const frameSec = (now - this.lastFrameAt) / 1000;
    this.lastFrameAt = now;
    if (adaptive !== this.adaptiveActive) {
      this.adaptiveActive = adaptive;
      this.resetAdaptiveResolution();
      return;
    }
    if (adaptive && this.adaptive.sample(frameSec)) this.resize();
    if (adaptive && this.adaptive.starved) {
      this.adaptive.clearStarved();
      this.onStarved?.();
    }
  }

  /** Benchmark mode: a fixed canvas size / pixel ratio, adaptive resolution held at 100 % (null = back to the window). */
  setBenchView(view: BenchView | null): void {
    if (this.disposed) return;
    this.benchView = view;
    this.adaptive.reset();
    this.resize();
  }

  /** Back to the user's full resolution with fresh frame-time windows (e.g. a new race scene). */
  resetAdaptiveResolution(): void {
    if (this.disposed) return;
    const prev = this.adaptive.scale;
    this.adaptive.reset();
    if (prev !== this.adaptive.scale) this.resize();
  }

  /**
   * Adaptive resolution: current fraction (0.6..1) of the user's pixel ratio. Switched off it stays 1, and the controller
   * only judges whether the tier is too slow (onStarved).
   */
  get adaptiveScale(): number {
    return this.knobs.frameRate ? this.adaptive.scale : 1;
  }

  /** Average frame time (ms) of the last 2 s adaptive-resolution window (NaN before the first / outside races). */
  get frameTimeMs(): number {
    return this.adaptive.lastAverageMs;
  }

  /** Effective pixel ratio of the drawing buffer. */
  get pixelRatio(): number {
    return this.renderer.getPixelRatio();
  }

  /** The post chain is on for the current quality (and the GPU renders half-float targets). */
  get postEnabled(): boolean {
    return this.quality.post && this.postSupported;
  }

  /**
   * The shared post chain sized to the drawing buffer, or null when post is off (quality low, no half-float
   * render targets, context lost). Rebuilt after a context restore or an anti-aliasing / bloom / AO scale / haze change.
   * Single full-screen views only: split-screen renders directly (see RaceScene.render).
   */
  postPipeline(): PostPipeline | null {
    if (this.disposed || !this.postEnabled || this.isContextLost()) return null;
    const maxSamples = this.renderer.capabilities.maxSamples || 0;
    const samples = this.knobs.antialias ? Math.min(POST_MSAA_SAMPLES, maxSamples) : 0;
    const bloomScale = this.quality.bloomScale;
    const aoScale = this.quality.aoScale;
    const haze = this.quality.aerialHaze;
    const smaa = this.quality.smaa;
    const ssr = this.quality.wetReflections;
    const key = `${this.contextVersion}|${samples}|${bloomScale}|${aoScale}|${haze}|${smaa}|${ssr}`;
    if (!this.post || key !== this.postKey) {
      this.releasePost();
      this.post = new PostPipeline(this.renderer, { samples, bloomScale, aoScale, haze, smaa, ssr });
      this.postKey = key;
    }
    if (this.postSizeVersion !== this.sizeVersion) {
      this.renderer.getDrawingBufferSize(this.bufferSize);
      this.post.setSize(this.bufferSize.x, this.bufferSize.y);
      this.postSizeVersion = this.sizeVersion;
    }
    return this.post;
  }

  private releasePost(): void {
    this.post?.dispose();
    this.post = null;
    this.postKey = '';
    this.postSizeVersion = -1;
  }

  /** Logical (CSS) size of the canvas. */
  get width(): number {
    return this.widthCss;
  }

  get height(): number {
    return this.heightCss;
  }

  isContextLost(): boolean {
    if (this.contextLost) return true;
    try {
      return this.renderer.getContext().isContextLost();
    } catch {
      return true;
    }
  }

  /**
   * Convert a normalized CSS-style viewport (origin top-left) to renderer.setViewport / setScissor
   * arguments (logical pixels, origin bottom-left; three multiplies by the pixel ratio itself).
   */
  viewportRect(vp: { x: number; y: number; w: number; h: number }): { x: number; y: number; w: number; h: number } {
    const W = this.widthCss;
    const H = this.heightCss;
    const nx = clamp(Number.isFinite(vp.x) ? vp.x : 0, 0, 1);
    const ny = clamp(Number.isFinite(vp.y) ? vp.y : 0, 0, 1);
    const nw = clamp(Number.isFinite(vp.w) ? vp.w : 1, 0, 1 - nx);
    const nh = clamp(Number.isFinite(vp.h) ? vp.h : 1, 0, 1 - ny);
    const x = Math.round(nx * W);
    const w = Math.max(1, Math.round((nx + nw) * W) - x);
    const top = Math.round(ny * H);
    const bottom = Math.round((ny + nh) * H);
    const h = Math.max(1, bottom - top);
    return { x, y: H - bottom, w, h };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    window.removeEventListener('resize', this.onResize);
    document.removeEventListener('fullscreenchange', this.onResize);
    this.canvas.removeEventListener('webglcontextlost', this.onLost, false);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored, false);
    this.releasePost();
    this.renderer.dispose();
  }
}
