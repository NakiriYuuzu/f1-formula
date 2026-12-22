/**
 * The grid of the film's season, the default roster of every mode except the story: the ten teams of 2023 as they raced
 * in the second half of that year (no swaps during the season) plus APXGP. Names and car numbers are facts. Team ratings
 * follow the 2023 constructors' standings (860-409-406-302-280-120-28-25-16-12), with APXGP last; driver skills are
 * estimates. APXGP's drivers are the film's: Hayes the better racer, Pearce a little quicker and less steady.
 * Four HUD colours differ from the broadcast's, where two teams would look alike on the timing tower.
 * https://www.formula1.com/en/results/2023/team
 */
import type { DriverDef, Livery, TeamDef } from '../core/types';
import type { RosterPack } from '../meta/rosterPack';
import { APXGP_HELMETS, LIVERIES_2023 } from './liveries2023';

const teams: TeamDef[] = [
  {
    id: 'red-bull', name: 'Red Bull Racing', shortName: 'RBR', base: '米爾頓凱恩斯（英國）', powerUnit: 'Honda RBPT', driverIds: ['verstappen', 'perez'],
    rating: { aero: 0.985, power: 0.985, chassis: 0.985, reliability: 0.97 }, livery: LIVERIES_2023['red-bull'],
  },
  {
    id: 'mercedes', name: 'Mercedes', shortName: 'MER', base: '布萊克利（英國）', powerUnit: 'Mercedes', driverIds: ['hamilton', 'russell'],
    rating: { aero: 0.96, power: 0.975, chassis: 0.96, reliability: 0.95 }, livery: { ...LIVERIES_2023.mercedes, ident: '#27f4d2' },
  },
  {
    id: 'ferrari', name: 'Ferrari', shortName: 'FER', base: '馬拉內羅（義大利）', powerUnit: 'Ferrari', driverIds: ['leclerc', 'sainz'],
    rating: { aero: 0.955, power: 0.98, chassis: 0.955, reliability: 0.94 }, livery: LIVERIES_2023.ferrari,
  },
  {
    id: 'mclaren', name: 'McLaren', shortName: 'MCL', base: '沃金（英國）', powerUnit: 'Mercedes', driverIds: ['norris', 'piastri'],
    rating: { aero: 0.95, power: 0.975, chassis: 0.95, reliability: 0.96 }, livery: LIVERIES_2023.mclaren,
  },
  {
    id: 'aston-martin', name: 'Aston Martin', shortName: 'AMR', base: '銀石（英國）', powerUnit: 'Mercedes', driverIds: ['alonso', 'stroll'],
    rating: { aero: 0.945, power: 0.975, chassis: 0.94, reliability: 0.95 }, livery: { ...LIVERIES_2023['aston-martin'], ident: '#229971' },
  },
  {
    id: 'alpine', name: 'Alpine', shortName: 'ALP', base: '恩斯通（英國）', powerUnit: 'Renault', driverIds: ['gasly', 'ocon'],
    rating: { aero: 0.925, power: 0.945, chassis: 0.92, reliability: 0.91 }, livery: { ...LIVERIES_2023.alpine, ident: '#ff87bc' },
  },
  {
    id: 'williams', name: 'Williams', shortName: 'WIL', base: '格羅夫（英國）', powerUnit: 'Mercedes', driverIds: ['albon', 'sargeant'],
    rating: { aero: 0.9, power: 0.975, chassis: 0.895, reliability: 0.92 }, livery: LIVERIES_2023.williams,
  },
  {
    id: 'alphatauri', name: 'AlphaTauri', shortName: 'ATA', base: '法恩札（義大利）', powerUnit: 'Honda RBPT', driverIds: ['tsunoda', 'ricciardo'],
    rating: { aero: 0.895, power: 0.97, chassis: 0.895, reliability: 0.93 }, livery: LIVERIES_2023.alphatauri,
  },
  {
    id: 'alfa-romeo', name: 'Alfa Romeo', shortName: 'ALF', base: '辛維爾（瑞士）', powerUnit: 'Ferrari', driverIds: ['bottas', 'zhou'],
    rating: { aero: 0.89, power: 0.97, chassis: 0.89, reliability: 0.92 }, livery: { ...LIVERIES_2023['alfa-romeo'], ident: '#a01c3a' },
  },
  {
    id: 'haas', name: 'Haas', shortName: 'HAA', base: '坎納波利斯（美國）', powerUnit: 'Ferrari', driverIds: ['magnussen', 'hulkenberg'],
    rating: { aero: 0.885, power: 0.97, chassis: 0.885, reliability: 0.92 }, livery: LIVERIES_2023.haas,
  },
  {
    id: 'apxgp', name: 'APXGP', shortName: 'APX', base: '英國', powerUnit: 'Mercedes', driverIds: ['hayes', 'pearce'],
    rating: { aero: 0.83, power: 0.975, chassis: 0.83, reliability: 0.9 }, dirtyAir: 1.25, livery: LIVERIES_2023.apxgp,
  },
];

function driver(
  id: string, firstName: string, lastName: string, abbr: string, number: number, nationality: string,
  [pace, racecraft, awareness, wet, consistency]: [number, number, number, number, number],
  helmet: [primary: string, secondary: string, accent: string] | Livery,
): DriverDef {
  return {
    id, firstName, lastName, abbr, number, nationality, teamId: teams.find((t) => t.driverIds.includes(id))?.id ?? '',
    skill: { pace, racecraft, awareness, wet, consistency },
    helmet: Array.isArray(helmet) ? { primary: helmet[0], secondary: helmet[1], accent: helmet[2] } : helmet,
  };
}

export const FILM_GRID: RosterPack = {
  name: 'F1 電影賽季',
  teams,
  drivers: [
    driver('verstappen', 'Max', 'Verstappen', 'VER', 1, 'NLD', [0.985, 0.98, 0.96, 0.99, 0.98], ['#ffffff', '#173b9a', '#ee3224']),
    driver('perez', 'Sergio', 'Pérez', 'PER', 11, 'MEX', [0.915, 0.92, 0.9, 0.9, 0.87], ['#006847', '#ffffff', '#ce1126']),
    driver('hamilton', 'Lewis', 'Hamilton', 'HAM', 44, 'GBR', [0.96, 0.96, 0.95, 0.97, 0.95], ['#dfff00', '#8b2fc9', '#111111']),
    driver('russell', 'George', 'Russell', 'RUS', 63, 'GBR', [0.95, 0.93, 0.91, 0.93, 0.91], ['#22c6e4', '#143566', '#ffffff']),
    driver('leclerc', 'Charles', 'Leclerc', 'LEC', 16, 'MCO', [0.965, 0.93, 0.91, 0.91, 0.9], ['#da142a', '#ffffff', '#292929']),
    driver('sainz', 'Carlos', 'Sainz', 'SAI', 55, 'ESP', [0.95, 0.93, 0.92, 0.91, 0.93], ['#c51b28', '#f1bf00', '#111111']),
    driver('norris', 'Lando', 'Norris', 'NOR', 4, 'GBR', [0.955, 0.93, 0.92, 0.94, 0.93], ['#dcff00', '#111111', '#ff8000']),
    driver('piastri', 'Oscar', 'Piastri', 'PIA', 81, 'AUS', [0.935, 0.91, 0.91, 0.9, 0.91], ['#ffd148', '#1b2a66', '#e3372d']),
    driver('alonso', 'Fernando', 'Alonso', 'ALO', 14, 'ESP', [0.95, 0.97, 0.96, 0.95, 0.94], ['#1e64b6', '#ffde00', '#cf1c23']),
    driver('stroll', 'Lance', 'Stroll', 'STR', 18, 'CAN', [0.875, 0.87, 0.86, 0.9, 0.86], ['#0b453e', '#cce82d', '#ffffff']),
    driver('gasly', 'Pierre', 'Gasly', 'GAS', 10, 'FRA', [0.92, 0.91, 0.9, 0.9, 0.91], ['#ffffff', '#133a7f', '#ff80bf']),
    driver('ocon', 'Esteban', 'Ocon', 'OCO', 31, 'FRA', [0.915, 0.91, 0.89, 0.91, 0.9], ['#ff4fa3', '#1e3a8a', '#ffffff']),
    driver('albon', 'Alexander', 'Albon', 'ALB', 23, 'THA', [0.93, 0.93, 0.92, 0.91, 0.92], ['#ef303d', '#ffffff', '#1b2a66']),
    driver('sargeant', 'Logan', 'Sargeant', 'SAR', 2, 'USA', [0.86, 0.85, 0.83, 0.85, 0.82], ['#0a3161', '#ffffff', '#b31942']),
    driver('tsunoda', 'Yuki', 'Tsunoda', 'TSU', 22, 'JPN', [0.905, 0.88, 0.86, 0.87, 0.87], ['#ffffff', '#bc002d', '#111111']),
    driver('ricciardo', 'Daniel', 'Ricciardo', 'RIC', 3, 'AUS', [0.905, 0.92, 0.91, 0.9, 0.9], ['#1a1a1a', '#ff6fb5', '#38c6f4']),
    driver('bottas', 'Valtteri', 'Bottas', 'BOT', 77, 'FIN', [0.91, 0.88, 0.91, 0.89, 0.92], ['#ffffff', '#002f6c', '#00a3e0']),
    driver('zhou', 'Guanyu', 'Zhou', 'ZHO', 24, 'CHN', [0.88, 0.86, 0.88, 0.86, 0.88], ['#de2910', '#ffde00', '#111111']),
    driver('magnussen', 'Kevin', 'Magnussen', 'MAG', 20, 'DNK', [0.895, 0.91, 0.86, 0.89, 0.87], ['#111111', '#c60c30', '#ffffff']),
    driver('hulkenberg', 'Nico', 'Hülkenberg', 'HUL', 27, 'DEU', [0.915, 0.89, 0.91, 0.92, 0.9], ['#ffffff', '#111111', '#e6ff00']),
    driver('hayes', 'Sonny', 'Hayes', 'HYS', 7, 'USA', [0.91, 0.96, 0.93, 0.93, 0.92], APXGP_HELMETS.hayes),
    driver('pearce', 'Joshua', 'Pearce', 'PRC', 9, 'GBR', [0.92, 0.88, 0.85, 0.87, 0.85], APXGP_HELMETS.pearce),
    // Reserves (My Team's market). Cortez is APXGP's; his code, number and nationality are the game's, no source gives them.
    driver('cortez', 'Luca', 'Cortez', 'COR', 90, 'ESP', [0.875, 0.87, 0.87, 0.86, 0.87], ['#0f0f11', '#d9d9d6', '#c9a24b']),
    driver('lawson', 'Liam', 'Lawson', 'LAW', 40, 'NZL', [0.885, 0.88, 0.86, 0.87, 0.87], ['#ee3767', '#ffffff', '#133b77']),
    driver('de-vries', 'Nyck', 'de Vries', 'DEV', 21, 'NLD', [0.87, 0.86, 0.87, 0.86, 0.86], ['#ff6a00', '#ffffff', '#1b2a66']),
    driver('schumacher', 'Mick', 'Schumacher', 'MSC', 47, 'DEU', [0.87, 0.86, 0.84, 0.86, 0.84], ['#ffffff', '#d71920', '#ffd400']),
    driver('drugovich', 'Felipe', 'Drugovich', 'DRU', 34, 'BRA', [0.86, 0.86, 0.86, 0.85, 0.86], ['#00a859', '#ffd400', '#17285a']),
    driver('vesti', 'Frederik', 'Vesti', 'VES', 42, 'DNK', [0.85, 0.84, 0.86, 0.84, 0.86], ['#c60c30', '#ffffff', '#00a19c']),
  ],
  powerUnits: [
    { id: 'Mercedes', power: 0.97, reliability: 0.95, cost: 9, blurb: '梅賽德斯、麥拉倫、亞斯頓馬丁、威廉斯與 APXGP 採用' },
    { id: 'Ferrari', power: 0.96, reliability: 0.93, cost: 8, blurb: '法拉利、哈斯與愛快羅密歐採用' },
    { id: 'Honda RBPT', power: 0.97, reliability: 0.94, cost: 8.5, blurb: '紅牛與 AlphaTauri 採用' },
    { id: 'Renault', power: 0.92, reliability: 0.91, cost: 5, blurb: '阿爾派採用，合約費用較低' },
  ],
};
