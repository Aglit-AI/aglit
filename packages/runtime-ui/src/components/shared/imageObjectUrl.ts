import { useEffect, useMemo } from 'react';

// Chrome keeps the native copy of every distinct `data:` URL an <img> has loaded for
// the life of the document. Measured in a Console tab: 321 MB of unique PNG data URLs
// cycled through one hidden <img> raised the renderer footprint by ~330-400 MB, again on
// every repetition, while the JS heap stayed flat. Refreshing device previews and tool
// screenshots therefore grew long-open Console tabs without bound. Revoked blob: URLs
// cost roughly a quarter of that, so render large image data URLs through one.
const MIN_OBJECT_URL_DATA_LENGTH = 8 * 1024;
const BASE64_IMAGE_DATA_URL = /^data:(image\/[a-z0-9.+-]+)(?:;[a-z0-9=._+-]+)*;base64,/i;

const canUseObjectUrls = (): boolean =>
  typeof URL !== 'undefined' &&
  typeof URL.createObjectURL === 'function' &&
  typeof URL.revokeObjectURL === 'function' &&
  typeof Blob !== 'undefined' &&
  typeof atob === 'function';

export function shouldRenderAsObjectUrl(src: string | null | undefined): src is string {
  return Boolean(
    src &&
      src.length >= MIN_OBJECT_URL_DATA_LENGTH &&
      BASE64_IMAGE_DATA_URL.test(src.slice(0, 128)) &&
      canUseObjectUrls()
  );
}

/** Returns a new object URL the caller must revoke, or null when the input cannot convert. */
export function createImageObjectUrl(dataUrl: string): string | null {
  const header = BASE64_IMAGE_DATA_URL.exec(dataUrl.slice(0, 128));
  if (!header || !canUseObjectUrls()) return null;
  try {
    const binary = atob(dataUrl.slice(header[0].length));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return URL.createObjectURL(new Blob([bytes], { type: header[1].toLowerCase() }));
  } catch {
    return null;
  }
}

/**
 * Render-time source for an <img>. Large base64 image data URLs become a component-owned
 * blob: URL that is revoked when the source changes or the component unmounts; every other
 * source is returned unchanged. Keep passing the original data URL to callers and caches.
 */
export function useImageObjectUrl<T extends string | null | undefined>(src: T): T | string {
  const objectUrl = useMemo(
    () => (shouldRenderAsObjectUrl(src) ? createImageObjectUrl(src) : null),
    [src]
  );
  useEffect(() => {
    if (!objectUrl) return undefined;
    return () => URL.revokeObjectURL(objectUrl);
  }, [objectUrl]);
  return objectUrl ?? src;
}

/** Decode a candidate image without loading a data URL into the document's image cache. */
export async function decodeImageSource(src: string): Promise<void> {
  const objectUrl = shouldRenderAsObjectUrl(src) ? createImageObjectUrl(src) : null;
  const image = new Image();
  image.src = objectUrl ?? src;
  try {
    await image.decode();
  } finally {
    image.src = '';
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}
