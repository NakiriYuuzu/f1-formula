/** How public/supernova/people/people.bin holds the people: written by tools/people/build.ts, read by render/layers/people.ts and wgsl/people.wgsl. */
export const PARTS = ['overalls', 'racer', 'gauntlets', 'gloves', 'helmet', 'head', 'hands', 'tee', 'jacket', 'ladyHead', 'lady', 'hairShort', 'hairCrop', 'hairBob', 'hairTail', 'cap', 'headset', 'poncho', 'umbrella', 'bag', 'yoke', 'scarf', 'phone', 'flag'] as const;
/** Parts of draped cloth, see folds.ts. They stand first. */
export const CLOTH = ['overalls', 'racer'] as const satisfies readonly PartName[];
export type PartName = (typeof PARTS)[number];
/** Triangles of a part close up, at middle distance and far away. A mechanic is overalls, gloves and helmet: 12 000, 3 000 and 600. */
export const DETAIL: Record<PartName, readonly [number, number, number]> = {
  overalls: [6700, 1640, 330], gloves: [2300, 520, 84], gauntlets: [9000, 1500, 84], helmet: [3000, 840, 186],
  head: [3600, 1200, 110], hands: [2000, 460, 84], tee: [7000, 1800, 380], jacket: [7000, 1800, 380], ladyHead: [3600, 1200, 110], lady: [7000, 1800, 380],
  hairShort: [1300, 420, 90], hairCrop: [800, 320, 80], hairBob: [1500, 460, 90], hairTail: [1500, 460, 90],
  cap: [432, 220, 56], headset: [794, 260, 60], poncho: [1500, 480, 130], umbrella: [332, 240, 90], bag: [144, 130, 50],
  racer: [5200, 1500, 260], yoke: [900, 360, 90], scarf: [352, 200, 60], phone: [24, 24, 12], flag: [106, 90, 40],
};
/** Of the last of them so many are left in a fourth level, for the crews down the pit lane: a mechanic is 240 triangles. */
export const TINY = .4;
/** Farthest that a fold moves a vertex (m). */
export const FOLD = .1;
/** 32-bit words of a vertex, see `Vert` in wgsl/people.wgsl. */
export const STRIDE = 8;
/** Places are 16-bit steps from the middle, at most `half` metres away. `heavy`: the most that a heavy body adds (m). */
export const GRID = { middle: [0, .95, .1], half: 1.1, heavy: .16 } as const;
export interface Catalogue { vertices: number; /** so many of the first vertices are cloth: their folds follow after all vertices */ folds: number; indices: number; parts: Record<PartName, { first: number; count: number }[]> }

/** The unpacked file. Vertices and indices are views into it. */
export function readPeople(bytes: Uint8Array): Catalogue & { words: Uint32Array<ArrayBuffer>; index: Uint16Array<ArrayBuffer> } {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, head = new DataView(buffer).getUint32(0, true);
  const catalogue = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, head))) as Catalogue;
  const words = (catalogue.vertices + catalogue.folds) * STRIDE;
  return { ...catalogue, words: new Uint32Array(buffer, 4 + head, words), index: new Uint16Array(buffer, 4 + head + words * 4, catalogue.indices) };
}
