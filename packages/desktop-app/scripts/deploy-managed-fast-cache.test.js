const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('runtime delta replaces the shared contract used by unpacked API modules and rejects stale reuse', t => {
  const { stageManagedMacTypesRuntime, validatePreparedManagedMacTypesRuntime } = require('./deploy');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-types-delta-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  const payload = path.join(root, 'payload');
  fs.mkdirSync(path.join(source, 'dist'), { recursive: true });
  fs.mkdirSync(path.join(source, 'schema'), { recursive: true });
  fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({
    name: '@aglit-ai/types', exports: { './employee-task-delegation': './dist/employee-task-delegation.js' },
  }));
  fs.writeFileSync(path.join(source, 'dist/index.js'), 'module.exports={}');
  fs.writeFileSync(path.join(source, 'dist/employee-task-delegation.js'), 'exports.revision=2');
  fs.writeFileSync(path.join(source, 'schema/runtime-api.openapi.yaml'), 'revision: 2');
  assert.throws(() => validatePreparedManagedMacTypesRuntime(payload, source), /incomplete/);
  stageManagedMacTypesRuntime(payload, source);
  validatePreparedManagedMacTypesRuntime(payload, source);
  const apiFile = path.join(payload, 'dist-electron/desktop-app/api/probe.cjs');
  fs.mkdirSync(path.dirname(apiFile), { recursive: true });
  fs.writeFileSync(apiFile, "console.log(require('@aglit-ai/types/employee-task-delegation').revision)");
  assert.equal(execFileSync(process.execPath, [apiFile], { encoding: 'utf8' }).trim(), '2');
  fs.writeFileSync(path.join(source, 'dist/employee-task-delegation.js'), 'exports.revision=3');
  assert.throws(() => validatePreparedManagedMacTypesRuntime(payload, source), /stale types/);
  stageManagedMacTypesRuntime(payload, source);
  assert.equal(execFileSync(process.execPath, [apiFile], { encoding: 'utf8' }).trim(), '3');
  fs.writeFileSync(path.join(payload, 'node_modules/@aglit-ai/types/schema/runtime-api.openapi.yaml'), 'revision: 1');
  assert.throws(() => validatePreparedManagedMacTypesRuntime(payload, source), /stale types/);
});

const {
  canDeployOnlyPublicApiMainWorker,
  materializeCommittedDeploySupport,
  readCommittedDeployTooling,
  copyManagedMacUnpackedRootNodeModules,
  validateManagedMacUnpackedRootNodeModules,
  computeManagedFastBuildSignature,
  getTrackedWorkingTreeChanges,
  getManagedRolloutChangedFiles,
  shouldIncludeManagedRendererDelta,
  findLatestCompletedCommittedSourceCommit,
} = require('./deploy');

test('public-only and legacy cache completion cannot become a runtime build baseline', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-runtime-baseline-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cache = path.join(root, 'cache-current');
  fs.mkdirSync(cache);
  const manifest = path.join(cache, 'committed-source-manifest.json');
  const put = value => fs.writeFileSync(manifest, JSON.stringify({
    status: 'completed', sourceCommit: 'current-source', ...value,
  }));
  put({ runtimeBuildCompleted: false });
  assert.equal(findLatestCompletedCommittedSourceCommit(root, 'current-source'), null);
  put({});
  assert.equal(findLatestCompletedCommittedSourceCommit(root, 'current-source'), null);
  put({ runtimeBuildCompleted: true });
  assert.equal(findLatestCompletedCommittedSourceCommit(root, 'current-source'), 'current-source');
  put({ runtimeBuildCompleted: true, status: 'failed' });
  assert.equal(findLatestCompletedCommittedSourceCommit(root, 'current-source'), null);
});

test('managed UI and public proxy changes deploy only the main public worker', () => {
  assert.equal(
    canDeployOnlyPublicApiMainWorker([
      'packages/desktop-app/src/App.tsx',
      'packages/public-api/src/worker/remote-access/worker-app.ts',
      'packages/public-api/remote-access-dist/index.html',
    ]),
    true
  );
});

test('subdomain and notification changes keep the full public worker fanout', () => {
  assert.equal(
    canDeployOnlyPublicApiMainWorker(['packages/public-api/src/worker/subdomain-proxy-worker.ts']),
    false
  );
  assert.equal(
    canDeployOnlyPublicApiMainWorker(['packages/public-api/wrangler-notification.toml']),
    false
  );
});

const runGit = (repoRoot, args) =>
  execFileSync('git', args, { cwd: repoRoot, stdio: 'pipe' }).toString('utf8').trim();

test('managed fast-build signature follows tracked, untracked, and deleted inputs', t => {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-managed-cache-'));
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));

  runGit(repoRoot, ['init', '--quiet']);
  runGit(repoRoot, ['config', 'user.email', 'managed-cache-test@aglit.invalid']);
  runGit(repoRoot, ['config', 'user.name', 'Managed Cache Test']);

  const sourceDir = path.join(repoRoot, 'packages/desktop-app/api/src');
  const trackedPath = path.join(sourceDir, 'tracked.ts');
  const untrackedPath = path.join(sourceDir, 'untracked.ts');
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.writeFileSync(trackedPath, 'export const value = 1;\n');
  runGit(repoRoot, ['add', '.']);
  runGit(repoRoot, ['commit', '--quiet', '-m', 'fixture']);

  const signature = () =>
    computeManagedFastBuildSignature({
      changedFiles: ['packages/desktop-app/api/src/tracked.ts'],
      skipInterfaceSync: false,
      repoRoot,
    });

  const initialSignature = signature();
  assert.ok(initialSignature);

  fs.writeFileSync(trackedPath, 'export const value = 2;\n');
  const dirtyTrackedSignature = signature();
  assert.notEqual(dirtyTrackedSignature, initialSignature);

  fs.writeFileSync(untrackedPath, 'export const added = true;\n');
  const untrackedSignature = signature();
  assert.notEqual(untrackedSignature, dirtyTrackedSignature);
  assert.deepEqual(getTrackedWorkingTreeChanges({ repoRoot }), [
    'packages/desktop-app/api/src/tracked.ts',
    'packages/desktop-app/api/src/untracked.ts',
  ]);

  fs.rmSync(trackedPath);
  const deletedSignature = signature();
  assert.notEqual(deletedSignature, untrackedSignature);
  assert.deepEqual(getTrackedWorkingTreeChanges({ repoRoot }), [
    'packages/desktop-app/api/src/tracked.ts',
    'packages/desktop-app/api/src/untracked.ts',
  ]);
});

test('pinned tooling includes shell helpers and repairs missing cached helpers', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-deploy-support-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sourceRoot = path.join(root, 'source');
  runGit(root, ['init', '--quiet']);
  runGit(root, ['config', 'user.email', 'managed-cache-test@aglit.invalid']);
  runGit(root, ['config', 'user.name', 'Managed Cache Test']);
  const supportDir = path.join(root, 'scripts/deploy');
  fs.mkdirSync(supportDir, { recursive: true });
  const names = [
    'managed-macos-tcc.py',
    'managed-chrome-extension-version.cjs',
    'managed-macos-deploy-retention.py',
    'release-artifact-retention.cjs',
    'managed-production-access.cjs',
    'cloudflare-deploy-auth.cjs',
    'managed-demo-isolation.py',
    'managed-demo-model-provider.py',
  ];
  names.forEach(name => fs.writeFileSync(path.join(supportDir, name), '# pinned helper\n'));
  const guardPath = 'packages/desktop-app/scripts/utils/generated-output-git-guard.cjs';
  fs.mkdirSync(path.dirname(path.join(root, guardPath)), { recursive: true });
  fs.writeFileSync(path.join(root, guardPath), '// pinned guard\n');
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '--quiet', '-m', 'fixture']);
  names.forEach(name => fs.writeFileSync(path.join(supportDir, name), '# uncommitted change\n'));
  const first = materializeCommittedDeploySupport({ repoRoot: root, revision: 'HEAD', sourceRoot });
  assert.equal(fs.readFileSync(path.join(sourceRoot, guardPath), 'utf8'), '// pinned guard\n');
  names.forEach(name =>
    assert.equal(
      fs.readFileSync(path.join(sourceRoot, 'scripts/deploy', name), 'utf8'),
      '# pinned helper\n'
    )
  );
  fs.rmSync(path.join(sourceRoot, 'scripts/deploy', names[1]));
  fs.rmSync(path.join(sourceRoot, guardPath));
  assert.deepEqual(
    materializeCommittedDeploySupport({ repoRoot: root, revision: 'HEAD', sourceRoot }),
    first
  );
  assert.ok(fs.existsSync(path.join(sourceRoot, 'scripts/deploy', names[1])));
  assert.equal(fs.readFileSync(path.join(sourceRoot, guardPath), 'utf8'), '// pinned guard\n');
});

test(
  'Mac runtime payload includes SDK HTTP dependencies and a runnable matching Codex CLI',
  { skip: process.platform !== 'darwin' },
  t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-mac-codex-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    copyManagedMacUnpackedRootNodeModules(root);
    validateManagedMacUnpackedRootNodeModules(root);
    const undici = require(path.join(root, 'node_modules/undici'));
    assert.equal(typeof undici.Agent, 'function');
    assert.equal(typeof undici.fetch, 'function');
    const undiciEntry = path.join(root, 'node_modules/undici/index.js');
    fs.renameSync(undiciEntry, `${undiciEntry}.held`);
    assert.throws(() => validateManagedMacUnpackedRootNodeModules(root), /undici\/index.js/);
    fs.renameSync(`${undiciEntry}.held`, undiciEntry);
    const manifestPath = path.join(root, 'node_modules/@openai/codex/package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const version = execFileSync(
      process.execPath,
      [path.join(root, 'node_modules/@openai/codex/bin/codex.js'), '--version'],
      { encoding: 'utf8', timeout: 10000 }
    ).trim();
    assert.equal(version, `codex-cli ${manifest.version}`);
    fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, version: '0.1.0' }));
    assert.throws(() => validateManagedMacUnpackedRootNodeModules(root), /does not satisfy/);
  }
);

test('every managed Mac runtime delta carries the built SDK and rejects stale adapter-only reuse', t => {
  const { stageManagedMacSdkRuntime, validatePreparedManagedMacSdkRuntime } = require('./deploy');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-mac-sdk-delta-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source-sdk');
  const payload = path.join(root, 'payload');
  fs.mkdirSync(path.join(source, 'dist'), { recursive: true });
  fs.writeFileSync(
    path.join(source, 'package.json'),
    JSON.stringify({ name: '@aglit-ai/sdk', version: '0.1.10' })
  );
  fs.writeFileSync(
    path.join(source, 'dist/index.js'),
    'exports.LOCAL_SDK_HTTP_PINNED_CONFIG_VERSION=1'
  );
  fs.writeFileSync(path.join(source, 'dist/local-http-client.js'), 'exports.revision=1');
  assert.throws(() => validatePreparedManagedMacSdkRuntime(payload, source), /incomplete/);
  stageManagedMacSdkRuntime(payload, source);
  validatePreparedManagedMacSdkRuntime(payload, source);
  const staged = path.join(payload, 'node_modules/@aglit-ai/sdk');
  assert.equal(
    fs.readFileSync(path.join(staged, 'dist/local-http-client.js'), 'utf8'),
    'exports.revision=1'
  );
  fs.writeFileSync(path.join(source, 'dist/local-http-client.js'), 'exports.revision=2');
  assert.throws(() => validatePreparedManagedMacSdkRuntime(payload, source), /stale SDK/);
  stageManagedMacSdkRuntime(payload, source);
  validatePreparedManagedMacSdkRuntime(payload, source);
  fs.writeFileSync(path.join(staged, 'dist/index.js'), 'module.exports={}');
  assert.throws(() => validatePreparedManagedMacSdkRuntime(payload, source), /lacks pinned/);
  fs.writeFileSync(path.join(source, 'dist/index.js'), 'module.exports={}');
  assert.throws(() => stageManagedMacSdkRuntime(payload, source), /lacks pinned/);
});

test('managed fast builds refresh bundled MCP when its business output or bridge changes', () => {
  const { shouldRunManagedDesktopTarget } = require('./deploy');
  for (const file of ['mcp-stdio-server.ts', 'mcp-tool-business-output.ts']) {
    assert.equal(
      shouldRunManagedDesktopTarget('prepare-runtime', [
        `packages/desktop-app/api/src/standalone/${file}`,
      ]),
      true
    );
  }
  assert.equal(
    shouldRunManagedDesktopTarget('prepare-runtime', ['packages/desktop-app/src/App.tsx']),
    false
  );
});

test('managed Mac fast payload includes renderer assets only for UI-affecting changes', () => {
  assert.equal(shouldIncludeManagedRendererDelta(['packages/desktop-app/src/App.tsx']), true);
  assert.equal(
    shouldIncludeManagedRendererDelta(['packages/shared-ui/src/components/Button.tsx']),
    true
  );
  assert.equal(
    shouldIncludeManagedRendererDelta(['packages/desktop-app/api/src/server.ts']),
    false
  );
  assert.equal(shouldIncludeManagedRendererDelta([]), false);
  assert.equal(shouldIncludeManagedRendererDelta(null), true);
});

test('managed rollout includes committed fixes alongside unrelated dirty assets and deletions', t => {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-rollout-diff-'));
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  runGit(repoRoot, ['init', '--quiet']);
  runGit(repoRoot, ['config', 'user.email', 'managed-cache-test@aglit.invalid']);
  runGit(repoRoot, ['config', 'user.name', 'Managed Cache Test']);
  fs.writeFileSync(path.join(repoRoot, 'api.ts'), 'old');
  fs.writeFileSync(path.join(repoRoot, 'legacy.ts'), 'obsolete');
  fs.writeFileSync(path.join(repoRoot, 'index.html'), 'old');
  runGit(repoRoot, ['add', '.']);
  runGit(repoRoot, ['commit', '--quiet', '-m', 'baseline']);
  const previousCommitSha = runGit(repoRoot, ['rev-parse', 'HEAD']);
  fs.writeFileSync(path.join(repoRoot, 'api.ts'), 'fixed');
  fs.unlinkSync(path.join(repoRoot, 'legacy.ts'));
  runGit(repoRoot, ['add', '.']);
  runGit(repoRoot, ['commit', '--quiet', '-m', 'fix']);
  fs.writeFileSync(path.join(repoRoot, 'index.html'), 'fresh asset');
  assert.deepEqual(getManagedRolloutChangedFiles({ previousCommitSha, repoRoot }), [
    'api.ts',
    'index.html',
    'legacy.ts',
  ]);
  assert.equal(getManagedRolloutChangedFiles({ repoRoot }), null);
  assert.equal(
    getManagedRolloutChangedFiles({ previousCommitSha: 'missing-baseline', repoRoot }),
    null
  );
});

test('managed artifact signatures include custom-tool source and its type generator', t => {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-custom-tool-cache-'));
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  runGit(repoRoot, ['init', '--quiet']);
  runGit(repoRoot, ['config', 'user.email', 'managed-cache-test@aglit.invalid']);
  runGit(repoRoot, ['config', 'user.name', 'Managed Cache Test']);
  const toolPath = path.join(
    repoRoot,
    'packages/default-workspace/src/tools/shared-runtime/runtime.ts'
  );
  const generatorPath = path.join(repoRoot, 'scripts/tools/generate-action-tool-types.ts');
  for (const file of [toolPath, generatorPath]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'export const revision = 1;\n');
  }
  runGit(repoRoot, ['add', '.']);
  runGit(repoRoot, ['commit', '--quiet', '-m', 'fixture']);
  const signature = () =>
    computeManagedFastBuildSignature({
      changedFiles: ['packages/default-workspace/src/tools/shared-runtime/runtime.ts'],
      skipInterfaceSync: true,
      repoRoot,
    });
  const initial = signature();
  fs.writeFileSync(toolPath, 'export const revision = 2;\n');
  const toolChanged = signature();
  assert.notEqual(toolChanged, initial);
  fs.writeFileSync(generatorPath, 'export const revision = 2;\n');
  assert.notEqual(signature(), toolChanged);
});

test('source retention removes interrupted stores and preserves locked stages and reusable dependencies', t => {
  const { pruneCommittedSourcePayloads } = require('./deploy');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-retention-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stage = (name, manifest) => {
    const dir = path.join(root, name);
    fs.mkdirSync(path.join(dir, 'source', 'node_modules'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.pnpm-install-store'));
    fs.writeFileSync(path.join(dir, 'committed-source-manifest.json'), JSON.stringify(manifest));
    fs.writeFileSync(path.join(dir, 'source.tar'), 'archive');
    return dir;
  };
  const stale = stage('cache-stale', { status: 'failed' });
  const reusable = stage('cache-reusable', { status: 'failed', dependenciesStatus: 'completed' });
  const active = stage('cache-active', { status: 'building' });
  fs.mkdirSync(`${active}.lock`);
  pruneCommittedSourcePayloads(root, null);
  assert.equal(fs.existsSync(path.join(stale, 'source')), false);
  assert.equal(fs.existsSync(path.join(stale, '.pnpm-install-store')), false);
  assert.equal(fs.existsSync(path.join(reusable, 'source', 'node_modules')), true);
  assert.equal(fs.existsSync(path.join(reusable, '.pnpm-install-store')), false);
  assert.equal(fs.existsSync(path.join(active, '.pnpm-install-store')), true);
  assert.equal(fs.existsSync(path.join(active, 'source.tar')), true);
  assert.equal(fs.existsSync(`${reusable}.lock`), false);
  pruneCommittedSourcePayloads(root, null);
  assert.equal(fs.existsSync(path.join(reusable, 'source', 'node_modules')), true);
});

test('failed transport retry reuses completed dependencies only with matching source provenance', t => {
  const crypto = require('node:crypto');
  const { isCommittedSourceCacheResumable } = require('./deploy');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-resume-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = [
    'pnpm-lock.yaml',
    'packages/desktop-app/scripts/deploy.js',
    'packages/desktop-app/scripts/write-build-info.js',
    'scripts/deploy/deploy-remote-mac-app.sh',
  ];
  for (const file of files) {
    const dest = path.join(root, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, 'fixture');
  }
  const hash = crypto.createHash('sha256').update('fixture').digest('hex');
  const input = {
    sourceRoot: root,
    provenanceHash: 'p',
    sourceCommit: 'c',
    sourceTree: 't',
    sourceLockfileSha256: hash,
    orchestratorCommit: 'o',
    orchestratorDeployScriptSha256: hash,
    orchestratorBuildInfoScriptSha256: hash,
    orchestratorRemoteMacDeployScriptSha256: hash,
  };
  const manifest = {
    schemaVersion: 2,
    status: 'failed',
    dependenciesStatus: 'completed',
    cacheProvenanceHash: 'p',
    sourceCommit: 'c',
    sourceTree: 't',
    sourceLockfileSha256: hash,
    orchestratorCommit: 'o',
    toolingOverlay: {
      deployScript: { orchestratorSha256: hash },
      buildInfoScript: { orchestratorSha256: hash },
      remoteMacDeployScript: { orchestratorSha256: hash },
    },
  };
  assert.equal(isCommittedSourceCacheResumable({ ...input, manifest }), true);
  assert.equal(
    isCommittedSourceCacheResumable({
      ...input,
      manifest: { ...manifest, dependenciesStatus: 'preparing' },
    }),
    false
  );
  assert.equal(
    isCommittedSourceCacheResumable({
      ...input,
      manifest: { ...manifest, sourceCommit: 'different' },
    }),
    false
  );
  fs.writeFileSync(path.join(root, files[0]), 'changed');
  assert.equal(isCommittedSourceCacheResumable({ ...input, manifest }), false);
});

test('completion retention has one payload budget and strips assets from legacy cache hits', t => {
  const { pruneCommittedSourcePayloads } = require('./deploy');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-retention-budget-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stage = (name, status) => {
    const dir = path.join(root, name);
    for (const child of ['node_modules', 'docs', 'test-coverage-reports']) {
      fs.mkdirSync(path.join(dir, 'source', child), { recursive: true });
    }
    fs.writeFileSync(
      path.join(dir, 'committed-source-manifest.json'),
      JSON.stringify({ status, dependenciesStatus: 'completed' })
    );
    return dir;
  };
  const completed = stage('cache-completed', 'completed');
  const failed = stage('cache-failed', 'failed');
  pruneCommittedSourcePayloads(root, 'cache-failed');
  assert.equal(fs.existsSync(path.join(failed, 'source')), false);
  assert.equal(fs.existsSync(path.join(completed, 'source', 'node_modules')), true);
  assert.equal(fs.existsSync(path.join(completed, 'source', 'docs')), false);
  assert.equal(fs.existsSync(path.join(completed, 'source', 'test-coverage-reports')), false);
  const latest = stage('cache-latest', 'completed');
  pruneCommittedSourcePayloads(root, 'cache-latest');
  assert.equal(fs.existsSync(path.join(latest, 'source', 'node_modules')), true);
  assert.equal(fs.existsSync(path.join(completed, 'source')), false);
});

test('disk-pressure retention ignores metadata-only tombstones and keeps usable dependencies', t => {
  const { pruneCommittedSourceCacheForDiskPressure } = require('./deploy');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-disk-retention-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stage = name => {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    fs.writeFileSync(
      path.join(dir, 'committed-source-manifest.json'),
      JSON.stringify({ status: 'completed', dependenciesStatus: 'completed' })
    );
    return dir;
  };
  const reusable = stage('cache-reusable');
  fs.mkdirSync(path.join(reusable, 'source', 'node_modules'), { recursive: true });
  const tombstone = stage('cache-newer-tombstone');
  const future = new Date(Date.now() + 60000);
  fs.utimesSync(tombstone, future, future);
  const locked = stage('cache-locked');
  fs.mkdirSync(path.join(locked, 'source', 'node_modules'), { recursive: true });
  fs.mkdirSync(`${locked}.lock`);
  fs.writeFileSync(path.join(`${locked}.lock`, 'owner.json'), JSON.stringify({ pid: process.pid }));

  const result = pruneCommittedSourceCacheForDiskPressure(root, 1);
  assert.equal(result.retained, 1);
  assert.equal(result.skippedLocked, 1);
  assert.equal(fs.existsSync(path.join(reusable, 'source', 'node_modules')), true);
  assert.equal(fs.existsSync(path.join(locked, 'source', 'node_modules')), true);
  assert.equal(fs.existsSync(path.join(tombstone, 'source')), false);
  pruneCommittedSourceCacheForDiskPressure(root, 1);
  assert.equal(fs.existsSync(path.join(reusable, 'source', 'node_modules')), true);
});

test('an older launcher uses the release caller and matching helper contracts', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-tooling-revision-'));
  const sourceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-tooling-archive-'));
  t.after(() => { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(sourceRoot, { recursive: true, force: true }); });
  runGit(root, ['init', '--quiet']);
  runGit(root, ['config', 'user.email', 'managed-cache-test@aglit.invalid']);
  runGit(root, ['config', 'user.name', 'Managed Cache Test']);
  const supportPaths = [
    'packages/desktop-app/scripts/utils/generated-output-git-guard.cjs',
    'scripts/deploy/managed-macos-tcc.py',
    'scripts/deploy/managed-chrome-extension-version.cjs',
    'scripts/deploy/release-artifact-retention.cjs',
    'scripts/deploy/managed-macos-deploy-retention.py',
    'scripts/deploy/managed-production-access.cjs',
    'scripts/deploy/cloudflare-deploy-auth.cjs',
    'scripts/deploy/managed-demo-isolation.py',
    'scripts/deploy/managed-demo-model-provider.py',
  ];
  const write = (name, value) => {
    const target = path.join(root, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, value);
  };
  supportPaths.forEach(name => write(name, '# fixture\n'));
  const caller = args => 'set -e\n. "$(dirname "$0")/managed-macos-tcc.py"\nbudget ' + args + '\n';
  write('packages/desktop-app/scripts/deploy.js', 'old launcher\n');
  write('packages/desktop-app/scripts/write-build-info.js', 'old build metadata\n');
  write('scripts/deploy/deploy-remote-mac-app.sh', caller('1 2 3'));
  runGit(root, ['add', '.']); runGit(root, ['commit', '--quiet', '-m', 'old launcher']);
  const older = runGit(root, ['rev-parse', 'HEAD']);
  write('packages/desktop-app/scripts/deploy.js', 'release launcher\n');
  write('packages/desktop-app/scripts/write-build-info.js', 'release build metadata\n');
  write('scripts/deploy/deploy-remote-mac-app.sh', caller('1 2 3 4'));
  write('scripts/deploy/managed-macos-tcc.py', 'budget() { [ "$#" -eq 4 ] || return 19; printf "release:%s" "$4"; }\n');
  runGit(root, ['add', '.']); runGit(root, ['commit', '--quiet', '-m', 'release tooling']);
  const release = runGit(root, ['rev-parse', 'HEAD']);
  runGit(root, ['checkout', '--quiet', older]);
  write('scripts/deploy/deploy-remote-mac-app.sh', 'dirty broken adapter\n');
  const tooling = readCommittedDeployTooling({ repoRoot: root, sourceCommit: release });
  assert.equal(tooling.revision, release);
  assert.equal(tooling.deployScript.toString(), 'release launcher\n');
  assert.equal(tooling.buildInfoScript.toString(), 'release build metadata\n');
  materializeCommittedDeploySupport({ repoRoot: root, revision: tooling.revision, sourceRoot });
  const adapter = path.join(sourceRoot, 'scripts/deploy/deploy-remote-mac-app.sh');
  fs.writeFileSync(adapter, tooling.remoteMacDeployScript);
  assert.equal(execFileSync('/bin/bash', [adapter], { encoding: 'utf8' }), 'release:4');
});
