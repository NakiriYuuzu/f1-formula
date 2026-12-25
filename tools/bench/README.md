# Bench probes

Headless probes that put a number on behaviour the unit tests do not gate. Run them with bun from the repo root. Each one imports the game from this checkout. Set `BENCH_ROOT=/path/to/other/checkout` to measure another revision with the same probe, which is how a before/after comparison stays on one harness.

`baseline/` holds the output at commit 4c4c523, before the 2026-11 overhaul.

## Net: what the guest sees

```sh
bun run tools/bench/net/probe.ts full      # 130 ms mean RTT, 30 ms jitter, 3% loss, three seeds
bun run tools/bench/net/probe.ts spike     # the same link with a 100-300 ms stall every 2-5 s
bun run tools/bench/net/probe.ts pit       # the guest pits on the same link
bun run tools/bench/net/probe.ts pitzero   # the guest pits on a near-zero link
```

Other conditions: `zero`, `flat130`, `ctl50`, `jit`, `loss`, `wander`, `full5`, `ram`, `pitflat`. `PITASSIST=1` turns the pit assist on.

The link is a host and one guest on `LoopbackNetwork` with a manual clock, so results do not depend on machine load. The lines to read:

- `remote |dP|-v*dt guest` is the per-frame jump of other cars on the guest's screen, in metres, sampled at 60 fps. The `host` line under it is the floor.
- `own drawn jump while not predicting/in pit` is the guest's own car while the host drives it.
- `remote pos err vs host @shown time` is how far a drawn car is from where the host had it.

```sh
bun run tools/bench/net/pose.ts            # spin, height, wall, flight, outage, skids, sc
bun run tools/bench/net/pose.ts spin,wall  # some of them
```

The pose probe scores where the guest draws the other cars against where the host had them at the frame's time, in the moments the smoothness lines above do not see. Same link and clock; `tests/net.pose.test.ts` gates its scenarios.

- `spin`: a random-crash spin. `spinYawMean` is the drawn nose's error while the host car turns faster than 1 rad/s, `slowYawMax` the largest while it is under 3 m/s and barely turning, `placeMax` the drawn place's.
- `height`: every other car's drawn height on Spa, Monza, Suzuka and wet Spa, against the host's (`dy`) and against the road's under the drawn place (`floatMax`).
- `wall`: a car turned square into the barrier. `pastBarrier` counts frames whose drawn body reaches past it, `offRoad` frames drawn more than 1 m further off the road than the host has the car.
- `flight`: a car whose tyre climbs another one flies, tumbles and comes to rest. How far its drawn attitude (rad) and height over the road are off the host's, and the largest turn between two frames.
- `outage`: the link stalls for 1.0, 1.6 and 1.9 s. `carsPut` is cars that took one frame over 0.5 m to get back, `carsSlid` cars that took more.
- `skids`: what the planks of the other cars turn into heat on the road (MJ), by the host's physics and by the guest's own springs under the drawn poses, and the share of the host's strikes that the guest has within a second. `tests/skid.test.ts` gates it.
- `sc`: the safety car's drawn place once it is out.

```sh
bun run tools/bench/net/machines.ts none,host-s500,guest-s500                     # a stall of 500 ms every 5 s, on either side
bun run tools/bench/net/machines.ts host-s1000@2.5/16,host-s700+300             # a computer that needs 2.5 ms a step, 16 a picture; a stop in two pieces
bun run tools/bench/net/machines.ts host-s500 now,worker1,worker2 9,10,11 20 out.json   # the same with the world on a thread of its own
```

The machine probe gives trouble to one computer and shows what the other one sees: both sides run frames that take time through the game's own online clock, and hear the link only between two frames. The kinds of trouble and the designs are in the head of the file; two rows per run, one per screen. The columns to read:

- `still` and `jumps` are frames in which the other cars stood, or one of them moved 0.3 m off its speed; `own jumps` the same of the player's car.
- `time min` / `time max` is how fast the shown time ran, over 100 ms, as a share of real time.
- `order wrong`, `flags wrong` compare what the screen says with what the host's world had at the race time shown, `order made up` counts changes to an order the race did not have from there on (a place that flickers), `contact late` is the race time from a contact until the screen hears of it, `touch wrong` counts frames that draw the own car inside another it was clear of, or the other way round.

## Wake: what following another car is worth

```sh
bun run tools/bench/wake/duel.ts "$PWD" monza,baku 0.5,0.8,1,1.5,2   # a car follows its own clean lap down the longest straight, so many seconds behind
bun run tools/bench/wake/duel.ts "$PWD" flat                          # the same on 1100 m of level road
bun run tools/bench/wake/modes.ts                                     # is there a tow in every mode of the game, online too
bun run tools/bench/wake/race.ts "$PWD" monza 12 1 reverse 90 <dir>/now_monza_reverse_s1   # one race of the film grid, with traces
bun run tools/bench/wake/compare.ts <dir> base now                    # such races against those of a base, paired by circuit, grid and seed
```

The first argument is the checkout to measure, as an absolute path. The columns are explained at the top of each file. `curve.ts` puts the races of `race.ts` on the curve of real telemetry.

## AI: do faster cars get through

```sh
bun run tools/bench/ai/probe.ts <repoRoot> <monza|suzuka|...> <laps> <seed> <normal|reverse> <difficulty> <out.json>
bun run tools/bench/ai/analyze.ts <outDir> <file-prefix>...
```

`reverse` puts the five fastest cars at the back on equal tyres. Name the files `<prefix>_<layout>_<mode>_s<seed>.json`. `analyze.ts` groups by prefix and prints on-track passes per race, re-passes within 20 s, where the back five finish, and how long a faster car sits within 1 s before it gets by. One 12-lap race takes about 21 s. Run races one at a time.

A 12-lap race has no stops. To see the pit wall, run 25 laps (every car stops once, on laps 11-14) and score it with `pitwindow.ts`:

```sh
sh tools/bench/ai/sweep.sh <srcRoot> <outDir> <prefix> monza,suzuka 1,2,3,4,5,6,7,8 reverse 90 25
bun run tools/bench/ai/pitwindow.ts <outDir> <prefix>... [--pairs] [--vs=<baselinePrefix>]
```

It takes the held stints that run into the pit window and asks whether the held car is ahead once both cars have stopped, and how: on track, undercut, overcut or the same lap. It also prints stops per car, a second stop within two laps, wear past the cliff, the winner's race time and what the undercut calls bought. One 25-lap race takes about 50 s.

## Stalls: what stops the main thread in a race

`bun run tools/bench/render/run.ts moments <outDir> monza:dry:1` prints the dearest moments of a race and what happened in them, see [perf/README.md](perf/README.md).

## Wrecks: how often cars leave their wheels

```sh
bun run tools/bench/wrecks/races.ts <races> <laps> [firstSeed] [full|reduced] [difficulty] [weather]
```

Whole races of the film grid with random incidents on, one after another on the nine circuits. One line a race, one a car that left its wheels, and the rates over all of them. A `hop` lands on its wheels and drives on; a `wreck` is broken or on its roof. `terminal` counts every car with a broken corner, so it also reads revisions from before the wrecks. A 10-lap race takes 80 s to four minutes.

## Season: how often APXGP wins a race

```sh
bun run tools/bench/season/objective.ts [difficulties=50,80,95,110] [seeds=1,2,3] [share=0.25] [rounds=1-9]
```

Whole championships with a strong AI driver (level 95, `DRIVER` changes it; at 110 the AI runs off the road by itself, at Yas Marina's turn 5 into the barrier) in Hayes' car, on the default setup (`SETUP=guide`: the guide's all-round one), and the field at the given difficulty: qualifying is simulated, the races are run on that share of the distance with the car, weather and sanctions of each round. One line per season (grid>finish by round) and one per difficulty: seasons that met the objective, wins by round, mean finish. `OUT=file.jsonl` keeps a line per race with its safety cars and who caused them, `STOCK=1` leaves the season's upgrades off, `FIRST=1` ends a season at its first win. One race at a quarter of the distance takes about 45 s.

## Ground: do the drawn tyres stand on the drawn road

```sh
bun run tools/bench/ground/gaps.ts [layouts|season|all] [seconds] [race,grid,jacks,replay,guest]
```

The lowest point of every drawn tyre, pressed flat as the shader does it, over the pavement mesh under it. One line per circuit, mode and ground, in mm. `race` is drawn between two steps, `replay` between two recorded frames, `guest` is what an online guest sees on a link of 100 ms. Wheels without load are counted apart (`no load`): only they may be in the air. The aim is the 1st to 99th percentile within 5 mm. Five circuits of 75 s take two and a half minutes.

## Pit: loss, handover, lane traffic

```sh
bun run tools/bench/pit/probe.ts monza monaco silverstone suzuka   # pit loss against a no-stop control, phase marks, jumps
bun run tools/bench/pit/handover.ts                                # the box autopilot taking over a manual visit
bun run tools/bench/pit/field.ts                                   # 5, 10 and 20 cars pit on the same lap: overlaps in the lane
bun run tools/bench/pit/loss.ts                                    # pit loss per segment against estimatePitLoss, three seeds
bun run tools/bench/pit/race.ts                                    # what lane traffic costs a stop in a 20-car race
```

- `handover.ts`, per layout a manual visit at the limit with the limiter, one at 30 m/s without it, and one with the assist: where the autopilot took over (`laneDriven` = metres of lane the driver drove past the speed-limit line), the largest one-step speed change while the autopilot drives and the deceleration it implies, the largest one-step yaw change within 30 m of the box.
- `field.ts [5,10,20] [layouts]`: the first n cars of the grid are called in on lap 2. `lane` counts steps with two pit cars closer than 2.2 m, `track` a pit car and a car on track; `done` is stops made of stops called.
- `loss.ts [layouts]` (`SEEDS=11,12,13`): one car's time lost by a stop when it reaches 1000 m past the pit exit, against the same car not stopping, with the stationary time put at the 2.4 s of a clean stop; split into before the entry, the pit zone, and after the exit.
- `race.ts [layouts]` (`SEEDS=42`, `LAPS=12`): a 20-car race with the mandatory stop, every car stopping when its strategy says. Per stop the time from the entry to the exit less the stationary time, against the race's fastest such visit: `traffic extra` is what the other cars in the lane cost it.

## Record: what a player's own recording says

```sh
bun tools/bench/record/drive.ts <f1-drive-….f1rec> [--root <source tree>] [--window 2] [--csv <file>]
bun tools/bench/record/online.ts <f1-online-host-….f1rec> <f1-online-guest-….f1rec> [--over 100]
bun tools/bench/record/make.ts drive <file> | pair <directory>   # recordings without a player, to try the two above on
bun tools/bench/record/cost.ts                                   # what recording costs per picture, 22 cars, on an idle machine
```

`?record=1` in the address writes a session down (`src/app/record`): T marks a moment, O saves, and it saves by itself when the session ends or the page goes away.

- `drive.ts` drives a keyboard recording again through the input, the clock and the physics of a source tree (`--root`): once from start to end, once in windows that each start from the recorded car. The same keys take another car somewhere else within seconds, so compare two trees by the windows. bun and Chrome round sin and exp differently: a recording from Chrome leaves its path after 20 to 60 s for that alone; windows of up to 5 s stay within a tenth of a millimetre (alone on the track).
- `online.ts` puts both sides on one clock and lists every pause over 50 ms with its cause (host frame, guest frame, network, other) and the evidence. The clock is certain to half the shortest round trip, and off by half of what one way takes longer than the other; the causes do not depend on it.

## Feel: how a build steers

```sh
bun tools/bench/feel/score.ts <root> [--judge <name>]
```

The 31 numbers that decide how a source tree feels on the keys, beside those of the builds the player has judged (`feel/judged.json`), each with its verdict. About five seconds. `--judge <name>` stores the numbers of a build: do that whenever the player has judged a new one.

## Music: what the game plays, without a browser

`bun run tools/bench/audio/run.ts take <file>[#NAME] <outDir> [--ship]` writes sound files, a picture and numbers for one piece. See [audio/README.md](audio/README.md).

## Perf: what does not need a GPU

```sh
bun run tools/bench/perf/sim-bench.ts monza,monaco 30 20   # ms of CPU per simulated second, 20 cars
bun run tools/bench/perf/scene-stats.ts                    # draw calls and triangles of the static scenery per quality tier
```

Frame time on a real GPU is measured in the browser, not here: `?bench=1`, see `perf/README.md`. Its baseline is `baseline/perf-render-gpu.txt`. The WebGPU race view also runs without a browser, with pictures and GPU time per pass: `render/README.md`.
