import { COMPUTER_APP_ICONS } from '@aglit-ai/types';

import { getBrowserAppIcon } from '../core/browser/browser-app-icons';

const CANONICAL_BROWSER_ICON_BY_APP = [
  { match: 'chrome', icon: COMPUTER_APP_ICONS.chrome },
  { match: 'safari', icon: getBrowserAppIcon('safari') },
  { match: 'firefox', icon: getBrowserAppIcon('firefox') },
  { match: 'edge', icon: getBrowserAppIcon('edge') },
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
