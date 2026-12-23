/** Fetches a picture of public/supernova into a texture and draws its mip levels. A tall picture fills an array from top to bottom. */
export async function uploadImage(device: GPUDevice, texture: GPUTexture, path: string) {
  const response = await fetch(`./supernova/${path}`);
  if (!response.ok) throw Error(`無法載入材質 ${path}`);
  const image = await createImageBitmap(await response.blob());
  try {
    const { width, height, depthOrArrayLayers: layers } = texture, canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d')!;
    for (let layer = 0; layer < layers; layer++) for (let mipLevel = 0; mipLevel < texture.mipLevelCount; mipLevel++) {
      const size = width >> mipLevel;
      if (mipLevel) ctx.drawImage(canvas, 0, 0, size * 2, size * 2, 0, 0, size, size);
      else if (layers > 1) ctx.drawImage(image, 0, layer * height, width, height, 0, 0, width, height);
      else ctx.drawImage(image, 0, 0, size, height);
      device.queue.copyExternalImageToTexture({ source: canvas }, { texture, mipLevel, origin: [0, 0, layer] }, [size, height >> mipLevel]);
    }
  } finally { image.close(); }
}

export function imageTexture(device: GPUDevice, width: number, mipLevelCount: number, height = width, format: GPUTextureFormat = 'rgba8unorm-srgb', layers = 1) {
  return device.createTexture({ size: [width, height, layers], mipLevelCount, format,
    usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
}

/** Tiles in ground.webp and ground-relief.webp: tools/supernova/ground-textures.py. */
const TILE_COUNT = 10;
export const groundTiles = (device: GPUDevice, format: GPUTextureFormat) => imageTexture(device, 512, 10, 512, format, TILE_COUNT);
