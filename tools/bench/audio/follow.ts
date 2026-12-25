/** A piece that follows the race (Score.follows) over a race of two minutes, cut together from a longer one: as it follows, and as a plain loop beside it. See README.md. */
import assert from 'node:assert/strict';
import { raceMood } from '../../../src/audio/musicRace';
import { STEPS_PER_BAR, type RaceMood, type Score } from '../../../src/audio/musicScore';
import { average, loudness, spectra, toDb, width } from './meter';
import { picture } from './picture';
import { digits as f, driving, inDir, listen, part, save, score, slug, START, type Listening } from './piece';
import { drive, type Moment } from './race';

assert(score.follows, `${score.title} does not follow the race`);

/** the car that is listened to: tenth on the grid */
const LISTENER = 9;
/** how long each mood is heard, in this order */
const SECONDS = { alone: 25, fight: 25, neutral: 25, lastLaps: 28, finish: 15 };
const MOODS = Object.keys(SECONDS) as RaceMood[];

/** Of each mood the first stretch that lasts so long; of the last laps the end. */
const stretches: Partial<Record<RaceMood, Moment[]>> = {};
{
  let mood: RaceMood | undefined, now: Moment[] = [];
  for (const { time, world, keep } of drive({ layoutId: 'interlagos', laps: 6, seed: 14, safetyCarAt: 175 })) {
    const next = raceMood(world, LISTENER, mood);
    if (next !== mood) now = [];
    mood = next;
    if (!mood || (stretches[mood] && mood !== 'lastLaps')) continue;
    now.push(keep());
    if (now.length > SECONDS[mood] * 60) now.shift();
    if (now.length === SECONDS[mood] * 60) stretches[mood] = now;
    if (stretches.finish || time > 900) break;
  }
}
const race = MOODS.flatMap((mood) => {
  assert(stretches[mood], `In this race car ${LISTENER} has no ${SECONDS[mood]} s of '${mood}' in a row: take another car or seed`);
  return stretches[mood]!;
});
const seconds = race.length / 60;

/** when the race changes, by what the player makes of it */
const said: { mood: RaceMood | undefined; at: number }[] = [];
race.forEach(({ world }, n) => {
  const mood = raceMood(world, LISTENER, said.at(-1)?.mood);
  if (!n || mood !== said.at(-1)!.mood) said.push({ mood, at: n / 60 });
});

/** when the parts change */
const changes: { mood: RaceMood | undefined; at: number }[] = [];
let steps = 0;
const watched: Score = {
  ...score,
  // the first bar, as in driving()
  at(step, mood = said[0]!.mood, since) {
    if (!steps || mood !== changes.at(-1)!.mood) {
      assert(step % STEPS_PER_BAR === 0, 'The parts change within a bar');
      changes.push({ mood, at: START + steps * score.stepSeconds });
    }
    steps++;
    return score.at(step, mood, since);
  },
};

const inRace = driving(race, LISTENER);
/** the music alone, at its level in the menus */
const alone: Listening = { frame: (audio, n) => { if (race[n]) audio.followRace(race[n].world, LISTENER); } };
const heard = await listen(seconds, { piece: watched, ...alone });
save(`${slug}-follows`, heard);
picture(inDir(`${slug}-follows.png`), heard.channels, changes.map(({ at }) => at));
save(`${slug}-loop`, await listen(seconds));
save(`${slug}-follows-in-race`, await listen(seconds, inRace));
save(`${slug}-loop-in-race`, await listen(seconds, driving(race, LISTENER, false)));

console.log(`${score.title} follows car ${LISTENER} for ${f(seconds)} s; a bar lasts ${f(STEPS_PER_BAR * score.stepSeconds, 2)} s`);
console.log('  parts of      from   after the race    LUFS   <125 Hz  -1.6 kHz    above   width (dB)');
changes.forEach(({ mood, at }, i) => {
  const sound = part(heard.channels, at, changes[i + 1]?.at ?? seconds), bands = average(spectra(sound));
  const share = (from: number, to?: number): number => toDb(bands.slice(from, to).reduce((a, b) => a + b, 0) / bands.reduce((a, b) => a + b, 0));
  const cause = said.filter((s) => s.mood === mood && s.at <= at).at(-1);
  console.log(`  ${String(mood).padEnd(10)} ${f(at).padStart(6)} s ${cause ? f(at - cause.at).padStart(12) : ' '.repeat(12)} s ${[loudness(sound).integrated, share(0, 5), share(5, 16), share(16), width(sound)].map((x) => f(x).padStart(8)).join(' ')}`);
});
process.exit(0);
