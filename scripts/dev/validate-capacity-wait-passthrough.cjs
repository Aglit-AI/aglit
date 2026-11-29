'use strict';
// Reproducer from Mike 2026-11-29 22:41 UTC: Public API run 4b0889f5's staging
// step refused disk admission (nothing deployed) but was recorded as failed,
// because the waiting frame was followed by the lease's own release line and
// the CLI's error line, and the CLI turned exit 75 into 1. A capacity wait must
// reach Pipelines as a wait; unrelated trailing output must still fail closed.
// Developer validation only: scripts/dev ships with Host, but nothing there runs
// this file, so the package-cd storage module it imports stays out of the release inputs.
const assert=require('node:assert/strict');
const {terminalCapacityObserver}=require('../../packages/pipeline-app/scripts/package-cd-storage.cjs');
const frame=JSON.stringify({kind:'heavy-deploy-disk-capacity-v1',state:'waiting',mode:'allocating',reserveBytes:10000000000,allowanceBytes:2000000000,requiredBytes:12000000000,
  volumes:[{device:'16777229',roots:['/Users/aglit/.aglit-ai/pipelines/public-api/pipeline-f83a8aba3bc297f2a4061e5d2ebcbb90/builds/darwin-arm64-node127/reusable-v1/source/packages/public-api','/Users/aglit','/private/var/folders/j1/rght84_x7nl82ddpg8w76kdw0000gn/T'],freeBytes:11242164224}],
  admissionOnly:true,capacityReason:'low-space',packageCommandStarted:false});
const before=['{','  "environment": "staging",','  "action": "Deploy the prepared Staging application, or retain an identical audited healthy release without restarting"','}',
  '$ node ../../scripts/deploy/with-heavy-deploy-lease.js --label public-api-staging -- node ../../scripts/staging/deploy.cjs --prepared --shared-open-orange',
  '[HeavyDeployLease] Acquired public-api-staging (family=build): /Users/aglit/.aglit-ai/deploy/aglit-ai/.deploy-locks/build-invocations/47068579-0730-4a33-b8b9-929a400a9e84/build.lease',
  '[HeavyDeployLease] Starting without a machine admission queue; build worker cap 1.',
  '[HeavyDeployLease] Insufficient local disk headroom before heavy work; keep work waiting and preserve outputs'];
const observe=(lines,code)=>{const o=terminalCapacityObserver();o.feed('stdout',Buffer.from(lines.join('\n')+'\n'));return o.finish(code,null);};
const released='[HeavyDeployLease] Released public-api-staging.',footer='[ELIFECYCLE] Command failed with exit code 75.';
const cases={
  // Original 22:41 output: CLI error line and exit 1 -> not a wait (the bug as observed).
  originalCliOutputIsNotAWait: observe([...before,frame,released,footer,'aglit: The existing Public API release recipe did not complete. Inspect its output and receipts.'],1)===null,
  // Fixed CLI: no error line after a 75 recipe wait, exit 75 -> recognized as a wait.
  fixedStagingOutputIsAWait: observe([...before,frame,released,footer],75)?.capacityReason==='low-space',
  // Build path (pnpm run inside pnpm run): two footers -> still a wait.
  buildOutputIsAWait: observe([...before,frame,'[HeavyDeployLease] Released public-api-build.',footer,footer],75)?.capacityReason==='low-space',
  // Fail closed: any other line after the frame cancels the wait.
  unrelatedTrailerFailsClosed: observe([...before,frame,released,'deploy started anyway'],75)===null,
  // Fail closed: a release line that is not the lease's exact format.
  looseReleaseLineFailsClosed: observe([...before,frame,'[HeavyDeployLease] Released public api staging now',footer],75)===null,
  // Fail closed: exit code that contradicts the footer.
  mismatchedExitFailsClosed: observe([...before,frame,released,footer],1)===null,
};
for(const [name,ok] of Object.entries(cases))assert.equal(ok,true,name);
// CLI exit mapping (source contract): 75 passes through, everything else stays 1.
const fs=require('node:fs'),path=require('node:path');
const cli=fs.readFileSync(path.resolve(__dirname,'../../packages/cli/bin/aglit.cjs'),'utf8'),managed=fs.readFileSync(path.resolve(__dirname,'../../packages/cli/src/server-managed.cjs'),'utf8');
assert.match(cli,/process\.exitCode = error\.cancelled \? 130 : error\.exitCode === 75 \? 75 : 1;/);
assert.match(cli,/error\.exitCode !== 75\) process\.stderr\.write/);
assert(managed.includes("code === 75 ?")&&managed.includes("{ exitCode: 75 }"),'server-managed passes recipe exit 75 through as exitCode 75');
console.log(JSON.stringify(cases));
