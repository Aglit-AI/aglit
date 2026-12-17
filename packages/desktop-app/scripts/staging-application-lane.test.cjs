'use strict';
// node --test packages/desktop-app/scripts/staging-application-lane.test.cjs
// Reproducer from Agle 2026-12-16 17:34 PT: run 8e1469cd's staging-app/build hit
// the heavy-work disk guard ("keep work waiting and preserve outputs") but the lane
// logged phase "failed" after the waiting frame and exited 1, so Pipelines never
// retried. The lane must leave the frame last and exit 75. Nothing is built here:
// a preload stands in for Mac eligibility and raises the guard's own wait error.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { terminalCapacityObserver } = require('../../pipeline-app/scripts/package-cd-storage.cjs');

const repo = path.resolve(__dirname, '../../..');
const lane = path.join(__dirname, 'staging-application-lane.cjs');

function runLane(error) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-wait-'));
  const preload = path.join(dir, 'preload.cjs');
  fs.writeFileSync(preload, `const Module=require('node:module'),load=Module._load;
Module._load=function(request,...rest){
  if(/mac-application-eligibility\\.cjs$/.test(request))return {installedMacEligibility(){throw Object.assign(Error('test'),${JSON.stringify(error)});}};
  return load.call(this,request,...rest);
};`);
  const source = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  const env = { ...process.env, AGLIT_PIPELINE_SOURCE_COMMIT: source };
  delete env.AGLIT_PIPELINE_RESULT_FILE;
  const run = spawnSync(process.execPath, ['--require', preload, lane, 'build'], { cwd: repo, env, encoding: 'utf8' });
  fs.rmSync(dir, { recursive: true, force: true });
  const observer = terminalCapacityObserver();
  observer.feed('stdout', Buffer.from(run.stdout));
  observer.feed('stderr', Buffer.from(run.stderr));
  return { run, wait: observer.finish(run.status, null) };
}

test('a disk-capacity wait stays a Pipelines wait', { skip: process.platform !== 'darwin' }, () => {
  const { run, wait } = runLane({ exitCode: 75, capacityReason: 'inventory', packageCommandStarted: false });
  assert.strictEqual(run.status, 75, run.stdout + run.stderr);
  assert.doesNotMatch(run.stdout, /"phase":"failed"/);
  assert.strictEqual(wait?.capacityReason, 'inventory');
});

test('a child that already printed its frame and exited 75 passes through', { skip: process.platform !== 'darwin' }, () => {
  const { run } = runLane({ exitCode: 75 });
  assert.strictEqual(run.status, 75, run.stdout + run.stderr);
  assert.strictEqual(run.stdout + run.stderr, '');
});

test('any other error still fails the step', { skip: process.platform !== 'darwin' }, () => {
  const { run, wait } = runLane({ exitCode: 1 });
  assert.strictEqual(run.status, 1);
  assert.match(run.stdout, /"phase":"failed"/);
  assert.strictEqual(wait, null);
});
