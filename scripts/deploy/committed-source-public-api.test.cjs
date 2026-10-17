'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');

// Execute the actual preparation boundary with filesystem fixtures and inert
// package-manager/child transports. No dependency install or publication runs.
const script = fs.readFileSync(path.resolve(__dirname, '../../packages/desktop-app/scripts/deploy.js'), 'utf8');
const start = script.indexOf('async function runManagedRolloutFromCommittedSource(');
const end = script.indexOf('\nasync function deploySharedInstallerArchive(', start);
assert(start >= 0 && end > start);

async function prepare(args, { rejectExtension = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-preparation-contract-'));
  const calls = { installs: [], children: [], counts: [], scopes: [], released: 0 };
  const sha = 'a'.repeat(40);
  const bytes = Buffer.from('fixture tooling');
  const context = {
    fs, path, crypto, REPO_ROOT: root, DEPLOY_STATE_DIR: root,
    COMMITTED_SOURCE_CACHE_SCHEMA_VERSION: 2,
    process: { env: { AGLIT_MANAGED_EXTENSION_REVISION_COUNT: '999' }, platform: 'darwin', arch: 'arm64', execPath: process.execPath },
    runGit: () => sha,
    normalizeOptionalString: value => typeof value === 'string' && value.trim() ? value.trim() : null,
    getCurrentCommitSha: () => sha,
    getCurrentBranch: () => 'fixture',
    extensionRevisionCount: (...values) => { calls.counts.push(values); if (rejectExtension) throw Error('unverified extension history'); return '42'; },
    execFileSync: (exe, argv) => { if (exe === 'git') return argv[0] === 'show' ? bytes : sha; calls.installs.push(argv); },
    findLatestCompletedCommittedSourceCommit: () => null,
    getManagedRolloutChangedFilesOverride: () => null,
    getGitDiffFiles: () => [],
    quote: value => value,
    readCommittedDeployTooling: () => ({ revision: sha, deployScript: bytes, buildInfoScript: bytes, remoteMacDeployScript: bytes }),
    acquireCommittedSourceCacheLock: async () => () => { calls.released++; },
    readCommittedSourceManifest: () => null,
    isCommittedSourceCacheValid: () => false,
    isCommittedSourceCacheResumable: () => false,
    extractCommittedSource: async (_, sourceRoot) => {
      for (const name of ['packages/desktop-app/scripts/deploy.js', 'packages/desktop-app/scripts/write-build-info.js', 'scripts/deploy/deploy-remote-mac-app.sh']) {
        fs.mkdirSync(path.dirname(path.join(sourceRoot, name)), { recursive: true });
        fs.writeFileSync(path.join(sourceRoot, name), bytes);
      }
    },
    findReusableCommittedSourceDependencies: options => { calls.scopes.push(options.dependencyScope); return null; },
    seedCommittedSourceDependencies: () => 0,
    seedCommittedSourceBuildOutputs: () => 0,
    sha256Path: file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
    materializeCommittedDeploySupport: () => [],
    nativePackageManager: () => ({ executable: 'pnpm', args: [] }),
    isManagedUnpackedRuntimeOnlyEligible: () => false,
    deployCommandEnv: env => env,
    spawnSync: (exe, argv, options) => { calls.children.push({ exe, argv, env: options.env }); return { status: 0 }; },
    pruneCommittedSourcePayloads: () => {},
    log: () => {},
  };
  vm.createContext(context);
  vm.runInContext(script.slice(start, end) + '\nglobalThis.prepare = runManagedRolloutFromCommittedSource;', context);
  try {
    await context.prepare({ args, managedBundleMetadata: null });
    const child = calls.children[0];
    calls.manifest = JSON.parse(fs.readFileSync(child.env.AGLIT_DEPLOY_SOURCE_MANIFEST, 'utf8'));
    return calls;
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('Public API preparation does not require desktop extension history or dependencies', async () => {
  const calls = await prepare(['--managed-rollout', '--managed-public-api-only'], { rejectExtension: true });
  assert.equal(calls.counts.length, 0);
  assert(!calls.installs[0].includes('@aglit-ai/desktop-app...'));
  assert(calls.installs[0].includes('@aglit-ai/public-api...'));
  assert(calls.installs[0].includes('@aglit-ai/pipeline...'));
  assert.equal(calls.scopes[0], 'public-api');
  assert.equal(calls.manifest.dependencyScope, 'public-api');
  assert.equal(calls.manifest.runtimeBuildCompleted, false);
  assert.equal(calls.children[0].env.AGLIT_MANAGED_EXTENSION_REVISION_COUNT, undefined);
  assert(!calls.children[0].argv.includes('--force-rebuild-managed'));
  assert.equal(calls.released, 1);
});

test('desktop preparation retains extension verification and desktop install closure', async () => {
  const calls = await prepare(['--managed-rollout', '--build-only']);
  assert.equal(calls.counts.length, 1);
  assert(calls.installs[0].includes('@aglit-ai/desktop-app...'));
  assert.equal(calls.children[0].env.AGLIT_MANAGED_EXTENSION_REVISION_COUNT, '42');
  assert(calls.children[0].argv.includes('--force-rebuild-managed'));
  assert.equal(calls.manifest.dependencyScope, 'desktop');
  assert.equal(calls.manifest.runtimeBuildCompleted, true);
});

test('desktop preparation fails closed when extension history cannot be verified', async () => {
  await assert.rejects(prepare(['--managed-rollout', '--build-only'], { rejectExtension: true }), /unverified extension history/);
});

test('dependency reuse cannot substitute a Public API closure for a desktop closure', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-cache-scope-contract-'));
  const lock = Buffer.from('fixture lockfile');
  const digest = crypto.createHash('sha256').update(lock).digest('hex');
  try {
    for (const [name, scope] of [['cache-api', 'public-api'], ['cache-desktop', undefined]]) {
      const stageRoot = path.join(root, name);
      const sourceRoot = path.join(stageRoot, 'source');
      fs.mkdirSync(path.join(sourceRoot, 'node_modules'), { recursive: true });
      fs.writeFileSync(path.join(sourceRoot, 'pnpm-lock.yaml'), lock);
      fs.writeFileSync(path.join(stageRoot, 'committed-source-manifest.json'), JSON.stringify({
        schemaVersion: 2, status: 'completed', sourceRoot, sourceLockfileSha256: digest,
        ...(scope ? { dependencyScope: scope } : {}),
      }));
    }
    const context = {
      fs, path, COMMITTED_SOURCE_CACHE_SCHEMA_VERSION: 2,
      readCommittedSourceManifest: file => JSON.parse(fs.readFileSync(file, 'utf8')),
      sha256Path: file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
    };
    vm.createContext(context);
    const from = script.indexOf('function findReusableCommittedSourceDependencies(');
    const to = script.indexOf('\nfunction ', from + 1);
    vm.runInContext(script.slice(from, to) + '\nglobalThis.select = findReusableCommittedSourceDependencies;', context);
    for (const [scope, name] of [['public-api', 'cache-api'], ['desktop', 'cache-desktop']]) {
      assert.equal(context.select({ committedSourceRoot: root, sourceLockfileSha256: digest, dependencyScope: scope }).sourceRoot, path.join(root, name, 'source'));
    }
    fs.rmSync(path.join(root, 'cache-desktop'), { recursive: true });
    assert.equal(context.select({ committedSourceRoot: root, sourceLockfileSha256: digest }), null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
