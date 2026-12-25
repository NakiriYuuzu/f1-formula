/** Recordings in files and in memory (src/app/record/format.ts has the format). */
import { gunzipSync, gzipSync } from 'node:zlib';
import { chunkBytes, fileHead, filePart, readRecording, type Chunk, type Recording } from '../../../src/app/record/format';
import type { Keeper } from '../../../src/app/record/tape';

export const parse = (file: Uint8Array): Recording => readRecording(file, (bytes) => new Uint8Array(gunzipSync(bytes)));
export const load = async (path: string): Promise<Recording> => parse(new Uint8Array(await Bun.file(path).arrayBuffer()));

/** Keeps a recording as the page does, in memory: each chunk gzipped on its own. */
export class Shelf implements Keeper {
  name = '';
  closed = false;
  private parts: Uint8Array[] = [];

  open(name: string, header: object): void {
    this.name = name;
    this.closed = false;
    this.parts = [fileHead(header)];
  }

  chunk(chunk: Chunk): void {
    this.parts.push(filePart(gzipSync(chunkBytes(chunk)), true));
  }

  close(): void {
    this.closed = true;
  }

  get file(): Uint8Array {
    return new Uint8Array(Buffer.concat(this.parts));
  }
}
