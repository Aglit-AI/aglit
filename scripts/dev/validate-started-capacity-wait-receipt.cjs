'use strict';
// Reproducer from Agle 2026-12-16 (EFTO-1780): run 6cff78b1 mac/desktop-cli-build-production,
// receipt e7ffe796 on Brian. The package command started, its heavy-deploy lease
// refused disk admission and printed a waiting frame, and the command exited 75.
// Output after the frame (nested pnpm footers and other lines) did not match the
// strict trailer list, so the receipt said failed instead of waiting.
// The fix trusts the frame, not the bare exit code: exit 75 plus the last valid
// waiting frame in the tail is a wait; exit 75 without a frame still fails.
// Developer validation only: scripts/dev ships with Host, but nothing there runs this file.
const assert=require('node:assert/strict');
const {terminalCapacityObserver}=require('../../packages/pipeline-app/scripts/package-cd-storage.cjs');
const {packageFailureStatus}=require('../../packages/pipeline-app/src/device-pipeline-command.cjs');
const frame=JSON.stringify({kind:'heavy-deploy-disk-capacity-v1',state:'waiting',mode:'allocating',reserveBytes:10000000000,allowanceBytes:2000000000,requiredBytes:12000000000,
  volumes:[{device:'16777229',roots:['/Users/aglit/.aglit-ai/pipelines/desktop-cli/source','/Users/aglit'],freeBytes:11242164224}],
  admissionOnly:true,capacityReason:'low-space',packageCommandStarted:false});
const before=['$ node ../../scripts/deploy/with-heavy-deploy-lease.js --label desktop-cli-build -- pnpm run build:mac',
  '[HeavyDeployLease] Acquired desktop-cli-build (family=build): /Users/aglit/.aglit-ai/deploy/aglit-ai/.deploy-locks/build.lease',
  '[HeavyDeployLease] Insufficient local disk headroom before heavy work; keep work waiting and preserve outputs'];
const footer='[ELIFECYCLE] Command failed with exit code 75.';
const tail=['[HeavyDeployLease] Released desktop-cli-build.',footer,' ELIFECYCLE  Command failed.',footer,footer,'desktop-cli build step exited 75'];
const observe=(lines,code,signal=null)=>{const o=terminalCapacityObserver();o.feed('stdout',Buffer.from(lines.join('\n')+'\n'));return o.finish(code,signal)||o.trailingWaitingFrame(code,signal);};
// What package-cd-storage rejects with after the child closed, as the step runner sees it.
const closedError=(found,code)=>Object.assign(Error(`Package command exited ${code}`),{packageCommandStarted:true,packageCommandClosed:true,packageCommandExitCode:code},
  found?{capacityReason:found.capacityReason,capacityFrame:true}:{});
const started=observe([...before,frame,...tail],75);
const cases={
  // The reported bug: started command, waiting frame, unrecognized trailer, exit 75 -> waiting.
  startedExit75WithFrameIsWaiting: started?.capacityReason==='low-space'&&packageFailureStatus(closedError(started,75),true)==='waiting',
  // Exit 75 alone proves nothing: no frame -> failed.
  exit75WithoutFrameFails: observe([...before,...tail],75)===null&&packageFailureStatus(closedError(null,75),true)==='failed',
  // A frame that is not state:"waiting" is not a wait.
  nonWaitingFrameFails: observe([...before,frame.replace('"state":"waiting"','"state":"admitted"'),...tail],75)===null,
  // Other exit codes and signals keep failing even with a frame present.
  exit1WithFrameFails: observe([...before,frame,...tail],1)===null,
  signalWithFrameFails: observe([...before,frame,...tail],null,'SIGKILL')===null,
  // A frame far up the log, followed by real work, is stale.
  staleFrameFails: observe([...before,frame,...Array.from({length:201},(_,i)=>`compiling module ${i}`)],75)===null,
  // Unconfirmed native closure is never turned into a wait.
  unconfirmedClosureIsNotWaiting: packageFailureStatus(Object.assign(closedError(started,75),{nativeClosureUnconfirmed:true,packageCommandClosed:false}),true)==='interrupted',
  // Pre-existing behavior: a lease refusal before the package command started is still a wait.
  refusedBeforeStartIsWaiting: packageFailureStatus(Object.assign(Error('refused'),{capacityReason:'low-space',packageCommandStarted:false}),false)==='waiting',
};
for(const [name,ok] of Object.entries(cases))assert.equal(ok,true,name);
console.log(JSON.stringify(cases));
