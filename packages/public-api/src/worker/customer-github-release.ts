import { createHash } from 'node:crypto';
import { parseReceipt, releaseAssetNames, customerInstaller, updater } from '../../../../scripts/deploy/github-package-contract.cjs';

export type CustomerGitHubEnv = {
  PUBLIC_API_CUSTOMER_RELEASE_STORAGE?: string;
  PUBLIC_API_DESKTOP_RELEASE_GITHUB_TOKEN?: string;
};
type Platform = 'mac' | 'win';
type Asset = {name: string; size: number; url: string; digest?: string | null};
type PublishedRelease = {tag_name: string; draft: boolean; prerelease: boolean; published_at: string; assets: Asset[]};

const readBounded = async (response: Response, limit: number): Promise<string> => {
  if (!response.ok || !response.body) throw new Error('Customer release unavailable');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > limit) throw new Error('Customer release unavailable');
      chunks.push(next.value);
    }
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.byteLength; }
  return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
};

/** Host installers have their own repository; each OS has an independent receipt. */
export const fetchGitHubCustomerRelease = async (env: CustomerGitHubEnv, platform: Platform, version?: string) => {
  if (version !== undefined && !/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(version)) return null;
  const repo = 'Aglit-AI/host-app-release';
  const base = `https://api.github.com/repos/${repo}`;
  const token = env.PUBLIC_API_DESKTOP_RELEASE_GITHUB_TOKEN?.trim();
  const headers = {
    ...(token ? {Authorization: `Bearer ${token}`} : {}),
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'aglit-customer-release-worker',
  };
  const api = async (path: string) => fetch(base + path, {headers, redirect: 'error', signal: AbortSignal.timeout(20000)});
  const download = async (asset: Asset) => {
    if (!asset.url.startsWith(base + '/releases/assets/') || !/^[0-9]+$/.test(asset.url.slice((base + '/releases/assets/').length))) {
      throw new Error('Customer release unavailable');
    }
    let response = await fetch(asset.url, {headers: {...headers, Accept: 'application/octet-stream'}, redirect: 'manual', signal: AbortSignal.timeout(20000)});
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = new URL(response.headers.get('Location') ?? '');
      if (location.protocol !== 'https:' || location.username || location.password ||
          !['release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(location.hostname)) {
        await response.body?.cancel(); throw new Error('Customer release unavailable');
      }
      await response.body?.cancel();
      // Authorization is confined to api.github.com, never the signed CDN URL.
      response = await fetch(location, {redirect: 'error', signal: AbortSignal.timeout(120000)});
    }
    if (!response.ok) { await response.body?.cancel(); throw new Error('Customer release unavailable'); }
    return response;
  };
  try {
    let tags: string[];
    if (version) tags = [version];
    else {
      const refs = JSON.parse(await readBounded(await api('/git/matching-refs/tags/v'), 1024 * 1024)) as {ref?: unknown}[];
      if (!Array.isArray(refs) || refs.length > 2000) return null;
      tags = refs.flatMap(row => typeof row?.ref === 'string' && row.ref.length <= 128 && /^refs\/tags\/v[0-9]+\.[0-9]+\.[0-9]+$/.test(row.ref) ? [row.ref.slice('refs/tags/'.length)] : []);
      tags.sort((a, b) => {
        const aa = a.slice(1).split('.').map(BigInt), bb = b.slice(1).split('.').map(BigInt);
        for (let i = 0; i < 3; i++) if (aa[i] !== bb[i]) return aa[i] > bb[i] ? -1 : 1;
        return 0;
      });
    }
    const receiptName = `github-release-${platform}.json`;
    let release: PublishedRelease | undefined;
    // The other OS can publish first. Keep serving this OS's previous complete
    // version until its receipt is uploaded, rather than disabling its download.
    for (const tag of tags.slice(0, 20)) {
      const response = await api('/releases/tags/' + tag);
      if (response.status === 404) { await response.body?.cancel(); continue; }
      const candidate = JSON.parse(await readBounded(response, 128 * 1024)) as PublishedRelease;
      if (candidate.tag_name !== tag || candidate.draft !== false || candidate.prerelease !== false ||
          typeof candidate.published_at !== 'string' || !Number.isFinite(Date.parse(candidate.published_at)) || !Array.isArray(candidate.assets)) continue;
      if (candidate.assets.some(asset => asset.name === receiptName)) { release = candidate; break; }
    }
    if (!release) return null;
    const tag = release.tag_name;
    const receiptAsset = release.assets.find(asset => asset.name === receiptName);
    if (!receiptAsset || !Number.isSafeInteger(receiptAsset.size) || receiptAsset.size < 1 || receiptAsset.size > 65536) return null;
    const receiptText = await readBounded(await download(receiptAsset), 65536);
    if (new TextEncoder().encode(receiptText).length !== receiptAsset.size ||
        (receiptAsset.digest && receiptAsset.digest !== 'sha256:' + createHash('sha256').update(receiptText).digest('hex'))) return null;
    const receipt = parseReceipt(JSON.parse(receiptText));
    if (receipt.package !== 'host-app' || receipt.platform !== platform || tag !== 'v' + receipt.version) return null;
    const updateName = platform === 'mac' ? 'latest-mac.yml' : 'latest.yml';
    const expectedNames = releaseAssetNames(receipt.version, platform, 'host-app') as string[];
    const allowedNames = new Set([...expectedNames, ...releaseAssetNames(receipt.version, platform === 'mac' ? 'win' : 'mac', 'host-app')]);
    const actualNames = release.assets.map(asset => asset.name);
    if (new Set(actualNames).size !== actualNames.length || actualNames.some(name => !allowedNames.has(name)) ||
        expectedNames.some(name => !actualNames.includes(name))) return null;
    for (const asset of receipt.assets) {
      const remote = release.assets.find(row => row.name === asset.name);
      if (!remote || remote.size !== asset.size || (remote.digest && remote.digest !== 'sha256:' + asset.sha256)) return null;
    }
    const originalUpdater = updater(receipt);
    const remoteUpdater = release.assets.find(asset => asset.name === updateName);
    if (!remoteUpdater || remoteUpdater.size !== new TextEncoder().encode(originalUpdater).length ||
        (remoteUpdater.digest && remoteUpdater.digest !== 'sha256:' + createHash('sha256').update(originalUpdater).digest('hex'))) return null;
    const manifest = customerInstaller(receipt);
    const manifestName = platform === 'mac' ? 'customer-installer.json' : 'customer-installer-windows.json';
    const frozenVersion = 'v' + receipt.version;
    const assetUrl = (name: string) => `https://github.com/${repo}/releases/download/${frozenVersion}/${encodeURIComponent(name)}`;
    const path = (name: string) => receipt.assets.some(asset => asset.name === name)
      ? assetUrl(name)
      : `/api/users/me/desktop/customer-releases/${platform}/versions/${frozenVersion}/assets/${name}`;
    const manifestText = JSON.stringify(manifest);
    const updateText = updater(receipt, path);
    const contentType = (name: string) => name.endsWith('.dmg') ? 'application/x-apple-diskimage' : name.endsWith('.exe') ? 'application/vnd.microsoft.portable-executable' : name.endsWith('.zip') ? 'application/zip' : name.endsWith('.json') ? 'application/json' : name.endsWith('.yml') ? 'text/yaml; charset=utf-8' : 'application/octet-stream';
    const assets = [
      ...receipt.assets.map(({name, size}) => ({name, size, contentType: contentType(name), url: path(name)})),
      {name: manifestName, size: new TextEncoder().encode(manifestText).length, contentType: 'application/json', url: path(manifestName)},
      {name: updateName, size: new TextEncoder().encode(updateText).length, contentType: contentType(updateName), url: path(updateName)},
    ];
    const primary = assets[0], managed = platform === 'mac' ? assets[1] : primary;
    const metadata = {
      success: true as const, platform, repo, tagName: frozenVersion, releaseName: 'Host app v' + receipt.version,
      publishedAt: release.published_at, downloadUrl: primary.url, assetName: primary.name,
      assetSizeBytes: primary.size, assetContentType: primary.contentType, managedUpdateAsset: managed,
      manifestUrl: `/api/users/me/desktop/customer-releases/${platform}/${updateName}`, manifestName: updateName,
      releasePageUrl: `/api/users/me/desktop/customer-releases/${platform}`, assetNames: assets.map(asset => asset.name), assets,
    };
    const getAsset = async (name: string): Promise<Response | null> => {
      try {
      if (name === manifestName) return new Response(manifestText, {headers: {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}});
      if (name === updateName) return new Response(updateText, {headers: {'Content-Type': contentType(updateName), 'Cache-Control': 'private, no-store'}});
      const expected = receipt.assets.find(asset => asset.name === name);
      const remote = release.assets.find(asset => asset.name === name);
      if (!expected || !remote) return null;
      const response = await download(remote);
      if (!response.body) return null;
      const digest = createHash('sha256'); let size = 0;
      const verified = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) { size += chunk.byteLength; if (size > expected.size) throw new Error('Customer download validation failed'); digest.update(chunk); controller.enqueue(chunk); },
        flush() { if (size !== expected.size || digest.digest('hex') !== expected.sha256) throw new Error('Customer download validation failed'); },
      }));
      return new Response(verified, {headers: {'Content-Type': contentType(name), 'Content-Length': String(expected.size), 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'}});
      } catch { return null; }
    };
    return {metadata, manifest, getAsset, updateText, assetUrl};
  } catch { return null; }
};
