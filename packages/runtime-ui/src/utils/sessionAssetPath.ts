const SESSION_ASSET_SESSION_PATTERNS = [
  /\/session-assets\/sessions\/([^/?#]+)(?:\/|$)/i,
  /\/session-assets\/[^/?#]+\/([^/?#]+)(?:\/|$)/i,
] as const;

export const isSessionProofImagePath = (value: string): boolean =>
  /^\/session-assets\/[\w-]+\/[\w-]+\/[^?#]+\.(?:png|jpe?g|gif|webp|avif)(?:[?#]|$)/i.test(value);

export const extractSessionIdFromSessionAssetPath = (value: string): string | null => {
  const normalized = value.split('?')[0]?.split('#')[0] ?? value;
  for (const pattern of SESSION_ASSET_SESSION_PATTERNS) {
    const match = normalized.match(pattern);
    if (match?.[1]) return decodeURIComponent(match[1]);
  }
  return null;
};
