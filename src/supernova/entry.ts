import { setSupernova2025 } from '../data/championship2025';

async function boot() {
  const query = new URLSearchParams(location.search);
  if (!query.has('quick') && ['practice', 'track', 'cars', 'team', 'night', 'wet'].some(key => query.has(key))) {
    await import('./main');
    return;
  }
  setSupernova2025(true);
  const { installSeasonTracks } = await import('./seasonTracks');
  installSeasonTracks();
  const { startGame } = await import('./game');
  await startGame();
}

boot().catch(error => {
  console.error(error);
  document.querySelector('#message')!.textContent = error instanceof Error ? error.message : '無法啟動，請重新載入。';
});
