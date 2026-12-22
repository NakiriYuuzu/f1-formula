# Render checks without a browser

The WebGPU renderer runs in Node on Dawn, Chrome's WebGPU implementation, on the machine's own GPU. `run.ts` installs Dawn (`webgpu` 0.6.2) and `pngjs` 7.0.0 into `$TMPDIR/f1-dawn-0.6.2` the first time, bundles this checkout's sources and runs them. Nothing is added to the repository's dependencies. macOS only: JPEG and WebP are decoded by `sips`. Run from the repository root.

```sh
bun run tools/bench/render/run.ts race /tmp/shots spa:day:heavyRain:chase monaco     # the real race view
bun run tools/bench/render/run.ts compare /tmp/before /tmp/after /tmp/diff           # two result directories
bun run tools/bench/render/run.ts check /tmp/check                                   # assertions on the car showroom
```

## race: pictures and timings of the race view

It simulates a race with every car on the AI, passes the frames to `createRaceScene` (`src/supernova/racing.ts`) as the game does, and writes one PNG per job and `result.json`.

A job is `circuit[:time[:weather[:camera[:moment]]]]`.

| part | values | default |
| --- | --- | --- |
| circuit | any layout id | |
| time | `day`, `dusk`, `night` | the circuit's own |
| weather | `clear`, `overcast`, `lightRain`, `heavyRain` | `clear` |
| camera | the game's `chase`, `chaseFar`, `tcam`, `cockpit`, `nose`, `tv`; the harness's `trackside` (eye level at the barrier) and `aerial` (130 m up) | `chase` |
| moment | seconds into the race (`28s`), or the followed car's distance into the lap (`1200m`) | `28s` |

The job `baseline` stands for spa, monaco, monza, silverstone, las-vegas at night, yas-marina at dusk, suzuka and zandvoort, each clear and in heavy rain, from `chase`, `trackside` and `aerial`: 48 jobs.

| option | meaning | default |
| --- | --- | --- |
| `--size` | canvas pixels. The game itself stops at 3.69 million, which is 2560x1440 | `2560x1440` |
| `--cars` | cars on the grid. The tenth is followed, or the last of a shorter grid | all |
| `--views` | `2` for split screen | `1` |
| `--runs` | how often the whole list is repeated | `3` |
| `--frames` | timed frames per run, after 60 untimed ones | `60` |

The picture is the 60th frame, so `--runs` and `--frames` do not change it. The same sources give the same bytes: the harness compares every later run with the first. It exits 1 on a validation error, a picture that differs between runs (the other one is saved as `<job>.run2.png`), or GPU memory still held after `dispose()`.

`result.json`, per job:

- `gpuMs`: per pass label, and `frame` from the start of the first pass to the end of the last. `fastest` and `median` hold one value per run: that run's fastest and median frame. An Apple GPU overlaps passes, so they do not add up to `frame`.
- `passes`: draws and triangles per label in the last frame. Triangles of indirect draws are not known: `indirect` counts those draws.
- `memoryMB`, `largestMB`: buffers and textures alive while drawing, without the canvas. `largestMB` groups by label, else by format and size.
- `cpuMs`: the `render()` call, median per run. `loadMs`: `createRaceScene`, including this harness's slow image scaling, so it is not the game's loading time.
- `machineLoad`: the one-minute load average before and after.

Quote the fastest frame of all runs. Other processes add time, and the recorded frames are the same in every run. On an M2 Pro at load 27 to 62, eight baseline jobs of 3 runs each were repeated with the same sources: the fastest frame moved by 5% or less in seven of them and by 11% in one, while the medians of single runs were up to 94% apart. So a change under about 10% needs more runs.

Give a new pass a `label` and it gets its own row. A new texture format needs its size in `meter.ts`.

## compare: before and after

It takes two PNGs, or two output directories. For each picture it prints the share of pixels that differ. With a third argument it writes one image per pair: before, after, and the difference times 8. For two directories it also prints the timings side by side.

`BENCH_ROOT=/path/to/other/checkout` renders another revision with this harness:

```sh
BENCH_ROOT=../before bun run tools/bench/render/run.ts race /tmp/before spa:day:clear:aerial
```

## check: the car showroom

`tools/bench/perf/supernova-gpu.ts`. It submits the showroom's meshes, pose buffers and WGSL to a 1280 x 720 texture. It checks that invalid WGSL fails, compares all pairs of constructors under identical grey paint and numbers, then writes the real liveries and camera views as PNGs. It also compares 1/20/22 cars, wet asphalt with reflection sampling disabled and enabled, and a frozen wet scene before and after clearing the spray buffer. A pixel counts as different if its sum of absolute RGB differences exceeds 15. It is not a timing benchmark or an approval of the liveries.

## What it does not show

Dawn is not a browser: canvas presentation, Safari, page layout and the game's own loading order are not covered. The image stand-ins in `dawn.ts` cover only the canvas calls the renderer makes today. Another call throws; add it there.
