/** Something that happened, and until when it lasts. */
interface Event { born: number; until: number }

/** The clock went back: what came later has not happened, and what ended later still lasts. */
export function undo<T extends Event>(log: T[], time: number) {
  while (log.length && log.at(-1)!.born >= time) log.pop();
  for (const entry of log) if (entry.until >= time) entry.until = Infinity;
}
/** Drops from the front what ended before `time`. `ends`: when an entry is over at the latest. */
export function prune<T extends Event>(log: T[], time: number, ends: (entry: T) => number) {
  const old = (entry: T) => Math.min(entry.until, ends(entry)) < time;
  if (log.length < 64 || !old(log[0])) return;
  const kept = log.findIndex(entry => !old(entry));
  log.splice(0, kept < 0 ? log.length : kept);
}
