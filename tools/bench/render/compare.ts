/** Compares two PNGs, or two race-view output directories with their timings. See README.md. */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { PNG } from 'pngjs';

const [a, b, out] = process.argv.slice(2);
assert(a && b, 'Pass two PNG files or two directories');
if (out) mkdirSync(out, { recursive: true });
const folder = statSync(a).isDirectory();
const names = (dir: string) => readdirSync(dir).filter(name => name.endsWith('.png'));
const shared = folder ? names(a).filter(name => existsSync(join(b, name))) : [basename(a)];
let failed = !shared.length;

for (const name of shared) {
  const [before, after] = [a, b].map(path => PNG.sync.read(readFileSync(folder ? join(path, name) : path)));
  const { width, height } = before;
  if (after.width !== width || after.height !== height) {
    console.error(`${name}: size differs, ${width}x${height} and ${after.width}x${after.height}`);
    failed = true;
    continue;
  }
  let any = 0, visible = 0, total = 0, peak = 0;
  const difference = Buffer.alloc(before.data.length, 255);
  for (let i = 0; i < difference.length; i += 4) {
    let most = 0;
    for (let c = i; c < i + 3; c++) {
      const d = Math.abs(before.data[c] - after.data[c]);
      total += d;
      most = Math.max(most, d);
      difference[c] = Math.min(255, 8 * d);
    }
    any += Number(most > 0);
    visible += Number(most > 8);
    peak = Math.max(peak, most);
  }
  const share = (n: number) => `${(100 * n / (width * height)).toFixed(2)}%`;
  console.log(`${name}: ${share(visible)} of pixels differ by more than 8/255, ${share(any)} at all, peak ${peak}, mean ${(total / (3 * width * height)).toFixed(3)}`);
  if (!out) continue;
  // Before, after and the difference times 8, side by side at half size.
  const w = width >> 1, h = height >> 1, sheet = new PNG({ width: 3 * w, height: h });
  [before.data, after.data, difference].forEach((data, column) => {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 4; c++) {
      const i = 4 * (2 * y * width + 2 * x) + c;
      sheet.data[4 * (y * 3 * w + column * w + x) + c] = (data[i] + data[i + 4] + data[i + 4 * width] + data[i + 4 * width + 4]) / 4;
    }
  });
  writeFileSync(join(out, name), PNG.sync.write(sheet));
}
if (folder) {
  for (const [from, to] of [[a, b], [b, a]]) for (const name of names(from)) {
    if (!existsSync(join(to, name))) console.log(`${name}: only in ${from}`);
  }
  if ([a, b].every(dir => existsSync(join(dir, 'result.json')))) {
    const [before, after] = [a, b].map(dir => JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8')));
    for (const key of ['gpu', 'size', 'cars', 'views']) assert.equal(after[key], before[key], `Timings not comparable: ${key} differs`);
    console.log(`\nGPU ms of the fastest frame in ${before.runs} and ${after.runs} runs [and the range of the runs' medians]`);
    type Times = { fastest: number[]; median: number[] };
    const show = (t?: Times) => t
      ? `${Math.min(...t.fastest).toFixed(2)} [${Math.min(...t.median).toFixed(2)} ${Math.max(...t.median).toFixed(2)}]` : 'none';
    for (const job of after.jobs) {
      const old = before.jobs.find((other: { job: string }) => other.job === job.job);
      if (!old) continue;
      console.log(job.job, `memory ${old.memoryMB.total} -> ${job.memoryMB.total} MB`);
      for (const label of new Set([...Object.keys(old.gpuMs), ...Object.keys(job.gpuMs)])) {
        const x: Times | undefined = old.gpuMs[label], y: Times | undefined = job.gpuMs[label];
        const change = x && y ? 100 * (Math.min(...y.fastest) / Math.min(...x.fastest) - 1) : 0;
        console.log(`  ${label}: ${show(x)} -> ${show(y)}`, x && y ? `${change < 0 ? '' : '+'}${change.toFixed(0)}%` : '');
      }
    }
  }
}
process.exitCode = failed ? 1 : 0;
