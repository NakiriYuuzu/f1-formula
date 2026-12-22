import '../ui/tokens.css';
import '../ui/app.css';
import './game.css';
import { App } from '../app/App';
import { DeviceWatcher } from '../app/device';
import { installErrorOverlay, reportError, showFatal } from '../app/errorOverlay';
import type { RaceViewFactory } from '../app/sceneCars';
import { createRaceScene } from './racing';
import { requestDevice } from './render/device';

export async function startGame() {
  installErrorOverlay();
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw Error('此頁需要 WebGPU。請透過 HTTPS 或 localhost 開啟，並確認瀏覽器已啟用硬體加速。');
  const gpu = await requestDevice(adapter);
  gpu.addEventListener('uncapturederror', event => reportError(event.error, 'WebGPU'));
  void gpu.lost.then(info => {
    if (info.reason !== 'destroyed') showFatal('WebGPU 連線中斷', '請重新載入頁面。');
  });
  const game = document.querySelector<HTMLCanvasElement>('#track')!;
  game.id = 'game';
  game.tabIndex = -1;
  game.setAttribute('aria-label', 'Supernova 2025 展示間');
  const ui = document.createElement('div');
  ui.id = 'ui-root';
  document.querySelector('main')!.remove();
  document.body.append(ui);
  // Keep the swap chain separate: a WebGL showroom canvas cannot change context type.
  const scene: RaceViewFactory = async (track, options) => {
    const canvas = document.createElement('canvas');
    canvas.className = 'nova-race';
    canvas.setAttribute('aria-label', `Supernova 2025・${track.def.name}`);
    const settings = { ...options.settings };
    const view = await createRaceScene(gpu, canvas, track, { ...options, settings });
    game.after(canvas);
    return {
      ...view,
      applySettings(next) { Object.assign(settings, next); },
      dispose() { canvas.remove(); view.dispose(); },
    };
  };
  const app = new App(game, ui, new DeviceWatcher(window), scene);
  app.start();
  document.querySelector('#loading')!.remove();
  window.addEventListener('pagehide', event => {
    if (!event.persisted) { app.destroy(); gpu.destroy(); }
  });
}
