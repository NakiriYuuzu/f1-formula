/** Installs node-web-audio-api once in the temp directory, bundles one tool with this checkout's sources and runs it in Node. See README.md. */
import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const PACKAGES = { 'node-web-audio-api': '2.3.0' };
const HERE = import.meta.dir;

const [name, ...args] = process.argv.slice(2);
const plays = name === 'take' || name === 'follow';
if (!(plays && args.length >= 2) && name !== 'check') {
  console.error('Usage: bun run tools/bench/audio/run.ts take <file with a score>[#NAME] <outDir> [--ship] | follow <file with a score>[#NAME] <outDir> | check [directory with the files of ITU-R BS.2217]');
  process.exit(2);
}

function installAudio() {
  const home = join(tmpdir(), `f1-audio-${PACKAGES['node-web-audio-api']}`);
  const ready = () => Object.keys(PACKAGES).every(p => existsSync(join(home, 'node_modules', p, 'package.json')));
  if (ready()) return home;
  // Install aside and rename, so that two first runs at once cannot share a half-written tree.
  const staging = mkdtempSync(join(tmpdir(), 'f1-audio-install-'));
  writeFileSync(join(staging, 'package.json'), JSON.stringify({ dependencies: PACKAGES }));
  const { exitCode } = Bun.spawnSync(['bun', 'install'], { cwd: staging, stdout: 'inherit', stderr: 'inherit' });
  if (exitCode !== 0) throw Error('Could not install node-web-audio-api');
  if (!ready()) {
    rmSync(home, { recursive: true, force: true });
    try { renameSync(staging, home); } catch (error) { if (!ready()) throw error; }
  }
  rmSync(staging, { recursive: true, force: true });
  return home;
}

const home = installAudio();
const [file, piece] = plays ? args.shift()!.split('#') : [];
const built = await Bun.build({
  entrypoints: [join(HERE, `${name}.ts`)], target: 'node', external: Object.keys(PACKAGES),
  // piece.ts imports the file as 'score'
  plugins: [{ name: 'the piece', setup: build => { build.onResolve({ filter: /^score$/ }, () => ({ path: resolve(file) })); } }],
});
if (!built.success) throw new AggregateError(built.logs, 'Bundle failed');
/** What the piece adds to the game's code: minified and gzipped, without what ships for every piece. */
async function weigh(path: string) {
  const own = await Bun.build({ entrypoints: [resolve(path)], minify: true, external: ['./musicScore', './musicInstruments'] });
  return Bun.gzipSync(await own.outputs[0].arrayBuffer()).length;
}
// Beside node_modules, so that Node finds the package. One file per process: runs may overlap.
const bundle = join(home, `${name}-${process.pid}.mjs`);
await Bun.write(bundle, built.outputs[0]);
const { exitCode } = Bun.spawnSync(['node', '--expose-gc', '--single-threaded-gc', bundle, ...args.slice(0, 1).map(dir => resolve(dir)), ...piece ? [piece] : [], ...args.slice(1)], {
  env: { ...process.env, AUDIO_TOOLS: HERE, ...file && { SCORE_BYTES: String(await weigh(file)) } }, stdin: 'ignore', stdout: 'inherit', stderr: 'inherit',
});
rmSync(bundle);
process.exit(exitCode ?? 1); // null: killed by a signal
