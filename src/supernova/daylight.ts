/**
 * Where and when a race takes place: sun and moon over the real circuit, the weather, and how bright the camera sees it all.
 * render/layers/atmosphere.ts turns one Sky per frame into light, sky and haze. Directions are in race space: x east, z south.
 */
import type { TimeOfDay, WeatherKind } from '../core/types';

type Vec3 = [x: number, y: number, z: number];

/** Latitude, longitude, hours ahead of UTC on race day, metres above the sea, how far one sees on a clear day (km),
 * light of the city around it 0..1, race day (month, day), local start. Dates: the 2023 season, else the last race held there. */
type Site = [lat: number, lon: number, utc: number, altitude: number, visibility: number, city: number, month: number, day: number, start: number];

const SITES: Record<string, Site> = {
  melbourne: [-37.85, 144.97, 10, 5, 60, .8, 4, 2, 15],
  shanghai: [31.34, 121.22, 8, 5, 25, .7, 4, 21, 15],
  suzuka: [34.84, 136.53, 9, 45, 45, .3, 9, 24, 14],
  bahrain: [26.03, 50.51, 3, 5, 25, .5, 3, 5, 18],
  jeddah: [21.64, 39.1, 3, 5, 25, .8, 3, 19, 20],
  miami: [25.96, -80.24, -4, 2, 45, .9, 5, 7, 15.5],
  montreal: [45.51, -73.53, -4, 15, 50, .9, 6, 18, 14],
  monaco: [43.74, 7.43, 2, 30, 55, .7, 5, 28, 15],
  barcelona: [41.57, 2.26, 2, 120, 50, .6, 6, 4, 15],
  spielberg: [47.22, 14.76, 2, 680, 80, .1, 7, 2, 15],
  silverstone: [52.07, -1.02, 1, 150, 55, .2, 7, 9, 15],
  spa: [50.44, 5.97, 2, 410, 60, .1, 7, 30, 15],
  hungaroring: [47.58, 19.25, 2, 235, 50, .4, 7, 23, 15],
  zandvoort: [52.39, 4.55, 2, 8, 50, .4, 8, 27, 15],
  monza: [45.62, 9.29, 2, 180, 40, .6, 9, 3, 15],
  madrid: [40.47, -3.62, 2, 640, 70, .8, 9, 13, 15],
  baku: [40.37, 49.84, 4, -20, 40, .9, 4, 30, 15],
  singapore: [1.29, 103.86, 8, 5, 25, 1, 9, 17, 20],
  cota: [30.13, -97.63, -5, 155, 60, .3, 10, 22, 14],
  'mexico-city': [19.4, -99.09, -6, 2235, 35, .9, 10, 29, 14],
  interlagos: [-23.7, -46.7, -3, 780, 45, .8, 11, 5, 14],
  'las-vegas': [36.12, -115.17, -8, 620, 80, 1, 11, 18, 22],
  lusail: [25.49, 51.45, 3, 8, 25, .5, 10, 8, 20],
  'yas-marina': [24.47, 54.61, 4, 3, 30, .6, 11, 26, 17],
  imola: [44.34, 11.71, 2, 45, 45, .3, 5, 19, 15],
  sepang: [2.76, 101.74, 8, 25, 30, .3, 10, 1, 15],
  'paul-ricard': [43.25, 5.79, 2, 420, 75, .1, 7, 24, 15],
  hockenheim: [49.33, 8.57, 2, 103, 50, .3, 7, 28, 15],
  sochi: [43.41, 39.96, 3, 5, 50, .5, 9, 26, 14],
  nurburgring: [50.33, 6.94, 2, 610, 60, .1, 10, 11, 14],
  portimao: [37.23, -8.63, 1, 90, 75, .1, 5, 2, 15],
  mugello: [44, 11.37, 2, 280, 55, .1, 9, 13, 15],
  istanbul: [40.96, 29.41, 3, 120, 45, .5, 10, 10, 15],
  'magny-cours': [46.86, 3.16, 2, 230, 55, .1, 6, 22, 14],
  estoril: [38.75, -9.39, 1, 90, 65, .4, 9, 22, 14],
  jacarepagua: [-22.98, -43.39, -3, 5, 45, .7, 3, 26, 13],
  indianapolis: [39.79, -86.23, -4, 220, 50, .6, 6, 17, 13],
  'buenos-aires': [-34.69, -58.46, -3, 10, 50, .8, 4, 12, 14],
  kyalami: [-26, 28.07, 2, 1530, 65, .5, 3, 14, 14],
  'watkins-glen': [42.34, -76.92, -4, 470, 60, .1, 10, 5, 14],
};
/** Circuits that exist only in the game: a temperate country in early summer. */
const ANYWHERE: Site = [45, 15, 2, 100, 50, .3, 6, 10, 15];
export const siteOf = (circuit: string) => SITES[circuit] ?? ANYWHERE;

const RAD = Math.PI / 180;
const clamp = (x: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
const smooth = (lo: number, hi: number, x: number) => { const t = clamp((x - lo) / (hi - lo)); return t * t * (3 - 2 * t); };

/** Towards a body of this declination at this hour angle (radians, 0 in the south, positive west). */
function direction(lat: number, declination: number, hourAngle: number): Vec3 {
  const up = Math.sin(lat) * Math.sin(declination) + Math.cos(lat) * Math.cos(declination) * Math.cos(hourAngle);
  const north = Math.cos(lat) * Math.sin(declination) - Math.sin(lat) * Math.cos(declination) * Math.cos(hourAngle);
  return [-Math.cos(declination) * Math.sin(hourAngle), up, -north];
}

/** Sun and moon at a local clock hour (24 and more is the next day). NOAA's short solar formula, good to about 0.3 degrees. */
export function heavens([lat, lon, utc, , , , month, day]: Site, hour: number): { sun: Vec3; moon: Vec3 } {
  const g = 2 * Math.PI / 365 * (Date.UTC(2023, month - 1, day) / 864e5 - Date.UTC(2023, 0, 1) / 864e5 + (hour - utc - 12) / 24);
  const equation = 229.18 * (.000075 + .001868 * Math.cos(g) - .032077 * Math.sin(g) - .014615 * Math.cos(2 * g) - .040849 * Math.sin(2 * g));
  const declination = .006918 - .399912 * Math.cos(g) + .070257 * Math.sin(g) - .006758 * Math.cos(2 * g) + .000907 * Math.sin(2 * g)
    - .002697 * Math.cos(3 * g) + .00148 * Math.sin(3 * g);
  const hourAngle = ((hour - utc) * 15 + lon + equation / 4 - 180) * RAD;
  // Not the moon of that date: always a gibbous one, nine and a half hours behind the sun, up whenever it is dark.
  return { sun: direction(lat * RAD, declination, hourAngle), moon: direction(lat * RAD, -declination, hourAngle - 142 * RAD) };
}
/** Degrees above the horizon as seen through the air, which lifts a setting sun by half a degree (Saemundsson; NOAA below the horizon). */
export function elevation([, y]: Vec3) {
  const e = Math.asin(clamp(y, -1)) / RAD;
  return e + (e > -.575 ? .017 / Math.tan((e + 10.3 / (e + 5.11)) * RAD) : -.00577 / Math.tan(e * RAD));
}

/** Does the sun set within the two hours that a race may last? A circuit whose own race sees that has floodlights: it races at night. */
export const getsDark = (site: Site, hour = site[8]) => elevation(heavens(site, hour + 2).sun) < 0;

const DUSK = 5, DARK = -14;
/** The local hour a session starts: the real start where the light fits, otherwise the afternoon, a low sun, or full night. */
export function startHour(site: Site, time: TimeOfDay): number {
  const start = site[8], height = (hour: number) => elevation(heavens(site, hour).sun);
  if (time === 'day') return height(start) > 20 ? start : 14;
  if (time === 'night' && height(start) < DARK) return start;
  const goal = time === 'dusk' ? DUSK : DARK;
  let hour = 14;
  // In a northern summer it may never get as dark as asked for: stop where the sun turns.
  while (hour < 28 && height(hour) > goal && !(hour > 20 && height(hour + .05) > height(hour))) hour += .05;
  return hour;
}

/**
 * By the height of the sun, in degrees: daylight on open ground under a clear sky (kilolux), and how much of that a camera
 * reckons with. A low sun shines into the lens and on every wall, while the road gets little of it.
 */
const DAYLIGHT = [[-18, 6e-7, 1], [-12, 8e-6, 1], [-6, 3.4e-3, 1], [-4, .025, 1.25], [-2, .13, 2.2], [0, .6, 3.2], [2, 2.5, 3.3], [5, 6, 3.3],
  [10, 14, 2.7], [20, 34, 1.75], [40, 74, 1.1], [60, 104, 1], [90, 122, 1]];
function daylight(degrees: number) {
  const high = DAYLIGHT.findIndex(([e]) => e >= degrees), i = high < 0 ? DAYLIGHT.length - 1 : Math.max(1, high);
  const [e0, l0, m0] = DAYLIGHT[i - 1], [e1, l1, m1] = DAYLIGHT[i], t = clamp((degrees - e0) / (e1 - e0));
  return { ground: l0 * (l1 / l0) ** t, metered: m0 + (m1 - m0) * t };
}
/** What the floodlights of a circuit lay on the track (kilolux), and the sun's light above the air. */
const FLOODLIGHT = 1.4, SOLAR = 128;
/** The same light in scene units: LAMP_LIGHT in wgsl/lamps.wgsl. */
const LAMPLIGHT = 2.6;
/** Daylight on open ground in scene units, where 1 is a white wall in the sun, before the camera follows a darker hour. */
const BRIGHT = 5.4;

/** Height of the sun (degrees) at which the moon takes over: 2.4 km up, among the clouds, it sets at -1.85. */
const MOONRISE = -1.9;
/** A light nearer to the horizon than this (sine) would smear shadows over kilometres. */
const LOWEST = .06;

export interface Weather { cover: number; rain: number; wet: number }
/** How much of the sky a kind of weather covers with cloud. */
export const COVER: Record<WeatherKind, number> = { clear: .3, overcast: .88, lightRain: .95, heavyRain: 1 };

/** One moment above a circuit. Light is in scene units: the camera's exposure for the hour is already in it. */
export interface Sky {
  /** towards the sun, the moon, and whichever of the two casts the shadows */
  sun: Vec3; moon: Vec3; light: Vec3;
  /** how far the floodlights outshine what the sky gives: 0 by day, 1 at night */
  night: number;
  /** the sun's light above the air, and the moon's */
  solar: number; lunar: number;
  /** light of streets and floodlights in the haze, seen towards the horizon */
  glow: Vec3;
  /** share of the sky under cloud; from there to a closed deck, which hides the sun; the radiance under that deck */
  cover: number; overcast: number; deck: number;
  /** which clouds they are, see cloudsOver() */
  clouds: Clouds;
  /** metres above the sea; scattering by haze and by rain, per kilometre */
  altitude: number; haze: number; mist: number;
  /** scene units for each 1000 lux on a surface, or 1000 cd/m2 */
  candela: number;
  /** mean brightness of a well exposed picture: what the chase camera sees at this hour, so that it needs no correction */
  key: number;
  /** what the operator multiplies red, green and blue with: set on white in the afternoon sun and left there, so that evenings turn golden;
   * on the grey light of a closed sky, which is bluer; nothing under floodlights, which are made for the cameras */
  balance: Vec3;
}

/** The clouds over a circuit at an hour, for wgsl/clouds.wgsl. */
export interface Clouds {
  /** which part of the endless field of clouds stands over the circuit (km), and how far they have changed their shapes */
  place: [x: number, z: number]; age: number;
  /** more or less of them than the weather says; how high they tower; how much of the sky the thin ice clouds above them veil: 0..1 */
  more: number; heaps: number; veil: number;
}
/** A share of the numbers from 0 to 1 for a place on the map: the same for every race there. */
const luck = ([lat, lon]: Site, n: number) => { const x = Math.sin(lat * 12.9898 + lon * 78.233 + n * 37.719) * 43758.5453; return x - Math.floor(x); };
/**
 * No two circuits share a sky, and it changes over the day. Heaps grow with the warmth of the ground: highest in the afternoon, flat in
 * the morning and after sunset, and where the air is dry there are few of them under streaks of ice. My estimates, not measured.
 */
export function cloudsOver(site: Site, hour: number): Clouds {
  const [lat, , , , visibility] = site, dry = smooth(33, 25, visibility) * smooth(12, 20, Math.abs(lat)), warm = smooth(9, 14, hour % 24) * smooth(21, 16.5, hour % 24);
  return {
    place: [400 * luck(site, 1), 400 * luck(site, 2)], age: hour * .043,
    more: .14 * (luck(site, 3) - .5) - .07 * dry, heaps: .42 + .3 * luck(site, 4) + .28 * warm, veil: clamp(.15 + .75 * luck(site, 5) + .25 * dry - .15 * warm),
  };
}

/** `hour` is the local clock. */
export function skyAt(site: Site, hour: number, { cover, rain, wet }: Weather): Sky {
  const { sun, moon } = heavens(site, hour), [, , , altitude, visibility, city] = site;
  const height = elevation(sun);
  // Lift the sun by the refraction, so that it sets when it is seen to set.
  const flat = Math.hypot(sun[0], sun[2]) || 1, e = height * RAD;
  sun[0] *= Math.cos(e) / flat; sun[2] *= Math.cos(e) / flat; sun[1] = Math.sin(e);
  const overcast = smooth(.6, .9, cover);
  const { ground: clear, metered } = daylight(height), below = clear * (1 - overcast * (.8 + .12 * rain));
  const day = below / (below + FLOODLIGHT);
  const seen = BRIGHT / metered ** (1 - overcast) * day ** .75 * (1 - .4 * rain);
  const dark = smooth(.45, .03, day);
  const lit = city * (1 + .7 * overcast), sunny = (1 - dark) * (1 - overcast), grey = (1 - dark) * overcast * (1 - rain);
  // Faint beside a track under floodlights: photographs of wet streets, exposed far longer than a race, have the sky at sRGB 13 to 29.
  const haze = dark * (.3 + .2 * overcast);
  // The moon takes over when the sun has left even the clouds, and shines up from nothing: at the change neither lights anything.
  const light = height > MOONRISE ? sun : moon, moonlight = smooth(MOONRISE, -5, height);
  return {
    sun, moon, light: light[1] > LOWEST ? light : normalized([light[0], LOWEST, light[2]]),
    night: clamp((.94 - day) / .94),
    solar: seen * SOLAR / clear, lunar: .34 * dark * moonlight * (1 - .75 * overcast),
    glow: [haze * (.007 + .062 * lit), haze * (.0075 + .048 * lit), haze * (.011 + .036 * lit)],
    cover, overcast, deck: overcast * (seen / Math.PI + .02 * dark), clouds: cloudsOver(site, hour),
    altitude, haze: 3.912 / (visibility * (1 - .5 * overcast)) - .0136,
    mist: 2.5 * rain ** 1.7 + .05 * wet,
    candela: Math.min(seen / below, LAMPLIGHT / FLOODLIGHT),
    key: (.145 + (.12 - .145) * dark) * (1 + .3 * overcast - .55 * rain),
    balance: [1 - .055 * sunny + .04 * grey, 1, 1 + .07 * sunny - .04 * grey],
  };
}
function normalized([x, y, z]: Vec3): Vec3 {
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
}

/** The showroom and the test drive know only day or night, dry or wet. */
export const plainSky = (night: boolean, wet: boolean): Sky =>
  skyAt(ANYWHERE, startHour(ANYWHERE, night ? 'night' : 'day'), { cover: wet ? COVER.lightRain : COVER.clear, rain: 0, wet: +wet });
