import type { Biome, BuiltTrack } from '../../core/types';
import { isSupernova2025 } from '../../data/championship2025';
import { getLayout, hasLayout, REAL_TRACK_DEFS } from '../../data/tracks';
import { buildTrack } from '../../track/build';
import { smoothClosed } from '../../track/signal';
import { sampleClosedSpline } from '../../track/spline';
import routes from './routes.json';

// routes.json: Tomislav Bacinger (MIT, public/supernova-circuits-LICENSE.txt) + NASA SRTM via OpenTopoData.
type Survey = readonly [id: string, source: keyof typeof routes, name: string, biome: Biome, width: number, street?: boolean];
export const extras = [
  ['melbourne', 'au-1953', '墨爾本・亞伯公園', 'temperate', 13, true],
  ['jeddah', 'sa-2021', '吉達濱海市街賽道', 'coastal', 13, true],
  ['miami', 'us-2022', '邁阿密國際賽車場', 'tropical', 13, true],
  ['montreal', 'ca-1978', '蒙特婁・維倫紐夫', 'temperate', 12],
  ['barcelona', 'es-1991', '巴塞隆納・加泰隆尼亞', 'temperate', 13],
  ['spielberg', 'at-1969', '斯皮爾堡・紅牛賽道', 'temperate', 13],
  ['hungaroring', 'hu-1986', '匈牙利賽道', 'temperate', 12],
  ['zandvoort', 'nl-1948', '贊德沃特賽道', 'coastal', 12],
  ['madrid', 'es-2026', '馬德里市街賽道', 'city', 12, true],
  ['baku', 'az-2016', '巴庫市街賽道', 'city', 11, true],
  ['mexico-city', 'mx-1962', '墨西哥城・羅德里格斯兄弟', 'temperate', 13],
  ['lusail', 'qa-2004', '路沙爾國際賽道', 'desert', 14],
  ['imola', 'it-1953', '伊莫拉賽道', 'temperate', 12],
  ['paul-ricard', 'fr-1969', '保羅里卡賽道', 'coastal', 14],
  ['hockenheim', 'de-1932', '霍肯海姆賽道', 'temperate', 13],
  ['sochi', 'ru-2014', '索契賽道', 'city', 13, true],
  ['nurburgring', 'de-1927', '紐柏林 GP 賽道', 'temperate', 13],
  ['portimao', 'pt-2008', '波爾蒂芒・阿爾加維', 'coastal', 14],
  ['mugello', 'it-1914', '穆傑羅賽道', 'temperate', 14],
  ['istanbul', 'tr-2005', '伊斯坦堡公園', 'temperate', 14],
  ['magny-cours', 'fr-1960', '馬尼庫爾賽道', 'temperate', 12],
  ['estoril', 'pt-1972', '埃斯托里爾賽道', 'coastal', 13],
  ['jacarepagua', 'br-1977', '里約・雅卡雷帕瓜', 'tropical', 13],
  ['indianapolis', 'us-1909', '印第安納波利斯 GP 賽道', 'temperate', 14],
  ['buenos-aires', 'ar-1952', '布宜諾斯艾利斯賽道', 'temperate', 13],
  ['kyalami', 'za-1961', '凱亞拉米賽道', 'temperate', 13],
  ['watkins-glen', 'us-1956', '沃特金斯峽谷賽道', 'autumn', 12],
] as const satisfies readonly Survey[];

export type SurveyId = typeof extras[number][0];

const calendar = ['melbourne', 'shanghai', 'suzuka', 'bahrain', 'jeddah', 'miami', 'montreal', 'monaco', 'barcelona',
  'spielberg', 'silverstone', 'spa', 'hungaroring', 'zandvoort', 'monza', 'madrid', 'baku', 'singapore',
  'cota', 'mexico-city', 'interlagos', 'las-vegas', 'lusail', 'yas-marina', 'imola'];
const entries = [...REAL_TRACK_DEFS.map(({ id, name }) => ({ id, name })), ...extras.map(([id, , name]) => ({ id, name }))];
export const circuits = [...calendar, ...entries.map(e => e.id).filter(id => !calendar.includes(id))].map(id => {
  const entry = entries.find(e => e.id === id);
  if (!entry) throw Error(`Unknown circuit ${id}`);
  return { ...entry, classic: !calendar.includes(id) };
});

function fromSurvey([id, source, name, biome, width, street]: typeof extras[number]) {
  const { xy, h } = routes[source];
  const raw = Array.from({ length: xy.length / 2 }, (_, i) => ({ x: xy[2 * i] / 100, z: xy[2 * i + 1] / 100, y: 0, width }));
  const line = sampleClosedSpline(raw, 2);
  const x = smoothClosed(line.px, 4, 3), z = smoothClosed(line.pz, 4, 3);
  // SRTM also sees roofs and trees. Smooth at a different scale to the surveyed centre line.
  const elevation = smoothClosed(h, 1, 2);
  const relief = street && id !== 'baku' && id !== 'madrid' ? .25 : 1;
  const count = Math.round(line.count / 3);
  const points = Array.from({ length: count }, (_, k) => {
    const i = Math.round(k * line.count / count);
    const u = i * h.length / line.count, j = Math.floor(u);
    const y = elevation[j] + (u - j) * (elevation[(j + 1) % h.length] - elevation[j]);
    // The opposing centre lines on Baku's divided boulevard come within 9.33 m of each other.
    const f = k / count;
    const divided = id === 'baku' && ((f > .331 && f < .407) || (f > .754 && f < .831));
    return { x: x[i], z: z[i], y: (y - elevation[0]) * relief, width: divided ? 7.6 : width };
  });
  return { id, name, biome, width, points, street: street ?? false };
}

export function surveyGeometries() {
  return extras.map(fromSurvey);
}

export function buildLayout(id: string): BuiltTrack {
  if (isSupernova2025() && hasLayout(id)) return getLayout(id);
  const original = REAL_TRACK_DEFS.find(d => d.id === id);
  if (original) return buildTrack(original);
  const survey = extras.find(([key]) => key === id);
  if (!survey) throw Error(`未知賽道：${id}`);
  // Standalone practice retains its original one-lap defaults outside the shared game.
  return buildTrack({ ...fromSurvey(survey), location: survey[2], country: survey[1].slice(0, 2).toUpperCase(),
    timeOfDay: 'day', fullLaps: 1, sectors: [1 / 3, 2 / 3], drsZones: [],
    pit: { side: 'right', entry: .952, exit: .048, box: .99 }, description: '公開中心線與 SRTM 估算高程' });
}
