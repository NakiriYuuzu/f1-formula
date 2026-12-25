/**
 * What is made of the models alone and stays the same when the graphics settings change. The renderer that draws and the one that is being
 * built for its place hold it together, and the last of them frees it: made anew it would stop the race for a quarter of a second.
 */
export function shared<Source extends object, Made extends { dispose(): void }>(make: (device: GPUDevice, source: Source) => Made) {
  const held = new WeakMap<Source, { made: Made; users: number }>();
  return (device: GPUDevice, source: Source): Made => {
    const one = held.get(source) ?? { made: make(device, source), users: 0 };
    held.set(source, one);
    one.users++;
    return { ...one.made, dispose() { if (--one.users === 0) { held.delete(source); one.made.dispose(); } } };
  };
}
