const CANONICAL_BROWSER_ICON_BY_APP = [
  { match: 'chrome', icon: 'https://cdn.simpleicons.org/googlechrome' },
  { match: 'safari', icon: 'https://cdn.simpleicons.org/safari' },
  { match: 'firefox', icon: 'https://cdn.simpleicons.org/firefoxbrowser' },
  { match: 'edge', icon: 'https://cdn.simpleicons.org/microsoftedge' },
] as const;

export const resolveCanonicalToolAppIcon = (
  appId: string | null | undefined,
  candidateIcon: string | null | undefined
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
  // A browser tool represents the browser application, not the current page.
  // Keep this backend-owned and deterministic so a Google page favicon can never
  // replace the Google Chrome application icon in chat/tool presentation.
  return browserIcon;
};
