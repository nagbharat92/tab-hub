import { getImage, putImage, withCardMediaLock } from "./media";
import { cardKey, pendingDeletionKey } from "./library";
import { isUsableThumbnail } from "./screenshot-image";

const MAX_IMAGE_BYTES = 2_500_000;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/avif", "image/gif"]);
const MAX_SIMULTANEOUS_PREVIEWS = 4;
let activePreviews = 0;
const waiting: (() => void)[] = [];

async function withPreviewSlot<T>(operation: () => Promise<T>): Promise<T> {
  if (activePreviews >= MAX_SIMULTANEOUS_PREVIEWS) {
    await new Promise<void>(resolve => waiting.push(resolve));
  } else {
    activePreviews++;
  }
  try {
    return await operation();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else activePreviews--;
  }
}

export async function getOrCacheVisual(cardId: string, previewUrl?: string): Promise<Blob | undefined> {
  const existing = await getImage(cardId);
  if (existing && await isUsableThumbnail(existing)) return existing;
  if (!previewUrl) return undefined;
  let address: URL;
  try { address = new URL(previewUrl); }
  catch { return undefined; }
  if (address.protocol !== "http:" && address.protocol !== "https:") return undefined;
  return withPreviewSlot(() => fetchPreview(cardId, address, existing));
}

async function fetchPreview(cardId: string, address: URL, invalidExisting?: Blob): Promise<Blob> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  try {
    const response = await fetch(address.href, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      signal: controller.signal
    });
    if (!response.ok || !response.body) throw new Error(`Preview responded ${response.status}.`);
    const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (!type || !IMAGE_TYPES.has(type)) throw new Error("Preview was not a supported image type.");
    const length = Number(response.headers.get("content-length"));
    if (length > MAX_IMAGE_BYTES) throw new Error("Preview exceeded the local image limit.");
    const reader = response.body.getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > MAX_IMAGE_BYTES) {
        await reader.cancel();
        throw new Error("Preview exceeded the local image limit.");
      }
      parts.push(chunk.value);
    }
    if (!size) throw new Error("Preview image was empty.");
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) {
      bytes.set(part, offset);
      offset += part.byteLength;
    }
    const image = new Blob([bytes.buffer], { type });
    if (!await isUsableThumbnail(image)) throw new Error("Preview could not be decoded as a useful image.");
    return await withCardMediaLock(cardId, async () => {
      // A real screenshot (or another cache write) may have landed while this preview was in flight:
      // never overwrite it — preserve and return the existing image instead.
      const existing = await getImage(cardId);
      if (existing) {
        if (!invalidExisting || existing.size !== invalidExisting.size || existing.type !== invalidExisting.type ||
          await isUsableThumbnail(existing)) return existing;
        const [before, after] = await Promise.all([invalidExisting.arrayBuffer(), existing.arrayBuffer()]);
        const currentBytes = new Uint8Array(after);
        if (!new Uint8Array(before).every((value, index) => value === currentBytes[index])) return existing;
      }
      const records = await chrome.storage.local.get([cardKey(cardId), pendingDeletionKey]);
      const deleting = (records[pendingDeletionKey] as { cardIds?: string[] } | undefined)?.cardIds;
      if (records[cardKey(cardId)] && !deleting?.includes(cardId)) await putImage(cardId, image);
      return image;
    });
  } finally {
    clearTimeout(timeout);
  }
}
