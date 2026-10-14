'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { stageRuntimeCandidate, readRuntimeCandidate } = require('./runtime-release-storage.cjs');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function runtimeConfig(config) {
  const value = config.runtimeRelease;
  if (value === undefined || value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !['baselineRoot', 'signingKeyPath', 'feedUrl'].includes(key)) ||
      !['baselineRoot', 'signingKeyPath'].every(key => typeof value[key] === 'string' && path.isAbsolute(value[key]))) {
    throw Error('Invalid runtime release runner configuration');
  }
  const { gitFeed } = require('../../packages/desktop-app/api/src/services/deploy/runtime-release-git.cjs');
  const feed = gitFeed(value.feedUrl);
  const stat = fs.lstatSync(value.signingKeyPath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16000 ||
      process.platform !== 'win32' && (stat.mode & 0o077)) throw Error('Runtime signing key must be owner-protected');
  const key = crypto.createPrivateKey(fs.readFileSync(value.signingKeyPath));
  if (key.asymmetricKeyType !== 'ed25519') throw Error('Runtime signing key must be Ed25519');
  const publicKey = crypto.createPublicKey(key).export({ type: 'spki', format: 'pem' });
  return { ...value, repository: feed.repository, publicKey, keyId: sha(crypto.createPublicKey(key).export({ type: 'spki', format: 'der' })) };
}
function eligibleSource(repo, source, settings) {
  const file = path.join(settings.baselineRoot, 'dist-electron/desktop-app/build-info.json');
  if (!fs.existsSync(file)) return false;
  const baseline = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (baseline.runtimeReleaseKeyId !== settings.keyId || baseline.dirty !== false || !/^[a-f0-9]{40}$/.test(baseline.gitCommit || '')) return false;
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', baseline.gitCommit, source], { cwd: repo, stdio: 'pipe' });
    const changed = execFileSync('git', ['diff', '--name-only', baseline.gitCommit, source], { cwd: repo, encoding: 'utf8' }).trim().split('\n').filter(Boolean);
    const roots = ['packages/desktop-app/src/', 'packages/desktop-app/api/src/', 'packages/desktop-app/electron/', 'packages/types/schema/', 'packages/types/src/'];
    return changed.filter(name => name.startsWith('packages/') || name === 'pnpm-lock.yaml' || name.startsWith('patches/'))
      .every(name => roots.some(root => name.startsWith(root)) && !/(?:native|runtime-supervisor|runtime-generation-supervisor|runtime-bootstrap|customer-host-package|persistent-desktop-publisher|services\/deploy|codex-native-preflight)/.test(name));
  } catch { return false; }
}
async function executeRuntimeJob({ config, job, platform, devicePlatforms, candidate, run, authorize, deviceInventory }) {
  if (!['build', 'canary', 'promote'].includes(job.action)) return null;
  const settings = runtimeConfig(config);
  if (job.action === 'build') {
    if (process.platform === 'win32' || !settings || !eligibleSource(config.repo, job.sha, settings)) return null;
    if (!platform || job.deviceIds.some(id => devicePlatforms[id] !== platform)) throw Error('Runtime build requires its selected native platform');
    await authorize();
    const c = await candidate(job);
    fs.mkdirSync(path.join(c.payload, platform), { recursive: true, mode: 0o700 });
    const archive = path.join(c.payload, platform, 'release.runtime.gz');
    // Finite JS compilation uses the CPU queue, independent of an installer
    // holding its heavyweight signing/notarization lease. All outputs are local
    // to this candidate; device activation still uses the authorized job lease.
    await run(process.execPath, ['scripts/dev/low-resource-run.js', '--', process.execPath, 'packages/desktop-app/scripts/build-runtime-release.cjs',
      '--baseline-root', settings.baselineRoot, '--signing-key', settings.signingKeyPath,
      '--output', archive, '--work-directory', path.join(c.workspace.outputs, 'runtime'), '--install-dependencies'], {
      cwd: c.source, env: { AGLIT_RUNTIME_RELEASE_PUBLIC_KEY: settings.publicKey,
        AGLIT_RUNTIME_RELEASE_FEED_URL: settings.feedUrl || '', AGLIT_DEPLOY_CONFIG_ROOT: config.operatorConfigRoot || config.repo },
    });
    await authorize();
    const pointer = await stageRuntimeCandidate({ archive, publicKey: settings.publicKey, feedUrl: settings.feedUrl, directory: c.workspace.outputs });
    if (pointer.source !== job.sha) throw Error('Runtime build source mismatch');
    const receipt = { version: 3, sha: job.sha, payloads: { [platform]: { mode: 'runtime', archive: platform + '/release.runtime.gz', pointer } } };
    fs.writeFileSync(c.receipt, JSON.stringify(receipt), { flag: 'wx', mode: 0o444 });
    const name = 'desktop-app';
    const digest = execFileSync('git', ['rev-parse', job.sha + ':packages/' + name], { cwd: config.repo, encoding: 'utf8' }).trim();
    return { build: { receiptDigest: sha(fs.readFileSync(c.receipt)), packages: [{ name, sourceDigest: digest }], modes: { [platform]: 'runtime' } }, results: [] };
  }
  const c = await candidate(job), receipt = JSON.parse(fs.readFileSync(c.receipt, 'utf8'));
  if (receipt.version !== 3) return null;
  if (!settings) throw Error('Runtime candidate verification key is not configured');
  const releases = await readRuntimeCandidate(c.payload, job.sha, job.receiptDigest, settings.publicKey);
  const results = [];
  for (const id of job.deviceIds) {
    await authorize();
    const platform = devicePlatforms[id];
    const release = releases[platform];
    if (!release || release.pointer.url !== settings.repository) throw Error('Runtime candidate target or origin mismatch');
    results.push(await deviceInventory(id, { action: 'runtime-update', runtimeRelease: release.pointer, generationId: 'runtime-' + job.id }));
  }
  return { results };
}
module.exports = { runtimeConfig, eligibleSource, executeRuntimeJob };
