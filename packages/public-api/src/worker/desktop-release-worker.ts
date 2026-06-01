import { Hono, type Context, type MiddlewareHandler } from 'hono';

type DesktopPlatform = 'mac' | 'win' | 'linux';

type GitHubReleaseAsset = {
  name?: string;
  url?: string;
  browser_download_url?: string;
  content_type?: string;
  size?: number;
};

type GitHubRelease = {
  tag_name?: string;
  name?: string;
  html_url?: string;
  published_at?: string;
  assets?: GitHubReleaseAsset[];
};

type DesktopReleaseTarget = {
  platform: DesktopPlatform;
  repo: string;
  primaryAssetExtensions: string[];
  managedUpdateAssetExtensions: string[];
};

type DesktopReleaseWorkerEnv = {
  PUBLIC_API_DESKTOP_RELEASE_GITHUB_TOKEN?: string;
  PUBLIC_API_DESKTOP_RELEASE_REPO_DEFAULT?: string;
  PUBLIC_API_DESKTOP_RELEASE_REPO_MAC?: string;
  PUBLIC_API_DESKTOP_RELEASE_REPO_WIN?: string;
  PUBLIC_API_DESKTOP_RELEASE_REPO_LINUX?: string;
};

export type DesktopReleaseWorkerDependencies = {
  requireAuth: MiddlewareHandler;
};

const RELEASE_TARGETS: Record<DesktopPlatform, DesktopReleaseTarget> = {
  mac: {
    platform: 'mac',
    repo: 'Aglit-AI/desktop-app-release-mac',
    primaryAssetExtensions: ['.dmg', '.zip'],
    managedUpdateAssetExtensions: ['.zip'],
  },
  win: {
    platform: 'win',
    repo: 'Aglit-AI/desktop-app-release-win',
    primaryAssetExtensions: ['.exe', '.msi', '.zip'],
    managedUpdateAssetExtensions: ['.exe', '.msi'],
  },
  linux: {
    platform: 'linux',
    repo: 'Aglit-AI/desktop-app-release-linux',
    primaryAssetExtensions: ['.appimage', '.zip', '.deb', '.rpm', '.tar.gz'],
    managedUpdateAssetExtensions: ['.appimage', '.deb', '.rpm', '.tar.gz'],
  },
};

const toPlatform = (value: string | undefined): DesktopPlatform | null =>
  value === 'mac' || value === 'win' || value === 'linux' ? value : null;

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
    // Not a URL. Fall through to slug normalization.
  }

  return trimmed.replace(/^\/+|\/+$/g, '');
};

const getReleaseTarget = (
  env: DesktopReleaseWorkerEnv,
  platform: DesktopPlatform
): DesktopReleaseTarget => {
  const defaults = RELEASE_TARGETS[platform];
  const platformRepo =
    platform === 'mac'
      ? env.PUBLIC_API_DESKTOP_RELEASE_REPO_MAC
      : platform === 'win'
        ? env.PUBLIC_API_DESKTOP_RELEASE_REPO_WIN
        : env.PUBLIC_API_DESKTOP_RELEASE_REPO_LINUX;
  const repo =
    platformRepo?.trim() || env.PUBLIC_API_DESKTOP_RELEASE_REPO_DEFAULT?.trim() || defaults.repo;
  return {
    ...defaults,
    repo: normalizeRepoSlug(repo),
  };
};

const findAssetByName = (release: GitHubRelease, assetName: string): GitHubReleaseAsset | null => {
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const normalizedName = assetName.trim().toLowerCase();
  return (
    assets.find(
      asset => typeof asset.name === 'string' && asset.name.toLowerCase() === normalizedName
    ) ?? null
  );
};

const findFirstAssetByExtensions = (
  release: GitHubRelease,
  extensions: string[]
): GitHubReleaseAsset | null => {
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const eligibleAssets = assets.filter(asset => {
    const name = typeof asset.name === 'string' ? asset.name.toLowerCase() : '';
    return (
      name.length > 0 &&
      !name.endsWith('.blockmap') &&
      !name.endsWith('.yml') &&
      !name.endsWith('.yaml')
    );
  });
  for (const extension of extensions) {
    const normalizedExtension = extension.toLowerCase();
    const match = eligibleAssets.find(
      asset =>
        typeof asset.name === 'string' && asset.name.toLowerCase().endsWith(normalizedExtension)
    );
    if (match) {
      return match;
    }
  }
  return eligibleAssets[0] ?? null;
};

const buildApiAssetPath = (platform: DesktopPlatform, assetName: string): string =>
  `/api/users/me/desktop/releases/${encodeURIComponent(platform)}/assets/${encodeURIComponent(assetName)}`;

const buildApiManifestPath = (platform: DesktopPlatform, manifestName: string): string =>
  `/api/users/me/desktop/releases/${encodeURIComponent(platform)}/${encodeURIComponent(manifestName)}`;

const serializeReleaseAsset = (platform: DesktopPlatform, asset: GitHubReleaseAsset) => {
  const name = typeof asset.name === 'string' ? asset.name : '';
  return {
    name,
    contentType: asset.content_type ?? null,
    size: typeof asset.size === 'number' ? asset.size : null,
    url: buildApiAssetPath(platform, name),
  };
};

const createGitHubHeaders = (env: DesktopReleaseWorkerEnv): HeadersInit => {
  const token = env.PUBLIC_API_DESKTOP_RELEASE_GITHUB_TOKEN?.trim();
  return {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'aglit-public-api-desktop-release-worker',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
};

const fetchLatestRelease = async (
  env: DesktopReleaseWorkerEnv,
  target: DesktopReleaseTarget
): Promise<GitHubRelease> => {
  const response = await fetch(`https://api.github.com/repos/${target.repo}/releases/latest`, {
    headers: createGitHubHeaders(env),
  });

  if (!response.ok) {
    throw new Error(`GitHub release lookup failed for ${target.repo}: ${response.status}`);
  }

  return (await response.json()) as GitHubRelease;
};

const createAssetProxyResponse = async (
  env: DesktopReleaseWorkerEnv,
  asset: GitHubReleaseAsset
): Promise<Response> => {
  const downloadUrl =
    typeof asset.browser_download_url === 'string' && asset.browser_download_url
      ? asset.browser_download_url
      : typeof asset.url === 'string'
        ? asset.url
        : null;

  if (!downloadUrl) {
    return Response.json(
      { error: 'Not Found', message: 'Release asset has no download URL' },
      { status: 404 }
    );
  }

  const response = await fetch(downloadUrl, {
    headers: {
      ...createGitHubHeaders(env),
      Accept: 'application/octet-stream',
    },
    redirect: 'follow',
  });
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
};

const rewriteDesktopReleaseManifest = (
  manifestText: string,
  platform: DesktopPlatform,
  release: GitHubRelease
): string => {
  const assetPathByName = new Map(
    (Array.isArray(release.assets) ? release.assets : [])
      .map(asset => (typeof asset.name === 'string' ? asset.name.trim() : ''))
      .filter((name): name is string => name.length > 0)
      .map(name => [name.toLowerCase(), buildApiAssetPath(platform, name)] as const)
  );

  return manifestText.replace(
    /(^\s*url:\s*)(.+)$/gim,
    (_match, prefix: string, rawValue: string) => {
      const trimmedValue = rawValue.trim().replace(/^['"]|['"]$/g, '');
      if (!trimmedValue) {
        return `${prefix}${rawValue}`;
      }

      let assetName = trimmedValue;
      try {
        const candidateUrl = new URL(trimmedValue);
        const pathParts = candidateUrl.pathname.split('/').filter(Boolean);
        assetName = decodeURIComponent(pathParts[pathParts.length - 1] || trimmedValue);
      } catch {
        assetName = decodeURIComponent(trimmedValue.split('/').pop() || trimmedValue);
      }

      const proxiedPath = assetPathByName.get(assetName.toLowerCase());
      return proxiedPath ? `${prefix}${proxiedPath}` : `${prefix}${rawValue}`;
    }
  );
};

type DesktopReleaseContext = Context<{ Bindings: DesktopReleaseWorkerEnv }>;

export const createDesktopReleaseWorker = (deps: DesktopReleaseWorkerDependencies) => {
  const app = new Hono<{ Bindings: DesktopReleaseWorkerEnv }>();

  app.get('/me/desktop/releases/:platform', deps.requireAuth, async c => {
    const platform = toPlatform(c.req.param('platform'));
    if (!platform) {
      return c.json({ error: 'Bad Request', message: 'Unsupported desktop platform' }, 400);
    }

    const target = getReleaseTarget(c.env, platform);
    const release = await fetchLatestRelease(c.env, target);
    const primaryAsset = findFirstAssetByExtensions(release, target.primaryAssetExtensions);
    const managedUpdateAsset = findFirstAssetByExtensions(
      release,
      target.managedUpdateAssetExtensions
    );
    const manifestAsset = findAssetByName(
      release,
      platform === 'mac' ? 'latest-mac.yml' : 'latest.yml'
    );

    if (!primaryAsset?.name || !managedUpdateAsset?.name || !manifestAsset?.name) {
      return c.json(
        {
          error: 'Not Found',
          message: `No desktop release asset, managed update asset, or updater manifest found for ${platform}`,
        },
        404
      );
    }

    const assets = (release.assets ?? [])
      .filter(asset => typeof asset.name === 'string' && asset.name.length > 0)
      .map(asset => serializeReleaseAsset(platform, asset));

    return c.json({
      success: true,
      platform,
      repo: target.repo,
      tagName: release.tag_name ?? null,
      releaseName: release.name ?? null,
      publishedAt: release.published_at ?? null,
      downloadUrl: buildApiAssetPath(platform, primaryAsset.name),
      assetName: primaryAsset.name,
      assetSizeBytes: typeof primaryAsset.size === 'number' ? primaryAsset.size : null,
      assetContentType: primaryAsset.content_type ?? null,
      managedUpdateAsset: serializeReleaseAsset(platform, managedUpdateAsset),
      manifestUrl: buildApiManifestPath(platform, manifestAsset.name),
      manifestName: manifestAsset.name,
      releasePageUrl: release.html_url ?? `https://github.com/${target.repo}/releases/latest`,
      assetNames: assets.map(asset => asset.name),
      assets,
    });
  });

  app.get('/me/desktop/releases/:platform/assets/:assetName', deps.requireAuth, async c => {
    const platform = toPlatform(c.req.param('platform'));
    const assetName = c.req.param('assetName');
    if (!platform || !assetName) {
      return c.json(
        { error: 'Bad Request', message: 'Unsupported desktop release asset request' },
        400
      );
    }

    const target = getReleaseTarget(c.env, platform);
    const release = await fetchLatestRelease(c.env, target);
    const asset = findAssetByName(release, assetName);
    if (!asset) {
      return c.json({ error: 'Not Found', message: 'Release asset not found' }, 404);
    }

    return createAssetProxyResponse(c.env, asset);
  });

  const handleManifestRequest = async (c: DesktopReleaseContext) => {
    const platform = toPlatform(c.req.param('platform'));
    const manifestName = c.req.path.endsWith('/latest-mac.yml') ? 'latest-mac.yml' : 'latest.yml';
    if (!platform) {
      return c.json({ error: 'Bad Request', message: 'Unsupported desktop platform' }, 400);
    }

    const target = getReleaseTarget(c.env, platform);
    const release = await fetchLatestRelease(c.env, target);
    const asset = findAssetByName(release, manifestName);
    if (!asset) {
      return c.json({ error: 'Not Found', message: 'Release manifest not found' }, 404);
    }

    const downloadUrl =
      typeof asset.browser_download_url === 'string' && asset.browser_download_url
        ? asset.browser_download_url
        : typeof asset.url === 'string'
          ? asset.url
          : null;
    if (!downloadUrl) {
      return c.json({ error: 'Not Found', message: 'Release manifest has no download URL' }, 404);
    }

    const response = await fetch(downloadUrl, {
      headers: downloadUrl.includes('/repos/')
        ? { ...createGitHubHeaders(c.env), Accept: 'application/octet-stream' }
        : undefined,
      redirect: 'follow',
    });
    if (!response.ok) {
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    }

    const manifestText = await response.text();
    return new Response(rewriteDesktopReleaseManifest(manifestText, platform, release), {
      status: 200,
      headers: {
        'Content-Type': 'text/yaml; charset=utf-8',
        'Cache-Control': response.headers.get('Cache-Control') ?? 'private, max-age=60',
      },
    });
  };

  app.get('/me/desktop/releases/:platform/latest-mac.yml', deps.requireAuth, handleManifestRequest);
  app.get('/me/desktop/releases/:platform/latest.yml', deps.requireAuth, handleManifestRequest);

  return app;
};
