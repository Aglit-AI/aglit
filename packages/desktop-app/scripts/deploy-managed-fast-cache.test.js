const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  canDeployOnlyPublicApiMainWorker,
  materializeCommittedDeploySupport,
  computeManagedFastBuildSignature,
  getTrackedWorkingTreeChanges,
} = require('./deploy');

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
    canDeployOnlyPublicApiMainWorker([
      'packages/public-api/src/worker/subdomain-proxy-worker.ts',
    ]),
    false
  );
  assert.equal(
    canDeployOnlyPublicApiMainWorker([
      'packages/public-api/wrangler-notification.toml',
    ]),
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
  const names = ['managed-macos-tcc.py', 'managed-macos-deploy-retention.py'];
  names.forEach(name => fs.writeFileSync(path.join(supportDir, name), '# pinned helper\n'));
  runGit(root, ['add', '.']);
  runGit(root, ['commit', '--quiet', '-m', 'fixture']);
  names.forEach(name => fs.writeFileSync(path.join(supportDir, name), '# uncommitted change\n'));
  const first = materializeCommittedDeploySupport({ repoRoot: root, revision: 'HEAD', sourceRoot });
  names.forEach(name => assert.equal(fs.readFileSync(path.join(sourceRoot, 'scripts/deploy', name), 'utf8'), '# pinned helper\n'));
  fs.rmSync(path.join(sourceRoot, 'scripts/deploy', names[1]));
  assert.deepEqual(materializeCommittedDeploySupport({ repoRoot: root, revision: 'HEAD', sourceRoot }), first);
  assert.ok(fs.existsSync(path.join(sourceRoot, 'scripts/deploy', names[1])));
});
