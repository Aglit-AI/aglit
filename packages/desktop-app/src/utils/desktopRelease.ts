export type DesktopPlatform = 'mac' | 'win';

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

const DEFAULT_RELEASE_REPOS: Record<DesktopPlatform, string> = {
  mac: 'Aglit-AI/desktop-app-release-mac',
  win: 'Aglit-AI/desktop-app-release-win',
};

const DEFAULT_ASSET_EXTENSIONS: Record<DesktopPlatform, string[]> = {
  mac: ['.dmg', '.zip'],
  win: ['.exe'],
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
    // Not a GitHub URL, fall through to slug normalization.
  }

  return trimmed.replace(/^\/+|\/+$/g, '');
};

const resolveRepoForPlatform = (platform: DesktopPlatform): string => {
  const platformOverrideKey =
    platform === 'mac' ? 'VITE_DESKTOP_RELEASE_REPO_MAC' : 'VITE_DESKTOP_RELEASE_REPO_WIN';
  const platformOverride = readEnv(platformOverrideKey);
  const globalOverride = readEnv('VITE_DESKTOP_RELEASE_REPO');

  if (platformOverride) {
    return normalizeRepoSlug(platformOverride);
  }
  if (globalOverride) {
    return normalizeRepoSlug(globalOverride);
  }

  return normalizeRepoSlug(DEFAULT_RELEASE_REPOS[platform]);
};

export const getDesktopReleaseTargetFor = (platform: DesktopPlatform): DesktopReleaseTarget => {
  const repo = resolveRepoForPlatform(platform);

  return {
    platform,
    repo,
    releaseApiUrl: `https://api.github.com/repos/${repo}/releases/latest`,
    releasePageUrl: `https://github.com/${repo}/releases`,
    assetExtensions: DEFAULT_ASSET_EXTENSIONS[platform],
  };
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

  const normalizedExtensions = assetExtensions.map(extension => extension.toLowerCase());
  for (const extension of normalizedExtensions) {
    const match = assets.find(asset => {
      if (!asset || typeof asset !== 'object') {
        return false;
      }
      const name = (asset as { name?: unknown }).name;
      return typeof name === 'string' && name.toLowerCase().endsWith(extension);
    });

    if (match && typeof (match as ReleaseAsset).name === 'string') {
      return match as ReleaseAsset;
    }
  }

  return null;
};
