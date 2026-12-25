/**
 * Bootstrap of the game: global styles, the error overlay (uncaught errors / unhandled rejections), the device watcher
 * (the html device attributes before the first paint), a WebGL 2 capability check, the WebGPU race view (none with
 * `?renderer=webgl`, nor for the benchmark: an open GPU device would weigh on the WebGL times), the season's circuits, the player's own roster file, then the App (menus, sessions, replays) on the
 * #game canvas with #ui-root for DOM layers.
 */
import '../ui/tokens.css';
import '../ui/app.css';
import { webgpuRaceView } from '../supernova/raceView';
import { installSeasonTracks } from '../supernova/seasonTracks';
import { App } from './App';
import { parseBench } from './bench/benchSpec';
import { DeviceWatcher } from './device';
import { installErrorOverlay, reportError, showFatal } from './errorOverlay';
import { loadLocalRoster } from './localRoster';

/** True when this browser can create a WebGL 2 context (probe canvas, released right away). */
function supportsWebGL2(): boolean {
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

async function boot(): Promise<void> {
  installErrorOverlay();
  const device = new DeviceWatcher(window);
  const canvas = document.getElementById('game');
  const uiRoot = document.getElementById('ui-root');
  if (!(canvas instanceof HTMLCanvasElement) || !(uiRoot instanceof HTMLElement)) {
    showFatal('無法啟動遊戲', '頁面缺少必要的元素（#game 畫布或 #ui-root），請重新載入。');
    return;
  }
  if (!supportsWebGL2()) {
    showFatal('您的瀏覽器不支援 WebGL 2', '新星方程式 25 需要 WebGL 2 才能顯示 3D 畫面。請改用最新版的 Chrome、Edge、Firefox 或 Safari，並確認已啟用硬體加速。');
    return;
  }
  const { search } = window.location;
  const webgl = new URLSearchParams(search).get('renderer') === 'webgl' || parseBench(search) !== null;
  const raceView = webgl ? undefined : webgpuRaceView(canvas);
  // the play recorder, for a player who helps to find a fault: only with ?record=1
  const tape = new URLSearchParams(search).get('record') === '1' ? (await import('./record/page')).openTape() : undefined;
  installSeasonTracks();
  await loadLocalRoster();
  try {
    new App(canvas, uiRoot, device, raceView, tape).start();
  } catch (err) {
    reportError(err, '啟動');
    showFatal('遊戲啟動失敗', '初始化 3D 繪圖或介面時發生錯誤；請確認瀏覽器支援 WebGL 2 並已啟用硬體加速，然後重新載入頁面。');
  }
}

void boot();
