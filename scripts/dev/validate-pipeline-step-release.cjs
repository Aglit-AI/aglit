#!/usr/bin/env node
'use strict';
// Reproducer for AGLE-338: once a publish step's own receipt confirms, its candidate's
// build outputs are released from the lane; unpublished, uncertain, busy or superseded
// lanes are kept, as are rollback copies and everything that is not a build output.
// Runs on a disposable git fixture only. Usage: node scripts/dev/validate-pipeline-step-release.cjs
// Developer-only validation: not shipped in any release artifact.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const release = require('../../packages/pipeline-app/src/pipeline-step-release.cjs');

const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'agle338-step-release-'));
process.once('exit', () => fs.rmSync(root, { recursive: true, force: true }));
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (file, bytes = 1) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, Buffer.alloc(bytes, 7)); };
const MB = 1024 * 1024;
const results = [];
const check = (name, fn) => { fn(); results.push(name); console.log('ok -', name); };

function fixture(name) {
  const lane = path.join(root, name, 'reusable-v1', 'source');
  fs.mkdirSync(lane, { recursive: true });
  git(lane, 'init', '-q');
  git(lane, 'config', 'user.email', 'fixture@example.invalid');
  git(lane, 'config', 'user.name', 'fixture');
  fs.writeFileSync(path.join(lane, '.gitignore'), ['build/', 'dist/', 'node_modules/', '.env', '*.keystore', 'android/app/.cxx/', ''].join('\n'));
  write(path.join(lane, 'package.json'));
  write(path.join(lane, 'android/app/src/main/Main.kt'));
  git(lane, 'add', '-A');
  git(lane, 'commit', '-q', '-m', 'candidate');
  // Build outputs of this candidate.
  write(path.join(lane, 'android/app/build/outputs/bundle/release/app-release.aab'), 3 * MB);
  write(path.join(lane, 'android/app/.cxx/obj/native.o'), MB);
  write(path.join(lane, 'dist/index.js'), MB);
  // Things that must survive.
  write(path.join(lane, 'node_modules/left-pad/build/index.js'), MB);
  write(path.join(lane, '.env'));
  write(path.join(lane, 'release.keystore'));
  write(path.join(lane, 'notes-untracked.txt'));
  // Regenerable lane caches and dependency downloads.
  write(path.join(lane, '.nx/cache/run.json'), MB);
  write(path.join(lane, '.gradle-local/caches/build-cache-1/entry'), MB);
  write(path.join(lane, '.gradle-local/caches/8.14.3/transforms/jar'), MB);
  write(path.join(lane, '.gradle-local/caches/modules-2/files-2.1/dep.jar'), MB);
  return { lane, commit: git(lane, 'rev-parse', 'HEAD') };
}

const attempt = { token: 'token-1' };
const confirmed = { status: 'succeeded', closureConfirmed: true, token: 'token-1', executionStarted: true, exitCode: 0 };
const publishNode = { key: 'ios.staging', id: 'staging', command: 'deploy:staging:testflight' };
const PLENTY = 100 * 1000 ** 3, LOW = 10 * 1000 ** 3;
const base = { attempt, receipt: confirmed, node: publishNode, laneSettled: true, laneHeld: false, freeBytes: PLENTY };
const survivors = lane => ['node_modules/left-pad/build/index.js', '.env', 'release.keystore', 'notes-untracked.txt', 'package.json', 'android/app/src/main/Main.kt']
  .forEach(file => assert.ok(fs.existsSync(path.join(lane, file)), `kept ${file}`));
const outputs = lane => ['android/app/build', 'android/app/.cxx', 'dist'].filter(dir => fs.existsSync(path.join(lane, dir)));
const caches = lane => ['.nx', '.gradle-local/caches/build-cache-1', '.gradle-local/caches/8.14.3/transforms'].filter(dir => fs.existsSync(path.join(lane, dir)));

check('Public API Staging releases Mike’s outputs while Production on Agle awaits approval', () => {
  const { lane, commit } = fixture('public-api-on-mike');
  const node = { key: 'staging', employeeId: 'mike', shellCommand: 'node ../cli/bin/aglit.cjs server deploy staging --apply' };
  const production = { key: 'default', employeeId: 'agle', command: 'deploy:production:fresh' };
  const published = key => ({ id: key, status: 'succeeded', attempts: [{ kind: 'command', closureConfirmed: true }] });
  const pending = { id: production.key, status: 'pending', attempts: [] };
  const run = { nodes: [{ key: 'build', employeeId: 'mike' }, node, production], commands: [published('build'), published(node.key), pending] };
  const laneOf = () => lane;
  assert.equal(release.publisherLaneSettled(run, node, laneOf), true);
  for (const employeeId of [undefined, 'mike']) {
    assert.equal(release.publisherLaneSettled({ ...run, nodes: [...run.nodes.slice(0, 2), { ...production, employeeId }] }, node, laneOf), false);
  }
  pending.attempts.push({ kind: 'command', closureConfirmed: false });
  assert.equal(release.publisherLaneSettled(run, node, laneOf), false, 'an existing local attempt holds its lane');
  pending.attempts.pop();
  const built = ['packages/public-api/dist', 'packages/public-api/remote-access-dist', 'packages/desktop-app/dist-remote-access'];
  const keep = ['packages/another/remote-access-dist', 'packages/public-api/release-retention/current', 'packages/public-api/release-retention/previous'];
  fs.appendFileSync(path.join(lane, '.gitignore'), 'remote-access-dist/\ndist-remote-access/\nrelease-retention/\n');
  for (const dir of [...built, ...keep]) write(path.join(lane, dir, 'bundle.tgz'), MB);
  const releaseInput = { ...base, lane, runId: 'public-api-staging', sourceCommit: commit, node,
    laneSettled: release.publisherLaneSettled(run, node, laneOf) };
  assert.equal(release.releasePublishedOutputs({ ...releaseInput, receipt: { ...confirmed, closureConfirmed: false } }).state, 'retained');
  for (const dir of built) assert.ok(fs.existsSync(path.join(lane, dir)), `kept unpublished ${dir}`);
  const result = release.releasePublishedOutputs(releaseInput);
  assert.equal(result.state, 'released');
  for (const dir of built) assert.ok(!fs.existsSync(path.join(lane, dir)), `released ${dir}`);
  for (const dir of keep) assert.ok(fs.existsSync(path.join(lane, dir)), `kept ${dir}`);
});

check('recognizes publication commands and excludes destination names and checks', () => {
  const table = [
    // packages/mobile-app/.aglit/pipelines.yaml
    [{ id: 'build', command: 'build:staging:ios' }, false],
    [{ id: 'staging', command: 'deploy:staging:testflight' }, true],
    [{ id: 'build-production', command: 'build:release:ios' }, false],
    [{ id: 'testflight', command: 'deploy:testflight' }, true],
    [{ id: 'production', command: 'deploy:ios:review' }, true],
    [{ id: 'internal', command: 'deploy:internal' }, true],
    // packages/cli/.aglit/pipelines.yaml
    [{ id: 'desktop-cli-build', command: 'build' }, false],
    [{ id: 'desktop-cli-staging', command: 'deploy:staging' }, true],
    [{ id: 'desktop-cli-verify-staging', command: 'deploy:staging-verify' }, false],
    [{ id: 'desktop-cli-build-production', command: 'build:production' }, false],
    [{ id: 'desktop-cli-production', command: 'deploy' }, true],
    [{ id: 'build', command: 'store:mac:build' }, false],
    [{ id: 'upload', command: 'store:mac:upload' }, true],
    [{ id: 'production', command: 'store:mac:release' }, true],
    // desktop-app, public-api, sdk, web-app, chrome-extension
    [{ id: 'apply', command: 'desktop:staging-application-apply' }, true],
    [{ id: 'staging', shellCommand: 'node ../cli/bin/aglit.cjs server deploy staging --apply' }, true],
    [{ id: 'default', command: 'deploy:production:fresh' }, true],
    [{ id: 'default', command: 'deploy' }, true],
    [{ id: 'default', shellCommand: 'pnpm run build && pnpm run deploy' }, true],
    [{ id: 'submit-and-publish', command: 'submission:deploy' }, true],
    [{ id: 'verify', agent: 'Check the release' }, false],
    [{ id: 'staging', command: 'echo' }, false],
    [{ id: 'production', shellCommand: 'echo deploy --apply' }, false],
    [{ id: 'deploy', command: 'deploy:verify:production' }, false],
  ];
  for (const [node, expected] of table) assert.equal(release.isPublishStep(node), expected, JSON.stringify(node));
});

check('confirmed publish releases this candidate\'s build outputs only', () => {
  const { lane, commit } = fixture('published');
  const outside = path.join(root, 'outside-rollback-store');
  write(path.join(outside, 'app-release-current.aab'), MB);
  write(path.join(outside, 'app-release-previous.aab'), MB);
  fs.symlinkSync(outside, path.join(lane, 'build'));
  assert.deepEqual(outputs(lane).sort(), ['android/app/.cxx', 'android/app/build', 'dist']);
  const result = release.releasePublishedOutputs({ ...base, lane, runId: 'run-1', sourceCommit: commit });
  assert.equal(result.state, 'released', JSON.stringify(result));
  assert.deepEqual(outputs(lane), []);
  assert.ok(result.freedKilobytes >= 4 * 1024, `freed ${result.freedKilobytes} KiB`);
  survivors(lane);
  assert.equal(caches(lane).length, 3, 'caches stay without disk pressure');
  assert.ok(fs.existsSync(path.join(outside, 'app-release-previous.aab')), 'symlinked rollback store outside the lane is untouched');
  assert.ok(fs.existsSync(path.join(outside, 'app-release-current.aab')), 'current release is untouched');
  assert.equal(git(lane, 'status', '--porcelain', '--untracked-files=no'), '', 'tracked source unchanged');
  const ledger = JSON.parse(fs.readFileSync(path.join(path.dirname(lane), 'step-release.json'), 'utf8'));
  assert.equal(ledger.published[0].runId, 'run-1');
});

check('under measured disk pressure regenerable lane caches go too, downloads stay', () => {
  const { lane, commit } = fixture('pressure');
  const result = release.releasePublishedOutputs({ ...base, lane, runId: 'run-p', sourceCommit: commit, freeBytes: LOW });
  assert.equal(result.state, 'released', JSON.stringify(result));
  assert.equal(result.pressure, true);
  assert.deepEqual(outputs(lane), []);
  assert.deepEqual(caches(lane), []);
  assert.ok(fs.existsSync(path.join(lane, '.gradle-local/caches/modules-2/files-2.1/dep.jar')), 'dependency downloads kept');
  survivors(lane);
});

for (const [name, input, reason] of [
  ['no receipt keeps outputs (fail closed)', { receipt: null }, 'publish-unconfirmed'],
  ['failed publish keeps outputs', { receipt: { ...confirmed, status: 'failed', exitCode: 1 } }, 'publish-unconfirmed'],
  ['unconfirmed closure keeps outputs', { receipt: { ...confirmed, closureConfirmed: false } }, 'publish-unconfirmed'],
  ['receipt without execution proof keeps outputs', { receipt: { ...confirmed, executionStarted: false } }, 'publish-unconfirmed'],
  ['receipt from another attempt keeps outputs', { receipt: { ...confirmed, token: 'other' } }, 'publish-unconfirmed'],
  ['gated Production step still pending keeps the candidate build', { laneSettled: false }, 'later-steps-pending'],
  ['unknown later-step state keeps outputs', { laneSettled: undefined }, 'later-steps-pending'],
  ['lane used by another run keeps outputs', { laneHeld: true }, 'lane-in-use'],
  ['unknown lane holder keeps outputs', { laneHeld: undefined }, 'lane-in-use'],
  ['build step never releases', { node: { key: 'ios.build', id: 'build', command: 'build:staging:ios' } }, 'not-a-publish-step'],
]) check(name, () => {
  const { lane, commit } = fixture(name.replace(/[^a-z]+/g, '-'));
  const result = release.releasePublishedOutputs({ ...base, lane, runId: 'run-x', sourceCommit: commit, freeBytes: LOW, ...input });
  assert.equal(result.reason, reason, JSON.stringify(result));
  assert.deepEqual(outputs(lane).sort(), ['android/app/.cxx', 'android/app/build', 'dist']);
  assert.equal(caches(lane).length, 3, 'caches kept when not released, even under pressure');
  survivors(lane);
});

check('lane taken by a newer candidate is not released', () => {
  const { lane, commit } = fixture('superseded');
  write(path.join(lane, 'CHANGELOG.md'));
  git(lane, 'add', 'CHANGELOG.md');
  git(lane, 'commit', '-q', '-m', 'newer candidate');
  const result = release.releasePublishedOutputs({ ...base, lane, runId: 'run-old', sourceCommit: commit });
  assert.equal(result.reason, 'lane-moved-to-newer-candidate');
  assert.equal(outputs(lane).length, 3);
});

check('ledger keeps the current and previous publication for rollback', () => {
  const { lane } = fixture('ledger');
  for (const id of ['run-a', 'run-b', 'run-c']) {
    write(path.join(lane, 'dist/index.js'), MB);
    const commit = git(lane, 'rev-parse', 'HEAD');
    assert.equal(release.releasePublishedOutputs({ ...base, lane, runId: id, sourceCommit: commit }).state, 'released');
  }
  const ledger = JSON.parse(fs.readFileSync(path.join(path.dirname(lane), 'step-release.json'), 'utf8'));
  assert.deepEqual(ledger.published.map(row => row.runId), ['run-c', 'run-b']);
  assert.equal(ledger.releases.length, 3);
});

check('kill switch keeps everything', () => {
  const { lane, commit } = fixture('disabled');
  process.env.AGLIT_PIPELINE_STEP_RELEASE = '0';
  try {
    const result = release.releasePublishedOutputs({ ...base, lane, runId: 'run-d', sourceCommit: commit });
    assert.equal(result.reason, 'disabled');
  } finally { delete process.env.AGLIT_PIPELINE_STEP_RELEASE; }
  assert.equal(outputs(lane).length, 3);
});

check('the native command supervisor releases each closed step workspace and keeps its receipt', () => {
  const { lane, commit } = fixture('workspace');
  const supervisor = path.resolve(__dirname, '../../packages/pipeline-app/src/device-pipeline-command.cjs');
  for (const [status, exit] of [['succeeded', 0], ['failed', 9]]) {
    const directory = path.join(root, status);
    fs.mkdirSync(directory, { mode: 0o700 });
    const launch = path.join(directory, 'launch.json');
    const receiptPath = path.join(directory, 'receipt.json');
    const shellCommand = 'test "$TMPDIR" = "$TMP" && test "$TMPDIR" = "$TEMP" && ' +
      'printf "%s" "$TMPDIR" > scratch-path && touch "$TMPDIR/payload" && exit ' + exit;
    fs.writeFileSync(launch, JSON.stringify({ token: status, script: 'exec', shellCommand,
      cwd: lane, buildDirectory: lane, cacheDirectory: path.dirname(lane), stateDirectory: root,
      sourceCommit: commit, runId: 'fixture', receiptPath, logPath: path.join(directory, 'log.json') }));
    execFileSync(process.execPath, [supervisor, launch], { timeout: 30000 });
    const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    assert.equal(receipt.status, status, JSON.stringify(receipt));
    assert.equal(receipt.exitCode, exit);
    assert.equal(receipt.closureConfirmed, true);
    assert.equal(receipt.workspaceRelease, 'released');
    const workspace = fs.readFileSync(path.join(lane, 'scratch-path'), 'utf8');
    assert.equal(path.dirname(workspace), directory);
    assert.equal(fs.existsSync(workspace), false);
  }
  assert.equal(outputs(lane).length, 3, 'unpublished build outputs survive scratch cleanup');
});

console.log(JSON.stringify({ kind: 'validate-pipeline-step-release', passed: results.length }));
