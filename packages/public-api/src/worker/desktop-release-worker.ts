import { createHash } from 'node:crypto';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import type { R2Bucket, R2ObjectBody } from '@cloudflare/workers-types';
import { releaseAssetNames, validCustomerInstaller as validCustomerInstallerManifest } from '../../../../scripts/deploy/github-package-contract.cjs';
import { parsePublication, type CustomerReleasePublication } from '../../../../scripts/deploy/customer-release-publication.cjs';
import { fetchGitHubCustomerRelease, usesGitHubCustomerReleases } from './customer-github-release';
import { createCustomerFactoryDownloadWorker } from './customer-factory-download';
import {
  verifyThirdPartyDeviceRequest,
  type ThirdPartyDeviceAuthEnv,
} from './third-party-api/device-signature-auth';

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
  draft?: boolean;
  prerelease?: boolean;
  assets?: GitHubReleaseAsset[];
};

type DesktopReleaseTarget = {
  platform: DesktopPlatform;
  repo: string;
  primaryAssetExtensions: string[];
  managedUpdateAssetExtensions: string[];
};

type DesktopReleaseWorkerEnv = ThirdPartyDeviceAuthEnv & {
  AGLIT_ARTIFACTS?: R2Bucket;
  PUBLIC_API_CUSTOMER_RELEASE_STORAGE?: string;
  PUBLIC_API_DESKTOP_RELEASE_STORAGE?: string;
  PUBLIC_API_DESKTOP_RELEASE_ALLOW_GITHUB_FALLBACK?: string;
  PUBLIC_API_DESKTOP_RELEASE_R2_PREFIX_DEFAULT?: string;
  PUBLIC_API_DESKTOP_RELEASE_R2_PREFIX_MAC?: string;
  PUBLIC_API_DESKTOP_RELEASE_R2_PREFIX_WIN?: string;
  PUBLIC_API_DESKTOP_RELEASE_R2_PREFIX_LINUX?: string;
  PUBLIC_API_DESKTOP_RELEASE_GITHUB_TOKEN?: string;
  PUBLIC_API_DESKTOP_RELEASE_REPO_DEFAULT?: string;
  PUBLIC_API_DESKTOP_RELEASE_REPO_MAC?: string;
  PUBLIC_API_DESKTOP_RELEASE_REPO_WIN?: string;
  PUBLIC_API_DESKTOP_RELEASE_REPO_LINUX?: string;
};

type DesktopReleaseAssetMetadata = {
  name: string;
  contentType: string | null;
  size: number | null;
  url: string;
};

type DesktopReleaseMetadata = {
  success: true;
  platform: DesktopPlatform;
  repo: string;
  tagName: string | null;
  releaseName: string | null;
  publishedAt: string | null;
  downloadUrl: string;
  assetName: string;
  assetSizeBytes: number | null;
  assetContentType: string | null;
  managedUpdateAsset: DesktopReleaseAssetMetadata;
  manifestUrl: string;
  manifestName: string;
  releasePageUrl: string;
  assetNames: string[];
  assets: DesktopReleaseAssetMetadata[];
};

type R2MultipartAssetManifest = {
  assetName?: string;
  partCount?: number;
  size?: number;
  contentType?: string;
  partKeys?: string[];
};

export type DesktopReleaseWorkerDependencies = {
  requireAuth: MiddlewareHandler;
};

const RELEASE_TARGETS: Record<DesktopPlatform, DesktopReleaseTarget> = {
  mac: {
    platform: 'mac',
    repo: 'Aglit-AI/desktop-app-release',
    primaryAssetExtensions: ['.dmg', '.zip'],
    managedUpdateAssetExtensions: ['.zip'],
  },
  win: {
    platform: 'win',
    repo: 'Aglit-AI/desktop-app-release',
    primaryAssetExtensions: ['.exe', '.msi', '.zip'],
    managedUpdateAssetExtensions: ['.exe', '.msi'],
  },
  linux: {
    platform: 'linux',
    repo: 'Aglit-AI/desktop-app-release',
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

const defaultManifestNameForPlatform = (platform: DesktopPlatform): string =>
  platform === 'mac' ? 'latest-mac.yml' : 'latest.yml';

const getR2ReleasePrefix = (env: DesktopReleaseWorkerEnv, platform: DesktopPlatform): string => {
  const platformPrefix =
    platform === 'mac'
      ? env.PUBLIC_API_DESKTOP_RELEASE_R2_PREFIX_MAC
      : platform === 'win'
        ? env.PUBLIC_API_DESKTOP_RELEASE_R2_PREFIX_WIN
        : env.PUBLIC_API_DESKTOP_RELEASE_R2_PREFIX_LINUX;
  return (
    platformPrefix?.trim() ||
    env.PUBLIC_API_DESKTOP_RELEASE_R2_PREFIX_DEFAULT?.trim() ||
    `desktop/releases/${platform}`
  ).replace(/^\/+|\/+$/g, '');
};

const buildR2Key = (prefix: string, ...parts: string[]): string =>
  [prefix, ...parts]
    .map(part => part.replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/');

const shouldAllowGitHubFallback = (env: DesktopReleaseWorkerEnv): boolean =>
  env.PUBLIC_API_DESKTOP_RELEASE_STORAGE !== 'r2' &&
  env.PUBLIC_API_DESKTOP_RELEASE_ALLOW_GITHUB_FALLBACK !== '0';

const EMPTY_BODY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

const hasDeviceSignatureHeaders = (headers: Headers): boolean =>
  Boolean(
    headers.get('x-aglit-device-id') ||
    headers.get('x-aglit-request-signature') ||
    headers.get('x-aglit-signed-path')
  );

const sanitizeAssetName = (value: string | undefined): string | null => {
  const trimmed = value?.trim() || '';
  if (
    !trimmed ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed === '.' ||
    trimmed === '..'
  ) {
    return null;
  }
  return trimmed;
};

const serializeReleaseAsset = (platform: DesktopPlatform, asset: GitHubReleaseAsset) => {
  const name = typeof asset.name === 'string' ? asset.name : '';
  return {
    name,
    contentType: asset.content_type ?? null,
    size: typeof asset.size === 'number' ? asset.size : null,
    url: buildApiAssetPath(platform, name),
  };
};

const serializeR2ReleaseAsset = (
  platform: DesktopPlatform,
  asset: Partial<DesktopReleaseAssetMetadata> & { name?: string }
): DesktopReleaseAssetMetadata | null => {
  const name = sanitizeAssetName(asset.name);
  if (!name) {
    return null;
  }
  return {
    name,
    contentType: typeof asset.contentType === 'string' ? asset.contentType : null,
    size: typeof asset.size === 'number' && Number.isFinite(asset.size) ? asset.size : null,
    url: buildApiAssetPath(platform, name),
  };
};

const readR2Text = async (object: R2ObjectBody): Promise<string> => {
  if (typeof object.text === 'function') {
    return await object.text();
  }
  return new TextDecoder().decode(await object.arrayBuffer());
};

const readR2Json = async <T>(object: R2ObjectBody): Promise<T | null> => {
  try {
    return JSON.parse(await readR2Text(object)) as T;
  } catch {
    return null;
  }
};

const fetchR2Object = async (
  env: DesktopReleaseWorkerEnv,
  key: string
): Promise<R2ObjectBody | null> => {
  if (env.PUBLIC_API_DESKTOP_RELEASE_STORAGE === 'github' || !env.AGLIT_ARTIFACTS) {
    return null;
  }
  return await env.AGLIT_ARTIFACTS.get(key);
};

const findFirstR2Object = async (
  env: DesktopReleaseWorkerEnv,
  keys: string[]
): Promise<{ key: string; object: R2ObjectBody } | null> => {
  for (const key of keys) {
    const object = await fetchR2Object(env, key);
    if (object) {
      return { key, object };
    }
  }
  return null;
};

const createR2MultipartAssetResponse = async (
  env: DesktopReleaseWorkerEnv,
  prefix: string,
  assetName: string,
  restrictPartKeys = false
): Promise<Response | null> => {
  const manifestKey = buildR2Key(prefix, 'assets', `${assetName}.parts`, 'manifest.json');
  const manifestObject = await fetchR2Object(env, manifestKey);
  if (!manifestObject) {
    return null;
  }
  const manifest = await readR2Json<R2MultipartAssetManifest>(manifestObject);
  const partKeys = Array.isArray(manifest?.partKeys)
    ? manifest.partKeys.filter(key => typeof key === 'string' && key.trim().length > 0)
    : [];
  const partCount =
    typeof manifest?.partCount === 'number' && Number.isInteger(manifest.partCount)
      ? manifest.partCount
      : partKeys.length;
  if (partCount <= 0 && partKeys.length === 0) {
    return null;
  }

  if (restrictPartKeys && Array.isArray(manifest?.partKeys)) {
    const partPrefix = buildR2Key(prefix, 'assets', `${assetName}.parts`) + '/';
    if (manifest.partKeys.some(key => typeof key !== 'string' ||
      !key.startsWith(partPrefix) ||
      key.slice(partPrefix.length).split('/').some(segment => !segment || segment === '.' || segment === '..'))) {
      return null;
    }
  }

  let partIndex = 0;
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (true) {
        if (!activeReader) {
          if (partIndex >= partCount && partIndex >= partKeys.length) {
            controller.close();
            return;
          }
          const partKey =
            partKeys[partIndex] ??
            buildR2Key(prefix, 'assets', `${assetName}.parts`, String(partIndex).padStart(6, '0'));
          const partObject = await fetchR2Object(env, partKey);
          if (!partObject) {
            controller.error(new Error(`Missing desktop release asset part: ${partKey}`));
            return;
          }
          activeReader = (partObject.body as unknown as ReadableStream<Uint8Array>).getReader();
        }

        const next = await activeReader.read();
        if (next.done) {
          activeReader.releaseLock();
          activeReader = null;
          partIndex += 1;
          continue;
        }
        controller.enqueue(next.value);
        return;
      }
    },
    cancel() {
      activeReader?.cancel().catch(() => undefined);
      activeReader = null;
    },
  });

  const headers = new Headers();
  headers.set('Content-Type', manifest?.contentType ?? 'application/octet-stream');
  if (typeof manifest?.size === 'number' && Number.isFinite(manifest.size)) {
    headers.set('Content-Length', String(manifest.size));
  }
  headers.set('Cache-Control', 'private, max-age=60');
  headers.set('Content-Disposition', `attachment; filename="${assetName.replace(/"/g, '')}"`);
  return new Response(stream, { status: 200, headers });
};

const extractAssetNameFromManifestUrl = (rawValue: string): string | null => {
  const trimmedValue = rawValue.trim().replace(/^['"]|['"]$/g, '');
  if (!trimmedValue) {
    return null;
  }

  try {
    const candidateUrl = new URL(trimmedValue);
    const pathParts = candidateUrl.pathname.split('/').filter(Boolean);
    return sanitizeAssetName(decodeURIComponent(pathParts[pathParts.length - 1] || ''));
  } catch {
    return sanitizeAssetName(decodeURIComponent(trimmedValue.split('/').pop() || ''));
  }
};

const extractManifestAssetName = (manifestText: string): string | null => {
  const match = manifestText.match(/^\s*(?:-\s*)?url:\s*(.+)$/im);
  return match ? extractAssetNameFromManifestUrl(match[1]) : null;
};

const rewriteManifestAssetUrls = (
  manifestText: string,
  platform: DesktopPlatform,
  knownAssetNames: string[]
): string => {
  const knownAssets = new Map(knownAssetNames.map(name => [name.toLowerCase(), name]));
  return manifestText.replace(
    /(^\s*(?:-\s*)?(?:url|path):\s*)(.+)$/gim,
    (_match, prefix: string, rawValue: string) => {
      const assetName = extractAssetNameFromManifestUrl(rawValue);
      if (!assetName) {
        return `${prefix}${rawValue}`;
      }
      const knownName = knownAssets.get(assetName.toLowerCase()) ?? assetName;
      return `${prefix}${buildApiAssetPath(platform, knownName)}`;
    }
  );
};

const buildR2MetadataFromRaw = (
  platform: DesktopPlatform,
  prefix: string,
  raw: Omit<Partial<DesktopReleaseMetadata>, 'assets' | 'managedUpdateAsset'> & {
    assets?: Array<Partial<DesktopReleaseAssetMetadata> & { name?: string }>;
    managedUpdateAsset?: Partial<DesktopReleaseAssetMetadata>;
  },
  requestUrl: string
): DesktopReleaseMetadata | null => {
  const assets = (Array.isArray(raw.assets) ? raw.assets : [])
    .map(asset => serializeR2ReleaseAsset(platform, asset))
    .filter((asset): asset is DesktopReleaseAssetMetadata => Boolean(asset));
  const rawManagedAsset =
    raw.managedUpdateAsset && typeof raw.managedUpdateAsset === 'object'
      ? serializeR2ReleaseAsset(platform, raw.managedUpdateAsset)
      : null;
  const assetName =
    sanitizeAssetName(raw.assetName) ??
    rawManagedAsset?.name ??
    assets.find(asset => !asset.name.toLowerCase().endsWith('.blockmap'))?.name ??
    null;
  if (!assetName) {
    return null;
  }

  const primaryAsset =
    assets.find(asset => asset.name === assetName) ??
    serializeR2ReleaseAsset(platform, {
      name: assetName,
      contentType: raw.assetContentType ?? null,
      size: raw.assetSizeBytes ?? null,
    });
  const managedUpdateAsset =
    rawManagedAsset ??
    assets.find(asset => asset.name.toLowerCase().endsWith('.zip')) ??
    primaryAsset;
  const manifestName =
    sanitizeAssetName(raw.manifestName) ?? defaultManifestNameForPlatform(platform);
  if (!primaryAsset || !managedUpdateAsset || !manifestName) {
    return null;
  }
  const allAssets = assets.some(asset => asset.name === primaryAsset.name)
    ? assets
    : [primaryAsset, ...assets];

  return {
    success: true,
    platform,
    repo: typeof raw.repo === 'string' && raw.repo.trim() ? raw.repo : `secure-r2:${prefix}`,
    tagName: typeof raw.tagName === 'string' ? raw.tagName : null,
    releaseName: typeof raw.releaseName === 'string' ? raw.releaseName : null,
    publishedAt: typeof raw.publishedAt === 'string' ? raw.publishedAt : null,
    downloadUrl: buildApiAssetPath(platform, primaryAsset.name),
    assetName: primaryAsset.name,
    assetSizeBytes: primaryAsset.size,
    assetContentType: primaryAsset.contentType,
    managedUpdateAsset,
    manifestUrl: buildApiManifestPath(platform, manifestName),
    manifestName,
    releasePageUrl:
      typeof raw.releasePageUrl === 'string' && raw.releasePageUrl.trim()
        ? raw.releasePageUrl
        : new URL(`/api/users/me/desktop/releases/${platform}`, requestUrl).toString(),
    assetNames: allAssets.map(asset => asset.name),
    assets: allAssets,
  };
};

/** Validate untrusted customer release files against the publisher-owned contract. */
const hasValidCustomerInstaller = async (
  env: DesktopReleaseWorkerEnv,
  metadata: DesktopReleaseMetadata
): Promise<boolean> => {
  if (!['mac', 'win'].includes(metadata.platform) || !metadata.tagName ||
      !/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(metadata.tagName)) return false;
  const windows = metadata.platform === 'win';
  const manifestName = windows ? 'customer-installer-windows.json' : 'customer-installer.json';
  const manifestAssets = metadata.assets.filter(asset => asset.name === manifestName);
  if (manifestAssets.length !== 1) return false;
  const prefix = getR2ReleasePrefix(env, metadata.platform);
  const manifestObject = await fetchR2Object(env,
    buildR2Key(prefix, 'versions', metadata.tagName, 'assets', manifestName));
  if (!manifestObject) return false;
  const value = await readR2Json<Record<string, unknown>>(manifestObject);
  if (!validCustomerInstallerManifest(value, windows)) return false;
  if (metadata.tagName !== `v${value.version}` ||
      value.fileName !== `Aglit.Customer-${value.version}-${windows ? 'windows-x64.exe' : 'mac-arm64.dmg'}` ||
      metadata.assetName !== value.fileName) return false;
  const installers = metadata.assets.filter(asset => asset.name === value.fileName);
  return installers.length === 1 && installers[0].size === value.size &&
    installers[0].contentType === (windows ? 'application/vnd.microsoft.portable-executable' : 'application/x-apple-diskimage');
};

const fetchR2ReleaseMetadata = async (
  env: DesktopReleaseWorkerEnv,
  platform: DesktopPlatform,
  requestUrl: string
): Promise<DesktopReleaseMetadata | null> => {
  const prefix = getR2ReleasePrefix(env, platform);
  const metadataObject = await findFirstR2Object(env, [
    buildR2Key(prefix, 'latest.json'),
    buildR2Key(prefix, 'metadata.json'),
    buildR2Key(prefix, 'release.json'),
  ]);
  if (metadataObject) {
    const raw = await readR2Json<Partial<DesktopReleaseMetadata>>(metadataObject.object);
    if (raw) {
      const metadata = buildR2MetadataFromRaw(platform, prefix, raw, requestUrl);
      if (metadata) {
        return metadata;
      }
    }
  }

  const manifestName = defaultManifestNameForPlatform(platform);
  const manifestObject = await findFirstR2Object(env, [
    buildR2Key(prefix, manifestName),
    buildR2Key(prefix, 'latest.yml'),
  ]);
  if (!manifestObject) {
    return null;
  }
  const manifestText = await readR2Text(manifestObject.object);
  const assetName = extractManifestAssetName(manifestText);
  if (!assetName) {
    return null;
  }
  const assetObject =
    (await fetchR2Object(env, buildR2Key(prefix, 'assets', assetName))) ??
    (await fetchR2Object(env, buildR2Key(prefix, assetName)));
  const asset = serializeR2ReleaseAsset(platform, {
    name: assetName,
    contentType: assetObject?.httpMetadata?.contentType ?? 'application/octet-stream',
    size: assetObject?.size ?? null,
  });
  return asset
    ? buildR2MetadataFromRaw(
        platform,
        prefix,
        {
          assetName,
          managedUpdateAsset: asset,
          manifestName,
          assets: [asset],
        },
        requestUrl
      )
    : null;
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

  const latest = (await response.json()) as GitHubRelease;
  if (target.repo !== 'Aglit-AI/desktop-app-release' || target.platform === 'linux') return latest;
  const complete = (release: GitHubRelease): boolean => {
    if (release.draft || release.prerelease || !/^v\d+\.\d+\.\d+$/.test(release.tag_name ?? '') || !Array.isArray(release.assets)) return false;
    const version = release.tag_name!.slice(1);
    const required = releaseAssetNames(version, target.platform, 'desktop-app') as string[];
    const allowed = new Set([...required, ...releaseAssetNames(version, target.platform === 'mac' ? 'win' : 'mac', 'desktop-app')]);
    const actual = release.assets.map(asset => asset.name);
    return new Set(actual).size === actual.length && actual.every(name => typeof name === 'string' && allowed.has(name)) && required.every(name => actual.includes(name));
  };
  if (complete(latest)) return latest;
  // Mac and Windows can finish independently. A release without this OS's
  // final receipt must not hide its previous complete download/update.
  const previous = await fetch(`https://api.github.com/repos/${target.repo}/releases?per_page=20`, {
    headers: createGitHubHeaders(env),
  });
  if (!previous.ok) throw new Error('Desktop release lookup unavailable');
  const releases = await previous.json() as GitHubRelease[];
  if (!Array.isArray(releases) || releases.length > 20) throw new Error('Desktop release lookup unavailable');
  const release = releases.find(complete);
  if (!release) throw new Error('No complete desktop release for platform');
  return release;
};

const createAssetProxyResponse = async (
  env: DesktopReleaseWorkerEnv,
  asset: GitHubReleaseAsset
): Promise<Response> => {
  const downloadUrl =
    typeof asset.url === 'string' && asset.url
      ? asset.url
      : typeof asset.browser_download_url === 'string'
        ? asset.browser_download_url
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
  return rewriteManifestAssetUrls(manifestText, platform,
    (Array.isArray(release.assets) ? release.assets : [])
      .map(asset => (typeof asset.name === 'string' ? asset.name.trim() : ''))
      .filter((name): name is string => name.length > 0)
  );
};

type DesktopReleaseContext = Context<{ Bindings: DesktopReleaseWorkerEnv }>;

export const createDesktopReleaseWorker = (
  deps: DesktopReleaseWorkerDependencies,
  customerChannel = false
): Hono<{ Bindings: DesktopReleaseWorkerEnv }> => {
  // Customer bundles have a different identity/update contract. Never read the
  // fleet prefix or fall back to its GitHub repository for this channel.
  const releaseBase = customerChannel ? '/me/desktop/customer-releases' : '/me/desktop/releases';
  const releaseEnv = (env: DesktopReleaseWorkerEnv): DesktopReleaseWorkerEnv =>
    customerChannel
      ? {
          ...env,
          PUBLIC_API_DESKTOP_RELEASE_STORAGE: 'r2',
          PUBLIC_API_DESKTOP_RELEASE_ALLOW_GITHUB_FALLBACK: '0',
          PUBLIC_API_DESKTOP_RELEASE_R2_PREFIX_DEFAULT: 'desktop/customer-releases',
          PUBLIC_API_DESKTOP_RELEASE_R2_PREFIX_MAC: 'desktop/customer-releases/mac',
          PUBLIC_API_DESKTOP_RELEASE_R2_PREFIX_WIN: 'desktop/customer-releases/win',
          PUBLIC_API_DESKTOP_RELEASE_R2_PREFIX_LINUX: 'desktop/customer-releases/linux',
        }
      : env;
  const channelUrl = (url: string) =>
    customerChannel
      ? url.replace(
          /\/api\/users\/me\/desktop\/releases\//g,
          '/api/users/me/desktop/customer-releases/'
        )
      : url;
  const channelMetadata = (metadata: DesktopReleaseMetadata): DesktopReleaseMetadata => ({
    ...metadata,
    downloadUrl: channelUrl(metadata.downloadUrl),
    manifestUrl: channelUrl(metadata.manifestUrl),
    releasePageUrl: channelUrl(metadata.releasePageUrl),
    managedUpdateAsset: {
      ...metadata.managedUpdateAsset,
      url: channelUrl(metadata.managedUpdateAsset.url),
    },
    assets: metadata.assets.map((asset) => ({
      ...asset,
      url: channelUrl(asset.url),
    })),
  });
  const app = new Hono<{ Bindings: DesktopReleaseWorkerEnv }>();

  const requireDesktopReleaseAuth: MiddlewareHandler<{
    Bindings: DesktopReleaseWorkerEnv;
  }> = async (c, next) => {
    if (!hasDeviceSignatureHeaders(c.req.raw.headers)) {
      return deps.requireAuth(c as never, next);
    }

    const requestUrl = new URL(c.req.url);
    const auth = await verifyThirdPartyDeviceRequest({
      request: c.req.raw,
      bodySha256: EMPTY_BODY_SHA256,
      expectedPath: `${requestUrl.pathname}${requestUrl.search}`,
      env: c.env,
    });
    if (!auth.ok) {
      return c.json({ error: 'Unauthorized', message: auth.message, code: auth.code }, 401);
    }

    await next();
  };

  app.get(`${releaseBase}/:platform`, requireDesktopReleaseAuth, async (c) => {
    const platform = toPlatform(c.req.param('platform'));
    if (!platform) {
      return c.json({ error: 'Bad Request', message: 'Unsupported desktop platform' }, 400);
    }

    if (customerChannel && usesGitHubCustomerReleases(c.env)) {
      const release = platform === 'linux' ? null : await fetchGitHubCustomerRelease(c.env, platform);
      return release ? c.json(release.metadata) : c.json({error: 'Not Found'}, 404);
    }

    const r2Metadata = await fetchR2ReleaseMetadata(releaseEnv(c.env), platform, c.req.url);
    if (r2Metadata) {
      if (customerChannel && !(await hasValidCustomerInstaller(releaseEnv(c.env), r2Metadata))) {
        return c.json({ error: 'Not Found', message: 'No valid customer installer release found' }, 404);
      }
      return c.json(channelMetadata(r2Metadata));
    }
    if (!shouldAllowGitHubFallback(releaseEnv(c.env))) {
      return c.json(
        {
          error: 'Not Found',
          message: `No secure desktop release metadata found for ${platform}`,
        },
        404
      );
    }

    const target = getReleaseTarget(releaseEnv(c.env), platform);
    const release = await fetchLatestRelease(releaseEnv(c.env), target);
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
      .filter((asset) => typeof asset.name === 'string' && asset.name.length > 0)
      .map((asset) => serializeReleaseAsset(platform, asset));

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
      assetNames: assets.map((asset) => asset.name),
      assets,
    });
  });

  const handleAssetRequest = async (c: DesktopReleaseContext) => {
    const platform = toPlatform(c.req.param('platform'));
    const assetName = c.req.param('assetName');
    if (!platform || !assetName) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'Unsupported desktop release asset request',
        },
        400
      );
    }

    const version = customerChannel ? c.req.param('version') : undefined;
    if (version !== undefined && !/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(version)) {
      return c.json({ error: 'Bad Request', message: 'Invalid customer release version' }, 400);
    }
    const rootPrefix = getR2ReleasePrefix(releaseEnv(c.env), platform);
    const prefix = version ? buildR2Key(rootPrefix, 'versions', version) : rootPrefix;
    const sanitizedAssetName = sanitizeAssetName(assetName);
    if (!sanitizedAssetName) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'Unsupported desktop release asset request',
        },
        400
      );
    }
    if (customerChannel && usesGitHubCustomerReleases(c.env)) {
      const release = platform === 'linux' ? null : await fetchGitHubCustomerRelease(c.env, platform, version);
      return await release?.getAsset(sanitizedAssetName) ?? c.json({error: 'Not Found'}, 404);
    }
    const r2Asset = await findFirstR2Object(releaseEnv(c.env), [
      buildR2Key(prefix, 'assets', sanitizedAssetName),
      buildR2Key(prefix, sanitizedAssetName),
    ]);
    if (r2Asset) {
      const headers = new Headers();
      headers.set(
        'Content-Type',
        r2Asset.object.httpMetadata?.contentType ?? 'application/octet-stream'
      );
      headers.set('Content-Length', String(r2Asset.object.size));
      headers.set('Cache-Control', 'private, max-age=60');
      headers.set(
        'Content-Disposition',
        r2Asset.object.httpMetadata?.contentDisposition ??
          `attachment; filename="${sanitizedAssetName.replace(/"/g, '')}"`
      );
      return new Response(r2Asset.object.body as unknown as BodyInit, {
        status: 200,
        headers,
      });
    }
    const multipartAssetResponse = await createR2MultipartAssetResponse(
      releaseEnv(c.env),
      prefix,
      sanitizedAssetName,
      customerChannel
    );
    if (multipartAssetResponse) {
      return multipartAssetResponse;
    }
    if (!shouldAllowGitHubFallback(releaseEnv(c.env))) {
      return c.json({ error: 'Not Found', message: 'Release asset not found' }, 404);
    }

    const target = getReleaseTarget(releaseEnv(c.env), platform);
    const release = await fetchLatestRelease(releaseEnv(c.env), target);
    const asset = findAssetByName(release, sanitizedAssetName);
    if (!asset) {
      return c.json({ error: 'Not Found', message: 'Release asset not found' }, 404);
    }

    return createAssetProxyResponse(releaseEnv(c.env), asset);
  };
  app.get(`${releaseBase}/:platform/assets/:assetName`, requireDesktopReleaseAuth, handleAssetRequest);
  if (customerChannel) {
    app.get(`${releaseBase}/:platform/versions/:version/assets/:assetName`, requireDesktopReleaseAuth, handleAssetRequest);
  }


  const handleManifestRequest = async (c: DesktopReleaseContext) => {
    const platform = toPlatform(c.req.param('platform'));
    const manifestName = c.req.path.endsWith('/latest-mac.yml') ? 'latest-mac.yml' : 'latest.yml';
    if (!platform) {
      return c.json({ error: 'Bad Request', message: 'Unsupported desktop platform' }, 400);
    }

    if (customerChannel) {
      if (usesGitHubCustomerReleases(c.env)) {
        const release = platform === 'linux' ? null : await fetchGitHubCustomerRelease(c.env, platform);
        if (!release || release.metadata.manifestName !== manifestName) return c.json({error: 'Not Found'}, 404);
        return new Response(release.updateText, {headers: {'Content-Type': 'text/yaml; charset=utf-8', 'Cache-Control': 'private, no-store'}});
      }
      const env = releaseEnv(c.env);
      const metadata = await fetchR2ReleaseMetadata(env, platform, c.req.url);
      if (!metadata || !(await hasValidCustomerInstaller(env, metadata))) {
        return c.json({ error: 'Not Found', message: 'No valid customer installer release found' }, 404);
      }
      const prefix = getR2ReleasePrefix(env, platform);
      const frozenManifest = await fetchR2Object(env,
        buildR2Key(prefix, 'versions', metadata.tagName!, 'assets', manifestName));
      if (!frozenManifest) {
        return c.json({ error: 'Not Found', message: 'Release manifest not found' }, 404);
      }
      const text = await readR2Text(frozenManifest);
      const rewritten = channelUrl(rewriteManifestAssetUrls(text, platform, metadata.assetNames));
      return new Response(rewritten.replaceAll(
        `/api/users/me/desktop/customer-releases/${platform}/assets/`,
        `/api/users/me/desktop/customer-releases/${platform}/versions/${metadata.tagName}/assets/`
      ), {
        status: 200,
        headers: { 'Content-Type': 'text/yaml; charset=utf-8', 'Cache-Control': 'private, no-store' },
      });
    }

    const prefix = getR2ReleasePrefix(releaseEnv(c.env), platform);
    const r2Manifest = await findFirstR2Object(releaseEnv(c.env), [
      buildR2Key(prefix, manifestName),
      buildR2Key(prefix, 'latest.yml'),
    ]);
    if (r2Manifest) {
      const manifestText = await readR2Text(r2Manifest.object);
      const metadata = await fetchR2ReleaseMetadata(releaseEnv(c.env), platform, c.req.url);
      const knownAssetNames = metadata?.assetNames ?? [];
      return new Response(
        channelUrl(rewriteManifestAssetUrls(manifestText, platform, knownAssetNames)),
        {
          status: 200,
          headers: {
            'Content-Type': 'text/yaml; charset=utf-8',
            'Cache-Control': 'private, max-age=60',
          },
        }
      );
    }
    if (!shouldAllowGitHubFallback(releaseEnv(c.env))) {
      return c.json({ error: 'Not Found', message: 'Release manifest not found' }, 404);
    }

    const target = getReleaseTarget(releaseEnv(c.env), platform);
    const release = await fetchLatestRelease(releaseEnv(c.env), target);
    const asset = findAssetByName(release, manifestName);
    if (!asset) {
      return c.json({ error: 'Not Found', message: 'Release manifest not found' }, 404);
    }

    const downloadUrl =
      typeof asset.url === 'string' && asset.url
        ? asset.url
        : typeof asset.browser_download_url === 'string'
          ? asset.browser_download_url
          : null;
    if (!downloadUrl) {
      return c.json({ error: 'Not Found', message: 'Release manifest has no download URL' }, 404);
    }

    const response = await fetch(downloadUrl, {
      headers: downloadUrl.includes('/repos/')
        ? {
            ...createGitHubHeaders(releaseEnv(c.env)),
            Accept: 'application/octet-stream',
          }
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

  app.on(
    ['GET', 'HEAD'],
    `${releaseBase}/:platform/latest-mac.yml`,
    requireDesktopReleaseAuth,
    handleManifestRequest
  );
  app.on(
    ['GET', 'HEAD'],
    `${releaseBase}/:platform/latest.yml`,
    requireDesktopReleaseAuth,
    handleManifestRequest
  );

  if (!customerChannel) app.route('/', createDesktopReleaseWorker(deps, true));
  return app;
};

/** Public exception exposes only publisher-admitted customer downloads, never fleet/user data. */
export const createPublicCustomerDownloadWorker = (): Hono<{ Bindings: DesktopReleaseWorkerEnv }> => {
  const app = new Hono<{ Bindings: DesktopReleaseWorkerEnv }>();
  app.route('/', createCustomerFactoryDownloadWorker());
  for (const target of ['mac', 'win'] as const) {
  const windows = target === 'win';
  const base = '/api/downloads/customer/' + (windows ? 'windows' : 'mac');
  const releasePrefix = 'desktop/customer-releases/' + target;
  const manifestName = windows ? 'customer-installer-windows.json' : 'customer-installer.json';
  const contentType = windows ? 'application/vnd.microsoft.portable-executable' : 'application/x-apple-diskimage';
  const envForCustomer = (env: DesktopReleaseWorkerEnv): DesktopReleaseWorkerEnv => ({
    ...env,
    PUBLIC_API_DESKTOP_RELEASE_STORAGE: 'r2',
    PUBLIC_API_DESKTOP_RELEASE_ALLOW_GITHUB_FALLBACK: '0',
    PUBLIC_API_DESKTOP_RELEASE_R2_PREFIX_MAC: 'desktop/customer-releases/mac',
    PUBLIC_API_DESKTOP_RELEASE_R2_PREFIX_WIN: 'desktop/customer-releases/win',
  });
  const admitted = async (c: DesktopReleaseContext) => {
    if (usesGitHubCustomerReleases(c.env)) {
      const github = await fetchGitHubCustomerRelease(c.env, target, c.req.param('version'));
      return github ? {env: c.env, metadata: github.metadata, manifest: github.manifest, github} : null;
    }
    const env = envForCustomer(c.env);
    const requestedVersion = c.req.param('version');
    let publication: CustomerReleasePublication | undefined;
    if (requestedVersion !== undefined) {
      // Only the qualified publisher commits this record. Stray staged assets
      // and a later channel promotion cannot admit or replace this version.
      const record = await fetchR2Object(env, buildR2Key(releasePrefix, 'versions', requestedVersion, 'publication.json'));
      if (!record) return null;
      if (record.size < 1 || record.size > 65536) { await record.body.cancel(); return null; }
      try { publication = parsePublication(await readR2Json<unknown>(record)); } catch { return null; }
      if (publication.platform !== target || `v${publication.versionString}` !== requestedVersion) return null;
    }
    const metadata = publication
      ? buildR2MetadataFromRaw(target, releasePrefix, publication.metadata, c.req.url)
      : await fetchR2ReleaseMetadata(env, target, c.req.url);
    if (!metadata || !(await hasValidCustomerInstaller(env, metadata))) return null;
    const prefix = buildR2Key(releasePrefix, 'versions', metadata.tagName!, 'assets');
    const object = await fetchR2Object(env, buildR2Key(prefix, manifestName));
    if (!object || object.size < 1 || object.size > 16384) return null;
    if (publication && object.size !== publication.metadata.assets.find(asset => asset.name === manifestName)?.size) return null;
    const manifestBytes = new Uint8Array(await object.arrayBuffer());
    if (manifestBytes.byteLength !== object.size || (publication &&
        createHash('sha256').update(manifestBytes).digest('hex') !== publication.manifestSha256)) return null;
    let manifest: Record<string, unknown>;
    try { manifest = JSON.parse(new TextDecoder().decode(manifestBytes)); } catch { return null; }
    // Recheck the snapshot rather than accepting a replaced manifest after admission.
    if (!validCustomerInstallerManifest(manifest, windows) || manifest.version !== metadata.tagName!.slice(1) ||
        manifest.fileName !== metadata.assetName || manifest.size !== metadata.assetSizeBytes ||
        (publication && manifest.sourceCommit !== publication.sourceCommit) ||
        typeof manifest.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(manifest.sha256) ||
        manifest.kind !== 'aglit-customer-installer' || manifest.platform !== (windows ? 'windows' : 'mac') ||
        manifest.arch !== (windows ? 'x64' : 'arm64')) return null;
    return { env, metadata, manifest, github: null };
  };
  app.get(base, async c => {
    if (new URL(c.req.url).search) return c.json({ error: 'Bad Request' }, 400);
    const release = await admitted(c);
    if (!release) return c.json({ error: 'Not Found' }, 404);
    const { metadata } = release;
    const assets = metadata.assets.filter(asset =>
      asset.name === metadata.assetName || asset.name === manifestName);
    if (assets.length !== 2 || assets.some(asset => !Number.isSafeInteger(asset.size) || (asset.size ?? 0) <= 0 || typeof asset.contentType !== 'string')) {
      return c.json({ error: 'Not Found' }, 404);
    }
    c.header('Cache-Control', 'no-store');
    return c.json({ success: true, platform: target, tagName: metadata.tagName,
      assets: assets.map(({ name, size, contentType }) => ({ name, size, contentType })) });
  });
  app.get(`${base}/versions/:version/assets/:assetName`, async c => {
    const version = c.req.param('version');
    const name = c.req.param('assetName');
    if (new URL(c.req.url).search || !/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(version) ||
        !(windows
          ? /^(customer-installer-windows\.json|Aglit\.Customer-[0-9]+\.[0-9]+\.[0-9]+-windows-x64\.exe)$/
          : /^(customer-installer\.json|Aglit\.Customer-[0-9]+\.[0-9]+\.[0-9]+-mac-arm64\.dmg)$/).test(name)) {
      return c.json({ error: 'Bad Request' }, 400);
    }
    const release = await admitted(c);
    if (!release || release.metadata.tagName !== version ||
        (name !== manifestName && name !== release.manifest.fileName)) {
      return c.json({ error: 'Not Found' }, 404);
    }
    if (name === manifestName) {
      c.header('Cache-Control', 'no-store');
      return c.json(release.manifest);
    }
    if (release.github) return await release.github.getAsset(name) ?? c.json({error: 'Not Found'}, 404);
    const prefix = buildR2Key(releasePrefix, 'versions', version);
    const object = await fetchR2Object(release.env, buildR2Key(prefix, 'assets', name));
    const expectedSize = release.manifest.size as number;
    let response: Response | null;
    if (object) {
      if (object.size !== expectedSize) return c.json({ error: 'Not Found' }, 404);
      response = new Response(object.body as unknown as BodyInit);
    } else {
      const partsObject = await fetchR2Object(release.env, buildR2Key(prefix, 'assets', `${name}.parts`, 'manifest.json'));
      if (!partsObject) return c.json({ error: 'Not Found' }, 404);
      const parts = await readR2Json<R2MultipartAssetManifest>(partsObject);
      const count = parts?.partCount;
      if (!parts || parts.size !== expectedSize || !Number.isSafeInteger(count) ||
          !count || count < 1 || count > 128 || !Array.isArray(parts.partKeys) || parts.partKeys.length !== count ||
          parts.partKeys.some((key, index) => key !== buildR2Key(prefix, 'assets', `${name}.parts`, String(index).padStart(6, '0')))) {
        return c.json({ error: 'Not Found' }, 404);
      }
      response = await createR2MultipartAssetResponse(release.env, prefix, name, true);
    }
    if (!response?.body) return c.json({ error: 'Not Found' }, 404);
    const digest = createHash('sha256');
    let bytes = 0;
    const verified = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (bytes > expectedSize) throw new Error('Customer download validation failed');
        digest.update(chunk);
        controller.enqueue(chunk);
      },
      flush() {
        if (bytes !== expectedSize || digest.digest('hex') !== release.manifest.sha256) {
          throw new Error('Customer download validation failed');
        }
      },
    }));
    return new Response(verified, { headers: {
      'Content-Type': contentType,
      'Content-Length': String(expectedSize),
      'Content-Disposition': `attachment; filename="${name}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    } });
  });
  }
  return app;
};
