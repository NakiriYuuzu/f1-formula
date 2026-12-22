import type { FrameView } from './layer';

/**
 * Textures that depend on the pixels of a view. Split-screen views may differ in size, so every size of a frame is kept,
 * and one the last frame did not use is freed.
 */
export function perSize<T extends { dispose(): void }>(create: (width: number, height: number) => T) {
  const kept = new Map<string, { value: T; used: boolean }>();
  return {
    /** Call once per view. */
    get({ first, width, height }: Pick<FrameView, 'first' | 'width' | 'height'>): T {
      if (first) for (const [key, entry] of kept) {
        if (!entry.used) { entry.value.dispose(); kept.delete(key); }
        entry.used = false;
      }
      const key = `${width}x${height}`;
      let entry = kept.get(key);
      if (!entry) kept.set(key, entry = { value: create(width, height), used: true });
      entry.used = true;
      return entry.value;
    },
    dispose() { for (const { value } of kept.values()) value.dispose(); kept.clear(); },
  };
}
