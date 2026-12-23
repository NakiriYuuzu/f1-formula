/** How each region builds: walls, colours and roofs. Colours are sRGB, as paint charts give them. */
import type { Biome } from '../../core/types';

/**
 * Kinds of facade for wgsl/facade.wgsl, which knows them by name (PLASTER, STONE...). Metres: width of a bay, height of a storey, width and
 * height of the window in it, its sill above the floor, depth of the reveal; then the share of windows lit at night and how warm their light is.
 */
export const STYLES = {
  plaster: [3.3, 3.1, 1.08, 1.55, .9, .2, .3, .9],
  stone: [3.3, 3.9, 1.25, 2.35, .75, .32, .3, .8],
  brick: [3.1, 2.8, 1.3, 1.3, .9, .11, .35, .9],
  slab: [3.6, 3, 2.35, 1.6, .75, .14, .36, .8],
  ribbon: [1.6, 3.7, 1.5, 1.75, .95, .12, .4, .25],
  glass: [1.5, 3.9, 1.42, 2.9, .45, .04, .34, .2],
  shed: [6, 7, 0, 0, 0, 0, .1, .3],
  hotel: [3.9, 3.1, 2.1, 1.7, .75, .1, .3, .75],
  arabic: [3.5, 3.4, .95, 1.8, .85, .26, .3, .9],
  timber: [3.7, 2.75, 1.65, 1.2, .9, .07, .35, .9],
  garage: [8.4, 3.1, 7.9, 1.55, 1.05, 1.2, 1, .1],
  rubble: [3.6, 2.8, .95, 1.25, .9, .34, .35, .95],
  canopy: [9, 9, 0, 0, 0, 0, 0, 0],
  screen: [9, 9, 0, 0, 0, 0, 0, 0],
} as const satisfies Record<string, readonly [bay: number, storey: number, width: number, height: number, sill: number, reveal: number, lit: number, warm: number]>;
export type Style = keyof typeof STYLES;
export const styleNames = Object.keys(STYLES) as Style[];

/** One choice of facade with its share and the colours it comes in. */
type Look = readonly [share: number, style: Style, colours: string];
export interface Region {
  /** Houses and small buildings, blocks from 10 m, towers from 38 m. */
  low: readonly Look[];
  mid: readonly Look[];
  tall: readonly Look[];
  /** Share of the small buildings with a pitched roof, rise per metre, share of gables among them, what covers it and its colours. */
  pitched: number;
  slope: number;
  gabled: number;
  cover: 'tiles' | 'slate' | 'shingle' | 'sheet';
  roofs: string;
  /** Colours of flat roofs. */
  flat: string;
  /** Share of the blocks with a mansard. */
  mansard?: number;
  /** Shares of the houses with a chimney and with water tanks on the roof. */
  chimney?: number;
  tank?: number;
  /** Colour of the tanks. */
  tankColour?: string;
  /** Share of the large low buildings that are sheds. */
  sheds?: number;
  /** Colour of walls without windows, towards the neighbour. */
  blind?: string;
}

const concrete = 'c9c5bb b9b5ab d6d2c8 a9a59b e2dfd6', white = 'f0ede5 e8e4da f5f3ee dedacf ece2cf', gravel = '9c988f b5b1a7 86837c c4c0b6', panes = '6f8896 5b7386 84969c 4f6472 93a3a5 6d7f7a';
const towers: readonly Look[] = [[.55, 'glass', panes], [.25, 'ribbon', concrete], [.2, 'slab', white]];

const riviera: Region = {
  low: [[1, 'plaster', 'f0e0c0 ecd3a6 f3e8d6 e8c49a e6b795 dda586 f2ede2 e9d9bd d9c39c']],
  mid: [[.5, 'plaster', 'f0e0c0 f2e6d0 ebcfa4 e8bf9d f4efe4 e3cfa8 efd9cf'], [.2, 'stone', 'e6dac2 efe6d4 d9cbb0'], [.3, 'slab', 'f2eee4 efe6d6 e6dccb f5f3ec']],
  tall: [[.8, 'slab', 'f1ede4 e9e1d3 efe5d4 dcd3c4 f4f1ea'], [.2, 'ribbon', 'e2dccf d5cfc3']],
  pitched: .8, slope: .38, gabled: .25, cover: 'tiles', roofs: 'b9714f c58460 a9623f c98f6c b57a5c', flat: 'c3b8a5 b3aca0 cfc6b6 a58d78', mansard: .2, chimney: .5, blind: 'e2d3b8', sheds: .1,
};
const italy: Region = { ...riviera,
  low: [[.85, 'plaster', 'e6c891 dcb07a ead6af d99f79 f0e4cc cb8e69 e4bb8c f2ead9'], [.15, 'brick', 'b07a5c a56a50']],
  mid: [[.6, 'plaster', 'e6cc9d ead6af dfb488 f0e6d0 d8a783'], [.4, 'slab', 'e9ddc4 d9c7a8 efe9dc c9b79a']], tall: [[.6, 'slab', 'e4dac6 d6c7ab ece6d9'], [.4, 'ribbon', concrete]],
  pitched: .92, slope: .36, roofs: 'b2684a a65d42 bd7a59 9c5a44 c08763', mansard: 0, chimney: .7, sheds: .8 };
const iberia: Region = { ...riviera,
  low: [[.7, 'plaster', 'f3efe6 efe3cc e9d3ae f5f2ec e0bd92 dcc8a8'], [.3, 'brick', 'b0705a bd8464 a5634c']],
  mid: [[.4, 'brick', 'b0705a bb8063 c29274'], [.35, 'slab', 'efe8da e4d6bd d9c6a6'], [.25, 'plaster', 'efe3cc e9d3ae f2ede2']], tall: towers, pitched: .7, roofs: 'b8704e c48462 a8623f c4906d', mansard: 0, sheds: .6 };
const alps: Region = {
  low: [[.95, 'plaster', 'f4f0e6 efe2c2 e9d5a2 f5f3ec ddc9a6 e8dccb d8b48c'], [.05, 'timber', '8a6a4c 75583f']],
  mid: [[.5, 'plaster', 'f0e8d6 e6d3a8 f3f0e8 d9c4a0'], [.5, 'slab', 'e8e2d4 d8d0c0 efece4']], tall: [[.7, 'slab', concrete], [.3, 'ribbon', concrete]],
  pitched: .93, slope: .8, gabled: .75, cover: 'tiles', roofs: '9a4b36 83402f 6b4338 5b4a45 a65a40', flat: gravel, chimney: .8, blind: 'e6dfd0' };
const britain: Region = { ...alps,
  low: [[.75, 'brick', '9c5a45 a86a50 b98567 8f5442 c09a78 a9765c'], [.25, 'plaster', 'ece5d6 e0d8c8 f1eee6']], mid: [[.6, 'brick', 'a05e48 b07a5f 94604e'], [.4, 'ribbon', concrete]], tall: towers,
  slope: .85, gabled: .8, roofs: '6a463b 7a5244 4e5157 5c4a45 83594a', blind: '9f6650' };
const holland: Region = { ...britain, low: [[.85, 'brick', '8f4f3c a5694d 7a4a3c b88160 94604a'], [.15, 'plaster', 'f3f0e8 eae4d6']], slope: .95, roofs: 'a64b32 8f4431 4a4a4e b55c3c 5a5553' };
const ardennes: Region = { ...alps,
  low: [[.45, 'rubble', '9a958b 8d887e a8a195 7f7a72 b0a796'], [.4, 'plaster', 'f2f0ea e8e3d6 f5f4f0 ddd6c6'], [.15, 'brick', '96604c a0705a 8a5846']], mid: [[.5, 'rubble', '9a958b a8a195'], [.5, 'plaster', 'f0eee6 e4decf']],
  slope: .9, gabled: .8, cover: 'slate', roofs: '3f444c 4a4f57 363b43 565a60 474447', chimney: .95, blind: '8d887e' };
const caucasus: Region = {
  low: [[.6, 'stone', 'd9c9a6 cfbc95 e2d5b8 c6b48f d6c6a9'], [.4, 'plaster', 'd9cbb0 cfc4b0 e4dac6 c4b59a']],
  mid: [[.55, 'stone', 'd9c9a6 e0d2b2 cdb98f dccfb6 e6dcc6'], [.45, 'slab', 'cfc6b4 bdb5a6 d9d0be c9bfa9']], tall: [[.45, 'glass', panes], [.35, 'slab', 'd8ccb2 cfc6b4 e4dac6'], [.2, 'stone', 'dccfb0 e0d5bd']],
  pitched: .55, slope: .32, gabled: .2, cover: 'sheet', roofs: '8d9296 9aa0a3 7c6d66 a0604c 767b80', flat: 'a49d92 8f8a82 b8b0a2 9a8f80', mansard: .14, chimney: .1, tank: .12, tankColour: '7f8d96', blind: 'cbbd9f', sheds: .12 };
const gulf: Region = {
  low: [[.85, 'arabic', 'eaddc4 e2d0b0 f1e9da d9c5a4 efeae0 dccab0'], [.15, 'plaster', 'f0eadf e6dac4']], mid: [[.45, 'arabic', 'eaddc4 e0cfb1 f0e8d9 d8c4a3'], [.45, 'slab', 'efe8da e6dcc8 d9ccb4 f3efe7'], [.1, 'glass', panes]],
  tall: [[.55, 'glass', panes], [.45, 'slab', 'efe8da e2d6c0 f3efe7']], pitched: .04, slope: .4, gabled: 0, cover: 'tiles', roofs: 'b98a68 c49a78', flat: 'd9cfbd e4dccd c9bda9 d1c4ae', tank: .35, tankColour: 'e8e6e0', blind: 'e2d4bb' };
const straits: Region = {
  low: [[1, 'plaster', 'f1ead9 e9dcc0 dfe3dc f0d9c2 e6e9e8 d9c8a8']], mid: [[.65, 'slab', 'f3f1ea eceae2 f0e6d6 e3e8e6 eadfd0'], [.2, 'ribbon', concrete], [.15, 'plaster', 'f1ead9 e6e2d6']],
  tall: [[.62, 'glass', panes], [.2, 'slab', 'f1efe8 e6e6e2 ece2d4'], [.18, 'ribbon', 'd0d0ca bfc0bc e0ded6']], pitched: .75, slope: .45, gabled: .3, cover: 'tiles', roofs: 'a95f45 b67356 8f5542 7a5a4c', flat: 'b4b2aa a09e98 c6c4bc 8f908c', blind: 'e6dfd0', sheds: .25 };
const vegas: Region = {
  low: [[1, 'plaster', 'dfccab d3bb95 c8ab86 e8ddca cdb59a d9c6ae']], mid: [[.5, 'hotel', 'd9c4a0 e6d8bd c9ad86 cfb99a e9e2d3'], [.25, 'slab', 'dccbad cbb596 e6dcc8'], [.15, 'garage', 'c9bfae d6cdbd'], [.1, 'ribbon', concrete]],
  tall: [[.72, 'hotel', 'cda46c b98d58 8a6a4c d8c39c 6f5d4d e4d9c4 a88a66'], [.28, 'glass', '6f8896 8d7a5c 5c6a74 9a8a6a']], pitched: .6, slope: .32, gabled: .3, cover: 'tiles', roofs: 'b08a6c a47a5f bf9c80 8f7060', flat: 'd6d2c8 c6c1b6 e6e3da b3ada1', blind: 'd8c5a5', sheds: .45 };
const florida: Region = { ...vegas, low: [[1, 'plaster', 'f1ead9 f3dfc4 e6e9e2 f0d2b9 f5f3ec dbe3dc']], mid: [[.8, 'slab', white], [.2, 'garage', concrete]], tall: towers, pitched: .7, slope: .35, gabled: .45, cover: 'shingle', roofs: '8b8178 a59a8c 74706b b3a898', blind: 'ece4d4' };
const america: Region = { ...florida, low: [[.55, 'timber', 'eceae2 d9d6cb b9c0bf c9bfa9 a9b3b0 e6dcc6'], [.45, 'brick', '9a5a46 a86f55 8a5442 b58a6c']], mid: [[.5, 'brick', '9a5a46 a86f55 b58a6c'], [.3, 'ribbon', concrete], [.2, 'slab', concrete]], pitched: .85, slope: .55, gabled: .75, roofs: '5f5b57 716a63 4e4c4b 80776d 6a5b50', chimney: .4, blind: '9a6a54' };
const latin: Region = {
  low: [[.85, 'plaster', 'e9dcbf dba56c c86a4c e3bfa4 a9bdb9 f0ece2 d1c8b7 bcb3a5 c9a27e d8c9a4 b9c6b0 e6cf8e'], [.15, 'brick', 'a86c52 b5795c']], mid: [[.6, 'slab', 'd9d0bf e9e2d3 c4baa8 d9b48c b9b4aa'], [.4, 'plaster', 'e6dabf d9a978 cfc6b5 e0c0a6']],
  tall: [[.5, 'slab', concrete], [.5, 'glass', panes]], pitched: .06, slope: .25, gabled: .5, cover: 'sheet', roofs: '9a9894 a3563f 8a8680', flat: 'b7afa2 a65f4c 9d968b c4bdb1 94584a a9a297', tank: .5, tankColour: '26282a', blind: 'a59a8c' };
const brazil: Region = { ...latin, pitched: .6, slope: .35, cover: 'tiles', roofs: 'b0694b 9c5a42 bb7d5d 8a5746 a39a90', tank: .25, tankColour: '5a86ab', tall: [[.8, 'slab', 'ece7dc dcd3c3 e6dccb c9bfae'], [.2, 'glass', panes]] };
const japan: Region = {
  low: [[.8, 'timber', 'ebe7dd dad4c6 bdb6aa 8f887d f1efe9 cfc4b2 a89c8c'], [.2, 'plaster', 'efece4 ddd6c8']], mid: [[.7, 'slab', 'e8e4da d6d0c4 c6bfb2 eeece6'], [.3, 'ribbon', concrete]], tall: towers,
  pitched: .88, slope: .48, gabled: .45, cover: 'tiles', roofs: '4a4f57 5d626a 3e4147 6b4c42 565b60 7a7c7e', flat: gravel, blind: 'd6d0c4' };
const china: Region = { ...straits, low: [[1, 'plaster', 'eceae4 d9d4c8 c9c4b8 e6dccb']], mid: [[.8, 'slab', 'ece6da ddd3c4 d0b8a0 e6e4de'], [.2, 'ribbon', concrete]], tall: [[.55, 'slab', 'e6dfd2 d8c9b6 cfa98c ece9e2'], [.45, 'glass', panes]], roofs: '8f4b3c 5a5e64 a25a45 6e7276', blind: 'd6d0c4' };
const australia: Region = { ...america, low: [[.55, 'brick', 'a5674c 8d5a45 b88060 c49a78'], [.25, 'plaster', 'efe9dc e4dccb f3f1ea'], [.2, 'timber', 'ecebe4 cfd4d2 dcd6c8']], tall: [[.72, 'glass', panes], [.16, 'slab', white], [.12, 'ribbon', concrete]], cover: 'sheet', slope: .5, gabled: .35, roofs: '8b9095 b0aca2 6e7276 a65a40 9aa0a0 7a6a60' };
const highveld: Region = { ...iberia, low: [[.7, 'plaster', 'e9dcc4 dcc6a2 f0ebe0 d3b48c'], [.3, 'brick', 'a5674c b07a5c']], roofs: '8f5a45 7a6a60 a56a50 6a6562' };

const regions: Record<string, Region> = {
  monaco: riviera, 'paul-ricard': riviera, monza: italy, imola: italy, mugello: italy, barcelona: iberia, madrid: iberia, estoril: iberia, portimao: iberia,
  spielberg: alps, hockenheim: alps, nurburgring: { ...alps, cover: 'slate', roofs: ardennes.roofs }, hungaroring: alps, 'magny-cours': { ...alps, slope: .75, cover: 'slate', roofs: '6b5148 4d5158 7d5747' }, istanbul: { ...alps, slope: .4, gabled: .2, roofs: 'a85a41 b56a4e 964c38' }, sochi: { ...alps, cover: 'sheet', slope: .5, roofs: '7f8a8f 8c4a3c 5f7a6c 9a9ea0' },
  silverstone: britain, zandvoort: holland, spa: ardennes, baku: caucasus, bahrain: gulf, jeddah: gulf, lusail: gulf, 'yas-marina': gulf, singapore: straits, sepang: straits,
  'las-vegas': vegas, miami: florida, cota: america, indianapolis: america, 'watkins-glen': america, montreal: america, 'mexico-city': latin, 'buenos-aires': latin, interlagos: brazil, jacarepagua: brazil,
  suzuka: japan, shanghai: china, melbourne: australia, kyalami: highveld,
};
const byBiome: Record<Biome, Region> = { temperate: alps, autumn: japan, tropical: straits, coastal: riviera, desert: gulf, city: iberia };
export const regionOf = (id: string, biome: Biome) => regions[id] ?? byBiome[biome];
