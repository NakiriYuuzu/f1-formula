/** Records in order of birth, the oldest overwritten first. One Float32Array, mirrored into a GPU buffer. */
export class Ring {
  readonly data: Float32Array<ArrayBuffer>;
  /** records written so far: number `i` stands at i % capacity */
  head = 0;
  private lost = 0;
  private sent = 0;
  private sentTo?: GPUBuffer;

  /** `born` is the place of the birth time in a record. */
  constructor(readonly capacity: number, readonly floats: number, private readonly born: number) {
    this.data = new Float32Array(capacity * floats);
  }

  /** The place of record `i` in `data`. */
  at(i: number) { return i % this.capacity * this.floats; }
  /** The birth of the record that is overwritten next, or -Infinity while there is room. */
  get oldest() { return this.lost ? this.bornAt(this.lost) : -Infinity; }
  bornAt(i: number) { return this.data[this.at(i) + this.born]; }

  /** Gives the number of the new record. */
  push(record: ArrayLike<number>) {
    this.data.set(record, this.at(this.head));
    this.lost = Math.max(this.lost, this.head + 1 - this.capacity);
    return this.head++;
  }
  /** Writes a record again that is still growing. Its birth stays. */
  replace(i: number, record: ArrayLike<number>) {
    if (i < this.lost) return;
    this.data.set(record, this.at(i));
    this.sent = Math.min(this.sent, i);
  }

  /** The first record that is younger than `age` at `time`, or the oldest there is. */
  since(time: number, age: number) {
    let low = this.lost, high = this.head;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.bornAt(middle) < time - age) low = middle + 1; else high = middle;
    }
    return low;
  }

  /** The clock went back: what was born at `time` or later has not happened. */
  forget(time: number) {
    while (this.head > this.lost && this.bornAt(this.head - 1) >= time) this.head--;
    this.sent = Math.min(this.sent, this.head);
  }

  /** The same records under the same numbers in a ring of another size, as many of the last as it holds. */
  resized(capacity: number) {
    const next = new Ring(capacity, this.floats, this.born);
    next.head = next.lost = Math.max(this.lost, this.head - capacity);
    while (next.head < this.head) next.push(this.data.subarray(this.at(next.head), this.at(next.head) + this.floats));
    return next;
  }

  /** Copies what is new into `buffer`, which has the size of `data`: into another buffer than last time, everything. */
  upload(queue: GPUQueue, buffer: GPUBuffer) {
    if (buffer !== this.sentTo) { this.sentTo = buffer; this.sent = 0; }
    const { capacity, floats, head } = this;
    for (let i = Math.max(this.sent, this.lost); i < head;) {
      const slot = i % capacity, count = Math.min(head - i, capacity - slot);
      queue.writeBuffer(buffer, slot * floats * 4, this.data, slot * floats, count * floats);
      i += count;
    }
    this.sent = head;
  }
}
