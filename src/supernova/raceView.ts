import './raceView.css';
import { reportError, showFatal } from '../app/errorOverlay';
import type { RaceViewFactory } from '../app/sceneCars';
import { AdaptiveResolution } from '../render/core/post';
import { requestDevice } from './render/device';
import { renderTier } from './render/quality';

// Its own chunk: a browser without WebGPU never downloads it.
const loadRacing = () => import('./racing');

/**
 * The WebGPU race view. The device opens at once, the first race waits for it. A race resolves to null, and App draws it
 * with WebGL, when there is no adapter or no device, or when the device is lost or the scene fails while it loads.
 */
export function webgpuRaceView(stage: HTMLCanvasElement, racing = loadRacing): RaceViewFactory {
  async function open() {
    try {
      const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) return null;
      const [device, { createRaceScene }] = await Promise.all([requestDevice(adapter), racing()]);
      device.addEventListener('uncapturederror', event => reportError(event.error, 'WebGPU'));
      // A lost device stays lost: the next race opens a new one.
      void device.lost.then(() => { opening = undefined; });
      return { device, createRaceScene };
    } catch (error) {
      console.warn('[formula-nova] WebGPU 無法啟動，改用 WebGL：', error);
      return null;
    }
  }
  let opening: ReturnType<typeof open> | undefined = open();
  window.addEventListener('pagehide', event => {
    if (!event.persisted) void opening?.then(gpu => gpu?.device.destroy());
  });

  const create: RaceViewFactory = async (track, options) => {
    const gpu = await (opening ??= open());
    if (!gpu) return null;
    const { device, createRaceScene } = gpu;
    // The showroom's canvas is a WebGL one and cannot change context type: each race brings its own.
    const canvas = document.createElement('canvas');
    canvas.className = 'nova-race';
    canvas.setAttribute('aria-label', `新星方程式 25・${track.def.name}`);
    const settings = { ...options.settings };
    const loading = createRaceScene(device, canvas, track, { ...options, settings });
    // Loading does not fail by itself on a lost device: its calls turn into no-ops.
    const lost = device.lost.then(info => { throw Error(`WebGPU 連線中斷：${info.message}`); });
    let view: Awaited<typeof loading>;
    try {
      view = await Promise.race([loading, lost]);
    } catch (error) {
      void loading.then(late => late.dispose(), () => undefined);
      console.error('[formula-nova] WebGPU 無法載入賽道，改用 WebGL：', error);
      return null;
    }
    // Judges the frame times as the WebGL edition does. The renderer sizes its own scene: this only tells when that has
    // had time to help and did not.
    const pace = new AdaptiveResolution();
    // A rate above 60 is a wish of the player, no reason to call the machine too slow.
    const judge = () => { pace.frameRate = Math.min(60, renderTier(settings).frameRate || 60); };
    judge();
    let drawnAt = NaN;
    let live = true;
    void device.lost.then(({ reason }) => {
      if (live && reason !== 'destroyed') showFatal('WebGPU 連線中斷', '請重新載入頁面。');
    });
    stage.after(canvas);
    return {
      ...view,
      render(frame, views, dt) {
        const now = performance.now();
        pace.sample((now - drawnAt) / 1000);
        drawnAt = now;
        if (pace.starved) {
          pace.reset();
          options.onStarved?.();
        }
        view.render(frame, views, dt);
      },
      applySettings(next) { Object.assign(settings, next); judge(); },
      dispose() { live = false; canvas.remove(); view.dispose(); },
    };
  };
  return Object.assign(create, { available: opening.then(Boolean) });
}
