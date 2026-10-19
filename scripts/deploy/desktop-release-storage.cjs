'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { resolveCloudflareDeployToken } = require('./cloudflare-deploy-auth.cjs');
const { createPublication } = require('./customer-release-publication.cjs');
const ACCOUNT = '8ccd8a0c0c37fbe50594937c55680004';
const BUCKET = 'aglit-package-artifacts';

function customerR2Transport(chunkSize) {
  let token;
  return async (method, key, body, contentType, existenceOnly = false) => {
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
}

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
  const remote = customerR2Transport(chunkSize);
  const put = putObject || ((key, body, type) => remote('PUT', key, body, type));
  const get = getObject || ((key, existenceOnly = false) => remote('GET', key, undefined, undefined, existenceOnly));
  const root = 'desktop/customer-releases/mac';
  const tagName = `v${manifest.version}`;
  const prefix = `${root}/versions/${tagName}/assets`;
  const publicationKey = `${root}/versions/${tagName}/publication.json`;
  const metadata = { tagName, releaseName: `Aglit Customer ${manifest.version}`, publishedAt: new Date().toISOString(), assetName: manifest.fileName, managedUpdateAsset: assets.find(asset => asset.name === `${stem}.zip`), manifestName: 'customer-installer.json', assets };
  const publication = createPublication({ platform: 'mac', sourceCommit, versionString: version,
    manifestSha256: fingerprints.get('customer-installer.json').sha256, metadata });
  if (await get(publicationKey, true) !== null) throw new Error('Customer version already published; preserve its immutable record');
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
  const remoteReceipts = new Map();
  const uploadVerified = async (key, body, contentType) => {
    await put(key, body, contentType);
    const readback = await get(key);
    if (!readback || !Buffer.from(readback).equals(body)) throw new Error('Customer upload readback mismatch');
    remoteReceipts.set(key, { size: body.length, sha256: crypto.createHash('sha256').update(body).digest('hex') });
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
  let publicationAttempted = false;
  return {
    tagName, manifest, metadata: publication.metadata, staged: true, published: false,
    async publish() {
      if (publicationAttempted) throw new Error('Customer publication cannot be replayed');
      publicationAttempted = true;
      for (const [key, receipt] of remoteReceipts) {
        const bytes = await get(key);
        if (!bytes || bytes.length !== receipt.size || crypto.createHash('sha256').update(bytes).digest('hex') !== receipt.sha256)
          throw new Error('Staged customer bytes changed before publication');
      }
      if (await get(publicationKey, true) !== null) throw new Error('Customer immutable publication record already exists');
      await uploadVerified(publicationKey, Buffer.from(JSON.stringify(publication)), 'application/json');
      await uploadVerified(`${root}/latest.json`, Buffer.from(JSON.stringify(publication.metadata)), 'application/json');
      return { published: true, tagName, url: '/api/downloads/customer/mac' };
    },
  };
}

/** Exact unsigned customer NSIS release only. Staging never moves a latest pointer. */
async function stageR2CustomerWindowsRelease(options) {
  const allowed = ['releaseDir', 'sourceCommit', 'version', 'installerSha256', 'allowUnsignedWindows', 'putObject', 'getObject', 'chunkSize'];
  if (!options || typeof options !== 'object' || Array.isArray(options) ||
      Object.keys(options).some(name => !allowed.includes(name)) || options.allowUnsignedWindows !== true ||
      ((options.putObject !== undefined || options.getObject !== undefined) &&
       (typeof options.putObject !== 'function' || typeof options.getObject !== 'function')))
    throw new Error('Closed Windows customer staging options and explicit unsigned policy required');
  const chunkSize = options.chunkSize === undefined ? 16 * 1024 * 1024 : options.chunkSize;
  if (!Number.isSafeInteger(chunkSize) || chunkSize < 16384 || chunkSize > 64 * 1024 * 1024)
    throw new Error('Invalid customer upload chunk size');
  const { inspectCustomerWindowsRelease } = require('./customer-windows-release.cjs');
  const inspected = await inspectCustomerWindowsRelease({
    releaseDir: options.releaseDir, sourceCommit: options.sourceCommit, version: options.version,
    installerSha256: options.installerSha256, allowUnsignedWindows: options.allowUnsignedWindows,
  });
  try {
    const { manifest, files } = inspected;
    const root = 'desktop/customer-releases/win';
    const tagName = `v${manifest.version}`;
    const prefix = `${root}/versions/${tagName}/assets`;
    const publicationKey = `${root}/versions/${tagName}/publication.json`;
    const assets = Object.freeze(files.map(file => Object.freeze({
      name: file.name, size: file.before.size, contentType: file.contentType,
    })));
    const metadata = Object.freeze({ tagName, releaseName: `Aglit Customer ${manifest.version}`, publishedAt: new Date().toISOString(),
      assetName: manifest.fileName, managedUpdateAsset: assets.find(asset => asset.name === manifest.fileName),
      manifestName: 'customer-installer-windows.json', assets });
    const publication = createPublication({ platform: 'win', sourceCommit: options.sourceCommit, versionString: options.version,
      manifestSha256: files.find(file => file.name === 'customer-installer-windows.json').sha256, metadata });
    const entries = files.map((file, index) => {
      const count = file.before.size > chunkSize ? Math.ceil(file.before.size / chunkSize) : 0;
      if (count > 128) throw new Error('Customer installer exceeds the public download part limit');
      const partKeys = Array.from({ length: count }, (_, part) => `${prefix}/${file.name}.parts/${String(part).padStart(6, '0')}`);
      return { file, asset: assets[index], partKeys,
        key: count ? `${prefix}/${file.name}.parts/manifest.json` : `${prefix}/${file.name}` };
    });
    const remote = customerR2Transport(chunkSize);
    const put = options.putObject || ((key, body, type) => remote('PUT', key, body, type));
    const get = options.getObject || ((key, existenceOnly = false) => remote('GET', key, undefined, undefined, existenceOnly));
    if (await get(publicationKey, true) !== null) throw new Error('Customer Windows version already published; preserve its immutable record');
    // Check the entire immutable allowlist before any upload. A partial previous
    // stage is preserved for its owner; this command never overwrites or retries it.
    for (const { file, key, partKeys } of entries) {
      for (const destination of new Set([key, `${prefix}/${file.name}`, `${prefix}/${file.name}.parts/manifest.json`, ...partKeys])) {
        if (await get(destination, true) !== null)
          throw new Error('Customer Windows version already staged; inspect existing evidence before retrying');
      }
    }
    const remoteReceipts = new Map();
    const uploadVerified = async (key, body, contentType) => {
      await put(key, body, contentType);
      const readback = await get(key);
      if (!(readback instanceof Uint8Array) || !Buffer.from(readback).equals(body))
        throw new Error('Customer Windows upload readback mismatch');
      remoteReceipts.set(key, { size: body.length, sha256: crypto.createHash('sha256').update(body).digest('hex') });
    };
    for (const { file, asset, key, partKeys } of entries) {
      inspected.assertUnchanged();
      const digest = crypto.createHash('sha256');
      for (let offset = 0, part = 0; offset < asset.size; offset += chunkSize, part += 1) {
        inspected.assertUnchanged();
        const body = Buffer.alloc(Math.min(chunkSize, asset.size - offset));
        if (fs.readSync(file.fd, body, 0, body.length, offset) !== body.length)
          throw new Error('Customer Windows asset changed during upload');
        digest.update(body);
        await uploadVerified(partKeys[part] || key, body, asset.contentType);
      }
      inspected.assertUnchanged();
      if (digest.digest('hex') !== file.sha256) throw new Error('Customer Windows asset changed during upload');
      if (partKeys.length) await uploadVerified(key, Buffer.from(JSON.stringify({
        ...asset, assetName: asset.name, partKeys, partCount: partKeys.length,
      })), 'application/json');
    }
    let publicationAttempted = false;
    return {
      tagName, manifest, metadata: publication.metadata, staged: true, published: false,
      async publish(acceptance) {
        if (!acceptance || typeof acceptance !== 'object' || Array.isArray(acceptance) ||
            Object.keys(acceptance).join(',') !== 'nativeAcceptance' ||
            acceptance.nativeAcceptance !== 'reviewed-customer-e2e' || publicationAttempted)
          throw new Error('Explicit reviewed customer Windows installation acceptance required');
        publicationAttempted = true;
        // The owner reviews real native Download/install/account/browser proof.
        // This flag records that review; it never synthesizes product readiness.
        for (const [key, receipt] of remoteReceipts) {
          const bytes = await get(key);
          if (!(bytes instanceof Uint8Array) || bytes.length !== receipt.size ||
              crypto.createHash('sha256').update(bytes).digest('hex') !== receipt.sha256)
            throw new Error('Staged customer Windows bytes changed before publication');
        }
        if (await get(publicationKey, true) !== null) throw new Error('Customer Windows immutable publication record already exists');
        await uploadVerified(publicationKey, Buffer.from(JSON.stringify(publication)), 'application/json');
        await uploadVerified(`${root}/latest.json`, Buffer.from(JSON.stringify(publication.metadata)), 'application/json');
        return { published: true, tagName, sourceCommit: manifest.sourceCommit,
          installerSha256: manifest.sha256, unsignedWindows: true, url: '/api/downloads/customer/windows' };
      },
    };
  } finally { inspected.close(); }
}

module.exports = { resolveDesktopReleaseStorage, stageR2DesktopRelease, stageR2CustomerRelease, stageR2CustomerWindowsRelease, customerR2Transport };
