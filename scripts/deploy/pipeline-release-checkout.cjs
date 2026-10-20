'use strict';

// Build workspace custody only. Callers retain release authorization, resource
// leases, signing, admission and publication checks around their existing commands.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const components = Object.freeze({
  testflight: 'mobile/ios',
  'google-play': 'mobile/android',
  'public-worker': 'public-api',
  'web-app': 'web',
  website: 'website',
  'desktop-macos': 'desktop/macos',
  'desktop-windows': 'desktop/windows',
});
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function releaseRoot(component) {
  if (!Object.hasOwn(components, component)) throw Error('Unknown Pipeline component');
  return path.join(os.homedir(), 'Projects/aglit-ai-release-pipeline', components[component]);
}
function regular(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() ||
      (process.getuid && stat.uid !== process.getuid())) throw Error('Unsafe release metadata path');
  return fs.readFileSync(file);
}
function privateDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(directory) !== directory ||
      (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) {
    throw Error('Release directory must be private and canonical');
  }
}

function prepareReleaseCheckout({ component, sourceRoot, source, cacheRoot, includes, generatedPaths = [] }) {
  const root = releaseRoot(component);
  if (!/^[a-f0-9]{40}$/.test(source || '') || ![sourceRoot, cacheRoot].every(p => path.isAbsolute(p || '')) ||
      !Array.isArray(includes) || !includes.length || !Array.isArray(generatedPaths)) throw Error('Invalid release source binding');
  const safePath = p => typeof p === 'string' && (p === 'patches' || /^(?:packages|scripts|patches)(?:\/[-\w.]+)+$/.test(p)) && !p.split('/').includes('..');
  if (![...includes, ...generatedPaths].every(safePath)) throw Error('Invalid reviewed release input closure');
  const sourceGit = args => execFileSync('git', args, { cwd: sourceRoot, encoding: 'utf8', maxBuffer: 8000000 }).trim();
  if (sourceGit(['rev-parse', 'HEAD']) !== source) throw Error('Control checkout differs from selected source');
  const origin = sourceGit(['remote', 'get-url', 'origin']);
  if (!/^(?:https:\/\/github\.com\/|git@github\.com:)Aglit-AI\/monorepo(?:\.git)?$/.test(origin)) throw Error('Unexpected release repository');
  const base = path.join(os.homedir(), 'Projects/aglit-ai-release-pipeline');
  privateDirectory(base);
  const locks = path.join(base, '.locks');
  privateDirectory(locks);
  const lock = path.join(locks, component);
  // mkdir is the exclusive component lock. Never reclaim another/interrupted
  // owner automatically, even when its PID appears absent or has been reused.
  fs.mkdirSync(lock, { mode: 0o700 });
  const owner = { pid: process.pid, hostname: os.hostname(), source, component, token: crypto.randomUUID() };
  const ownerFile = path.join(lock, 'owner.json');
  fs.writeFileSync(ownerFile, JSON.stringify(owner) + '\n', { flag: 'wx', mode: 0o600 });
  let released = false;
  function releaseLock() {
    if (released || JSON.parse(regular(ownerFile)).token !== owner.token) throw Error('Release checkout custody changed');
    fs.unlinkSync(ownerFile);
    fs.rmdirSync(lock);
    released = true;
  }
  try {
    const stateDir = path.join(base, '.state');
    privateDirectory(stateDir);
    const stateFile = path.join(stateDir, component + '.json');
    const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 8000000 }).trim();
    let state;
    function save() {
      const temp = stateFile + '.' + owner.token;
      fs.writeFileSync(temp, JSON.stringify(state) + '\n', { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, stateFile);
    }
    if (!fs.existsSync(root)) {
      if (fs.existsSync(stateFile)) throw Error('Recover missing release checkout in place');
      privateDirectory(path.dirname(root));
      fs.mkdirSync(root, { mode: 0o700 });
      git(['init', '--initial-branch=release']);
      // Configure only the newly owned checkout, before materializing frozen inputs.
      git(['config', '--local', 'core.autocrlf', 'false']);
      git(['config', '--local', 'core.eol', 'lf']);
      git(['remote', 'add', 'origin', origin]);
      state = { version: 1, root, origin, source: null, generated: {}, dependencyKey: null };
      save();
    } else {
      privateDirectory(root);
      const metadata = fs.lstatSync(path.join(root, '.git'));
      if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw Error('Release folder must be a standalone Git checkout');
      state = JSON.parse(regular(stateFile));
      if (state.version !== 1 || state.root !== root || state.origin !== origin || git(['remote', 'get-url', 'origin']) !== origin) throw Error('Release checkout identity changed');
    }
    if (state.source) {
      if (git(['rev-parse', 'HEAD']) !== state.source) throw Error('Release source changed outside its owner');
      git(['diff', '--cached', '--quiet']);
      const changed = git(['diff', '--name-only', '-z']).split('\0').filter(Boolean);
      for (const name of changed) {
        if (!generatedPaths.includes(name) || !state.generated[name] || hash(regular(path.join(root, name))) !== state.generated[name]) throw Error('Preserve authored or unexpected release edits: ' + name);
      }
      if (changed.length) git(['restore', '--source=HEAD', '--', ...changed]);
      if (git(['ls-files', '--others', '--exclude-standard'])) throw Error('Preserve unknown release checkout files');
    }
    const profile = JSON.parse(regular(path.join(sourceRoot, 'scripts/dev/task-worktree-profile.json')));
    const patterns = [...profile.rootFiles.map(p => '/' + p), ...profile.workspaceManifests.map(p => '/' + p),
      ...includes.map(p => '/' + p + '/'), ...profile.mediaExcludes.map(p => '!/' + p + '/'), ...profile.alwaysExcludes.map(p => '!' + p)];
    git(['config', 'core.sparseCheckout', 'true']);
    git(['config', 'core.sparseCheckoutCone', 'false']);
    const info = path.join(root, '.git/info');
    fs.mkdirSync(info, { recursive: true });
    const sparse = path.join(info, 'sparse-checkout');
    if (fs.existsSync(sparse) && fs.lstatSync(sparse).isSymbolicLink()) throw Error('Unsafe sparse profile');
    fs.writeFileSync(sparse, patterns.join('\n') + '\n');
    git(['fetch', '--filter=blob:none', '--depth=1', 'origin', source]);
    git(['-c', 'core.hooksPath=/dev/null', 'checkout', '--detach', source]);
    if (git(['rev-parse', 'HEAD']) !== source) throw Error('Release checkout selected another source');
    const paths = git(['ls-files', '-z']).split('\0').filter(Boolean);
    for (const name of paths) {
      const excluded = profile.mediaExcludes.some(p => name === p || name.startsWith(p + '/')) ||
        profile.alwaysExcludes.some(p => path.matchesGlob(name, p) || p.startsWith('**/') && path.matchesGlob(name, p.slice(3)));
      if (excluded && fs.existsSync(path.join(root, name))) throw Error('Excluded release input materialized: ' + name);
    }
    const manifests = paths.filter(p => profile.workspaceManifests.some(pattern => path.matchesGlob(p, pattern)));
    const dependencies = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc', ...manifests].filter(p => fs.existsSync(path.join(root, p)));
    const dependencyKey = hash(Buffer.from([process.version, process.platform, process.arch,
      ...dependencies.map(p => p + '\0' + hash(regular(path.join(root, p))))].join('\n')));
    state.source = source;
    state.generated = {};
    save();
    return {
      root, dependencyKey, cacheRoot,
      needsInstall: state.dependencyKey !== dependencyKey || !fs.existsSync(path.join(root, 'node_modules/.modules.yaml')),
      installed() { state.dependencyKey = dependencyKey; save(); },
      checkpoint() {
        if (git(['rev-parse', 'HEAD']) !== source) throw Error('Source changed while building');
        git(['diff', '--cached', '--quiet']);
        const generated = {};
        for (const name of git(['diff', '--name-only', '-z']).split('\0').filter(Boolean)) {
          if (!generatedPaths.includes(name)) throw Error('Preserve unexpected source mutation: ' + name);
          generated[name] = hash(regular(path.join(root, name)));
        }
        state.generated = generated;
        save();
        releaseLock();
      },
    };
  } catch (error) {
    // Failed preparation preserves bytes; no child build has been launched.
    releaseLock();
    throw error;
  }
}

module.exports = { components, releaseRoot, prepareReleaseCheckout };
