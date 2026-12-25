# Render checks without a browser

The WebGPU renderer runs in Node on Dawn, Chrome's WebGPU implementation, on the machine's own GPU. `run.ts` installs Dawn (`webgpu` 0.6.2) and `pngjs` 7.0.0 into `$TMPDIR/f1-dawn-0.6.2` the first time, bundles this checkout's sources and runs them. Nothing is added to the repository's dependencies. macOS only: JPEG and WebP are decoded by `sips`. Run from the repository root.

```sh
bun run tools/bench/render/run.ts race /tmp/shots spa:day:heavyRain:chase monaco     # the real race view
bun run tools/bench/render/run.ts compare /tmp/before /tmp/after /tmp/diff           # two result directories
bun run tools/bench/render/run.ts look /tmp/after                                    # its tones against those of photographs
bun run tools/bench/render/run.ts check /tmp/check                                   # assertions on the car showroom
bun run tools/bench/render/run.ts furnace /tmp/furnace                               # no surface returns more light than it gets
```

## race: pictures and timings of the race view

It simulates a race with every car on the AI, passes the frames to `createRaceScene` (`src/supernova/racing.ts`) as the game does, and writes one PNG per job and `result.json`.

A job is `circuit[:time[:weather[:camera[:moment]]]]`.

| part | values | default |
| --- | --- | --- |
| circuit | any layout id | |
| time | `day`, `dusk`, `night`, or a local clock time such as `20h45`, which moves the sun there | the circuit's own |
| weather | `clear`, `overcast`, `lightRain`, `heavyRain`, `drying` (rain has gone, the sky is clear and .4 of the water is left) | `clear` |
| camera | the game's `chase`, `chaseFar`, `tcam`, `cockpit`, `nose`, `tv`; the harness's `trackside` (a photographer at eye level at the barrier, who stands where the car is 16 m away in the picture and turns with it), `close` (3 m from the left front of the car), `aerial` (130 m up), `sky<bearing>` (`sky270` looks west and a little up from 40 m above the car), and a place to stand and one to look at: `s1200_8_2_to1230_-4_1_40` is 1200 m into the lap, 8 m right of the middle, 2 m up, towards 1230 m, 4 m left, 1 m up, with a 40 degree lens; heights may be negative | `chase` |
| moment | seconds into the race (`28s`), the followed car's distance into the lap (`1200m`), `lights` (on the grid, three start lights lit), `pit` (the followed car in the middle of its stop), `pit@-1.5` (so many seconds after it came to stand; with `--damage` it comes in with that damage, and it is repaired), or a wreck so many seconds old: `wall0.5` (the followed car, over 216 km/h, was turned into the barrier), `flip0.6` (its front wheel climbed another). After a time or a distance, a mistake of the followed car that the AI does not make, by the real physics: `28s+lock` (all wheels locked), `+slide` (full throttle and steering), `+off` (off the road to the right); the picture is 1.7 s into it. `28s+crash@0.4` drives into a barrier and takes the picture 0.4 s after the hit. Race control is on for it, and the AI has the car back after 2 s, so `60s+crash@31` shows the recovery; a picture that late is reached with a jump, as in a replay | `28s` |

The job `baseline` stands for spa, monaco, monza, silverstone, las-vegas at night, yas-marina at dusk, suzuka and zandvoort, each clear and in heavy rain, from `chase`, `trackside` and `aerial`: 48 jobs.

| option | meaning | default |
| --- | --- | --- |
| `--size` | size of the window in pixels. The canvas stops at what the quality tier allows: 2.66 million for `high`, which is 2176x1224. For a full 2560x1440 at `high` add `--settings '{"graphics":{"resolution":"1440p"}}'` | `2560x1440` |
| `--cars` | cars on the grid | all 22 |
| `--follow` | driver id of the followed car. It starts tenth, or last on a shorter grid | `hayes` (APXGP) |
| `--views` | `2` or `4` for split screen | `1` |
| `--settings` | graphics settings that differ from the defaults, as JSON: `'{"quality":"low","graphics":{"antialias":"off"}}'`. The items and their levels are in `WEBGPU_GRAPHICS` (`src/supernova/render/quality.ts`) | `{}` |
| `--sweep` | instead of pictures: what every level of the graphics items costs, see below. `all`, or some of them: `occlusion,smoke` | |
| `--guests` | adds a ghost beside the followed car and the safety car ahead of it | |
| `--wetness` | a drying road: no rain falls, and this share (0 to 1) of the water is left on it | |
| `--control` | race control for every frame, as JSON over what the race has: `'{"mode":"vsc"}'`, `'{"blue":[4]}'`, `'{"chequered":24}'` (the flag fell at second 24) | `{}` |
| `--damage` | damage of the followed car, as JSON: `'{"suspension":0.7,"corner":3}'` | `{}` |
| `--fault` | what goes wrong with the tyres in a `pit` job: `gun` (the stop takes 7 s) or `jack` (9 s), the middle of what the rules give it | |
| `--stay` | in a `pit` job, for so many seconds after its service the followed car stands on in its box | `0` |
| `--runs` | how often the whole list is repeated | `3` |
| `--frames` | timed frames per run, after 60 untimed ones | `60` |
| `--strip` | writes so many consecutive frames as `<job>.f00.png`, `.f01.png`..., the first of them the picture itself: to look for flicker. Not together with a timing | `0` |
| `--every` | `--strip` writes only every so manyth frame: `--frames 551 --strip 30 --every 19` is a whole stop | `1` |
| `--linear` | also writes what the last pass turns into the picture: `<job>.scene.raw` (rgba16float), `.bloom.raw` (its first level, a quarter of the size), `.depth.raw` (r32float, half size, near / distance), `.openness.raw` (r8unorm, half size), and `<job>.json` with their sizes, the exposure, the Frame uniform and the place of the car. 40 MB a picture at 2560x1440. `look` needs it | |

Dynamic resolution is off, so every frame is drawn at full size.

The picture is the 60th frame, so `--runs` and `--frames` do not change it. The scene also knows the five seconds before the first frame, as after a jump in a replay: spray and tyre tracks have their full length. Pictures of wet races from before 23 December 2026 have only one second of them, which costs less and ends in straight edges. The same sources give the same bytes: the harness compares every later run with the first. It exits 1 on a validation error, a picture that differs between runs (the other one is saved as `<job>.run2.png`), or GPU memory still held after `dispose()`.

`result.json`, per job:

- `gpuMs`: per pass label, and `frame` from the start of the first pass to the end of the last. `fastest` and `median` hold one value per run: that run's fastest and median frame. An Apple GPU overlaps passes, so a pass counts from the end of the passes before it. Results recorded before 23 December 2026 counted from its own start.
- `passes`: draws and triangles per label in the last frame. Triangles of indirect draws are not known: `indirect` counts those draws.
- `memoryMB`, `largestMB`: buffers and textures alive while drawing, without the canvas. `largestMB` groups by label, else by format and size.
- `cpuMs`: the `render()` call, median per run. `loadMs`: `createRaceScene`, including this harness's slow image scaling, so it is not the game's loading time.
- `machineLoad`: the one-minute load average before and after.

### --sweep: the price of each graphics item

```sh
bun run tools/bench/render/run.ts race /tmp/costs singapore:night:heavyRain:chase:10s --sweep all --frames 40
```

One scene is given every level of an item in turn, over `--settings`, as when a player changes it above a paused race. `sweep.json` has a row for each: the fastest frame, the fastest time of each pass, the median frame, and how long the new renderer took to build. The unchanged settings are timed again before every item (`"item": ""`): compare a row with those next to it, because the machine gets warmer and busier. Of the levels in per cent it takes every fifth. The cost classes on the settings panel and the table in `docs/FEATURES.md` come from here. Look at the spread of the unchanged rows first: in the dry view at `high` they were 0.9 ms apart in one sweep and 1.5 in the next, too far to place a light item. With the canvas at a full 2560x1440 the same view kept within 0.19.

The most expensive view found so far is `singapore:night:heavyRain:chase:10s`, the whole field in its own spray under floodlights. In a 2560x1440 window on an M2 Pro it takes 9.2 ms on the high tier (drawn at 2176x1224; a frame may take 9), 13.8 on ultra and 16.9 on extreme. Check there what a change costs.

Quote the fastest frame of all runs. Other processes add time, and the recorded frames are the same in every run. On an M2 Pro at load 27 to 62, eight baseline jobs of 3 runs each were repeated with the same sources: the fastest frame moved by 5% or less in seven of them and by 11% in one, while the medians of single runs were up to 94% apart. So a change under about 10% needs more runs.

The passes of a view are `atmosphere` (compute, only in frames where sun or weather moved) with `clouds` (compute, while a new cloud panorama is painted), `waves` (compute, with water on the map), `hills` (compute, when the sun has moved), `forest` (compute), `probe` (with the compute passes that blur it, like `mirror`), `shadow sun 0` to `2` (smallest box first), `shadow lamp 0` and `1` (floodlit), `shadow blocks`, `mirror` (water in view), `scene`, `occlusion`, `search` and `reflections` (wet, compute: what the road mirrors, and its blurs), `puffs depth` and `puffs` (smoke, dust and spray, when there is any in view), `lens` (drops on the lens in rain, hot air behind exhausts), `air`, `bloom`, `exposure` (compute) and `composite`; a scene layer may add its own (`src/supernova/render/layer.ts`). Give a new pass a `label` and it gets its own row. A new texture format needs its size in `meter.ts`.

## compare: before and after

It takes two PNGs, or two output directories. For each picture it prints the share of pixels that differ. With a third argument it writes one image per pair: before, after, and the difference times 8. For two directories it also prints the timings side by side.

`BENCH_ROOT=/path/to/other/checkout` renders another revision with this harness, back to the one that brought the 2023 grid with APXGP (`src/data/filmGrid.ts`):

```sh
BENCH_ROOT=../before bun run tools/bench/render/run.ts race /tmp/before spa:day:clear:aerial
```

## look: the tones of photographs

It prints for each picture of one or more output directories what was measured on photographs of cars of 2022 to 2025, always on the finished sRGB picture, and marks with `!` what lies outside. From the PNG: the darkest and brightest per cent, the median and what is clipped. With the files of `--linear` it finds the road by its plane, the shadow of the body on it by the sun, and the sky, so: the luminance and the tint of the lit road, how much darker and bluer the shadow is (under an overcast sky and at night: the road under the edge of the floor), and the wet or dry road against the sky low over the land. The ranges are in `look.ts`. No photograph was found for a sun lower than 20 degrees or for a wet track at night, so those rows have none. The photographs were taken beside the track with the car filling much of the frame: `trackside`, `close` and `tv` compare best, and what the frame holds moves its median.

## check: the car showroom

`tools/bench/perf/supernova-gpu.ts`. It submits the showroom's meshes, pose buffers and WGSL to a 1280 x 720 texture. It checks that invalid WGSL fails, compares all pairs of constructors under identical grey paint and numbers, then writes the real liveries and camera views as PNGs. It also compares 1/20/22 cars, wet asphalt with reflection sampling disabled and enabled, a frozen wet scene with and without the spray of the last moments, and the exposure after a camera cut, a seek and a change of light. A pixel counts as different if its sum of absolute RGB differences exceeds 15. It is not a timing benchmark or an approval of the liveries.

## furnace: the energy of the lighting functions

It runs the pure functions of `light.wgsl` in a compute shader, in light of brightness 1 from everywhere, for white versions of the finishes in the game and for plain metals and matt surfaces of every roughness, seen from 0 to 85 degrees off the normal. It prints what `throughFilm()` returns of light from single directions and what `mirroredUnder()` with diffuse light returns of the surroundings, and fails if either is over 1.02: the fit behind `mirroredUnder()` is good to 2%.

## What it does not show

Dawn is not a browser: canvas presentation, Safari, page layout and the game's own loading order are not covered. The image stand-ins in `dawn.ts` cover only the canvas calls the renderer makes today. Another call throws; add it there.