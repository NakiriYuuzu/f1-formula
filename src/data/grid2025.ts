/** 2025 race entries. Ratings are game estimates; paint and helmet colours use the shared livery primitives.
 * https://www.formula1.com/en/results/2025/races (Australia, Japan and Emilia-Romagna entry changes). */
import type { DriverDef, TeamDef } from '../core/types';
import type { RosterPack } from '../meta/rosterPack';
import { CALENDAR_2025 } from './championship2025';

function driver(
  id: string, firstName: string, lastName: string, abbr: string, number: number, nationality: string,
  [pace, racecraft, awareness, wet, consistency]: [number, number, number, number, number],
  [primary, secondary, accent]: [string, string, string],
): DriverDef {
  return {
    id, firstName, lastName, abbr, number, nationality, teamId: '',
    skill: { pace, racecraft, awareness, wet, consistency }, helmet: { primary, secondary, accent },
  };
}

/** Unscheduled circuits use the opening field. Reverse layouts keep their circuit's entries. */
export function grid2025(layoutId: string): RosterPack {
  const circuit = layoutId.replace(/-rev$/, '');
  const round = CALENDAR_2025.findIndex((event) => event.id === circuit);
  const swap = round >= CALENDAR_2025.findIndex((event) => event.id === 'suzuka');
  const colapinto = round >= CALENDAR_2025.findIndex((event) => event.id === 'imola');
  const teams: TeamDef[] = [
    {
      id: 'mclaren', name: 'McLaren', shortName: 'MCL', base: '沃金（英國）', powerUnit: 'Mercedes',
      driverIds: ['norris', 'piastri'], rating: { aero: 1, power: 0.98, chassis: 1, reliability: 0.97 },
      livery: { primary: '#ff8000', secondary: '#17191b', accent: '#ffffff', pattern: 'tail', parts: { nose: '#ff8000', sidepods: '#17191b', halo: '#17191b', rearFlap: '#ff8000' }, finish: 'matte', ident: '#ff8000' },
    },
    {
      id: 'ferrari', name: 'Ferrari', shortName: 'FER', base: '馬拉內羅（義大利）', powerUnit: 'Ferrari',
      driverIds: ['leclerc', 'hamilton'], rating: { aero: 0.96, power: 0.98, chassis: 0.955, reliability: 0.95 },
      livery: { primary: '#b60920', secondary: '#161719', accent: '#ffffff', pattern: 'solid', parts: { engineCover: '#b60920', rearWing: '#171819', rearFlap: '#ffffff' }, finish: 'matte', ident: '#ed1131' },
    },
    {
      id: 'red-bull', name: 'Red Bull Racing', shortName: 'RBR', base: '米爾頓凱恩斯（英國）', powerUnit: 'Honda RBPT',
      driverIds: ['verstappen', swap ? 'tsunoda' : 'lawson'], rating: { aero: 0.985, power: 0.98, chassis: 0.965, reliability: 0.96 },
      livery: circuit === 'suzuka'
        ? { primary: '#f5f4ed', secondary: '#cb1828', accent: '#191d34', pattern: 'sweep', parts: { frontWing: '#cb1828', rearWing: '#f5f4ed' }, ident: '#4781d7' }
        : { primary: '#151d36', secondary: '#e00527', accent: '#ffcf00', pattern: 'sweep', parts: { nose: '#ffcf00', halo: '#151d36', rearFlap: '#151d36' }, finish: 'matte', ident: '#4781d7' },
    },
    {
      id: 'mercedes', name: 'Mercedes', shortName: 'MER', base: '布萊克利（英國）', powerUnit: 'Mercedes',
      driverIds: ['russell', 'antonelli'], rating: { aero: 0.975, power: 0.98, chassis: 0.98, reliability: 0.96 },
      livery: { primary: '#c5c9cc', secondary: '#101316', accent: '#00a19c', pattern: 'blend', parts: { halo: '#101316', rearWing: '#101316' }, finish: 'satin', ident: '#00d7b6' },
    },
    {
      id: 'aston-martin', name: 'Aston Martin', shortName: 'AMR', base: '銀石（英國）', powerUnit: 'Mercedes',
      driverIds: ['alonso', 'stroll'], rating: { aero: 0.9, power: 0.965, chassis: 0.9, reliability: 0.91 },
      livery: { primary: '#00594f', secondary: '#102d29', accent: '#c8e62d', pattern: 'solid', parts: { rearFlap: '#c8e62d' }, finish: 'satin', ident: '#229971' },
    },
    {
      id: 'alpine', name: 'Alpine', shortName: 'ALP', base: '恩斯通（英國）', powerUnit: 'Renault',
      driverIds: ['gasly', colapinto ? 'colapinto' : 'doohan'], rating: { aero: 0.89, power: 0.91, chassis: 0.88, reliability: 0.9 },
      livery: { primary: '#0076ce', secondary: '#ff86bc', accent: '#16181c', pattern: 'flank', parts: { frontWing: '#ff86bc', rearWing: '#ff86bc', rearFlap: '#ff86bc' }, ident: '#ff87bc' },
    },
    {
      id: 'haas', name: 'Haas', shortName: 'HAA', base: '坎納波利斯（美國）', powerUnit: 'Ferrari',
      driverIds: ['ocon', 'bearman'], rating: { aero: 0.905, power: 0.96, chassis: 0.895, reliability: 0.92 },
      livery: { primary: '#f2f1eb', secondary: '#17191c', accent: '#e10600', pattern: 'shard', parts: { halo: '#17191c', rearWing: '#17191c', rearFlap: '#e10600' }, ident: '#f2f1eb' },
    },
    {
      id: 'racing-bulls', name: 'Racing Bulls', shortName: 'RBU', base: '法恩札（義大利）', powerUnit: 'Honda RBPT',
      driverIds: ['hadjar', swap ? 'lawson' : 'tsunoda'], rating: { aero: 0.92, power: 0.965, chassis: 0.91, reliability: 0.93 },
      livery: { primary: '#f6f6f5', secondary: '#1944cf', accent: '#ed263d', pattern: 'sweep', parts: { frontWing: '#1944cf', rearWing: '#1944cf', rearFlap: '#f6f6f5' }, ident: '#6c98ff' },
    },
    {
      id: 'williams', name: 'Williams', shortName: 'WIL', base: '格羅夫（英國）', powerUnit: 'Mercedes',
      driverIds: ['albon', 'sainz'], rating: { aero: 0.935, power: 0.97, chassis: 0.925, reliability: 0.92 },
      livery: { primary: '#154fc8', secondary: '#0b1022', accent: '#56bceb', pattern: 'sweep', parts: { halo: '#0b1022', frontWing: '#0b1022', rearWing: '#0b1022' }, ident: '#37bedd' },
    },
    {
      id: 'sauber', name: 'Kick Sauber', shortName: 'SAU', base: '辛維爾（瑞士）', powerUnit: 'Ferrari',
      driverIds: ['hulkenberg', 'bortoleto'], rating: { aero: 0.895, power: 0.96, chassis: 0.89, reliability: 0.91 },
      livery: { primary: '#00e701', secondary: '#101214', accent: '#00ff41', pattern: 'blend', parts: { nose: '#00e701', engineCover: '#101214', sidepods: '#101214', halo: '#00e701', frontWing: '#00e701', rearWing: '#101214', rearFlap: '#00e701' }, finish: 'matte', ident: '#52e252' },
    },
  ];
  const drivers = [
    driver('norris', 'Lando', 'Norris', 'NOR', 4, 'GBR', [0.98, 0.95, 0.94, 0.95, 0.95], ['#dcff00', '#111111', '#ff8000']),
    driver('piastri', 'Oscar', 'Piastri', 'PIA', 81, 'AUS', [0.975, 0.95, 0.94, 0.91, 0.94], ['#ffd148', '#1b2a66', '#e3372d']),
    driver('leclerc', 'Charles', 'Leclerc', 'LEC', 16, 'MCO', [0.97, 0.94, 0.92, 0.93, 0.93], ['#da142a', '#ffffff', '#292929']),
    driver('hamilton', 'Lewis', 'Hamilton', 'HAM', 44, 'GBR', [0.945, 0.95, 0.94, 0.97, 0.92], ['#ffed00', '#e8002d', '#111111']),
    driver('verstappen', 'Max', 'Verstappen', 'VER', 1, 'NLD', [1, 0.98, 0.96, 0.99, 0.98], ['#ffffff', '#173b9a', '#ee3224']),
    driver('lawson', 'Liam', 'Lawson', 'LAW', 30, 'NZL', [0.895, 0.89, 0.86, 0.88, 0.87], ['#ee3767', '#ffffff', '#133b77']),
    driver('tsunoda', 'Yuki', 'Tsunoda', 'TSU', 22, 'JPN', [0.895, 0.88, 0.86, 0.87, 0.86], ['#ffffff', '#bc002d', '#111111']),
    driver('russell', 'George', 'Russell', 'RUS', 63, 'GBR', [0.975, 0.95, 0.96, 0.95, 0.97], ['#22c6e4', '#143566', '#ffffff']),
    driver('antonelli', 'Kimi', 'Antonelli', 'ANT', 12, 'ITA', [0.93, 0.9, 0.87, 0.92, 0.88], ['#ffffff', '#e3242a', '#32ad65']),
    driver('alonso', 'Fernando', 'Alonso', 'ALO', 14, 'ESP', [0.94, 0.96, 0.95, 0.94, 0.93], ['#1e64b6', '#ffde00', '#cf1c23']),
    driver('stroll', 'Lance', 'Stroll', 'STR', 18, 'CAN', [0.86, 0.86, 0.86, 0.9, 0.85], ['#0b453e', '#cce82d', '#ffffff']),
    driver('gasly', 'Pierre', 'Gasly', 'GAS', 10, 'FRA', [0.925, 0.91, 0.91, 0.9, 0.91], ['#ff80bf', '#ffffff', '#133a7f']),
    colapinto
      ? driver('colapinto', 'Franco', 'Colapinto', 'COL', 43, 'ARG', [0.88, 0.87, 0.85, 0.86, 0.85], ['#74acdf', '#ffffff', '#f6b40e'])
      : driver('doohan', 'Jack', 'Doohan', 'DOO', 7, 'AUS', [0.87, 0.86, 0.84, 0.86, 0.84], ['#183c8d', '#ffff32', '#ef3340']),
    driver('ocon', 'Esteban', 'Ocon', 'OCO', 31, 'FRA', [0.9, 0.9, 0.89, 0.9, 0.89], ['#e01d36', '#111111', '#ffffff']),
    driver('bearman', 'Oliver', 'Bearman', 'BEA', 87, 'GBR', [0.915, 0.9, 0.88, 0.89, 0.88], ['#ffffff', '#132d67', '#df1427']),
    driver('hadjar', 'Isack', 'Hadjar', 'HAD', 6, 'FRA', [0.925, 0.9, 0.88, 0.89, 0.9], ['#151833', '#ed263d', '#ffd52a']),
    driver('albon', 'Alexander', 'Albon', 'ALB', 23, 'THA', [0.93, 0.92, 0.91, 0.91, 0.92], ['#59bce9', '#ffffff', '#ef303d']),
    driver('sainz', 'Carlos', 'Sainz', 'SAI', 55, 'ESP', [0.935, 0.93, 0.92, 0.91, 0.92], ['#154fc8', '#f1bf00', '#c51b28']),
    driver('hulkenberg', 'Nico', 'Hülkenberg', 'HUL', 27, 'DEU', [0.915, 0.9, 0.91, 0.92, 0.91], ['#e6ff00', '#111111', '#ffffff']),
    driver('bortoleto', 'Gabriel', 'Bortoleto', 'BOR', 5, 'BRA', [0.895, 0.88, 0.88, 0.87, 0.87], ['#00a859', '#ffd400', '#17285a']),
    // Only season-long free agents can be signed by My Team, never a later race entrant.
    driver('bottas', 'Valtteri', 'Bottas', 'BOT', 77, 'FIN', [0.9, 0.88, 0.91, 0.88, 0.91], ['#ffffff', '#002f6c', '#00a3e0']),
    driver('zhou', 'Guanyu', 'Zhou', 'ZHO', 24, 'CHN', [0.86, 0.85, 0.87, 0.85, 0.87], ['#de2910', '#ffde00', '#111111']),
    driver('vesti', 'Frederik', 'Vesti', 'VES', 42, 'DNK', [0.85, 0.84, 0.86, 0.84, 0.86], ['#c60c30', '#ffffff', '#00a19c']),
    driver('giovinazzi', 'Antonio', 'Giovinazzi', 'GIO', 99, 'ITA', [0.85, 0.85, 0.85, 0.85, 0.84], ['#009246', '#ffffff', '#ce2b37']),
  ];
  const seats = new Map(teams.flatMap((team) => team.driverIds.map((id) => [id, team.id] as const)));
  for (const d of drivers) d.teamId = seats.get(d.id) ?? '';
  return {
    name: '2025 F1 賽季', teams, drivers,
    powerUnits: [
      { id: 'Mercedes', power: 0.97, reliability: 0.95, cost: 9, blurb: '麥拉倫、梅賽德斯、威廉斯與亞斯頓馬丁採用' },
      { id: 'Ferrari', power: 0.96, reliability: 0.94, cost: 8, blurb: '法拉利、哈斯與索伯採用' },
      { id: 'Honda RBPT', power: 0.97, reliability: 0.93, cost: 8, blurb: '紅牛與小紅牛採用' },
      { id: 'Renault', power: 0.91, reliability: 0.92, cost: 5, blurb: '阿爾派採用，合約費用較低' },
    ],
  };
}
