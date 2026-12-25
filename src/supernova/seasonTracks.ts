import type { RealCircuitInfo, TrackDef } from '../core/types';
import { SEASON_CIRCUITS } from '../data/filmSeason';
import { getTrackDef, hasLayout, REAL_TRACK_DEFS, setRealTrackDefs } from '../data/tracks';
import { smoothClosed } from '../track/signal';
import { sampleClosedSpline } from '../track/spline';
import { circuits, surveyGeometries, type SurveyId } from './circuit/catalog';

// Venue lengths and first seasons: formula1.com/en/racing/2025/<event>/circuit.
// Timing and DRS are game approximations on the imported lines, not FIA survey coordinates.
// Non-calendar venues use the same race rules, including DRS on historic straights.
type Venue = Pick<RealCircuitInfo, 'length' | 'turns' | 'direction' | 'firstGrandPrix'> & {
  country: string;
  location: string;
  name?: string;
  timeOfDay?: TrackDef['timeOfDay'];
  sectors: TrackDef['sectors'];
  pit: [side: TrackDef['pit']['side'], metresBeforeLine: number, metresAfterLine: number];
  drs: [detection: number, activation: number, end: number][];
  description: string;
};

const venues: Record<SurveyId, Venue> = {
  melbourne: {
    name: '墨爾本・亞伯公園賽道', country: '澳洲', location: '墨爾本', length: 5278, turns: 14, direction: 'clockwise', firstGrandPrix: 1996,
    sectors: [.32, .65], pit: ['right', 345, 250], drs: [[.075, .10, .187], [.342, .39, .61], [.625, .665, .755], [.87, .93, .047]],
    description: '環繞亞伯公園湖的市街賽道，湖畔高速彎接上四段 DRS 直線。',
  },
  jeddah: {
    country: '沙烏地阿拉伯', location: '吉達', length: 6174, turns: 27, direction: 'anticlockwise', firstGrandPrix: 2021, timeOfDay: 'night',
    sectors: [.33, .66], pit: ['left', 350, 295], drs: [[.49, .535, .596], [.713, .744, .879], [.902, .925, .055]],
    description: '紅海沿岸的夜間街道賽，高速連彎之後是髮夾彎與終點直線。',
  },
  miami: {
    country: '美國', location: '邁阿密花園', length: 5412, turns: 19, direction: 'anticlockwise', firstGrandPrix: 2022,
    sectors: [.30, .66], pit: ['right', 194, 194], drs: [[.265, .32, .532], [.597, .66, .858], [.90, .977, .028]],
    description: '繞行體育場與碼頭，低速減速彎的出彎速度決定長直線上的攻防。',
  },
  imola: {
    name: '伊莫拉・恩佐與迪諾法拉利賽道', country: '義大利', location: '伊莫拉', length: 4909, turns: 19, direction: 'anticlockwise', firstGrandPrix: 1980,
    sectors: [.30, .64], pit: ['left', 235, 220], drs: [[.86, .92, .124]],
    description: '逆時針穿過起伏的林地，終點直線通往坦布雷洛減速彎。',
  },
  barcelona: {
    name: '巴塞隆納・加泰隆尼亞賽道', country: '西班牙', location: '蒙特梅洛', length: 4657, turns: 14, direction: 'clockwise', firstGrandPrix: 1991,
    sectors: [.33, .70], pit: ['right', 285, 420], drs: [[.57, .618, .705], [.835, .927, .132]],
    description: '最後兩個高速右彎接上大直線，考驗前輪抓地力。',
  },
  montreal: {
    name: '蒙特婁・吉爾維倫紐夫賽道', country: '加拿大', location: '蒙特婁', length: 4361, turns: 14, direction: 'clockwise', firstGrandPrix: 1978,
    sectors: [.27, .65], pit: ['right', 135, 314], drs: [[.32, .37, .48], [.625, .70, .919], [.94, .969, .088]],
    description: '聖母島上的長直線與重煞車區交替，最後的減速彎緊貼冠軍牆。',
  },
  spielberg: {
    country: '奧地利', location: '斯皮爾堡', length: 4326, turns: 10, direction: 'clockwise', firstGrandPrix: 1970,
    sectors: [.24, .67], pit: ['right', 295, 230], drs: [[.063, .10, .273], [.286, .319, .46], [.84, .922, .061]],
    description: '短圈山地賽道，前半圈沿坡道加速，後半圈連續下坡。',
  },
  hungaroring: {
    country: '匈牙利', location: '莫焦羅德', length: 4381, turns: 14, direction: 'clockwise', firstGrandPrix: 1986,
    sectors: [.33, .71], pit: ['right', 330, 225], drs: [[.074, .109, .187], [.84, .935, .065]],
    description: '山谷中的連續中低速彎，主直線末端是主要超車點。',
  },
  zandvoort: {
    country: '荷蘭', location: '贊德沃特', length: 4259, turns: 14, direction: 'clockwise', firstGrandPrix: 1952,
    sectors: [.31, .69], pit: ['left', 240, 190], drs: [[.56, .63, .72], [.853, .923, .081]],
    description: '北海沙丘間的高低起伏與傾斜彎道，末彎通往塔贊彎。',
  },
  baku: {
    country: '亞塞拜然', location: '巴庫', length: 6003, turns: 20, direction: 'anticlockwise', firstGrandPrix: 2016,
    sectors: [.255, .635], pit: ['left', 470, 86], drs: [[.07, .105, .214], [.77, .836, .014]],
    description: '古城窄彎與裏海沿岸全油門路段形成對比，長直線末端重煞進入一號彎。',
  },
  'mexico-city': {
    name: '墨西哥城・羅德里格斯兄弟賽道', country: '墨西哥', location: '墨西哥城', length: 4304, turns: 17, direction: 'clockwise', firstGrandPrix: 1963,
    sectors: [.35, .74], pit: ['right', 110, 450], drs: [[.294, .32, .447], [.695, .724, .81], [.896, .972, .248]],
    description: '高海拔賽道，長直線通往連續彎，最後一段穿過棒球場看台。',
  },
  lusail: {
    country: '卡達', location: '路沙爾', length: 5419, turns: 16, direction: 'clockwise', firstGrandPrix: 2021, timeOfDay: 'night',
    sectors: [.32, .67], pit: ['right', 380, 310], drs: [[.848, .914, .069]],
    description: '泛光燈下的高速連彎，唯一的 DRS 區位於主直線。',
  },
  madrid: {
    country: '西班牙', location: '馬德里', length: 5474, turns: 22, direction: 'clockwise', firstGrandPrix: 2026,
    sectors: [.31, .66], pit: ['right', 290, 125], drs: [[.076, .108, .20], [.87, .94, .022]],
    description: '馬德里會展中心周邊的市街路線，2026 年加入賽曆。',
  },
  'paul-ricard': {
    country: '法國', location: '勒卡斯泰萊', length: 5842, turns: 15, direction: 'clockwise', firstGrandPrix: 1971,
    sectors: [.33, .64], pit: ['right', 300, 300], drs: [[.26, .33, .46], [.89, .945, .069]],
    description: '密斯特拉直線由減速彎分成兩段，後半圈以高速彎為主。',
  },
  hockenheim: {
    country: '德國', location: '霍肯海姆', length: 4574, turns: 17, direction: 'clockwise', firstGrandPrix: 1970,
    sectors: [.25, .68], pit: ['right', 190, 205], drs: [[.048, .078, .165], [.2, .24, .44], [.91, .956, .039]],
    description: '長弧形直線接髮夾彎，末段轉入體育場區。',
  },
  sochi: {
    country: '俄羅斯', location: '索契', length: 5848, turns: 18, direction: 'clockwise', firstGrandPrix: 2014,
    sectors: [.33, .69], pit: ['right', 245, 155], drs: [[.925, .008, .148], [.51, .554, .734]],
    description: '奧林匹克公園內的長左彎與直角彎群。',
  },
  nurburgring: {
    country: '德國', location: '紐堡', length: 5148, turns: 15, direction: 'clockwise', firstGrandPrix: 1951,
    sectors: [.28, .65], pit: ['right', 150, 330], drs: [[.614, .72, .85], [.9, .966, .105]],
    description: '艾菲爾山區的大獎賽路線，首段連續慢彎，後段長直線接減速彎。',
  },
  portimao: {
    country: '葡萄牙', location: '波爾蒂芒', length: 4653, turns: 15, direction: 'clockwise', firstGrandPrix: 2020,
    sectors: [.31, .67], pit: ['right', 345, 260], drs: [[.204, .236, .295], [.83, .94, .068]],
    description: '阿爾加維丘陵間的盲彎與下坡煞車區。',
  },
  mugello: {
    country: '義大利', location: '斯卡爾佩里亞', length: 5245, turns: 15, direction: 'clockwise', firstGrandPrix: 2020,
    sectors: [.32, .69], pit: ['right', 395, 340], drs: [[.84, .923, .115]],
    description: '托斯卡尼山區的高速左右彎，主直線末端接上坡右彎。',
  },
  istanbul: {
    country: '土耳其', location: '伊斯坦堡', length: 5338, turns: 14, direction: 'anticlockwise', firstGrandPrix: 2005,
    sectors: [.32, .65], pit: ['left', 285, 160], drs: [[.601, .666, .85], [.865, .94, .031]],
    description: '多個彎心組成的八號長左彎對輪胎負荷極大。',
  },
  'magny-cours': {
    country: '法國', location: '馬尼庫爾', length: 4411, turns: 17, direction: 'clockwise', firstGrandPrix: 1991,
    sectors: [.30, .68], pit: ['right', 191, 193], drs: [[.134, .205, .35]],
    description: '長右彎接上通往阿德萊德髮夾彎的後直線。',
  },
  estoril: {
    country: '葡萄牙', location: '埃斯托里爾', length: 4182, turns: 13, direction: 'clockwise', firstGrandPrix: 1984,
    sectors: [.29, .65], pit: ['right', 320, 275], drs: [[.798, .899, .083]],
    description: '大西洋沿岸的賽道，末段長右彎通往主直線。',
  },
  jacarepagua: {
    country: '巴西', location: '里約熱內盧', length: 5031, turns: 11, direction: 'anticlockwise', firstGrandPrix: 1978,
    sectors: [.34, .66], pit: ['left', 260, 205], drs: [[.31, .366, .55], [.892, .953, .072]],
    description: '里約潟湖旁的歷史賽道，平坦的長直線銜接大半徑彎道。',
  },
  indianapolis: {
    country: '美國', location: '印第安納波利斯', length: 4192, turns: 13, direction: 'clockwise', firstGrandPrix: 2000,
    sectors: [.32, .65], pit: ['right', 255, 380], drs: [[.835, .93, .139]],
    description: '內場技術路段與橢圓賽道傾斜彎組成的大獎賽路線。',
  },
  'buenos-aires': {
    country: '阿根廷', location: '布宜諾斯艾利斯', length: 4259, turns: 15, direction: 'clockwise', firstGrandPrix: 1953,
    sectors: [.30, .67], pit: ['right', 270, 245], drs: [[.86, .94, .063]],
    description: '阿根廷首都南側的技術型賽道，彎道密集。',
  },
  kyalami: {
    country: '南非', location: '米德蘭', length: 4529, turns: 16, direction: 'anticlockwise', firstGrandPrix: 1967,
    sectors: [.33, .65], pit: ['left', 203, 204], drs: [[.88, .964, .124]],
    description: '南非高原上的丘陵賽道，長直線後接連續變向。',
  },
  'watkins-glen': {
    country: '美國', location: '沃特金斯格倫', length: 5435, turns: 11, direction: 'clockwise', firstGrandPrix: 1961,
    sectors: [.31, .67], pit: ['right', 260, 245], drs: [[.137, .214, .41], [.889, .965, .045]],
    description: '紐約州的林間公路賽道，爬坡連彎接上後直線。',
  },
};

function racePoints({ id, points, width }: ReturnType<typeof surveyGeometries>[number], length: number) {
  // Leave space between Baku's two carriageways for the shared engine's 11 m road and barriers.
  if (id === 'baku') {
    points = points.map(({ x, z, y }, i) => {
      const f = i / points.length;
      const taper = (start: number, end: number) => Math.max(0, Math.min(1, (f - start) / .03, (end - f) / .03));
      const shift = 4 * (taper(.31, .425) - taper(.725, .86));
      return { x: x - .6 * shift, z: z - .8 * shift, y, width };
    });
  }
  // Remove a kink at Imola's timing line and straighten the Magny-Cours pit exit (6 m samples).
  if (id === 'imola') {
    const xs = smoothClosed(points.map(p => p.x), 5, 3), zs = smoothClosed(points.map(p => p.z), 5, 3);
    points = points.map((p, i) => i < 25 || i > points.length - 10 ? { ...p, x: xs[i], z: zs[i] } : p);
  }
  if (id === 'magny-cours') {
    const a = points[0], b = points[34];
    points = points.map((p, i) => i >= 34 ? p : { ...p, x: a.x + (b.x - a.x) * i / 34, z: a.z + (b.z - a.z) * i / 34 });
  }
  const scale = length / sampleClosedSpline(points, 2).length;
  return points.map(p => ({ ...p, x: p.x * scale, z: p.z * scale }));
}

/** Called once at boot, before the App starts. The standalone practice page keeps its own catalogue. */
export function installSeasonTracks(): void {
  if (circuits.every(({ id }) => hasLayout(id))) return;
  const calendarIds = new Set(SEASON_CIRCUITS.map(event => event.id));
  const defs = new Map(REAL_TRACK_DEFS.map(def => [def.id, def]));
  for (const geometry of surveyGeometries()) {
    const { id } = geometry;
    const { length, turns, firstGrandPrix, direction, country, location, name, timeOfDay, sectors, drs, pit, description } = venues[id];
    const [side, before, after] = pit;
    defs.set(id, {
      ...geometry, name: name ?? geometry.name, location, country, description, timeOfDay: timeOfDay ?? 'day',
      points: racePoints(geometry, length), fullLaps: Math.ceil(305000 / length), sectors,
      drsZones: drs.map(([detection, activation, end]) => ({ detection, activation, end })),
      pit: { side, entry: 1 - before / length, exit: after / length, box: (1 + (after - before) / (2 * length)) % 1 },
      real: { length, turns, direction, firstGrandPrix, source: '中心線：Tomislav Bacinger（MIT）；高程：NASA SRTM via OpenTopoData' },
    });
  }
  // The legacy pack merged the two short straights either side of turn 14.
  const singapore = getTrackDef('singapore');
  defs.set('singapore', { ...singapore, real: { ...singapore.real!, length: 4927 }, drsZones: [
    singapore.drsZones[0], { detection: .678, activation: .712, end: .744 },
    { detection: .746, activation: .768, end: .834 }, singapore.drsZones[2],
  ] });
  // Article 34.7 sets 80 km/h; the Race Director's Event Notes of 2023 amend it for every session in Monaco (V3 §13), at Zandvoort (§16) and in Singapore (§15).
  for (const id of ['monaco', 'zandvoort', 'singapore']) {
    const def = defs.get(id)!;
    defs.set(id, { ...def, pit: { ...def.pit, speedLimitKmh: 60 } });
  }
  // This survey puts the timing line on Koval Lane. The first DRS zone wraps across it.
  const vegas = getTrackDef('las-vegas');
  defs.set('las-vegas', { ...vegas, drsZones: [{ detection: .866, activation: .922, end: .037 }, vegas.drsZones[1]] });
  const calendar = SEASON_CIRCUITS.map(({ id, laps }) => {
    const def = defs.get(id);
    if (!def) throw new Error(`賽曆缺少賽道：${id}`);
    return { ...def, fullLaps: laps };
  });
  const ordered = [...calendar, ...[...defs.values()].filter(d => !calendarIds.has(d.id))];
  setRealTrackDefs(ordered);
  circuits.splice(0, circuits.length, ...ordered.map(({ id, name }) => ({ id, name, classic: !calendarIds.has(id) })));
}
