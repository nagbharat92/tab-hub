// Decode rather than trusting MIME/byte count: tracking pixels and invalid image responses must not
// permanently suppress a real thumbnail. Timed-out decoders still release any late bitmap.
export async function isUsableThumbnail(blob: Blob, screenshot = false): Promise<boolean> {
  if (screenshot) {
    const [start, end] = await Promise.all([blob.slice(0, 2).arrayBuffer(), blob.slice(-2).arrayBuffer()]);
    const header = new Uint8Array(start);
    const trailer = new Uint8Array(end);
    if (header[0] !== 0xff || header[1] !== 0xd8 || trailer[0] !== 0xff || trailer[1] !== 0xd9) return false;
  }
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const decoding = Promise.resolve().then(() => createImageBitmap(blob)).then(bitmap => {
    try {
      if (expired || bitmap.width <= 1 || bitmap.height <= 1) return false;
      if (!screenshot) return true;
      if (blob.type !== "image/jpeg" || bitmap.width < 16 || bitmap.height < 16) return false;
      const canvas = new OffscreenCanvas(128, 128);
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) return false;
      context.drawImage(bitmap, 0, 0, 128, 128);
      const pixels = context.getImageData(0, 0, 128, 128).data;
      // A uniform compositor frame is not a rendered page, even when encoded as a full-size JPEG.
      for (let i = 4; i < pixels.length; i += 4) {
        if (Math.abs(pixels[i]! - pixels[0]!) > 8 || Math.abs(pixels[i + 1]! - pixels[1]!) > 8 ||
          Math.abs(pixels[i + 2]! - pixels[2]!) > 8) return true;
      }
      return false;
    } finally {
      bitmap.close();
    }
  }).catch(() => false);
  try {
    return await Promise.race([
      decoding,
      new Promise<boolean>(resolve => { timer = setTimeout(() => { expired = true; resolve(false); }, 2_000); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
