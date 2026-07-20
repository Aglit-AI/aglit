import path from 'path';

export type BackgroundInputAction = 'click' | 'type' | 'scroll' | 'key';

interface BackgroundInputEntry {
  appIds: string[];
  actions: BackgroundInputAction[];
  avoidForegroundFallback?: boolean;
}

const MACOS_BACKGROUND_INPUT: BackgroundInputEntry[] = [
  {
    appIds: ['*'],
    actions: ['click', 'type', 'scroll', 'key'],
    avoidForegroundFallback: true,
  },
];

const WINDOWS_BACKGROUND_INPUT: BackgroundInputEntry[] = [
  {
    appIds: ['notepad.exe', 'notepad'],
    actions: ['click', 'type', 'scroll', 'key'],
  },
];

const BACKGROUND_INPUT_WHITELIST: Partial<Record<NodeJS.Platform, BackgroundInputEntry[]>> = {
  darwin: MACOS_BACKGROUND_INPUT,
  win32: WINDOWS_BACKGROUND_INPUT,
};

const BACKGROUND_INPUT_ENABLED =
  process.env.AGLIT_BACKGROUND_INPUT_ENABLED !== 'false' &&
  (process.platform === 'darwin' || process.env.AGLIT_BACKGROUND_INPUT_ENABLED === 'true');
const STRICT_BACKGROUND_WHITELIST = process.env.AGLIT_BACKGROUND_INPUT_STRICT === 'true';

const normalizeIdentifier = (value?: string | null): string[] => {
  if (!value) {
    return [];
  }
  const lower = value.toLowerCase();
  const identifiers = new Set<string>([lower]);
  const base = path.basename(lower);
  identifiers.add(base);
  if (base.endsWith('.exe')) {
    identifiers.add(base.replace(/\.exe$/i, ''));
  }
  return Array.from(identifiers);
};

export const isBackgroundInputAllowed = (options: {
  appId?: string | null;
  appName?: string | null;
  action: BackgroundInputAction;
  platform?: NodeJS.Platform;
}): boolean => {
  if (!BACKGROUND_INPUT_ENABLED) {
    return false;
  }
  const platform = options.platform ?? process.platform;
  const entries = BACKGROUND_INPUT_WHITELIST[platform] ?? [];
  if (entries.length === 0) {
    return false;
  }

  const candidates = [
    ...normalizeIdentifier(options.appId ?? undefined),
    ...normalizeIdentifier(options.appName ?? undefined),
  ];

  if (candidates.length === 0) {
    return false;
  }

  const matchedEntry = entries.find(entry => {
    if (!entry.actions.includes(options.action)) {
      return false;
    }
    return entry.appIds.some(id => id === '*' || candidates.includes(id.toLowerCase()));
  });

  if (matchedEntry) {
    return true;
  }

  if (!BACKGROUND_INPUT_ENABLED) {
    return false;
  }

  return false;
};

export const shouldAvoidForegroundFallback = (options: {
  appId?: string | null;
  appName?: string | null;
  action: BackgroundInputAction;
  platform?: NodeJS.Platform;
}): boolean => {
  if (!BACKGROUND_INPUT_ENABLED) {
    return false;
  }

  const platform = options.platform ?? process.platform;
  const entries = BACKGROUND_INPUT_WHITELIST[platform] ?? [];
  if (entries.length === 0) {
    return false;
  }

  const candidates = [
    ...normalizeIdentifier(options.appId ?? undefined),
    ...normalizeIdentifier(options.appName ?? undefined),
  ];
  if (candidates.length === 0) {
    return false;
  }

  return entries.some(entry => {
    if (!entry.avoidForegroundFallback || !entry.actions.includes(options.action)) {
      return false;
    }
    return entry.appIds.some(id => id === '*' || candidates.includes(id.toLowerCase()));
  });
};
