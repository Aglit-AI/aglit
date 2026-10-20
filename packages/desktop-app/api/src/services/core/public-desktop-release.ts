import { createPublicReleaseSelection } from '../../../../../../scripts/deploy/public-release-selection.cjs';
import { PathManager } from '../../utils/path-manager';
import { assetNames, releaseAssetNames, parseReceipt, updater, type ReleaseReceipt } from '../../../../../../scripts/deploy/github-package-contract.cjs';

// Capture the launch setting without validating at import: an invalid setting
// rejects an update check, rather than crashing application startup.
const selectedRepository = createPublicReleaseSelection(
  'desktop-app', process.env.AGLIT_PUBLIC_RELEASE_URL, () => PathManager.getUserDataPath()
);
export function desktopReleaseRepository(): string {
  return selectedRepository();
}
const MAX_METADATA_BYTES = 5 * 1024 * 1024;
type Asset = { name: string; size: number; browser_download_url: string; digest?: string };
type Release = { tag_name: string; draft: boolean; prerelease: boolean; name?: string; published_at?: string; assets: Asset[] };

// Only public headers are sent, including across GitHub's download redirects.
async function text(url: string, maximum = MAX_METADATA_BYTES): Promise<string> {
  const response = await fetch(url, {
    headers: { Accept: 'application/json, application/octet-stream', 'User-Agent': 'Aglit-Desktop-Updater' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok || !response.body) throw Object.assign(new Error(`Public desktop release lookup failed: HTTP ${response.status}`), { status: response.status });
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maximum) throw new Error('Public desktop release metadata exceeds size limit.');
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function completeDesktopRelease(value: unknown, platform: 'mac' | 'win'): value is Release {
  if (!value || typeof value !== 'object') return false;
  const release = value as Release;
  if (release.draft !== false || release.prerelease !== false || !/^v\d+\.\d+\.\d+$/.test(release.tag_name) || !Array.isArray(release.assets)) return false;
  const version = release.tag_name.slice(1);
  if (!version.split('.').every(part => Number.isSafeInteger(Number(part)) && Number(part) <= 65535)) return false;
  const required = releaseAssetNames(version, platform, 'desktop-app');
  const allowed = new Set([...required, ...releaseAssetNames(version, platform === 'mac' ? 'win' : 'mac', 'desktop-app')]);
  const names = release.assets.map(asset => asset?.name);
  return new Set(names).size === names.length && names.every(name => allowed.has(name)) && required.every(name => names.includes(name));
}

export function desktopReleaseAssetUrl(version: string, name: string): string {
  if (!/^\d+\.\d+\.\d+$/.test(version) || ![...releaseAssetNames(version, 'mac', 'desktop-app'), ...releaseAssetNames(version, 'win', 'desktop-app')].includes(name)) throw new Error('Invalid public desktop release asset.');
  return `${desktopReleaseRepository()}/releases/download/v${version}/${name}`;
}

async function releaseFromReceipt(receipt: ReleaseReceipt, platform: 'mac' | 'win', release?: Release) {
  const repo = desktopReleaseRepository();
  const version = receipt.version;
  if (receipt.package !== 'desktop-app' || receipt.platform !== platform || !version.split('.').every(part => Number.isSafeInteger(Number(part)) && Number(part) <= 65535) || release && release.tag_name !== `v${version}`) throw new Error('Public desktop receipt does not match its release.');
  const assets = receipt.assets.map(row => {
    const url = desktopReleaseAssetUrl(version, row.name);
    if (release) {
      const published = release.assets.find(asset => asset.name === row.name);
      if (!published || published.browser_download_url !== url || published.size !== row.size || published.digest && published.digest !== `sha256:${row.sha256}`) throw new Error('Public desktop asset does not match its inspection receipt.');
    }
    return { name: row.name, url, size: row.size, contentType: 'application/octet-stream' };
  });
  const manifestName = platform === 'mac' ? 'latest-mac.yml' : 'latest.yml';
  const manifestUrl = desktopReleaseAssetUrl(version, manifestName);
  if (await text(manifestUrl, 64 * 1024) !== updater(receipt)) throw new Error('Public desktop update manifest does not match its inspection receipt.');
  const primary = assets.find(asset => asset.name === assetNames(version, platform, 'desktop-app')[0])!;
  return {
    receipt,
    feedUrl: `${repo}/releases/download/v${version}`,
    metadata: {
      success: true, platform, repo: new URL(repo).pathname.slice(1), tagName: `v${version}`,
      releaseName: release?.name ?? null, publishedAt: release?.published_at ?? null,
      releasePageUrl: `${repo}/releases/tag/v${version}`,
      downloadUrl: primary.url, assetName: primary.name, assetSizeBytes: primary.size,
      assetContentType: primary.contentType, manifestName, manifestUrl,
      assetNames: releaseAssetNames(version, platform, 'desktop-app'), assets,
    },
  };
}

export async function publicDesktopRelease(platform: 'mac' | 'win') {
  const repo = desktopReleaseRepository();
  const api = `https://api.github.com/repos${new URL(repo).pathname}/releases?per_page=20`;
  // Normal polls use public download/CDN URLs, not GitHub's unauthenticated REST quota.
  // A latest release from the other OS can lack this receipt; only that 404
  // falls back to the existing bounded per-platform release inventory lookup.
  let latest: string;
  try {
    latest = await text(`${repo}/releases/latest/download/github-release-${platform}.json`, 64 * 1024);
  } catch (error) {
    if ((error as { status?: number }).status !== 404) throw error;
    const values: unknown = JSON.parse(await text(api));
    if (!Array.isArray(values) || values.length > 20) throw new Error('Invalid public desktop release list.');
    const releases = values.filter((value): value is Release => completeDesktopRelease(value, platform));
    releases.sort((a, b) => {
      const left = a.tag_name.slice(1).split('.').map(Number), right = b.tag_name.slice(1).split('.').map(Number);
      for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return right[i] - left[i];
      return 0;
    });
    const release = releases[0];
    if (!release) throw new Error(`No complete public desktop release for ${platform}.`);
    const version = release.tag_name.slice(1);
    const receipt = parseReceipt(JSON.parse(await text(desktopReleaseAssetUrl(version, `github-release-${platform}.json`), 64 * 1024)));
    return releaseFromReceipt(receipt, platform, release);
  }
  return releaseFromReceipt(parseReceipt(JSON.parse(latest)), platform);
}

// Electron-updater fetches/parses the YAML again. Admit that actual result, not
// just the earlier HTTP response, before any availability/download callback.
export function assertInspectedDesktopUpdate(info: unknown, receipt: ReleaseReceipt | null): void {
  if (!receipt || !info || typeof info !== 'object') throw new Error('Inspected public update metadata required.');
  const value = info as {version?:unknown; files?:Array<{url?:unknown;size?:unknown;sha512?:unknown}>;path?:unknown;sha512?:unknown;packages?:unknown};
  const expected = receipt.platform === 'mac' ? [receipt.assets[1], receipt.assets[0]] : [receipt.assets[0]];
  const urlMatches = (url:unknown, name:string) => url === name || url === desktopReleaseAssetUrl(receipt.version, name);
  if (value.version !== receipt.version || !Array.isArray(value.files) || value.files.length !== expected.length ||
      expected.some(asset => value.files!.filter(file => file && urlMatches(file.url, asset.name) && file.size === asset.size && file.sha512 === asset.sha512).length !== 1) ||
      value.path !== undefined && !urlMatches(value.path, expected[0].name) || value.sha512 !== undefined && value.sha512 !== expected[0].sha512 || value.packages != null) {
    throw new Error('Parsed public update differs from its inspection receipt.');
  }
}
