'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { resolveCloudflareDeployToken } = require('./cloudflare-deploy-auth.cjs');
const ACCOUNT = '8ccd8a0c0c37fbe50594937c55680004';
const BUCKET = 'aglit-package-artifacts';

function resolveDesktopReleaseStorage(env = process.env) {
  const value = (env.AGLIT_DESKTOP_RELEASE_STORAGE || 'github').trim().toLowerCase();
  if (!['github', 'r2'].includes(value)) throw new Error('AGLIT_DESKTOP_RELEASE_STORAGE must be github or r2');
  return value;
}

async function stageR2DesktopRelease({ releaseDir, version, platform = process.platform, putObject, chunkSize = 64 * 1024 * 1024 }) {
  const target = { darwin: 'mac', win32: 'win', linux: 'linux' }[platform];
  if (!target || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)) throw new Error('Invalid desktop release platform or version');
  const names = fs.readdirSync(releaseDir).filter(name => {
    const extensions = target === 'mac' ? /\.(dmg|zip|zip\.blockmap)$/i : target === 'win' ? /\.(exe|zip|exe\.blockmap|zip\.blockmap)$/i : /\.(appimage|deb|rpm|tar\.gz|zip)$/i;
    return extensions.test(name) && name.includes(version);
  });
  const primaryName = names.find(n => n.toLowerCase().endsWith(target === 'mac' ? '.dmg' : target === 'win' ? '.exe' : '.appimage'));
  const managedName = target === 'mac' ? names.find(n => n.toLowerCase().endsWith('.zip')) : primaryName;
  const manifestName = target === 'mac' ? 'latest-mac.yml' : 'latest.yml';
  const sourceManifest = target === 'linux' && !fs.existsSync(path.join(releaseDir, manifestName)) ? 'latest-linux.yml' : manifestName;
  if (!primaryName || !managedName || !fs.existsSync(path.join(releaseDir, sourceManifest))) throw new Error('Missing installer, managed update asset, or updater manifest');
  const manifest = fs.readFileSync(path.join(releaseDir, sourceManifest));
  if (!manifest.toString().includes(version) || !manifest.toString().includes(managedName)) throw new Error('Updater manifest does not match release assets');
  // Reject symlinks and non-files before the first upload.
  const assets = names.map(name => {
    const stat = fs.lstatSync(path.join(releaseDir, name));
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0) throw new Error('Invalid release asset: ' + name);
    return { name, size: stat.size, contentType: name.endsWith('.zip') ? 'application/zip' : 'application/octet-stream' };
  });
  if (!Number.isInteger(chunkSize) || chunkSize <= 0 || chunkSize > 64 * 1024 * 1024) throw new Error('Invalid upload chunk size');
  let token;
  const put = putObject || (async (key, body, contentType) => {
    token ||= resolveCloudflareDeployToken();
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/r2/buckets/${BUCKET}/objects/${key.split('/').map(encodeURIComponent).join('/')}`, {
      method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': contentType }, body,
    });
    if (!response.ok) throw new Error(`R2 release upload failed (${response.status}) for ${key}`);
  });
  const prefix = `desktop/releases/${target}`;
  const uploadId = crypto.randomUUID();
  const assetManifests = [];
  for (const asset of assets) {
    const handle = fs.openSync(path.join(releaseDir, asset.name), 'r');
    const partKeys = [];
    try {
      for (let offset = 0, index = 0; offset < asset.size; offset += chunkSize, index++) {
        const buffer = Buffer.alloc(Math.min(chunkSize, asset.size - offset));
        if (fs.readSync(handle, buffer, 0, buffer.length, offset) !== buffer.length) throw new Error('Release asset changed during upload');
        const key = `${prefix}/uploads/${uploadId}/${asset.name}/${String(index).padStart(6, '0')}`;
        await put(key, buffer, asset.contentType);
        partKeys.push(key);
      }
    } finally { fs.closeSync(handle); }
    assetManifests.push({ key: `${prefix}/assets/${asset.name}.parts/manifest.json`, body: Buffer.from(JSON.stringify({ ...asset, assetName: asset.name, partKeys, partCount: partKeys.length })) });
  }
  const metadata = { tagName: `v${version}`, releaseName: `Desktop App v${version}`, publishedAt: new Date().toISOString(), assetName: primaryName, managedUpdateAsset: assets.find(a => a.name === managedName), manifestName, assets };
  return {
    tagName: `v${version}`, version, url: `/api/users/me/desktop/releases/${target}`, deferredPublishes: [],
    // No latest pointer changes until packaged smoke checks succeed.
    async publish() {
      for (const entry of assetManifests) await put(entry.key, entry.body, 'application/json');
      await put(`${prefix}/${manifestName}`, manifest, 'text/yaml');
      await put(`${prefix}/latest.json`, Buffer.from(JSON.stringify(metadata)), 'application/json');
    },
  };
}
module.exports = { resolveDesktopReleaseStorage, stageR2DesktopRelease };
