/** WAV files: 24-bit PCM out; 16-bit and 24-bit PCM and 32-bit float in. */
import { readFileSync, writeFileSync } from 'node:fs';

export function writeWav(path: string, channels: readonly Float32Array[], rate: number): void {
  const count = channels.length, frames = channels[0].length, bytes = frames * count * 3;
  const out = Buffer.alloc(44 + bytes);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + bytes, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(count, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * count * 3, 28);
  out.writeUInt16LE(count * 3, 32);
  out.writeUInt16LE(24, 34);
  out.write('data', 36);
  out.writeUInt32LE(bytes, 40);
  for (let i = 0, at = 44; i < frames; i++) {
    for (const samples of channels) {
      // what is over full scale clips here as it does in the sound card
      out.writeIntLE(Math.max(-8388608, Math.min(8388607, Math.round(samples[i] * 8388608))), at, 3);
      at += 3;
    }
  }
  writeFileSync(path, out);
}

export function readWav(path: string): { channels: Float32Array[]; rate: number } {
  const file = readFileSync(path);
  let count = 0, rate = 0, bits = 0;
  for (let at = 12; at + 8 <= file.length;) {
    const id = file.toString('latin1', at, at + 4), size = file.readUInt32LE(at + 4), body = at + 8;
    if (id === 'fmt ') [count, rate, bits] = [file.readUInt16LE(body + 2), file.readUInt32LE(body + 4), file.readUInt16LE(body + 14)];
    if (id === 'data') {
      const width = bits / 8, frames = Math.floor(Math.min(size, file.length - body) / (width * count));
      const read = bits === 32 ? (i: number) => file.readFloatLE(i) : (i: number) => file.readIntLE(i, width) / 2 ** (bits - 1);
      return { rate, channels: Array.from({ length: count }, (_, c) => Float32Array.from({ length: frames }, (_, i) => read(body + (i * count + c) * width))) };
    }
    at = body + size + (size % 2);
  }
  throw Error(`${path}: no audio in it`);
}
