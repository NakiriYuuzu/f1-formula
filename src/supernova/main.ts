import './hud.css';
import { FILM_GRID } from '../data/filmGrid';
import type { Controls } from './contract';
import type { Models } from './mesh';
import type { Camera } from './pose';
import { kitOf } from './people/person';
import { createRenderer } from './renderer';
import { requestDevice } from './render/device';
import { renderTier } from './render/quality';
import { Simulation } from './simulation';
import { mapFor } from './minimap';
import { LENGTH, project } from './circuit';
import page from './practice.html?raw';

document.querySelector('#game')!.remove();
document.querySelector('#ui-root')!.remove();
document.body.insertAdjacentHTML('afterbegin', page);

const canvas = document.querySelector('canvas')!;
const hud = document.querySelector('main')!;
const loading = document.querySelector<HTMLElement>('#loading')!;
const button = (id: string) => document.querySelector<HTMLButtonElement>(`#${id}`)!;
let sim: Simulation;
const keys = new Set<string>();
const pointers = new Map<number, string>();
const cameras: Camera[] = ['chase', 'onboard', 'quarter', 'front', 'side', 'aerial'];
const labels: Record<Camera, string> = { chase: '追焦', onboard: '車載', quarter: '後側', front: '正面', side: '側面', aerial: '空拍' };
const team = document.querySelector<HTMLSelectElement>('#team')!;
const circuit = document.querySelector<HTMLSelectElement>('#circuit')!;
const params = new URLSearchParams(location.search);
let camera = Math.max(0, cameras.findIndex(mode => mode === params.get('camera')));
let paused = matchMedia('(prefers-reduced-motion: reduce)').matches, night = false;
let raf = 0, last = 0;

function fail(reason: unknown) {
  cancelAnimationFrame(raf);
  hud.hidden = true;
  loading.hidden = false;
  console.error(reason);
  document.querySelector('#message')!.textContent = reason instanceof Error ? reason.message : '無法啟動 Supernova，請重新載入。';
}

function prepareModels(id: string, includeCars: boolean) {
  return new Promise<Models>((resolve, reject) => {
    const worker = new Worker(new URL('./assets.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<Models | { error: string }>) => {
      worker.terminate();
      if ('error' in data) reject(Error(data.error)); else resolve(data);
    };
    worker.onerror = () => { worker.terminate(); reject(Error('賽車或場景建模失敗。')); };
    worker.postMessage({ id, includeCars, base: new URL('./', document.baseURI).href });
  });
}

function syncButtons() {
  if (paused) last = 0;
  for (const [name, value] of Object.entries({ assist: sim.assisted, auto: sim.auto, wet: sim.wet, night })) {
    button(name).setAttribute('aria-pressed', String(value));
  }
  button('pack').querySelector('span')!.textContent = sim.size === 1 ? '單車' : `${sim.size} 車`;
  button('camera').querySelector('span')!.textContent = labels[cameras[camera]];
  button('pause').querySelector('span')!.textContent = paused ? '繼續' : '暫停';
  button('auto').querySelector('span')!.textContent = sim.auto ? '自動試駕' : '手動駕駛';
  document.querySelector('.keys')!.textContent = sim.auto ? 'WASD 或方向鍵接手' : 'W 加速 · S 煞車 · A D 轉向';
}

function controls() {
  function takeOver() {
    if (!sim.auto) return;
    sim.auto = false;
    syncButtons();
  }
  const shortcuts = new Map<string, HTMLButtonElement>();
  function action(name: string, run: () => void) {
    const b = button(name);
    shortcuts.set(`Key${b.querySelector('kbd')!.textContent}`, b);
    b.onclick = () => { run(); syncButtons(); };
  }
  action('auto', () => { sim.auto = !sim.auto; });
  action('wet', () => { sim.wet = !sim.wet; });
  action('assist', () => { sim.assisted = !sim.assisted; });
  action('night', () => { night = !night; });
  action('pack', () => sim.reset(sim.size === 1 ? 22 : sim.size === 22 ? 20 : 1));
  action('camera', () => { camera = (camera + 1) % cameras.length; });
  action('pause', () => { paused = !paused; last = 0; });
  action('reset', () => sim.reset());
  const driving = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyW', 'KeyS', 'KeyA', 'KeyD']);
  window.addEventListener('keydown', e => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.repeat || e.target instanceof HTMLSelectElement || hud.hidden) return;
    if (driving.has(e.code)) {
      e.preventDefault();
      keys.add(e.code);
      takeOver();
    } else shortcuts.get(e.code)?.click();
  });
  window.addEventListener('keyup', e => keys.delete(e.code));
  const touch = document.querySelectorAll<HTMLButtonElement>('[data-control]');
  for (const b of touch) {
    b.onpointerdown = e => {
      b.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, b.dataset.control!);
      b.classList.add('held');
      takeOver();
    };
    b.onlostpointercapture = e => { pointers.delete(e.pointerId); b.classList.remove('held'); };
  }
  window.addEventListener('blur', () => {
    keys.clear();
    pointers.clear();
    for (const b of touch) b.classList.remove('held');
    paused = true;
    syncButtons();
  });
  syncButtons();
}

function input(): Controls {
  const down = (arrow: string, code: string) => Number(keys.has(arrow) || keys.has(code) || [...pointers.values()].includes(arrow));
  return { throttle: down('ArrowUp', 'KeyW'), brake: down('ArrowDown', 'KeyS'), steer: down('ArrowRight', 'KeyD') - down('ArrowLeft', 'KeyA') };
}

async function start() {
  if (!navigator.gpu) throw Error('此頁需要 WebGPU。請使用支援 WebGPU 的瀏覽器，並透過 HTTPS 或 localhost 開啟。');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  const candidate = canvas.getContext('webgpu');
  if (!adapter || !candidate || !('configure' in candidate)) throw Error('無法取得 WebGPU 裝置。請確認硬體加速已啟用。');
  const context = candidate;
  const [device, models] = await Promise.all([requestDevice(adapter), prepareModels(params.get('track') ?? 'coast', true)]);
  sim = new Simulation(models.layout);
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });
  const tier = renderTier({ quality: 'high', graphics: {} });
  const dressed = { gather: [], kits: new Map(), teams: FILM_GRID.teams.map(({ livery, shortName }) => kitOf(livery, shortName)) };
  let draw = await createRenderer(device, format, models, tier, undefined, dressed);
  device.lost.then(() => fail(Error('GPU 連線中斷。請重新載入，或回到主選單。')));
  device.addEventListener('uncapturederror', event => fail(Error(event.error.message)));
  const calendar = circuit.querySelector('#calendar')!, classic = circuit.querySelector('#classic')!;
  for (const entry of models.circuits) {
    const group = entry.classic ? classic : calendar;
    group.append(new Option(entry.name, entry.id, false, models.layout?.id === entry.id));
  }
  for (const entry of FILM_GRID.teams) team.add(new Option(entry.name, entry.id, false, entry.id === params.get('team')));
  const markTeam = () => {
    const { livery } = FILM_GRID.teams[team.selectedIndex];
    team.style.setProperty('--team', livery.ident ?? livery.primary);
  };
  team.onchange = () => { markTeam(); team.blur(); if (paused) last = 0; };
  window.addEventListener('resize', () => { last = 0; });
  markTeam();
  if (params.get('cars') === '20') sim.reset(20);
  if (params.get('cars') === '22') sim.reset(22);
  sim.wet = params.get('wet') === '1';
  night = params.get('night') === '1';
  controls();
  function showCircuit() {
    const name = circuit.selectedOptions[0].text;
    document.title = `試車場・${name}｜新星方程式`;
    canvas.setAttribute('aria-label', `Supernova ${name}，使用方向鍵或 WASD 駕駛`);
    return mapFor(sim);
  }
  let updateMap = showCircuit();
  circuit.onchange = async () => {
    circuit.blur();
    cancelAnimationFrame(raf);
    hud.hidden = true;
    loading.hidden = false;
    document.querySelector('#message')!.textContent = `正在建立${circuit.selectedOptions[0].text}…`;
    try {
      const next = await prepareModels(circuit.value, false);
      const replacement = await createRenderer(device, format, { ...next, teams: models.teams }, tier, undefined, dressed);
      draw.dispose();
      draw = replacement;
      const previous = sim;
      sim = new Simulation(next.layout);
      sim.wet = previous.wet;
      sim.assisted = previous.assisted;
      sim.auto = previous.auto;
      sim.reset(previous.size);
      updateMap = showCircuit();
      params.set('track', circuit.value);
      params.set('team', team.value);
      params.set('cars', String(sim.size));
      params.set('wet', sim.wet ? '1' : '0');
      params.set('night', night ? '1' : '0');
      history.replaceState(null, '', `?${params}`);
      last = 0;
      loading.hidden = true;
      hud.hidden = false;
      frame(performance.now());
    } catch (error) { fail(error); }
  };
  const speed = document.querySelector('#velocity')!;
  const loads = ['FL', 'FR', 'RL', 'RR'].map(corner => {
    const row = document.createElement('div');
    const name = document.createElement('small');
    name.textContent = corner;
    const value = document.createElement('span');
    row.append(name, value);
    document.querySelector('#loads')!.append(row);
    return { row, value };
  });
  let updateAt = 0;
  function present(now: number, dt: number) {
    const scale = Math.min(devicePixelRatio, 1.5, Math.sqrt(3686400 / Math.max(1, innerWidth * innerHeight)));
    const w = Math.max(1, Math.floor(innerWidth * scale)), h = Math.max(1, Math.floor(innerHeight * scale));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    sim.advance(dt, input());
    draw(context.getCurrentTexture(), sim.renderCars, { camera: cameras[camera], team: team.selectedIndex, night, wet: sim.wet, time: sim.renderTime, dt });
    if (now >= updateAt || !last) {
      updateAt = now + 80;
      updateMap();
      const car = sim.cars[0];
      speed.textContent = String(Math.round(3.6 * Math.hypot(car.speed, car.lateral)));
      loads.forEach(({ row, value }, i) => {
        const kn = car.wheels[i].load / 1000;
        value.textContent = kn.toFixed(1);
        row.style.setProperty('--load', `${Math.min(100, kn * 12.5)}%`);
      });
    }
  }
  function frame(now: number) {
    if (!paused || !last) present(now, !last ? 0 : Math.max(0, Math.min(.1, (now - last) / 1000)));
    last = now;
    raf = requestAnimationFrame(frame);
  }
  window.render_game_to_text = () => JSON.stringify({
    axes: 'metres, +Y up, +Z forward at yaw 0, -X right',
    track: sim.route?.track.id ?? 'coast', length: sim.route?.track.length ?? LENGTH,
    position: sim.route?.project(sim.cars[0]) ?? project(sim.cars[0].x, sim.cars[0].z),
    team: team.value, camera: cameras[camera], paused, night, wet: sim.wet,
    auto: sim.auto, assisted: sim.assisted, ticks: sim.ticks, player: sim.cars[0],
    traffic: sim.cars.slice(1).map(({ x, z, yaw, speed }) => ({ x, z, yaw, speed })),
  });
  window.advanceTime = ms => {
    last = 0;
    const seconds = !paused && Number.isFinite(ms) ? Math.max(0, ms) / 1000 : 0;
    present(performance.now(), seconds);
  };
  loading.hidden = true;
  hud.hidden = false;
  frame(performance.now());
}

start().catch(fail);
