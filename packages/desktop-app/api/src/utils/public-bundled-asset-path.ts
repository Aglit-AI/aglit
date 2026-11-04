/** A public asset URL may name only a file below the built UI assets directory. */
export function parsePublicBundledAssetPath(rawPath: string): {
  relativePath: string;
  urlPath: string;
} | null {
  if (!rawPath.startsWith('/') || rawPath.startsWith('//')) return null;
  const rawSegments = rawPath.slice(1).split('/');
  if (rawSegments.some(segment => !segment)) return null;

  const segments: string[] = [];
  for (const rawSegment of rawSegments) {
    let segment: string;
    try {
      segment = decodeURIComponent(rawSegment);
    } catch {
      return null;
    }
    if (!segment || segment === '.' || segment === '..' ||
        /[/%\\\x00-\x1f\x7f]/.test(segment)) return null;
    segments.push(segment);
  }

  return {
    relativePath: segments.join('/'),
    urlPath: segments.map(encodeURIComponent).join('/'),
  };
}
