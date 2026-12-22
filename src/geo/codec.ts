/**
 * Binary formats of public/geo/<id>/, written by tools/supernova/bake-geo.py.
 *
 * near.bin.gz, far.bin.gz: SIZE x SIZE uint16 steps above a base, rows from north to south. Each value is stored as its
 *   difference (mod 65536) from left + up - up-left, zigzag coded: all the high bytes, then all the low bytes.
 * cover.bin.gz: SIZE x SIZE class bytes for the near ring, then the same for the far ring.
 * canopy.bin.gz: SIZE x SIZE bytes, metres.
 * buildings.bin.gz: 'GB01', uint32 buildings, rings, vertices; bytes per building: rings, height source, kind, roof;
 *   uint16 vertices per ring, height and underside per building in 0.1 m; then x and z vertex deltas in 0.2 m, coded as
 *   above, sums wrapping at 16 bits. A ring starts from the first vertex of the ring before it, the first of all from the
 *   centre. The first ring of a building is its outline.
 */
export const SIZE = 769;

export const COVER = { other: 0, forest: 1, grass: 2, crop: 3, built: 4, bare: 5, water: 6, wetland: 7, snow: 8 } as const;
/** Where a height comes from: lidar, a surveyed map value, a floor count, an image model, or alike neighbours. */
export const SOURCES = ['survey', 'map', 'floors', 'model', 'estimate'] as const;
export const KINDS = ['other', 'house', 'apartments', 'commercial', 'industrial', 'civic', 'religious', 'stand', 'roof', 'outbuilding'] as const;
export const ROOFS = ['unknown', 'flat', 'gabled', 'hipped', 'pyramidal', 'dome', 'skillion'] as const;

export interface Building {
  /** Metres above the ground: the top, and the underside of a part that does not reach the ground. */
  height: number;
  base: number;
  source: typeof SOURCES[number];
  kind: typeof KINDS[number];
  roof: typeof ROOFS[number];
  /** Open rings, x and z alternating, survey metres. */
  ring: Float32Array;
  holes: Float32Array[];
}

/** Unpack a .gz body. Some servers send these files with Content-Encoding, and then fetch has unpacked them already. */
export async function gunzip(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The signed value of a zigzag word split over two byte planes. */
function word(bytes: Uint8Array, high: number, low: number) {
  const v = bytes[high] << 8 | bytes[low];
  return v >>> 1 ^ -(v & 1);
}

export function decodeGrid(bytes: Uint8Array, base: number, step: number): Float32Array {
  const count = SIZE * SIZE;
  if (bytes.length !== 2 * count) throw Error(`Grid of ${bytes.length} bytes`);
  const steps = new Uint16Array(count), out = new Float32Array(count);
  for (let i = 0, row = 0; row < SIZE; row++) {
    for (let column = 0; column < SIZE; column++, i++) {
      const left = column ? steps[i - 1] : 0, up = row ? steps[i - SIZE] : 0;
      const corner = column && row ? steps[i - SIZE - 1] : 0;
      steps[i] = left + up - corner + word(bytes, i, count + i);
      out[i] = base + steps[i] * step;
    }
  }
  return out;
}

export function decodeBuildings(bytes: Uint8Array<ArrayBuffer>, x0: number, z0: number): Building[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const [count, rings, vertices] = [4, 8, 12].map(at => view.getUint32(at, true));
  const sizes = 16 + 4 * count, heights = sizes + 2 * rings, bases = heights + 2 * count, x = bases + 2 * count, z = x + 2 * vertices;
  if (String.fromCharCode(...bytes.subarray(0, 4)) !== 'GB01' || bytes.length !== z + 2 * vertices) throw Error('Not a building file');
  const out: Building[] = [];
  let ring = 0, vertex = 0, startX = 0, startZ = 0;
  for (let i = 0; i < count; i++) {
    const outlines: Float32Array[] = [];
    for (let r = 0; r < bytes[16 + i]; r++) {
      const n = view.getUint16(sizes + 2 * ring++, true), points = new Float32Array(2 * n);
      let px = startX, pz = startZ;
      for (let k = 0; k < n; k++, vertex++) {
        px = px + word(bytes, x + vertex, x + vertices + vertex) << 16 >> 16;
        pz = pz + word(bytes, z + vertex, z + vertices + vertex) << 16 >> 16;
        if (!k) [startX, startZ] = [px, pz];
        points[2 * k] = x0 + px * .2;
        points[2 * k + 1] = z0 + pz * .2;
      }
      outlines.push(points);
    }
    out.push({
      height: view.getUint16(heights + 2 * i, true) / 10, base: view.getUint16(bases + 2 * i, true) / 10,
      source: SOURCES[bytes[16 + count + i]], kind: KINDS[bytes[16 + 2 * count + i]], roof: ROOFS[bytes[16 + 3 * count + i]],
      ring: outlines[0], holes: outlines.slice(1),
    });
  }
  return out;
}
