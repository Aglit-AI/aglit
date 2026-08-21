const CANONICAL_BROWSER_ICON_BY_APP = [
  { match: 'chrome', icon: 'https://cdn.simpleicons.org/googlechrome' },
  { match: 'safari', icon: 'https://cdn.simpleicons.org/safari' },
  { match: 'firefox', icon: 'https://cdn.simpleicons.org/firefoxbrowser' },
  { match: 'edge', icon: 'https://cdn.simpleicons.org/microsoftedge' },
] as const;

const isLegacyBrowserFavicon = (value: string): boolean =>
  value.includes('www.google.com/s2/favicons') &&
  (value.includes('google.com%2Fchrome') ||
    value.includes('apple.com%2Fsafari') ||
    value.includes('mozilla.org%2Ffirefox') ||
    value.includes('microsoft.com%2Fedge'));

export const resolveCanonicalToolAppIcon = (
  appId: unknown,
  candidateIcon: unknown
): string | null => {
  const normalizedIcon =
    typeof candidateIcon === 'string' && candidateIcon.trim().length > 0
      ? candidateIcon.trim()
      : null;
  const normalizedAppId = typeof appId === 'string' ? appId.trim().toLowerCase() : '';
  const browserIcon = CANONICAL_BROWSER_ICON_BY_APP.find(entry =>
    normalizedAppId.includes(entry.match)
  )?.icon;

  if (!browserIcon) {
    return normalizedIcon;
  }
  if (!normalizedIcon || isLegacyBrowserFavicon(normalizedIcon)) {
    return browserIcon;
  }
  return normalizedIcon;
};
