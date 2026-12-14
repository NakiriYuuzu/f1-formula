import type { TrackFeature } from '../../core/types';
import type { LANDMARK_NAMES } from '../../render/track/features';

const landmark = (name: typeof LANDMARK_NAMES[number], at: number, side: 'left' | 'right'): TrackFeature =>
  ({ kind: 'landmark', name, at, side });
const bridge = (at: number): TrackFeature => ({ kind: 'bridge', name: 'footbridge', at });
const stand = (at: number, side: 'left' | 'right') => landmark('grandstand', at, side);

// Approximate spectator areas and landmarks, in fractions of each imported lap, not survey coordinates.
// The existing landmark planner shifts footprints clear of adjoining road sections and pit buildings.
export const sites: Partial<Record<string, TrackFeature[]>> = {
  melbourne: [landmark('lake', .18, 'right'), landmark('lake', .49, 'right'), bridge(.925), stand(.063, 'left')],
  jeddah: [landmark('marina', .845, 'right'), landmark('skyline', .19, 'right'), stand(.38, 'right')],
  miami: [landmark('marina', .252, 'left'), bridge(.57), stand(.046, 'left'), stand(.88, 'right')],
  montreal: [landmark('lake', .42, 'right'), bridge(.72), stand(.665, 'left'), stand(.104, 'right')],
  barcelona: [bridge(.124), stand(.16, 'left'), stand(.728, 'right'), stand(.845, 'left')],
  spielberg: [bridge(.064), stand(.076, 'left'), stand(.295, 'left'), stand(.48, 'left')],
  hungaroring: [bridge(.935), stand(.084, 'left'), stand(.817, 'right'), stand(.867, 'left')],
  zandvoort: [bridge(.055), stand(.102, 'left'), stand(.21, 'right'), stand(.755, 'left')],
  madrid: [bridge(.192), bridge(.775), stand(.43, 'left'), stand(.458, 'left')],
  baku: [landmark('skyline', .245, 'right'), landmark('skyline', .895, 'left'), bridge(.968), stand(.03, 'right')],
  'mexico-city': [stand(.27, 'left'), stand(.863, 'left'), stand(.895, 'right'), bridge(.802)],
  lusail: [bridge(.94), stand(.092, 'left'), stand(.43, 'left'), stand(.876, 'left')],
  imola: [bridge(.103), stand(.15, 'right'), stand(.349, 'right'), stand(.85, 'right')],
  'paul-ricard': [bridge(.399), stand(.092, 'right'), stand(.5, 'left'), stand(.915, 'left')],
  hockenheim: [stand(.456, 'left'), stand(.76, 'left'), stand(.84, 'right'), stand(.92, 'left')],
  sochi: [landmark('fountain-lake', .24, 'left'), bridge(.137), stand(.169, 'left')],
  nurburgring: [bridge(.822), stand(.127, 'left'), stand(.485, 'left'), stand(.886, 'right')],
  portimao: [bridge(.058), stand(.088, 'left'), stand(.315, 'right'), stand(.743, 'left')],
  mugello: [bridge(.09), stand(.14, 'left'), stand(.58, 'left'), stand(.858, 'right')],
  istanbul: [bridge(.797), stand(.049, 'right'), stand(.469, 'right'), stand(.88, 'right')],
  'magny-cours': [stand(.085, 'right'), stand(.373, 'left'), stand(.929, 'left')],
  estoril: [bridge(.075), stand(.104, 'left'), stand(.291, 'right')],
  jacarepagua: [landmark('lake', .191, 'right'), stand(.744, 'right')],
  indianapolis: [landmark('control-tower', .01, 'right'), stand(.16, 'left'), stand(.89, 'left')],
  'buenos-aires': [landmark('lake', .37, 'left'), stand(.085, 'left'), stand(.866, 'left')],
  kyalami: [bridge(.104), stand(.149, 'right'), stand(.94, 'right')],
  'watkins-glen': [bridge(.178), stand(.066, 'left'), stand(.875, 'right'), stand(.931, 'left')],
};
