/**
 * ShowroomScene: menu background studio — the car of the race on a slowly rotating turntable over a polished
 * floor in a dark hall, lit by softboxes (they are the environment map), with a subtle camera orbit, or a podium with up to three cars on
 * stepped plinths (P1 centre and highest, P2 left, P3 right as seen by the camera) with confetti.
 * render(dt) draws full screen (opaque), so it can sit behind transparent DOM menus; on quality ≥ medium it goes
 * through GameRenderer's post chain with a light look (bloom for the rim and paint glints, vignette).
 */
import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { clamp } from '../core/math';
import { TEAMS, DRIVERS } from '../data/teams';
import type { GameRenderer } from './GameRenderer';
import { canvasTexture, createCanvas, Rng, UI_FONT } from './core/canvas';
import { Disposer } from './core/disposer';
import { SHOWROOM_RIM_HDR_GAIN, acesFilmicInverse, createPostLook, showroomLook } from './core/post';
import { shadowSizeFor } from './core/quality';
import { buildShowCar, disposeShowCar, type ShowCar } from './showCar';

const BG_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const BG_FRAG = /* glsl */ `
uniform vec3 top;
uniform vec3 bottom;
uniform vec3 glow;
varying vec3 vDir;
void main() {
  float h = clamp(vDir.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 c = mix(bottom, top, smoothstep(0.35, 1.0, h));
  c += glow * pow(max(0.0, 1.0 - abs(vDir.y - 0.05) * 3.0), 3.0) * 0.6; // HORIZON_GLOW at y = 0
  gl_FragColor = vec4(c, 1.0);
  #include <colorspace_fragment>
}`;

/** Share of the glow at the horizon of BG_FRAG. */
const HORIZON_GLOW = 0.85 ** 3 * 0.6;

const CONFETTI = 260;
/** Tone-mapping exposure of the studio. */
const SHOWROOM_EXPOSURE = 1.0;
const BACKDROP_KEYS = ['top', 'bottom', 'glow'] as const;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _one = new THREE.Vector3(1, 1, 1);

/** Where the three cars of a podium stand: x, height of the plinth, yaw. */
const PODIUM_SLOTS: [x: number, height: number, yaw: number][] = [[0, 1.1, 0], [-3.3, 0.75, 0.32], [3.3, 0.45, -0.32]];
/** The lamps of the hall: size, place, brightness and colour. Their reflections draw the lines of the bodywork. */
const SOFTBOXES: { size: [number, number]; at: [number, number, number]; light: number; color: string }[] = [
  { size: [2.6, 9], at: [0, 6.5, 0], light: 16, color: '#ffffff' },
  { size: [11, 0.7], at: [-5.5, 5, 0], light: 26, color: '#eaf1ff' },
  { size: [11, 0.7], at: [5.5, 5, 0], light: 26, color: '#fff3e6' },
  { size: [9, 2.4], at: [4, 3.4, 9], light: 8, color: '#ffffff' },
  { size: [12, 2.6], at: [0, 3.4, -10], light: 7, color: '#c4d2ff' },
];

function hall(): THREE.Scene {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0.012, 0.014, 0.02);
  for (const { size, at, light, color } of SOFTBOXES) {
    const lamp = new THREE.Mesh(new THREE.PlaneGeometry(...size), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(light), side: THREE.DoubleSide }));
    lamp.position.set(...at);
    lamp.lookAt(0, 0.5, 0);
    scene.add(lamp);
  }
  return scene;
}

/** On wide screens the menus cover the left: the car and the podium stand in the right part of the view. */
const WIDE_ASPECT = 1.2;
const CAR_CENTER_X = 0.73;
const PODIUM_CENTER_X = 0.76;
/** Fraction of the screen width the plinths fill there. */
const PODIUM_SCREEN_SHARE = 0.5;

/** Menu background: one car on a lit turntable (main menu, garage, livery editor), or the podium. */
export class ShowroomScene {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(30, 16 / 9, 0.1, 200);
  private readonly gr: GameRenderer;
  private readonly disposer = new Disposer();
  private readonly turntable = new THREE.Group();
  private readonly podium = new THREE.Group();
  private readonly key: THREE.DirectionalLight;
  private readonly reflector: Reflector;
  /** backdrop dome colours (linear) as designed for direct, non-tone-mapped output */
  private readonly backdropBase: Record<(typeof BACKDROP_KEYS)[number], THREE.Color>;
  private readonly backdropUniforms: Record<(typeof BACKDROP_KEYS)[number], THREE.IUniform<THREE.Color>>;
  private readonly fogBase: THREE.Color;
  private readonly rimMaterial: THREE.MeshBasicMaterial;
  private readonly rimBase: THREE.Color;
  /** whether the scene colours are currently set up for the post chain (null = not yet applied) */
  private postMode: boolean | null = null;
  private readonly look = createPostLook();
  private envTarget: THREE.WebGLRenderTarget | null = null;
  private car: THREE.Group | null = null;
  private carSpec: ShowCar;
  /** what `car` was built from: a colour being dragged in the livery editor rebuilds it once a frame at most */
  private carBuilt: ShowCar | null = null;
  private podiumCars: THREE.Group[] = [];
  private readonly confetti: THREE.InstancedMesh;
  private readonly confettiState: Float32Array;
  private readonly confettiRng = new Rng(77);
  private time = 0;
  private settingsVersion = -1;
  /** GameRenderer.contextVersion the environment map was rendered for */
  private envContext = 0;
  private disposed = false;

  constructor(gr: GameRenderer) {
    this.gr = gr;
    this.scene.name = 'showroom';
    const bgColor = new THREE.Color('#05070c'), glow = new THREE.Color('#16243d');
    // The floor runs out into the wall behind it: the backdrop has this colour at the horizon.
    this.fogBase = bgColor.clone().add(glow.clone().multiplyScalar(HORIZON_GLOW));
    this.scene.fog = new THREE.Fog(this.fogBase.clone(), 9, 34);

    // background dome
    this.backdropBase = { top: new THREE.Color('#0a0d15'), bottom: bgColor.clone(), glow };
    this.backdropUniforms = {
      top: { value: this.backdropBase.top.clone() },
      bottom: { value: this.backdropBase.bottom.clone() },
      glow: { value: this.backdropBase.glow.clone() },
    };
    const bgGeo = this.disposer.add(new THREE.SphereGeometry(80, 32, 16));
    const bgMat = this.disposer.add(
      new THREE.ShaderMaterial({
        uniforms: this.backdropUniforms,
        vertexShader: BG_VERT,
        fragmentShader: BG_FRAG,
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        toneMapped: false,
      }),
    );
    const bg = new THREE.Mesh(bgGeo, bgMat);
    bg.renderOrder = -1000;
    this.scene.add(bg);

    // reflective floor: mirror below a translucent glossy layer
    const floorGeo = this.disposer.add(new THREE.CircleGeometry(40, 64));
    this.reflector = new Reflector(floorGeo, { textureWidth: 2048, textureHeight: 1024, color: 0x8a8f99, clipBias: 0.003, multisample: 4 });
    // The mirror's camera sees left and right exchanged: a view shifted to one side is shifted to the other for it.
    const mirror = this.reflector.onBeforeRender;
    this.reflector.onBeforeRender = (renderer, scene, camera, ...rest) => {
      const { elements } = camera.projectionMatrix, shift = elements[8];
      elements[8] = -shift;
      mirror.call(this.reflector, renderer, scene, camera, ...rest);
      elements[8] = shift;
    };
    this.reflector.rotation.x = -Math.PI / 2;
    this.reflector.position.y = -0.002;
    this.scene.add(this.reflector);
    const gloss = new THREE.Mesh(
      floorGeo,
      this.disposer.add(new THREE.MeshStandardMaterial({ color: '#0b0d12', roughness: 0.5, envMapIntensity: 0.12, transparent: true, opacity: 0.74 })),
    );
    gloss.rotation.x = -Math.PI / 2;
    gloss.receiveShadow = true;
    this.scene.add(gloss);

    // turntable: a ring of light let into the floor, which mirrors the car
    this.rimBase = new THREE.Color(1.0, 0.95, 0.88);
    this.rimMaterial = this.disposer.add(new THREE.MeshBasicMaterial({ color: this.rimBase.clone(), toneMapped: false }));
    const rim = new THREE.Mesh(this.disposer.add(new THREE.TorusGeometry(3.76, 0.012, 8, 128)), this.rimMaterial);
    rim.rotation.x = Math.PI / 2;
    this.turntable.add(rim);
    this.scene.add(this.turntable);

    // lights
    // The softboxes light the car through the environment map, which casts no shadow: this one does it for the largest.
    this.key = new THREE.DirectionalLight('#ffffff', 2);
    this.key.position.set(1.5, 10, 2.5);
    this.key.shadow.camera.left = -7;
    this.key.shadow.camera.right = 7;
    this.key.shadow.camera.top = 7;
    this.key.shadow.camera.bottom = -7;
    this.key.shadow.camera.near = 1;
    this.key.shadow.camera.far = 30;
    this.key.shadow.bias = -0.0005;
    this.key.shadow.normalBias = 0.03;
    this.scene.add(this.key, this.key.target);

    // studio environment for paint reflections
    this.buildEnvironment();

    // podium plinths (hidden until setPodium)
    this.buildPodium();
    this.podium.visible = false;
    this.scene.add(this.podium);

    // confetti
    const cg = this.disposer.add(new THREE.PlaneGeometry(0.07, 0.11));
    const cm = this.disposer.add(new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, toneMapped: false }));
    this.confetti = this.disposer.add(new THREE.InstancedMesh(cg, cm, CONFETTI));
    this.confetti.frustumCulled = false;
    this.confetti.visible = false;
    this.confettiState = new Float32Array(CONFETTI * 6);
    this.scene.add(this.confetti);

    const t0 = TEAMS[0];
    const d0 = DRIVERS.find((d) => d.teamId === t0.id);
    this.carSpec = { livery: t0.livery, number: d0?.number ?? 1, teamShort: t0.shortName, teamId: t0.id, helmet: d0?.helmet ?? t0.livery };
    this.syncSettings();
  }

  private makeCar(spec: ShowCar): THREE.Group {
    return buildShowCar(spec, this.gr.settings.quality === 'low' ? 'mid' : 'full');
  }

  /** Show a car on the turntable. */
  setCar({ livery, number, teamShort, teamId, helmet }: ShowCar): void {
    this.carSpec = { livery, number, teamShort, teamId, helmet };
  }

  private syncCar(): void {
    if (this.carBuilt === this.carSpec) return;
    this.carBuilt = this.carSpec;
    if (this.car) disposeShowCar(this.car);
    this.car = this.makeCar(this.carSpec);
    this.turntable.add(this.car);
  }

  /**
   * Podium scene: up to 3 cars on stepped plinths (P1 centre); null returns to the single-car turntable.
   */
  setPodium(cars: ShowCar[] | null): void {
    if (this.disposed) return;
    for (const c of this.podiumCars) disposeShowCar(c);
    this.podiumCars = [];
    if (!cars || cars.length === 0) {
      this.podium.visible = false;
      this.turntable.visible = true;
      this.confetti.visible = false;
      return;
    }
    this.podium.visible = true;
    this.turntable.visible = false;
    cars.slice(0, 3).forEach((spec, i) => {
      const car = this.makeCar(spec), [x, height, yaw] = PODIUM_SLOTS[i];
      car.position.set(x, height, 0);
      car.rotation.y = yaw;
      this.podium.add(car);
      this.podiumCars.push(car);
    });
    // confetti in podium colours
    const palette = cars.slice(0, 3).flatMap((c) => [c.livery.primary, c.livery.secondary]);
    palette.push('#ffd700', '#ffffff');
    const col = new THREE.Color();
    for (let i = 0; i < CONFETTI; i++) {
      this.resetConfetti(i, true);
      this.confetti.setColorAt(i, col.set(this.confettiRng.pick(palette)));
    }
    if (this.confetti.instanceColor) this.confetti.instanceColor.needsUpdate = true;
    this.confetti.visible = true;
  }

  private buildPodium(): void {
    const label = createCanvas(768, 256);
    label.ctx.fillStyle = '#e8e9ec';
    label.ctx.fillRect(0, 0, label.w, label.h);
    ['1', '2', '3'].forEach((n, i) => {
      const x = i * 256;
      label.ctx.fillStyle = i === 0 ? '#c9a227' : i === 1 ? '#a7adb7' : '#b0703a';
      label.ctx.fillRect(x + 8, 8, 240, 240);
      label.ctx.fillStyle = '#111318';
      label.ctx.font = `900 170px ${UI_FONT}`;
      label.ctx.textAlign = 'center';
      label.ctx.textBaseline = 'middle';
      label.ctx.fillText(n, x + 128, 138);
    });
    const tex = this.disposer.add(canvasTexture(label, { anisotropy: 4 }));
    const plinthMat = this.disposer.add(new THREE.MeshStandardMaterial({ color: '#d9dce2', roughness: 0.45, metalness: 0.2 }));
    const labelMat = this.disposer.add(new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5 }));
    PODIUM_SLOTS.forEach(([x, h], i) => {
      const box = new THREE.Mesh(this.disposer.add(new THREE.BoxGeometry(3.0, h, 6.6)), plinthMat);
      box.position.set(x, h / 2, 0);
      box.castShadow = true;
      box.receiveShadow = true;
      const plate = this.disposer.add(new THREE.PlaneGeometry(Math.min(0.9, h * 0.9), Math.min(0.9, h * 0.9)));
      const uv = plate.getAttribute('uv');
      for (let k = 0; k < uv.count; k++) uv.setX(k, (i + uv.getX(k)) / 3);
      uv.needsUpdate = true;
      const lab = new THREE.Mesh(plate, labelMat);
      lab.position.set(x, h / 2, 3.301);
      this.podium.add(box, lab);
    });
  }

  private resetConfetti(i: number, anywhere: boolean): void {
    const s = this.confettiState;
    const r = this.confettiRng;
    s[i * 6] = r.range(-6, 6);
    s[i * 6 + 1] = anywhere ? r.range(0, 9) : r.range(7, 9);
    s[i * 6 + 2] = r.range(-3, 3);
    s[i * 6 + 3] = r.range(0, Math.PI * 2);
    s[i * 6 + 4] = r.range(0.6, 1.3);
    s[i * 6 + 5] = r.range(2, 6);
  }

  private syncSettings(): void {
    this.settingsVersion = this.gr.settingsVersion;
    const size = shadowSizeFor(this.gr.settings);
    const enabled = size > 0;
    const changed = this.key.castShadow !== enabled;
    this.key.castShadow = enabled;
    this.key.shadow.radius = this.gr.quality.shadowRadius;
    if (enabled) {
      const s = Math.min(2048, size);
      if (this.key.shadow.mapSize.x !== s) {
        this.key.shadow.mapSize.set(s, s);
        this.key.shadow.map?.dispose();
        this.key.shadow.map = null;
      }
    }
    if (changed) {
      this.scene.traverse((o) => {
        const mat = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
        if (!mat) return;
        for (const m of Array.isArray(mat) ? mat : [mat]) m.needsUpdate = true;
      });
    }
  }

  /**
   * The post chain tone-maps everything in OutputPass, including the non-tone-mapped backdrop and fog: give them the
   * inverse-ACES of their colours so the studio looks as it does with direct rendering, and push the turntable rim
   * into HDR so it blooms. Direct rendering restores the designed colours.
   */
  private setPostMode(on: boolean): void {
    if (on === this.postMode) return;
    this.postMode = on;
    const inv = (dst: THREE.Color, base: THREE.Color): void => {
      if (!on) {
        dst.copy(base);
        return;
      }
      dst.setRGB(
        acesFilmicInverse(base.r, SHOWROOM_EXPOSURE),
        acesFilmicInverse(base.g, SHOWROOM_EXPOSURE),
        acesFilmicInverse(base.b, SHOWROOM_EXPOSURE),
      );
    };
    for (const k of BACKDROP_KEYS) inv(this.backdropUniforms[k].value, this.backdropBase[k]);
    if (this.scene.fog) inv(this.scene.fog.color, this.fogBase);
    this.rimMaterial.color.copy(this.rimBase).multiplyScalar(on ? SHOWROOM_RIM_HDR_GAIN : 1);
  }

  /** Studio PMREM environment (again after a WebGL context restore, which loses render-target contents). */
  private buildEnvironment(): void {
    this.envContext = this.gr.contextVersion;
    this.envTarget?.dispose();
    this.envTarget = null;
    this.scene.environment = null;
    try {
      const pmrem = new THREE.PMREMGenerator(this.gr.renderer);
      const room = hall();
      this.envTarget = pmrem.fromScene(room);
      room.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        (o.geometry as THREE.BufferGeometry).dispose();
        (o.material as THREE.Material).dispose();
      });
      pmrem.dispose();
      this.scene.environment = this.envTarget.texture;
    } catch (err) {
      console.error('render: showroom environment failed', err);
    }
  }

  render(dtIn: number): void {
    if (this.disposed) return;
    if (this.settingsVersion !== this.gr.settingsVersion) this.syncSettings();
    if (this.envContext !== this.gr.contextVersion) this.buildEnvironment();
    const dt = Number.isFinite(dtIn) ? clamp(dtIn, 0, 0.1) : 0;
    this.time += dt;
    const t = this.time;
    const r = this.gr.renderer;
    const W = this.gr.width;
    const H = this.gr.height;
    const aspect = W / Math.max(1, H);
    const podium = this.podium.visible, wide = aspect > WIDE_ASPECT;

    if (!podium) {
      this.turntable.rotation.y = (t * 0.22) % (Math.PI * 2);
      this.syncCar();
      const fov = 30;
      const dist = Math.max(9.6, 3.7 / (Math.tan(THREE.MathUtils.degToRad(fov / 2)) * aspect));
      const ang = 0.55 + Math.sin(t * 0.21) * 0.32;
      this.camera.fov = fov;
      this.camera.position.set(Math.sin(ang) * dist, 2.0 + Math.sin(t * 0.37) * 0.25, Math.cos(ang) * dist);
      this.camera.lookAt(0, 0.45, 0);
    } else {
      const share = wide ? PODIUM_SCREEN_SHARE : 1;
      const fov = 36;
      const dist = Math.max(12.5, 5.6 / (Math.tan(THREE.MathUtils.degToRad(fov / 2)) * aspect * share));
      const ang = Math.sin(t * 0.18) * 0.2;
      this.camera.fov = fov;
      this.camera.position.set(Math.sin(ang) * dist, 3.4 + Math.sin(t * 0.3) * 0.2, Math.cos(ang) * dist);
      this.camera.lookAt(0, 1.2, 0);
      this.updateConfetti(dt);
    }
    if (wide) this.camera.setViewOffset(W, H, -Math.round(W * ((podium ? PODIUM_CENTER_X : CAR_CENTER_X) - 0.5)), 0, W, H);
    else this.camera.clearViewOffset();
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();

    if (this.gr.isContextLost()) return;
    // menus always render at the user's chosen resolution (no adaptive scaling)
    this.gr.beginFrame(false);
    const post = this.gr.postPipeline();
    this.setPostMode(post !== null);
    r.toneMappingExposure = SHOWROOM_EXPOSURE;
    r.setScissorTest(false);
    r.setViewport(0, 0, W, H);
    r.setClearColor(0x05070c, 1);
    r.shadowMap.needsUpdate = this.key.castShadow;
    if (post) {
      showroomLook(this.gr.quality.level, this.gr.quality.vignette, this.look, this.gr.quality.aoScale > 0);
      post.render(this.scene, this.camera, this.look, dt);
    } else {
      r.clear(true, true, false);
      r.render(this.scene, this.camera);
    }
    r.shadowMap.needsUpdate = false;
  }

  private updateConfetti(dt: number): void {
    const s = this.confettiState;
    const m = _m;
    const q = _q;
    const e = _e;
    const p = _p;
    const one = _one;
    for (let i = 0; i < CONFETTI; i++) {
      s[i * 6 + 1] -= s[i * 6 + 4] * dt;
      s[i * 6] += Math.sin(this.time * 1.7 + i) * 0.25 * dt;
      s[i * 6 + 3] += s[i * 6 + 5] * dt;
      if (s[i * 6 + 1] < 0) this.resetConfetti(i, false);
      e.set(s[i * 6 + 3], s[i * 6 + 3] * 0.7, i * 0.3);
      q.setFromEuler(e);
      p.set(s[i * 6], s[i * 6 + 1], s[i * 6 + 2]);
      m.compose(p, q, one);
      this.confetti.setMatrixAt(i, m);
    }
    this.confetti.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.car) disposeShowCar(this.car);
    this.car = null;
    for (const c of this.podiumCars) disposeShowCar(c);
    this.podiumCars = [];
    this.reflector.dispose();
    this.envTarget?.dispose();
    this.envTarget = null;
    this.scene.environment = null;
    this.key.shadow.map?.dispose();
    this.disposer.dispose();
    this.scene.clear();
  }
}
