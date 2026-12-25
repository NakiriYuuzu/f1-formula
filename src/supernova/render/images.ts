import { nextTask } from '../../app/tasks';
import type { SignSheet } from '../circuit/signs';

/** Fetches a picture of public/supernova into a texture and draws its mip levels. A tall picture fills an array from top to bottom. */
export async function uploadImage(device: GPUDevice, texture: GPUTexture, path: string) {
  const response = await fetch(`./supernova/${path}`);
  if (!response.ok) throw Error(`無法載入材質 ${path}`);
  const image = await createImageBitmap(await response.blob());
  try {
    const { width, height, depthOrArrayLayers: layers } = texture, canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d')!;
    for (let layer = 0; layer < layers; layer++) {
      if (layer) await nextTask();
      for (let mipLevel = 0; mipLevel < texture.mipLevelCount; mipLevel++) {
        const size = width >> mipLevel;
        if (mipLevel) ctx.drawImage(canvas, 0, 0, size * 2, size * 2, 0, 0, size, size);
        else if (layers > 1) ctx.drawImage(image, 0, layer * height, width, height, 0, 0, width, height);
        else ctx.drawImage(image, 0, 0, size, height);
        device.queue.copyExternalImageToTexture({ source: canvas }, { texture, mipLevel, origin: [0, 0, layer] }, [size, height >> mipLevel]);
      }
    }
  } finally { image.close(); }
}

export function imageTexture(device: GPUDevice, width: number, mipLevelCount: number, height = width, format: GPUTextureFormat = 'rgba8unorm-srgb', layers = 1) {
  return device.createTexture({ size: [width, height, layers], mipLevelCount, format,
    usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
}

/** What is written on the hoardings, with its mip levels: means of 2 x 2 texels. */
export function signTexture(device: GPUDevice, { width, height, data }: SignSheet) {
  const texture = device.createTexture({ label: 'signs', size: [width, height], mipLevelCount: 1 + Math.floor(Math.log2(Math.min(width, height))), format: 'rg8unorm', usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING });
  for (let mipLevel = 0; mipLevel < texture.mipLevelCount; mipLevel++) {
    device.queue.writeTexture({ texture, mipLevel }, data, { bytesPerRow: 2 * width }, [width, height]);
    const row = 2 * width, half = new Uint8Array(data.length / 4);
    for (let y = 0, to = 0; y + 1 < height; y += 2) for (let x = 0; x + 1 < width; x += 2) for (let c = 0; c < 2; c++) {
      const at = y * row + 2 * x + c;
      half[to++] = data[at] + data[at + 2] + data[at + row] + data[at + row + 2] + 2 >> 2;
    }
    data = half; width >>= 1; height >>= 1;
  }
  return texture;
}

/** Tiles in ground.webp and ground-relief.webp: tools/supernova/ground-textures.py. */
const TILE_COUNT = 10;
export const groundTiles = (device: GPUDevice, format: GPUTextureFormat) => imageTexture(device, 512, 10, 512, format, TILE_COUNT);
