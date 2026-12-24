import type { Sky } from '../daylight';

/** A new panorama is spread over this many sixtieths of a second, so that no frame takes long, and blended in for these seconds. */
export const STRIPS = 128;
const BLEND = 2.5;
const cosine = (degrees: number) => Math.cos(degrees * Math.PI / 180);
/** A panorama is stale after this change of cover, this turn of the light or this many seconds of wind. */
const STALE = { cover: .04, turn: cosine(1.5), wind: 150 };
/** Across a cut it may stay for a wider turn: the sun is still in the patch of sky kept clear for it. */
const CUT = { cover: .04, turn: cosine(4) };
/** No weather and no sunset changes the cover or the night this much from one frame to the next. The showroom's switches do. */
const SWITCH = .1;

export interface Painted extends Pick<Sky, 'light' | 'cover' | 'overcast' | 'clouds'> {
  /** how long the wind had blown, in seconds */
  wind: number;
}

/**
 * Two panoramas of the clouds: one is shown while the other is painted. This decides which is which and what to paint in a
 * frame. Weather and light only ever drift into the picture, however long a frame takes. The whole sky is painted at once
 * only where the picture is cut anyway and the old one no longer fits.
 */
export function createPanoramas() {
  const painted: Painted[] = [];
  let shown = 0, strip = -1, blend = 0, wind = 0;
  let last: { time: number; cover: number; night: number } | undefined;

  return {
    painted,
    /**
     * Call once per frame. Paint the columns from `first` on, as shares of the width, into panorama `map` as `painted[map]`
     * says. `turnover` is the share of the second panorama, `ages` the seconds of wind since each was painted, `fresh`
     * whether the one on show is a new one.
     */
    next({ light, cover, overcast, clouds, night }: Pick<Sky, 'light' | 'cover' | 'overcast' | 'clouds' | 'night'>, time: number, dt: number, seek: boolean) {
      const cut = !last || seek || Math.abs(cover - last.cover) > SWITCH || Math.abs(night - last.night) > SWITCH;
      // The clouds stay where they are across a seek. Nobody can tell, and dragging the replay bar needs no new ones.
      wind = !last ? time : seek ? wind : wind + time - last.time;
      last = { time, cover, night };
      const now: Painted = { light, cover, overcast, clouds, wind };
      const beyond = ({ light: was, cover: before }: Painted, limit: { cover: number; turn: number }) =>
        Math.abs(cover - before) > limit.cover || light[0] * was[0] + light[1] * was[1] + light[2] * was[2] < limit.turn;
      let fresh = false, stroke: { map: number; first: number; columns: number } | undefined;
      if (cut) {
        if (blend) { shown = 1 - shown; blend = 0; fresh = true; }
        strip = -1;
        if (!painted[shown] || beyond(painted[shown], CUT)) {
          painted[shown] = now;
          fresh = true;
          stroke = { map: shown, first: 0, columns: 1 };
        }
      }
      const other = 1 - shown;
      if (strip < 0 && !blend && (beyond(painted[shown], STALE) || wind - painted[shown].wind > STALE.wind)) {
        painted[other] = now;
        strip = 0;
      }
      if (strip >= 0) {
        // Slow frames and fast replays paint more at a time, or the clouds would fall behind the weather.
        const strips = Math.min(STRIPS - strip, Math.max(1, Math.round(dt * 60)));
        stroke = { map: other, first: strip / STRIPS, columns: strips / STRIPS };
        strip += strips;
        if (strip === STRIPS) { strip = -1; blend = 1e-6; }
      } else if (blend) {
        blend += dt / BLEND;
        if (blend >= 1) { shown = other; blend = 0; fresh = true; }
      }
      const age = (map: number) => wind - (painted[map] ?? painted[shown]).wind;
      return { stroke, fresh, turnover: shown ? 1 - blend : blend, ages: [age(0), age(1)] as const };
    },
  };
}
