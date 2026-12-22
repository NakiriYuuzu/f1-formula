/** Fetches a picture of public/supernova into a texture and draws its mip levels. */
export async function uploadImage(device: GPUDevice, texture: GPUTexture, path: string) {
  const response = await fetch(`../supernova/${path}`);
  if (!response.ok) throw Error(`無法載入材質 ${path}`);
  const image = await createImageBitmap(await response.blob());
  try {
    const canvas = new OffscreenCanvas(texture.width, texture.height);
    const ctx = canvas.getContext('2d')!;
    for (let mipLevel = 0; mipLevel < texture.mipLevelCount; mipLevel++) {
      const size = texture.width >> mipLevel;
      if (mipLevel === 0) ctx.drawImage(image, 0, 0, size, texture.height);
      else ctx.drawImage(canvas, 0, 0, size * 2, size * 2, 0, 0, size, size);
      device.queue.copyExternalImageToTexture({ source: canvas }, { texture, mipLevel }, [size, texture.height >> mipLevel]);
    }
  } finally { image.close(); }
}

export function imageTexture(device: GPUDevice, width: number, mipLevelCount: number, height = width, format: GPUTextureFormat = 'rgba8unorm-srgb') {
  return device.createTexture({ size: [width, height], mipLevelCount, format,
    usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
}
