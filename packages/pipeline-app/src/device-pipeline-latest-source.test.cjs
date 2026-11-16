'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createDevicePipelineService } = require('./device-pipeline-service.cjs');
const { isIdleUnavailableRun } = require('./device-pipeline-controls.cjs');

test('a closed Windows readiness probe does not hold the CLI run during its retry delay', () => {
  const sourceCommit = 'a'.repeat(40);
  const attempt = { status: 'pending', closureConfirmed: true };
  const readiness = {
    id: 'staging-windows/ready',
    status: 'pending',
    attempts: [attempt],
    capacityRetryAt: Date.now() + 60_000,
    waitReason: JSON.stringify({
      kind: 'aglit-staging-runtime-barrier-v1',
      sourceCommit,
      runtimeFailures: [{ platform: 'win', environment: 'staging', reason: 'NPM_RUNTIME_CHANNEL_UNAVAILABLE' }],
    }),
  };
  const run = {
    packagePath: 'packages/cli',
    sourceCommit,
    nodes: [
      { key: 'staging-mac/publish', needs: [] },
      { key: readiness.id, command: 'deploy:staging-check', needs: [] },
      { key: 'staging-windows/publish', needs: [readiness.id] },
    ],
    commands: [
      { id: 'staging-mac/publish', status: 'succeeded', attempts: [{ closureConfirmed: true }] },
      readiness,
      { id: 'staging-windows/publish', status: 'pending', attempts: [] },
    ],
  };

  assert.equal(isIdleUnavailableRun(run), true);
  attempt.closureConfirmed = false;
  assert.equal(isIdleUnavailableRun(run), false);
  attempt.closureConfirmed = true;
  readiness.waitReason = 'Waiting for remote runner capacity';
  assert.equal(isIdleUnavailableRun(run), false);
});

test('a failed run drains its admitted work and leaves only the newest source queued', async t => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'pipeline-latest-source-'));
  const oldSource = 'a'.repeat(40);
  const latestSource = 'c'.repeat(40);
  const binding = {
    authorizationId: 'android-grant', sourceDeviceId: 'controller', targetDeviceId: 'runner',
    sourceKeyFingerprint: 'c'.repeat(64), targetKeyFingerprint: 'f'.repeat(64),
    ownerId: 'owner', actorEmail: 'owner@example.test',
  };
  const execution = { receiptId: 'existing', binding };
  const nodes = [
    { key: 'ios/build', command: 'build-ios', needs: [], retry: 'automatic' },
    { key: 'android/build', command: 'build-android', needs: [] },
    { key: 'android/publish', command: 'publish-android', needs: ['android/build'] },
  ];
  const run = {
    id: 'old-run', pipelineId: 'mobile', repositoryId: 'repo', sourceCommit: oldSource,
    createdAt: '2026-11-10T00:00:00.000Z', status: 'running', nodes, commands: [
      { id: 'ios/build', status: 'failed', retryAt: '2000-01-01T00:00:00.000Z', attempts: [
        { id: 'failed', kind: 'remote', status: 'failed', closureConfirmed: true, completedAt: '2000-01-01T00:00:00.000Z' },
      ] },
      { id: 'android/build', key: 'android/build', status: 'running', attempts: [
        { id: 'running', kind: 'remote', status: 'running', execution },
      ] },
      { id: 'android/publish', status: 'pending', attempts: [] },
    ],
  };
  const statePath = path.join(root, 'state.json');
  const runPath = path.join(root, 'runs', 'mobile', 'old-run.json');
  fs.mkdirSync(path.dirname(runPath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(runPath, JSON.stringify(run), { mode: 0o600 });
  fs.writeFileSync(statePath, JSON.stringify({
    version: 1,
    repositories: { repo: { id: 'repo', pipelineIds: ['mobile'], lastCheckedAt: '2099-01-01T00:00:00.000Z' } },
    pipelines: { mobile: {
      id: 'mobile', repositoryId: 'repo', status: 'running', activeRunId: run.id, runIds: [run.id],
      sourceCommit: latestSource, pendingSourceCommit: latestSource, nodes, gates: {},
    } },
  }), { mode: 0o600 });
  let siblingClosed = false;
  let dispatches = 0;
  let receiptReads = 0;
  const service = createDevicePipelineService({ stateRoot: root, executionAdapter: {
    poll: async () => {
      receiptReads++;
      return siblingClosed ? { status: 'succeeded', closureConfirmed: true, exitCode: 0 } : { status: 'running' };
    },
    start: async () => { dispatches++; throw Error('The old run should not dispatch any new work'); },
  } });
  t.after(async () => {
    await service.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const readRun = () => JSON.parse(fs.readFileSync(runPath));
  const readPipeline = () => JSON.parse(fs.readFileSync(statePath)).pipelines.mobile;

  await service.tick();
  assert.equal(readPipeline().activeRunId, run.id);
  assert.equal(readRun().status, 'waiting');
  assert.equal(readRun().commands[1].status, 'running');
  siblingClosed = true;
  await service.tick();
  assert.equal(readPipeline().activeRunId, run.id);
  assert.equal(receiptReads, 1);
  const event = {
    authorizationId: binding.authorizationId, pipelineId: run.pipelineId, runId: run.id,
    nodeKey: 'android/build', sourceAttemptId: 'running', receiptId: execution.receiptId,
  };
  const peer = {
    sourceDeviceId: binding.targetDeviceId, targetDeviceId: binding.sourceDeviceId,
    sourceKeyFingerprint: binding.targetKeyFingerprint, targetKeyFingerprint: binding.sourceKeyFingerprint,
    ownerId: binding.ownerId, actorEmail: binding.actorEmail,
  };
  assert.equal(await service.receiveNativeReceiptReady(event, { ...peer, ownerId: 'other' }), false);
  assert.equal(await service.receiveNativeReceiptReady(event, peer), true);
  assert.equal(await service.receiveNativeReceiptReady(event, peer), true);
  await service.tick();
  assert.equal(receiptReads, 2);
  assert.equal(readPipeline().activeRunId, undefined);
  assert.equal(readPipeline().pendingSourceCommit, latestSource);
  assert.equal(readRun().status, 'failed');
  assert.equal(readRun().commands[0].retryAt, undefined);
  assert.equal(readRun().commands[1].status, 'succeeded');
  assert.equal(readRun().commands[2].status, 'skipped');
  assert.equal(dispatches, 0);
});
