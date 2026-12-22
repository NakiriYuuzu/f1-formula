/** GPU time of whole frames, from the first render pass to the last. Only where the device has timestamp-query. */
export function createTimer(device: GPUDevice) {
  if (!device.features.has('timestamp-query')) return undefined;
  const querySet = device.createQuerySet({ type: 'timestamp', count: 2 });
  const resolved = device.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
  const readable = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  let busy = false, disposed = false, latest: number | undefined;
  return {
    get start(): GPURenderPassTimestampWrites { return { querySet, beginningOfPassWriteIndex: 0 }; },
    get stop(): GPURenderPassTimestampWrites { return { querySet, endOfPassWriteIndex: 1 }; },
    /** Submit the frame's last commands through this. A frame that ends while the previous result is still on its way is not measured. */
    submit(encoder: GPUCommandEncoder) {
      const measure = !busy;
      if (measure) {
        encoder.resolveQuerySet(querySet, 0, 2, resolved, 0);
        encoder.copyBufferToBuffer(resolved, 0, readable, 0, 16);
      }
      device.queue.submit([encoder.finish()]);
      if (!measure) return;
      busy = true;
      readable.mapAsync(GPUMapMode.READ).then(() => {
        const [start, stop] = new BigUint64Array(readable.getMappedRange());
        readable.unmap();
        // Zero or backwards: the browser withheld the values.
        if (stop > start) latest = Number(stop - start) / 1e6;
        busy = false;
      }, () => { if (!disposed) busy = false; });
    },
    /** The newest measurement in ms, once. */
    take() { const ms = latest; latest = undefined; return ms; },
    dispose() { disposed = true; querySet.destroy(); resolved.destroy(); readable.destroy(); },
  };
}
