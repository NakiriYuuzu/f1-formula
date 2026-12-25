/** Installs Dawn once in the temp directory, bundles one check with this checkout's sources and runs it in Node. See README.md. */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const PACKAGES = { webgpu: '0.6.2', pngjs: '7.0.0' };
// `paths`: how many leading arguments are files or directories, relative to the caller.
const COMMANDS: Record<string, { entry: string; paths: number }> = {
  race: { entry: 'race-view.ts', paths: 1 },
  compare: { entry: 'compare.ts', paths: 3 },
  look: { entry: 'look.ts', paths: Infinity },
  check: { entry: '../perf/supernova-gpu.ts', paths: 1 },
  furnace: { entry: 'furnace.ts', paths: 1 },
  moments: { entry: '../perf/moments.ts', paths: 1 },
};
const HERE = import.meta.dir;
// The bundler follows links such as /tmp: by another name every module would be there twice, and the cameras of race-view.ts would go to the wrong one.
const ROOT = process.env.BENCH_ROOT ? realpathSync(process.env.BENCH_ROOT) : resolve(HERE, '../../..');

const [name, ...args] = process.argv.slice(2);
const command = COMMANDS[name];
if (!command || !args.length) {
  console.error('Usage: bun run tools/bench/render/run.ts race <outDir> <job>... | compare <a> <b> [outDir] | look <dir>... | check <outDir> | furnace <outDir> | moments <outDir> <race>...');
  process.exit(2);
}

function installDawn() {
  const home = join(tmpdir(), `f1-dawn-${PACKAGES.webgpu}`);
  const ready = () => Object.keys(PACKAGES).every(p => existsSync(join(home, 'node_modules', p, 'package.json')));
  if (ready()) return home;
  // Install aside and rename, so that two first runs at once cannot share a half-written tree.
  const staging = mkdtempSync(join(tmpdir(), 'f1-dawn-install-'));
  writeFileSync(join(staging, 'package.json'), JSON.stringify({ dependencies: PACKAGES }));
  const { exitCode } = Bun.spawnSync(['bun', 'install'], { cwd: staging, stdout: 'inherit', stderr: 'inherit' });
  if (exitCode !== 0) throw Error('Could not install Dawn');
  if (!ready()) {
    rmSync(home, { recursive: true, force: true });
    try { renameSync(staging, home); } catch (error) { if (!ready()) throw error; }
  }
  rmSync(staging, { recursive: true, force: true });
  return home;
}

const home = installDawn();
mkdirSync(join(home, 'images'), { recursive: true });
const built = await Bun.build({
  entrypoints: [join(HERE, command.entry)], target: 'node', external: Object.keys(PACKAGES),
  plugins: [{ name: 'game sources', setup(build) {
    // Vite's ?raw, and BENCH_ROOT: the tools come from here, the game from the other checkout.
    build.onResolve({ filter: /\?raw$/ }, ({ path, importer }) => ({ path: resolve(importer, '..', path.slice(0, -4)), namespace: 'raw' }));
    build.onLoad({ filter: /.*/, namespace: 'raw' }, async ({ path }) => ({ contents: await Bun.file(path).text(), loader: 'text' }));
    build.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'js' }));
    build.onResolve({ filter: /^(\.\.\/)+src\// }, ({ path, importer }) => {
      if (!importer.startsWith(resolve(HERE, '..'))) return undefined;
      const wanted = join(ROOT, path.replace(/^(\.\.\/)+/, ''));
      // What an older revision does not have yet comes from here.
      const found = [`${wanted}.ts`, join(wanted, 'index.ts')].find(file => existsSync(file));
      return found ? { path: found } : undefined;
    });
  } }],
});
if (!built.success) throw new AggregateError(built.logs, 'Bundle failed');
// Beside node_modules, so that Node finds the two packages. One file per process: runs may overlap.
const bundle = join(home, `${name}-${process.pid}.mjs`);
await Bun.write(bundle, built.outputs[0]);
const { exitCode } = Bun.spawnSync(['node', bundle, ...args.map((arg, i) => i < command.paths ? resolve(arg) : arg)], {
  cwd: ROOT, env: { ...process.env, DAWN_HOME: home }, stdin: 'ignore', stdout: 'inherit', stderr: 'inherit',
});
rmSync(bundle);
process.exit(exitCode ?? 1); // null: killed by a signal
