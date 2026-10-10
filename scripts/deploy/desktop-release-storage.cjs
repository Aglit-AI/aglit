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
// Customer installers never share the fleet prefix or mutable asset paths.
async function stageR2CustomerRelease({ releaseDir, sourceCommit, version, putObject, getObject, chunkSize = 16 * 1024 * 1024 }) {
  const { validate } = require('./package-customer-mac.cjs');
  const schema = require('./customer-installer-manifest.schema.json');
  const manifest = validate(schema, JSON.parse(fs.readFileSync(path.join(releaseDir, 'customer-installer.json'), 'utf8')));
  const stem = `Aglit.Customer-${manifest.version}-mac-arm64`;
  if (manifest.sourceCommit !== sourceCommit || manifest.version !== version || manifest.fileName !== `${stem}.dmg`) throw new Error('Customer source, version or filename mismatch');
  if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0 || chunkSize > 64 * 1024 * 1024) throw new Error('Invalid upload chunk size');
  const names = [`${stem}.dmg`, `${stem}.zip`, `${stem}.zip.blockmap`, 'latest-mac.yml', 'customer-installer.json', 'SHA256SUMS'];
  const sumsText = fs.readFileSync(path.join(releaseDir, 'SHA256SUMS'), 'utf8');
  const sums = new Map();
  for (const line of sumsText.trim().split('\n')) {
    const match = /^([a-f0-9]{64})  ([^/\\]+)$/.exec(line);
    if (!match || sums.has(match[2])) throw new Error('Invalid or duplicate checksum entry');
    sums.set(match[2], match[1]);
  }
  if (sums.size !== names.length - 1 || names.slice(0, -1).some(name => !sums.has(name))) throw new Error('Incomplete customer checksum set');
  const assets = [];
  const fingerprints = new Map();
  for (const name of names) {
    const file = path.join(releaseDir, name);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0) throw new Error('Invalid customer asset: ' + name);
    const hash = crypto.createHash('sha256');
    for await (const data of fs.createReadStream(file)) hash.update(data);
    const sha256 = hash.digest('hex');
    if (name !== 'SHA256SUMS' && sums.get(name) !== sha256) throw new Error('Customer checksum mismatch: ' + name);
    if (name === manifest.fileName && (manifest.sha256 !== sha256 || manifest.size !== stat.size)) throw new Error('Customer DMG manifest mismatch');
    fingerprints.set(name, { size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino, sha256 });
    assets.push({ name, size: stat.size, contentType: name.endsWith('.dmg') ? 'application/x-apple-diskimage' : name.endsWith('.zip') ? 'application/zip' : name.endsWith('.json') ? 'application/json' : name.endsWith('.yml') ? 'text/yaml' : name === 'SHA256SUMS' ? 'text/plain' : 'application/octet-stream' });
  }
  const updater = fs.readFileSync(path.join(releaseDir, 'latest-mac.yml'), 'utf8');
  if (!updater.includes(`version: ${manifest.version}\n`) || !updater.includes(`${stem}.zip`)) throw new Error('Customer updater manifest mismatch');
  let token;
  const remote = async (method, key, body, contentType, existenceOnly = false) => {
    token ||= resolveCloudflareDeployToken();
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/r2/buckets/${BUCKET}/objects/${key.split('/').map(encodeURIComponent).join('/')}`, {
      method, headers: { Authorization: `Bearer ${token}`, ...(contentType ? { 'Content-Type': contentType } : {}) }, ...(body ? { body } : {}), signal: AbortSignal.timeout(120000),
    });
    if (method === 'GET' && response.status === 404) return null;
    if (!response.ok) throw new Error(`Customer R2 ${method} failed (${response.status})`);
    if (method === 'GET') {
      if (existenceOnly) { await response.body?.cancel(); return Buffer.alloc(0); }
      const chunks = []; let total = 0;
      for await (const chunk of response.body) {
        total += chunk.length;
        if (total > chunkSize + 1024 * 1024) throw new Error('Customer R2 readback exceeds bounded size');
        chunks.push(Buffer.from(chunk));
      }
      return Buffer.concat(chunks);
    }
    const result = await response.json();
    if (result.success !== true) throw new Error('Customer R2 upload rejected');
  };
  const put = putObject || ((key, body, type) => remote('PUT', key, body, type));
  const get = getObject || ((key, existenceOnly = false) => remote('GET', key, undefined, undefined, existenceOnly));
  const root = 'desktop/customer-releases/mac';
  const tagName = `v${manifest.version}`;
  const prefix = `${root}/versions/${tagName}/assets`;
  const entries = [];
  for (const asset of assets) {
    const direct = asset.size <= chunkSize;
    const count = direct ? 0 : Math.ceil(asset.size / chunkSize);
    const partKeys = Array.from({ length: count }, (_, index) => `${prefix}/${asset.name}.parts/${String(index).padStart(6, '0')}`);
    const key = direct ? `${prefix}/${asset.name}` : `${prefix}/${asset.name}.parts/manifest.json`;
    // Check every destination before writing any bytes. Sole publisher owns admission.
    for (const destination of new Set([key, `${prefix}/${asset.name}`, `${prefix}/${asset.name}.parts/manifest.json`, ...partKeys])) {
      if (await get(destination, true) !== null) throw new Error('Customer version already staged; inspect existing receipt before retrying');
    }
    entries.push({ asset, key, partKeys });
  }
  const uploadVerified = async (key, body, contentType) => {
    await put(key, body, contentType);
    const readback = await get(key);
    if (!readback || !Buffer.from(readback).equals(body)) throw new Error('Customer upload readback mismatch');
  };
  for (const { asset, key, partKeys } of entries) {
    const file = path.join(releaseDir, asset.name);
    const original = fingerprints.get(asset.name);
    const current = fs.lstatSync(file);
    if (!current.isFile() || current.isSymbolicLink() || current.size !== original.size || current.ino !== original.ino || current.mtimeMs !== original.mtimeMs) throw new Error('Customer asset changed before upload');
    const handle = fs.openSync(file, 'r');
    const hash = crypto.createHash('sha256');
    try {
      for (let offset = 0, index = 0; offset < asset.size; offset += chunkSize, index++) {
        const body = Buffer.alloc(Math.min(chunkSize, asset.size - offset));
        if (fs.readSync(handle, body, 0, body.length, offset) !== body.length) throw new Error('Customer asset changed during upload');
        hash.update(body);
        await uploadVerified(partKeys[index] || key, body, asset.contentType);
      }
    } finally { fs.closeSync(handle); }
    if (hash.digest('hex') !== original.sha256) throw new Error('Customer asset changed during upload');
    if (partKeys.length) await uploadVerified(key, Buffer.from(JSON.stringify({ ...asset, assetName: asset.name, partKeys, partCount: partKeys.length })), 'application/json');
  }
  const metadata = { tagName, releaseName: `Aglit Customer ${manifest.version}`, publishedAt: new Date().toISOString(), assetName: manifest.fileName, managedUpdateAsset: assets.find(asset => asset.name === `${stem}.zip`), manifestName: 'customer-installer.json', assets };
  return {
    tagName, manifest, metadata, staged: true, published: false,
    async publish() {
      await uploadVerified(`${root}/latest.json`, Buffer.from(JSON.stringify(metadata)), 'application/json');
      return { published: true, tagName, url: '/api/users/me/desktop/customer-releases/mac' };
    },
  };
}
module.exports = { resolveDesktopReleaseStorage, stageR2DesktopRelease, stageR2CustomerRelease };
