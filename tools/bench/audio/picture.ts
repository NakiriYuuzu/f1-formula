/** A piece at a glance: third-octave bands (bottom 50 Hz, top 16 kHz) over time, a line where a section begins, the loudness of every 0.4 s below. */
import { writeFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import { BANDS, FRAME, loudnessCurve, spectra, toDb } from './meter';

const ROW = 9, STRIP = 90;

export function picture(path: string, channels: readonly Float32Array[], lines: readonly number[]): void {
  const frames = spectra(channels), curve = loudnessCurve(channels, 0.4);
  const width = frames.length, height = BANDS.length * ROW + STRIP;
  const top = toDb(Math.max(...frames.map((f) => Math.max(...f))));
  // one filter byte, then grey levels
  const rows = Buffer.alloc((width + 1) * height);
  const dot = (x: number, y: number, value: number): void => void (rows[y * (width + 1) + 1 + x] = Math.max(0, Math.min(255, value)));
  frames.forEach((bands, x) => {
    BANDS.forEach((_, b) => {
      for (let i = 0; i < ROW; i++) dot(x, (BANDS.length - 1 - b) * ROW + i, 255 + ((toDb(bands[b] + 1e-12) - top) * 255) / 60);
    });
    // the strip spans 36 LU, from -46 to -10 LUFS
    const bar = ((curve[Math.round(x * FRAME * 100)] ?? -Infinity) + 46) / 36;
    for (let y = 0; y < STRIP; y++) dot(x, height - 1 - y, y < bar * STRIP ? 170 : 0);
  });
  for (const line of lines) for (let y = 0; y < height; y += 2) dot(Math.round(line / FRAME), y, 255);

  const chunk = (type: string, data: Buffer): Buffer => {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'latin1');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, data.length + 8)), data.length + 8);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bits; the rest stays 0: grey, no interlace
  writeFileSync(path, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]));
}
