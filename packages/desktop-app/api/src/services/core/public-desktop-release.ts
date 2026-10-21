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

export function desktopReleaseAssetUrl(version: string, name: string): string {
  if (!/^\d+\.\d+\.\d+$/.test(version) || ![...releaseAssetNames(version, 'mac', 'desktop-app'), ...releaseAssetNames(version, 'win', 'desktop-app')].includes(name)) throw new Error('Invalid public desktop release asset.');
  return `${desktopReleaseRepository()}/releases/download/v${version}/${name}`;
}

async function releaseFromReceipt(receipt: ReleaseReceipt, platform: 'mac' | 'win') {
  const repo = desktopReleaseRepository();
  const version = receipt.version;
  if (receipt.package !== 'desktop-app' || receipt.platform !== platform || !version.split('.').every(part => Number.isSafeInteger(Number(part)) && Number(part) <= 65535)) throw new Error('Public desktop receipt does not match its release.');
  const assets = receipt.assets.map(row => {
    const url = desktopReleaseAssetUrl(version, row.name);
    return { name: row.name, url, size: row.size, contentType: 'application/octet-stream' };
  });
  const manifestName = platform === 'mac' ? 'latest-mac.yml' : 'latest.yml';
  const manifestUrl = desktopReleaseAssetUrl(version, manifestName);
  if (await text(manifestUrl, 64 * 1024) !== updater(receipt)) throw new Error('Public desktop update manifest does not match its inspection receipt.');
  const primary = assets.find(asset => asset.name === assetNames(version, platform, 'desktop-app')[0])!;
  return {
    receipt,
    metadata: {
      success: true, platform, repo: new URL(repo).pathname.slice(1), tagName: `v${version}`,
      releaseName: null, publishedAt: null,
      releasePageUrl: `${repo}/releases/tag/v${version}`,
      downloadUrl: primary.url, assetName: primary.name, assetSizeBytes: primary.size,
      assetContentType: primary.contentType, manifestName, manifestUrl,
      assetNames: releaseAssetNames(version, platform, 'desktop-app'), assets,
    },
  };
}

export async function publicDesktopRelease(platform: 'mac' | 'win') {
  const repo = desktopReleaseRepository();
  // Every check uses the fixed public platform receipt. Missing assets remain
  // unavailable; discovery never falls back to GitHub's REST release inventory.
  const latest = await text(`${repo}/releases/download/updates-${platform}/github-release-${platform}.json`, 64 * 1024);
  return releaseFromReceipt(parseReceipt(JSON.parse(latest)), platform);
}
