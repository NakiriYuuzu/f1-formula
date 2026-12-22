/** Optional features the renderer uses when the adapter has them. It must work without any of them. */
const WANTED: GPUFeatureName[] = ['timestamp-query'];

/** Default limits, so that a phone gets the same renderer. */
export function requestDevice(adapter: GPUAdapter): Promise<GPUDevice> {
  return adapter.requestDevice({ requiredFeatures: WANTED.filter(name => adapter.features.has(name)) });
}
