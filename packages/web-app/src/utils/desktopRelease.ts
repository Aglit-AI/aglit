export type DesktopPlatform = 'mac' | 'win' | 'linux' | 'unknown';

type ReleaseAsset = {
  name: string;
  browser_download_url?: string;
};

type DesktopReleaseTarget = {
  platform: DesktopPlatform;
  repo: string;
  releaseApiUrl: string;
  releasePageUrl: string;
  assetExtensions: string[];
};

const DEFAULT_RELEASE_REPOS: Record<Exclude<DesktopPlatform, 'unknown'>, string> = {
  mac: 'Aglit-AI/desktop-app-release-mac',
  win: 'Aglit-AI/desktop-app-release-win',
  linux: 'Aglit-AI/desktop-app-release-linux',
};

const DEFAULT_ASSET_EXTENSIONS: Record<Exclude<DesktopPlatform, 'unknown'>, string[]> = {
  mac: ['.dmg', '.zip'],
  win: ['.exe'],
  linux: ['.appimage'],
};

const readEnv = (key: string): string => {
  try {
    const env = import.meta.env as Record<string, string | undefined> | undefined;
    return env?.[key]?.trim() ?? '';
  } catch {
    return '';
  }
};

const normalizeRepoSlug = (value: string): string => {
  const trimmed = value.trim();
  if (!trimmed) {
    return trimmed;
  }

  try {
    const url = new URL(trimmed);
    if (url.hostname.endsWith('github.com')) {
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts.length >= 2) {
        return `${parts[0]}/${parts[1]}`;
      }
    }
  } catch {
    // Not a URL, fall through to slug normalization.
  }

  return trimmed.replace(/^\/+|\/+$/g, '');
};

const detectDesktopPlatform = (): DesktopPlatform => {
  if (typeof navigator === 'undefined') {
    return 'unknown';
  }

  const platformHint =
    (navigator as any).userAgentData?.platform ?? navigator.platform ?? navigator.userAgent ?? '';
  const userAgent = navigator.userAgent ?? '';
  const haystack = `${platformHint} ${userAgent}`.toLowerCase();

  if (haystack.includes('win')) {
    return 'win';
  }
  if (haystack.includes('mac')) {
    return 'mac';
  }
  if (haystack.includes('linux')) {
    return 'linux';
  }

  return 'unknown';
};

const resolveRepoForPlatform = (platform: DesktopPlatform): string => {
  const platformOverrideKey =
    platform === 'mac'
      ? 'VITE_DESKTOP_RELEASE_REPO_MAC'
      : platform === 'win'
        ? 'VITE_DESKTOP_RELEASE_REPO_WIN'
        : platform === 'linux'
          ? 'VITE_DESKTOP_RELEASE_REPO_LINUX'
          : '';

  const platformOverride = platformOverrideKey ? readEnv(platformOverrideKey) : '';
  const globalOverride = readEnv('VITE_DESKTOP_RELEASE_REPO');

  if (platformOverride) {
    return normalizeRepoSlug(platformOverride);
  }
  if (globalOverride) {
    return normalizeRepoSlug(globalOverride);
  }
  if (platform !== 'unknown') {
    return normalizeRepoSlug(DEFAULT_RELEASE_REPOS[platform]);
  }
  return normalizeRepoSlug(DEFAULT_RELEASE_REPOS.mac);
};

const resolveAssetExtensions = (platform: DesktopPlatform): string[] => {
  if (platform === 'unknown') {
    return DEFAULT_ASSET_EXTENSIONS.mac;
  }
  return DEFAULT_ASSET_EXTENSIONS[platform];
};

export const getDesktopReleaseTargetFor = (platform: DesktopPlatform): DesktopReleaseTarget => {
  const repo = resolveRepoForPlatform(platform);
  const releaseApiUrl = `https://api.github.com/repos/${repo}/releases/latest`;
  const releasePageUrl = `https://github.com/${repo}/releases`;

  return {
    platform,
    repo,
    releaseApiUrl,
    releasePageUrl,
    assetExtensions: resolveAssetExtensions(platform),
  };
};

export const getDesktopReleaseTarget = (): DesktopReleaseTarget => {
  const platform = detectDesktopPlatform();
  return getDesktopReleaseTargetFor(platform);
};

export const findReleaseAsset = (
  release: unknown,
  assetExtensions: string[]
): ReleaseAsset | null => {
  if (!release || typeof release !== 'object') {
    return null;
  }

  const assets = (release as { assets?: unknown }).assets;
  if (!Array.isArray(assets)) {
    return null;
  }

  const normalizedExtensions = assetExtensions.map(ext => ext.toLowerCase());

  for (const extension of normalizedExtensions) {
    const match = assets.find(asset => {
      if (!asset || typeof asset !== 'object') {
        return false;
      }
      const name = (asset as { name?: unknown }).name;
      if (typeof name !== 'string') {
        return false;
      }
      return name.toLowerCase().endsWith(extension);
    });

    if (match && typeof (match as ReleaseAsset).name === 'string') {
      return match as ReleaseAsset;
    }
  }

  return null;
};
