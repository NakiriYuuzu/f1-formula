export const STRAIGHT = 360;
export const RADIUS = 76;
export const HALF_LAP = STRAIGHT + Math.PI * RADIUS;
export const HALF_WIDTH = 7.5;
export const BLOCK = 3;
export const KERB_WIDTH = 1.5;
export const BEVEL = 0.5;

// The outside strip starts 60 m before turn-in and runs out 54 m after the turn.
// Each end tapers over one paint block; across the strip both shoulders are bevelled.
export function kerbHeight(s: number, lateral: number): number {
  const d = Math.abs(lateral) - HALF_WIDTH;
  if (d <= 0 || d >= KERB_WIDTH) return 0;
  const phase = s % HALF_LAP;
  const along = phase < STRAIGHT / 2 ? phase + HALF_LAP : phase;
  const entry = STRAIGHT - (lateral > 0 ? 60 : 12);
  const exit = HALF_LAP + (lateral > 0 ? 54 : 12);
  return 0.06 * Math.max(0, Math.min(1, d / BEVEL, (KERB_WIDTH - d) / BEVEL,
    (along - entry) / BLOCK, (exit - along) / BLOCK));
}
