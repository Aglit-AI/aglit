#!/usr/bin/env node
'use strict';

// Finite application packaging only. It never signs/notarizes a native installer,
// contacts devices, publishes a pointer, or installs source dependencies.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { packRuntimeRelease, sha } = require('../api/src/services/deploy/runtime-release.cjs');
const stableFiles = [
  'electron/runtime-supervisor.js', 'electron/runtime-generation-supervisor.js',
  'electron/persistent-desktop-publisher-renderer.js', 'electron/persistent-desktop-publisher-preload.js',
  'electron/persistent-desktop-publisher.html',
];

async function packageRuntime(options) {
  if (!options || Object.keys(options).some(key => !['root', 'baselineRoot', 'output', 'signingKeyPath', 'source'].includes(key)) ||
      !['root', 'baselineRoot', 'output', 'signingKeyPath'].every(key => typeof options[key] === 'string' && path.isAbsolute(options[key])) ||
      !/^[a-f0-9]{40}$/.test(options.source || '')) throw Error('Invalid runtime packaging inputs');
  const baseline = JSON.parse(fs.readFileSync(path.join(options.baselineRoot, 'dist-electron/desktop-app/build-info.json'), 'utf8'));
  if (!/^[a-f0-9]{40}$/.test(baseline.gitCommit || '') || baseline.dirty !== false) throw Error('Native baseline source is unavailable');
  const repo = path.resolve(__dirname, '../../..');
  const git = args => execFileSync('git', args, { cwd: repo, encoding: 'utf8', timeout: 20000 }).trim();
  if (git(['rev-parse', 'HEAD']) !== options.source ||
      git(['status', '--porcelain', '--untracked-files=normal', '--', 'packages/desktop-app', 'packages/types', 'pnpm-lock.yaml'])) {
    throw Error('Runtime packaging requires an exact clean committed source');
  }
  git(['merge-base', '--is-ancestor', baseline.gitCommit, options.source]);
  const changed = git(['diff', '--name-only', baseline.gitCommit, options.source]).split('\n').filter(Boolean);
  const applicationPaths = ['packages/desktop-app/src/', 'packages/desktop-app/api/src/',
    'packages/desktop-app/electron/', 'packages/types/schema/', 'packages/types/src/'];
  const relevant = changed.filter(name => name.startsWith('packages/') || name === 'pnpm-lock.yaml' || name.startsWith('patches/'));
  if (relevant.some(name => !applicationPaths.some(prefix => name.startsWith(prefix)) ||
      /(?:native|runtime-supervisor|runtime-generation-supervisor|runtime-bootstrap|customer-host-package|persistent-desktop-publisher|services\/deploy|codex-native-preflight)/.test(name))) {
    throw Object.assign(Error('Changed dependencies or native/controller code require a full installer'), { code: 'runtime_baseline_mismatch' });
  }
  const infoPath = path.join(options.root, 'dist-electron/desktop-app/build-info.json');
  const built = JSON.parse(fs.readFileSync(infoPath, 'utf8'));
  if (built.gitCommit !== options.source || built.dirty !== false || built.runtimeMinified !== true) throw Error('Compiled runtime must match the requested clean source and minified build preset');
  // A runtime update retains the installed controller/publisher. Refuse an
  // accidental controller upgrade rather than silently substituting its bytes.
  for (const name of stableFiles) {
    const relative = 'dist-electron/desktop-app/' + name;
    const baselineFile = path.join(options.baselineRoot, relative);
    const candidateFile = path.join(options.root, relative);
    if (fs.existsSync(baselineFile) !== fs.existsSync(candidateFile) ||
        fs.existsSync(baselineFile) && sha(fs.readFileSync(baselineFile)) !== sha(fs.readFileSync(candidateFile))) {
      throw Object.assign(Error('Compiled controller or publisher changed; a native release is required'), { code: 'runtime_baseline_mismatch' });
    }
  }
  const keyStat = fs.lstatSync(options.signingKeyPath);
  if (!keyStat.isFile() || keyStat.isSymbolicLink() || keyStat.size > 16000 ||
      process.platform !== 'win32' && (keyStat.mode & 0o077)) throw Error('Release signing key must be an owner-protected file');
  const key = crypto.createPrivateKey(fs.readFileSync(options.signingKeyPath));
  const publicKey = crypto.createPublicKey(key).export({ type: 'spki', format: 'pem' });
  if (key.asymmetricKeyType !== 'ed25519' || !publicKey) throw Error('Release signing key must be Ed25519');
  if (baseline.runtimeReleaseKeyId !== sha(crypto.createPublicKey(key).export({ type: 'spki', format: 'der' }))) {
    throw Error('Release key is not enrolled in the native baseline');
  }
  const identity = Object.fromEntries(['buildId', 'fingerprint', 'supervisorFingerprint', 'publisherFingerprint', 'createdAt', 'gitCommit', 'dirty']
    .filter(name => built[name] !== undefined).map(name => [name, built[name]]));
  const start = Date.now();
  const receipt = await packRuntimeRelease({ root: options.root, output: options.output, source: options.source,
    platform: process.platform, arch: process.arch, baseline, buildInfo: identity, privateKey: key.export({ type: 'pkcs8', format: 'pem' }) });
  return { ...receipt, packagingMs: Date.now() - start, minified: true, obfuscated: false };
}
if (require.main === module) {
  const args = process.argv.slice(2), options = {};
  const names = { '--root': 'root', '--baseline-root': 'baselineRoot', '--output': 'output', '--signing-key': 'signingKeyPath', '--source': 'source' };
  try {
    for (let index = 0; index < args.length; index += 2) {
      if (!names[args[index]] || !args[index + 1] || options[names[args[index]]]) throw Error('Unknown or duplicate runtime packaging option');
      options[names[args[index]]] = args[index + 1];
    }
    packageRuntime(options).then(receipt => process.stdout.write(JSON.stringify(receipt) + '\n')).catch(error => { console.error(error.message); process.exitCode = 1; });
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { packageRuntime };
