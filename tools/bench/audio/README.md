# The game's music without a browser

The game's own audio code runs in Node on `node-web-audio-api` 2.3.0, a Web Audio implementation in Rust. `run.ts` installs it into `$TMPDIR/f1-audio-2.3.0` the first time, bundles this checkout's sources and runs them. Nothing is added to the repository's dependencies, and nothing sounds. macOS only: `afconvert` writes the m4a files. Node 22 or later. Run from the repository root.

```sh
bun run tools/bench/audio/run.ts take src/audio/musicThemes.ts#LIGHTS_OUT /tmp/music          # sound files, a picture and numbers, 8 to 15 s of CPU
bun run tools/bench/audio/run.ts take src/audio/musicThemes.ts#LIGHTS_OUT /tmp/music --ship   # with what has to be known before a piece ships, 1 to 3 minutes
bun run tools/bench/audio/run.ts follow src/audio/musicSlipstream.ts /tmp/music               # a piece that follows the race, over a race of two minutes
bun run tools/bench/audio/run.ts check /tmp/bs2217                                            # the meter against the standards' own test signals
```

A file with one score needs no `#NAME`. The piece need not be registered in `SCENE_SCORES`. An instrument that no table knows is an error.

## How it plays

`stage.ts` gives the game an offline context in place of its `AudioContext`. It stops at every sixtieth of a second, runs the game's timers and frame, and goes on. `AudioEngine`, `MusicPlayer`, the buses, the volumes (the defaults: master .8, music .6) and the compressor are the game's. `Math.random` is seeded, so the same sources play the same notes. Two runs differ by the rounding of the library's threads, by -105 dBFS at most in six files.

Chrome, Safari and Firefox share one algorithm for the `DynamicsCompressorNode`; the one of the library differs. `compressor.js` is that algorithm, after Blink's source. `check` holds it against Chrome.

## take

`<title>.wav` (24-bit, 48 kHz) and `.m4a` hold one pass and four more bars, so the loop point is in them. `<title>.png` shows third-octave bands (bottom 50 Hz, top 16 kHz) over time, dotted lines where a section begins, and the loudness below. `<title>.json` has all numbers. The table marks with `!` what is off its target:

| row | what it is | target |
| --- | --- | --- |
| loudness | integrated, ITU-R BS.1770-4 gating, at the default volumes. Set it with `Score.level` | -21.5 +-1 LUFS: the level of the first three tracks |
| loudest 3 s, range | EBU Tech 3341 short-term; loudness range after Tech 3342 | range 4 to 10 LU |
| width | power of left minus right against left plus right | -14 to -4 dB |
| lost in mono | loudness of the piece minus that of its mono sum | under 1.5 LU |
| spectrum | slope of the power density from 100 Hz to 4 kHz. Commercial recordings fall by about 5 dB an octave (Pestana et al., AES 135, 2013) | -5 +-1.5 |
| share under 125 Hz | of the power | -6 to -1.5 dB |
| heard before | of all voices in all bars, those that play note for note what they played in an earlier bar | under 60 % |
| loop | at the loop point: largest step between two samples, change of the spectrum and of the loudness from the last bar to the first | no more than at the other bar lines |
| notes dropped, voices | the player drops notes above 40 voices (hats, pads, arpeggios, crashes) or 56 (the rest) | 0, up to 40 |
| sources | oscillators and noises that sound at the same time, on average: what the CPU time follows, without its scatter | under 45 |

With `--ship`:

| row | what it is | target |
| --- | --- | --- |
| all volumes at full | true peak, 4 times oversampled | under -1 dBTP |
| CPU | of both threads for a second of music, about a fifth of it on the game's thread: the instructions that the kernel counts for a run of its own, less those of silence, at the rate of a quiet M2 Pro. The time itself swings by more than two with the load of the machine, the count by 1 %. Alone on the machine Pole Position Anthem takes 13 ms, Slipstream 53, the engines of a race 86 | under 60 ms |
| longest single call | CPU time of the game's thread at one stop, the least of three runs. The start of the piece is not in it: that fills the noise samples, once for each page load, 19 ms for Slipstream | under 8 ms |
| in a race | race pieces only, at the level they have there, under 40 s of a race at Silverstone from the tenth car, before the compressor: `<title>-in-race.wav` | |
| covered | how much of the engine the music covers, how much of the music the engine; how much of the signals (race control, blue flag, warnings, lights) with and without the music. Audibility as in ANSI S3.5: in a band, from 15 dB under the rest (nothing) to 15 dB over it (all); bands weighted by loudness | engine under 10 %, signals 3 points |

The game has no spoken radio: radio messages are text. The signals stand in for it.

## follow

It plays a piece with `Score.follows` to two minutes cut from a simulated race of six laps at Interlagos, as the car hears it that starts tenth: alone, a fight, the safety car, the last laps, the flag. Each is the first stretch of its kind that lasts long enough, of the last laps the end. `<title>-follows` is the music alone, `<title>-loop` the same score as the plain loop it is outside a race, both also `-in-race`, under the engines at the level of a race. The table says when the parts changed, how long after the race did, and what each part sounds like. It fails when parts change within a bar.

## check

It makes the signals of EBU Tech 3341 (cases 1 to 5, 9, 10, 12, 13, 15 to 23) and Tech 3342 (1 to 4) from their tables. The files of Report ITU-R BS.2217 have to be downloaded from https://www.itu.int/oth/R1102000001/en; give it the directory with the wav files. On 25 December 2026 it agreed with the 19 files in mono and stereo within .05 LU, and with all signals of 3341 within their tolerance. Not covered: more than two channels, cases 7 and 8 of 3341 (real programmes, no download for machines), 11 and 14 (live meters).

It also passes the triangle through `compressor.js` with which web pages take a browser's audio fingerprint. For two settings Chrome's value is published (https://fingerprint.com/blog/audio-fingerprinting/): 101.4565 and 124.0435. The worklet gives 101.47 and 124.06.

## What it does not show

- The CPU time of a browser. This library convolves a reverb in small pieces, a browser in growing ones. How the rest compares is not known.
- The last of the treble: saws and squares of the library fall off by 1 dB at 8 kHz and 3 dB at 16 kHz against the partials a browser plays, and what they add between the partials lies 31 to 44 dB under them. A browser sounds a little brighter and cleaner.
- How it sounds on a phone or in headphones, and whether it is any good. Listen.
