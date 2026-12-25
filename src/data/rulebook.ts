/**
 * The rulebook: every sporting rule of the game with its value and where it comes from. The code reads the values here,
 * and the rules page and docs/SPEC.md list the titles and texts (tests/rulebook.test.ts compares the two).
 *
 * Sources: 'film' = the film "F1" shows or states it, '2023' = the FIA Sporting Regulations of 2023, 'game' = neither: the
 * game's own choice, a simplification or a decision of its owner. Tuning of the AI and of the picture is not a rule and
 * stays with its code.
 */
import type { CarPartGains, PitFault, SafetyCarSetting, TireCompound } from '../core/types';

export type RuleSource = 'film' | '2023' | 'game';

export interface Rule<T> {
  readonly value: T;
  readonly source: RuleSource;
  /** zh-TW, for the rules page */
  readonly title: string;
  readonly text: string;
}

const rule = <T>(source: RuleSource, title: string, value: T, text: (v: T) => string): Rule<T> => ({ value, source, title, text: text(value) });

const percent = (x: number): string => `${Math.round(x * 100)}%`;

/** What a hit does, by its impulse (N·s). Between two rows the shares go in a straight line. */
export interface DebrisRow {
  from: number;
  /** chance that it leaves debris on the road, and of debris: what race control answers with (the rest: a yellow flag) */
  debris: number;
  vsc: number;
  sc: number;
}

/** A slip of the pit crew: how long the car stands (s, from and to) and how often it happens to an average crew. */
export interface PitSlip {
  seconds: readonly [number, number];
  chance: number;
}

/** Points of a race that stopped short: below this share of the distance. */
export interface ShortRace {
  below: number;
  points: readonly number[];
}

const PER_SETTING = <T>(off: T, reduced: T, standard: T, increased: T): Readonly<Record<SafetyCarSetting, T>> => ({ off, reduced, standard, increased });

export const RULEBOOK = {
  points: {
    race: rule<readonly number[]>('2023', '正賽積分', [25, 18, 15, 12, 10, 8, 6, 4, 2, 1], (v) => `前 ${v.length} 名得 ${v.join('-')} 分。電影裡第 10 名同樣得 1 分。`),
    fastestLap: rule('2023', '最快圈', 1, (v) => `最快圈的車手以前 10 名完賽時加 ${v} 分；衝刺賽與未達一半距離的正賽不加。`),
    sprint: rule<readonly number[]>('2023', '衝刺賽積分', [8, 7, 6, 5, 4, 3, 2, 1], (v) => `前 ${v.length} 名得 ${v.join('-')} 分。電影賽季沒有衝刺賽。`),
    shortened: rule<{ minGreenLaps: number; tables: readonly ShortRace[] }>(
      '2023',
      '提前結束的正賽',
      {
        minGreenLaps: 2,
        tables: [
          { below: 0.25, points: [6, 4, 3, 2, 1] },
          { below: 0.5, points: [13, 10, 8, 6, 5, 4, 3, 2, 1] },
          { below: 0.75, points: [19, 14, 12, 10, 8, 6, 4, 3, 2, 1] },
        ],
      },
      (v) => `綠旗下不到 ${v.minGreenLaps} 圈不給分；未達 25%、50%、75% 距離時，第 1 名分別得 ${v.tables.map((t) => t.points[0]).join('、')} 分，達 75% 給全部積分。`,
    ),
    raceTime: rule('2023', '時間上限', { race: 7200, sprint: 3600, cap: 1.5 }, (v) => `正賽最長 ${v.race / 3600} 小時、衝刺賽 ${v.sprint / 3600} 小時，連同中斷時間最長 ${v.cap} 倍；時間到後再跑一圈。`),
  },
  qualifying: {
    segments: rule('2023', '三節排位', { q1: 18, q2: 15, q3: 12, sq1: 12, sq2: 10, sq3: 8 }, (v) => `22 > 16 > 10 台，各節 ${v.q1}、${v.q2}、${v.q3} 分鐘；衝刺排位 ${v.sq1}、${v.sq2}、${v.sq3} 分鐘。`),
    topTen: rule('2023', '排位前 10 名', 10, (v) => `進入 Q3 的 ${v} 台車。沒有排位賽時以發車順序認定。`),
  },
  tyres: {
    sets: rule<Readonly<Record<TireCompound, number>>>(
      '2023',
      '輪胎套數',
      { hard: 2, medium: 2, soft: 2, inter: 4, wet: 3 },
      (v) => `正賽每位車手有全新硬胎 ${v.hard} 套、全新中性胎 ${v.medium} 套、排位用過的軟胎 ${v.soft} 套、半雨胎 ${v.inter} 套、全雨胎 ${v.wet} 套。`,
    ),
    extraSoft: rule('film', '保留的新軟胎', 1, (v) => `排位沒進前 10 名的車手多留 ${v} 套全新軟胎。2023 年規則相同：這套是留給 Q3 的。`),
    usedSoft: rule('game', '用過的軟胎', { wear: 0.12, laps: 3 }, (v) => `排位用過的軟胎已跑 ${v.laps} 圈、磨耗 ${percent(v.wear)}。以軟胎起步時裝用過的，新軟胎留在車庫。`),
    refit: rule('2023', '重複使用', true, () => '換下來的胎留在車庫，磨耗照算。再裝同一套就是舊胎；換胎時裝該配方磨耗最少的一套。'),
    endurance: rule('game', '耐力賽套數', 2, (v) => `耐力賽的輪胎套數是正賽的 ${v} 倍。`),
    dryCompounds: rule('2023', '兩種乾地配方', 2, (v) => `開啟強制進站時，沒用過雨胎的車手至少要用 ${v} 種乾地配方，否則取消資格。衝刺賽不適用。`),
    short: rule('2023', '紅旗結束時的配方規則', 30, (v) => `比賽在紅旗下結束、來不及用到第二種乾地配方的車手加 ${v} 秒，不取消資格。`),
    setLaps: rule<Readonly<Record<string, number>>>('2023', '單套圈數上限', { lusail: 18 }, (v) => `只有卡達站（盧賽爾）：每套胎最多跑 ${v.lusail} 圈，排位的圈數也算，超過取消資格。摩納哥沒有特別規定。`),
  },
  start: {
    formation: rule('film', '暖胎圈落後', { gap: 400, warn: 200 }, (v) => `暖胎圈落後前車超過 ${v.gap} 公尺的車（玩家或 AI）改從維修道起跑，等全場通過出口才放行，發車格空著。落後 ${v.warn} 公尺時先提醒。`),
  },
  penalties: {
    speeding: rule('2023', '維修道超速', 5, (v) => `限速線之間超速罰 ${v} 秒。`),
    trackLimits: rule('2023', '賽道界線', { warnings: 3, seconds: 5 }, (v) => `四輪全部越過白線記 1 次並取消該圈成績；前 ${v.warnings} 次警告，之後每次罰 ${v.seconds} 秒。`),
    illegalPass: rule('2023', '違規超車', { giveBackSec: 10, seconds: 5 }, (v) => `安全車、虛擬安全車、黃旗區段或暖胎圈超車，須在 ${v.giveBackSec} 秒內讓回，否則罰 ${v.seconds} 秒。超越安全車時每過 ${v.giveBackSec} 秒沒退回就罰一次。`),
    served: rule('2023', '罰秒執行', true, () => '下次進站時先原地停滿罰秒再作業；沒有進站就加到總時間。紅旗期間不能執行。'),
    collision: rule('game', '造成碰撞', 0, () => '不罰秒。賽會只審查並公布結果。'),
    distance: rule('game', '完成距離', 0, () => '沒有 90% 距離的門檻：看到方格旗的車都算完賽。'),
  },
  flags: {
    yellow: rule('film', '黃旗', { slower: 0.9 }, () => '出事的計時段揮黃旗，該區段不得超車、不能用 DRS；車停在賽道上時為雙黃旗。'),
    lastLap: rule('film', '最後一圈出事', 'yellow' as const, () => '領先車已在最後一圈時，只揮當地黃旗，不再出動安全車。'),
    blue: rule('film', '藍旗', { posts: 3, seconds: 5 }, (v) => `被套圈的車必須讓路。領先車緊跟在後時連續經過 ${v.posts} 個旗站仍不讓，罰 ${v.seconds} 秒。`),
    post: rule('game', '旗站', { spacing: 500, gapSec: 1.2 }, (v) => `旗站約每 ${v.spacing} 公尺一座。後方領先車在 ${v.gapSec} 秒內才計次。`),
    blackOrange: rule('2023', '黑橘旗', { frontWing: 0.6, rearWing: 0.5, crossings: 2 }, (v) => `前翼損傷達 ${percent(v.frontWing)} 或尾翼達 ${percent(v.rearWing)} 必須進站；第 ${v.crossings} 次通過終點線前沒進站就取消資格。`),
    drs: rule('2023', 'DRS', { gap: 1, laps: 2, sprintLaps: 1, wetness: 0.4 }, (v) => `起跑或重新起跑 ${v.laps} 圈後開放（衝刺賽 ${v.sprintLaps} 圈），偵測點落後前車不到 ${v.gap} 秒才能用；路面太濕時停用。`),
  },
  vsc: {
    minimumTime: rule('2023', '虛擬安全車', { slower: 1.4, seconds: 5, settleSec: 10 }, (v) => `最短時間比正賽圈速慢 30% 到 40%。每個旗站區段至少要有一次高於它，通過兩條安全車線（出動 ${v.settleSec} 秒後）與轉綠旗時也要，否則罰 ${v.seconds} 秒。`),
    duration: rule('2023', '虛擬安全車結束', { minSec: 20, endingSec: [10, 15] as readonly [number, number] }, (v) => `最短 ${v.minSec} 秒；宣布結束後 ${v.endingSec[0]} 到 ${v.endingSec[1]} 秒轉綠旗。`),
  },
  safetyCar: {
    stopShare: rule('film', '安全車期間進站', 0.5, (v) => `損失約為平時的 ${percent(v)}。維修道不關閉。`),
    finish: rule('2023', '在安全車後完賽', true, () => '比賽可以在安全車後結束：最後一圈安全車進維修道，順位維持到方格旗。'),
    joins: rule('2023', '安全車出動', true, () => '一出動就開出維修道，不等領先車。它前方到領先車之間的車看到綠燈要超過它，繞一圈接到隊尾。'),
    minimumTime: rule('2023', '安全車最短時間', { quicker: 1.08 }, (v) => `每台車第 2 次通過維修道入口線之前都有最短時間，以比安全車快 ${percent(v.quicker - 1)} 的配速計算，跟在安全車後面的車不會低於它。判罰和虛擬安全車相同。`),
    lineUp: rule('2023', '安全車後列隊', { waitLaps: 3 }, (v) => `領先車和其他車都在安全車後列隊、間距不超過 10 個車身，安全車才會進站。事故清除後最多再等 ${v.waitLaps} 圈的時間。`),
    shortRace: rule('game', '短程賽的事故清理', { fullLaps: 15, least: 0.5 }, (v) => `只縮短事故清理的時間：${v.fullLaps} 圈以上照常，越短越快，最多減為 ${percent(v.least)}。安全車的步驟不變。`),
    lapped: rule('2023', '被套圈的車解套', { lapsLeft: 3 }, (v) => `列隊後，被套圈的車要超過領先圈的車和安全車，安全車在下一圈結束時進站。安全車進站後剩不到 ${v.lapsLeft} 圈，或路面太濕時不解套。`),
    restart: rule('2023', '安全車後重新起跑', true, () => '安全車進維修道後由領先車帶隊，每台車自己通過終點線後才能超車。'),
    budget: rule('game', '隨機事故', PER_SETTING(0, 0.6, 1.4, 3), (v) => `AI 撞車、故障與碎片每場平均 ${v.reduced}、${v.standard}、${v.increased} 次（少、標準、多）。關閉時沒有事故與安全車。`),
  },
  incidents: {
    debris: rule<readonly DebrisRow[]>(
      'film',
      '碰撞與碎片',
      [
        { from: 5000, debris: 0.35, vsc: 0.15, sc: 0 },
        { from: 8000, debris: 1, vsc: 0.3, sc: 0 },
        { from: 30_000, debris: 1, vsc: 0.2, sc: 0.6 },
      ],
      (v) => `任何車（玩家或 AI）的碰撞都可能留下碎片。撞牆從 ${v[1]!.from.toLocaleString('en')} N·s、車與車從 ${v[0]!.from.toLocaleString('en')} N·s 起算；越重越可能出動安全車。`,
    ),
    cap: rule('game', '碰撞出動上限', PER_SETTING(0, 1, 3, 4), (v) => `碎片引發的安全車與虛擬安全車，每場最多 ${v.reduced}、${v.standard}、${v.increased} 次（少、標準、多），之後只揮黃旗。賽車停在危險位置時不受此限。電影的匈牙利站是 3 次。`),
    markers: rule('film', '路邊標誌', { vsc: 0.35, sc: 0.35 }, (v) => `緩衝區的泡棉標誌一撞就碎。碎片 ${percent(v.sc)} 出動安全車、${percent(v.vsc)} 虛擬安全車，其餘黃旗。`),
  },
  redFlag: {
    minLaps: rule('film', '紅旗與剩餘圈數', 3, (v) => `剩 ${v} 圈以上時中止後重新起跑，所以可能只剩 ${v} 圈決勝負；剩不到 ${v} 圈就在該處結束比賽。`),
    return: rule('film', '回到維修道', { laps: 2.2, waitSec: 15 }, (v) => `減速開回維修道，停在路上不動的車退賽。最多等約 ${v.laps} 圈的時間，玩家的車都停好 ${v.waitSec} 秒後也不再等；那時還在行駛的車都視為已到。`),
    clock: rule('film', '十分鐘', { seconds: 600, rate: 40 }, (v) => `全部到齊後計時 ${v.seconds / 60} 分鐘，只能在維修道內修車、換胎。遊戲以 ${v.rate} 倍速計時。`),
    wrecks: rule('game', '撞毀的車', true, () => '懸吊斷裂等終結性損傷不修復，也不參加重新起跑。其他損傷全部修好。'),
    restart: rule('film', '重新起跑', { wetness: 0.35 }, () => '安全車帶一圈暖胎圈，再回到發車格，熄燈靜止起跑。路面濕時（2023 年規則）改為滾動起跑，暖胎圈不計圈數。'),
    laps: rule('2023', '保留圈數', true, () => '順位與落後圈數以中止時為準，領先圈的車都從同一圈重新起跑。'),
    chance: rule('game', '紅旗機率', PER_SETTING(0, 0, 0.05, 0.15), (v) => `嚴重的 AI 撞車有 ${percent(v.standard)}（標準）或 ${percent(v.increased)}（多）改為紅旗。完整損傷時，玩家單獨撞毀車輛一定是紅旗。`),
  },
  stewards: {
    look: rule('film', '賽會審查', { from: 2500, decideSec: 12, pairSec: 20 }, (v) => `車與車碰撞達 ${v.from.toLocaleString('en')} N·s 就公告審查，約 ${v.decideSec} 秒後公布結果。`),
    tyreOnTrack: rule('film', '輪胎是否在賽道上', true, () => '看碰撞時雙方是否至少有一個輪胎留在賽道上：都有就是賽道事件；四輪都在外的車記錄在案。'),
    outcome: rule('film', '審查結果', 'racingIncident' as const, () => '通常是賽道事件，不予處分。任何結果都不罰秒。'),
  },
  orders: {
    ask: rule('film', '車隊指令', { every: 5, laps: 2, swapAfter: 3, holdLaps: 6 }, () => '車隊可以請車手讓隊友通過、壓住後方車陣或把位置還給隊友，玩家也能這樣要求隊友。玩家不照做沒有處罰。'),
    hold: rule('game', '維持名次', { laps: 5, share: 0.2 }, (v) => `最後 ${v.laps} 圈（短程比賽為最後 ${percent(v.share)}），前 10 名內相鄰的兩位 AI 隊友不互相攻擊。`),
    yieldSec: rule('game', '讓車期限', 60, (v) => `收到讓車指令的 AI 車手在 ${v} 秒內讓隊友通過。`),
  },
  pitStop: {
    clean: rule<readonly [number, number]>('film', '換胎時間', [2.1, 2.7], (v) => `順利的換胎約 ${((v[0] + v[1]) / 2).toFixed(1)} 秒，修車與罰秒另計。`),
    slips: rule<Readonly<Record<PitFault, PitSlip>>>(
      'film',
      '換胎失誤',
      { gun: { seconds: [6.4, 7.6], chance: 0.03 }, jack: { seconds: [8.4, 9.6], chance: 0.01 } },
      (v) => `偶爾輪槍卡住（約 7 秒，平均 ${percent(v.gun.chance)}）或千斤頂失靈（約 9 秒，平均 ${percent(v.jack.chance)}）。`,
    ),
    crew: rule('game', '維修組實力', { best: 0.4, worst: 1.6 }, (v) => `失誤機率依車隊實力是平均的 ${v.best} 到 ${v.worst} 倍，強隊較少。車一停下就決定，與名次無關。`),
    release: rule('film', '出站', true, () => '換完胎由車手決定何時出站：踩油門才走，想停多久都可以。車道有車經過時要等。隊友要用同一格時，車組會先放行。'),
  },
  plans: {
    abc: rule('film', 'A、B、C 計畫', { slack: 2, reach: 0.05, gamble: 4 }, () => '每台車賽前都有三套計畫：A 最快；B 停站次數或用胎不同；C 等安全車，等不到就拉長第一段，最後以較新較軟的胎進攻。每圈依實際磨耗更新。'),
    ai: rule('game', 'AI 的計畫', { share: { b: 0.25, c: 0.2 }, cost: 6 }, (v) => `AI 用同樣的三套計畫。多數跑 A，起跑位置越後面越可能賭 C；比最快的計畫慢 ${v.cost} 秒以上就不選。`),
    bluff: rule('film', '假進站', { reach: 2.5, chance: 0.6, slack: 6 }, (v) => `玩家可以叫維修人員出來假裝要進站。前後 ${v.reach} 秒內、快到進站時段的 AI 車手可能跟著進站，同一場用越多次越沒人信。`),
    stops: rule('game', '進站策略', { max: 4, stopWear: 0.72, finishWear: 0.82 }, (v) => `AI 以自己剩下的胎計算不停到 ${v.max} 停的總時間，磨耗 ${percent(v.stopWear)} 前進站，最後一段可到 ${percent(v.finishWear)}。`),
  },
  season: {
    objective: rule('film', '賽季目標', 1, (v) => `APXGP 的兩台車在九站內要贏得 ${v} 場正賽，否則車隊遭出售。駕駛其他車隊時，目標是車手冠軍。`),
    weather: rule('2023', '各站天氣與時間', true, () => '每站的天氣與當地起跑時間依 2023 年那一站的正賽。阿布達比從日落跑到入夜，拉斯維加斯是夜賽。'),
    package: rule<{ from: number; parts: CarPartGains }>(
      'film',
      '升級套件',
      { from: 1, parts: { frontWing: 2, rearWing: 2, floor: 2, suspension: 1 } },
      (v) => `第 ${v.from} 站起，APXGP 裝上新的前翼、尾翼、底板與懸吊。`,
    ),
    combatFloor: rule('film', '戰鬥底板', { from: 4, dirtyAir: 0.75, drag: 1.015 }, (v) => `第 ${v.from} 站起 APXGP 改用戰鬥底板：跟車時的下壓力損失從一般的 1.25 倍降到 ${v.dirtyAir} 倍，風阻多 ${((v.drag - 1) * 100).toFixed(1)}%。`),
    floorBan: rule('film', '底板停用', 8, (v) => `第 ${v} 站賽前有人檢舉，APXGP 必須裝回先前核准的舊底板；下一站查明後恢復使用。`),
    sanction: rule('film', '車隊處分', { safetyCars: 3, rounds: 3 }, (v) => `任何車隊在最近 ${v.rounds} 站因碰撞造成 ${v.safetyCars} 次安全車或紅旗，下一站兩台車都從最後面起跑。只罰一站，之後重新計算。`),
    substitute: rule('film', '臨時換人', true, () => 'APXGP 有三位車手、兩個車位。排位前可以自由調整；排位後還能換一位車手，那台車從最後面起跑。'),
  },
} as const;

export type RuleGroup = keyof typeof RULEBOOK;

export const RULE_GROUPS: readonly { id: RuleGroup; title: string }[] = [
  { id: 'points', title: '積分與距離' },
  { id: 'qualifying', title: '排位' },
  { id: 'tyres', title: '輪胎' },
  { id: 'start', title: '起跑' },
  { id: 'penalties', title: '罰則' },
  { id: 'flags', title: '旗號與 DRS' },
  { id: 'vsc', title: '虛擬安全車' },
  { id: 'safetyCar', title: '安全車' },
  { id: 'incidents', title: '碰撞與碎片' },
  { id: 'redFlag', title: '紅旗' },
  { id: 'stewards', title: '賽會' },
  { id: 'orders', title: '車隊指令' },
  { id: 'pitStop', title: '進站' },
  { id: 'plans', title: '策略' },
  { id: 'season', title: '錦標賽' },
];

export const SOURCE_LABEL: Readonly<Record<RuleSource, string>> = { film: '電影', '2023': '2023 規則', game: '本作' };

export const rulesOf = (group: RuleGroup): Rule<unknown>[] => Object.values(RULEBOOK[group]);

/** Laps one set may run at a circuit (Infinity: no limit). */
export const setLapLimit = (layoutId: string): number => RULEBOOK.tyres.setLaps.value[layoutId] ?? Infinity;
