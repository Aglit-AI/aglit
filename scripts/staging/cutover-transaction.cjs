'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createCutoverIngressFence,recoverCutoverIngressFence} = require('./cutover-ingress.cjs');

// Call from the original registered installer on the storage host. All of the
// actions below run under one claim on that host. Recording phases must be
// durable: interruption of the installer is recovered from its private journal.
async function runCutover({state, token, steps}) {
  const {
    assertCustody, record, pauseLocalWriters, stopLegacy, capture, importSnapshot,
    activateCandidate, proveCandidate, commit, restoreOriginal, resumeLocalWriters,
    verifyPublic,
  } = steps;
  // Reject an incomplete transaction before touching traffic or writers.
  for (const action of [assertCustody, record, pauseLocalWriters, stopLegacy,
    capture, importSnapshot, activateCandidate, proveCandidate, commit,
    restoreOriginal, resumeLocalWriters, verifyPublic]) {
    if (typeof action !== 'function') throw TypeError('Complete Staging cutover actions required');
  }
  const assertBound = async (phase, fence) => {
    await assertCustody();
    fence?.assertDrained();
    await record(phase);
  };
  await assertBound('before-ingress-fence');
  const fence = createCutoverIngressFence(state, token);
  let touchedWriter = false;
  let committed = false;
  try {
    await fence.waitForDrain({timeoutMs:120000});
    await assertBound('before-local-writer-pause', fence);
    // Mark before calls that can fail after partial effects. Rollback then
    // restores the original even if a supervisor command interrupted midway.
    touchedWriter = true;
    await pauseLocalWriters();
    await assertBound('before-legacy-stop', fence);
    await stopLegacy();
    await assertBound('before-capture', fence);
    const snapshot = await capture();
    await assertBound('before-import', fence);
    const imported = await importSnapshot(snapshot);
    await assertBound('before-candidate-activation', fence);
    await activateCandidate(imported);
    await proveCandidate(imported);
    await assertBound('before-commit', fence);
    // Once committed, every recovery must use the new engine. Never run the
    // legacy rollback when a partial commit might have made new state writable.
    committed = true;
    await record('commit-only-recovery');
    await commit(imported);
    fence.release();
    await resumeLocalWriters();
    await verifyPublic({rollback:false});
    await record('public-open-orange-verified');
  } catch (failure) {
    if (committed) throw Error('OpenOrange cutover needs forward recovery', {cause:failure});
    try {
      await assertCustody();
      if (touchedWriter) await restoreOriginal();
      await record('original-restored');
      fence.release();
      if (touchedWriter) await resumeLocalWriters();
      await verifyPublic({rollback:true});
      await record('public-original-verified');
    } catch (recovery) {
      throw new AggregateError([failure,recovery], 'Staging cutover and rollback closure could not be verified');
    }
    throw failure;
  }
}

async function runRegisteredCutover({state,custody,binding,steps}) {
  const {createCutoverJournal} = require('./cutover-journal.cjs');
  const {owner,bindingSha256,candidateSourceSha,candidateArtifactSha256} = binding;
  const assertCustody = () => custody.assertInstaller(state,owner,bindingSha256,candidateSourceSha,candidateArtifactSha256);
  assertCustody();
  const journal = createCutoverJournal(state,binding);
  await runCutover({state,token:journal.token,steps:{...steps,assertCustody,record:journal.record}});
  custody.completeCutover(state,binding);
}

// Re-enter only under the original exclusive installer claim. Recovery actions
// must be idempotent and read their inputs from durable receipts on that host.
async function recoverRegisteredCutover({state,custody,binding,steps}) {
  const {resumeCutoverJournal} = require('./cutover-journal.cjs');
  const {owner,bindingSha256,candidateSourceSha,candidateArtifactSha256} = binding;
  const assertCustody = () => custody.assertInstaller(state,owner,bindingSha256,candidateSourceSha,candidateArtifactSha256);
  const {restoreOriginal,finishCommitted,resumeLocalWriters,verifyPublic} = steps;
  if ([restoreOriginal,finishCommitted,resumeLocalWriters,verifyPublic].some(action => typeof action !== 'function')) {
    throw TypeError('Complete Staging recovery actions required');
  }
  assertCustody();
  const journal = resumeCutoverJournal(state,binding);
  const phases = journal.phases;
  const last = phases.at(-1);
  if (last === 'public-open-orange-verified') {
    custody.completeCutover(state,binding);
    return last;
  }
  if (last === 'public-original-verified') return last;
  if (last === undefined) return 'untouched';
  const fence = recoverCutoverIngressFence(state,journal.token);
  const rollback = !phases.includes('commit-only-recovery');
  const writersMayHaveStopped = phases.includes('before-local-writer-pause');
  if (rollback && writersMayHaveStopped && last !== 'original-restored' && !fence) {
    throw Error('Original Staging ingress fence missing during rollback');
  }
  if (!rollback) {
    await finishCommitted({assertCustody,fenced:!!fence});
  } else if (last !== 'original-restored') {
    if (writersMayHaveStopped) await restoreOriginal({assertCustody,last});
    assertCustody();
    journal.record('original-restored');
  }
  assertCustody();
  fence?.release();
  if (writersMayHaveStopped) await resumeLocalWriters({assertCustody,rollback});
  await verifyPublic({rollback});
  assertCustody();
  const verified = rollback ? 'public-original-verified' : 'public-open-orange-verified';
  journal.record(verified);
  if (!rollback) custody.completeCutover(state,binding);
  return verified;
}

// The primary installer must supply its prepared candidate and an authenticated
// acceptance check. This wiring owns the original writers and the final import.
async function migratePrimary({state,custody,binding,captureDir,options,run,candidate}) {
  const {originalMiniflare} = require('./cutover-legacy.cjs');
  const {inspectStripeListener} = require('./cutover-stripe.cjs');
  const {captureFrozen} = require('./capture-consistent-snapshot.cjs');
  const {importFrozen} = require('./cutover-import.cjs');
  const {relocateLegacyStorage} = require('./cutover-storage.cjs');
  const root = path.join(state,'migration-efto127');
  if (typeof captureDir !== 'string' || path.dirname(captureDir) !== root ||
      !/^consistent-[1-9][0-9]*$/.test(path.basename(captureDir))) throw Error('Original Staging capture directory required');
  if (typeof run !== 'function' || !candidate ||
      ['activateApi','prove','commit','restoreApiSlot','verifyPublic'].some(name => typeof candidate[name] !== 'function') ||
      !candidate.engine || ['start','undo'].some(name => typeof candidate.engine[name] !== 'function')) {
    throw Error('Prepared Staging candidate and recovery actions required');
  }
  function requirePrivateChild(file) {
    if (typeof file !== 'string' || path.dirname(file) !== root || fs.realpathSync(file) !== file) {
      throw Error('Original private Staging migration directory required');
    }
    const stat = fs.lstatSync(file);
    if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077) {
      throw Error('Original private Staging migration directory required');
    }
  }
  requirePrivateChild(options?.tools);
  if (options.thinR2 === true || [options.seed,options.seedSnapshot,options.baseSnapshot].some(v => v !== undefined)) {
    for (const file of [options.seed,options.seedSnapshot,options.baseSnapshot]) requirePrivateChild(file);
  }
  const assertBound = () => custody.assertInstaller(state,binding.owner,binding.bindingSha256,
    binding.candidateSourceSha,binding.candidateArtifactSha256);
  assertBound();
  const legacy = originalMiniflare({state,binding});
  await legacy.preflight();
  const stripe = inspectStripeListener(state);
  stripe.preflight();
  for (const suffix of ['', '-r2', '-kv', '-do', '-engine', '-kv-verified', '-do-verified']) {
    try {
      fs.lstatSync(captureDir + suffix);
      throw Error('Fresh Staging migration destination required');
    } catch(error) { if (error.code !== 'ENOENT') throw error; }
  }
  let archiving = false;
  let engineStarting = false;
  let apiStarting = false;
  let stripeTouched = false;
  const assertWritersStopped = async () => {
    assertBound();
    stripe.assertPaused();
    await legacy.assertStopped();
  };
  const moveStorage = direction => relocateLegacyStorage({state,binding,custody,assertWritersStopped,direction});
  const runFrozen = async (script,args) => {
    await assertWritersStopped();
    await run(script,args);
    await assertWritersStopped();
  };
  return runRegisteredCutover({state,custody,binding,steps:{
    pauseLocalWriters: async () => { stripeTouched = true; await stripe.pause(assertBound); },
    stopLegacy: () => legacy.stop(assertBound),
    capture: () => {
      fs.mkdirSync(captureDir,{mode:0o700});
      return captureFrozen({...legacy.snapshotInput,out:captureDir,tools:options.tools,
        thinR2:options.thinR2 === true,baseSnapshot:options.baseSnapshot,run:runFrozen});
    },
    importSnapshot: capture => importFrozen({root,captureDir,capture,binding,options,run:runFrozen,assertBound}),
    activateCandidate: async imported => {
      archiving = true;
      await moveStorage('archive');
      await assertWritersStopped();
      engineStarting = true;
      await candidate.engine.start(imported);
      await assertWritersStopped();
      apiStarting = true;
      await candidate.activateApi(imported);
    },
    proveCandidate: imported => candidate.prove(imported),
    commit: imported => candidate.commit(imported),
    restoreOriginal: async () => {
      // The API callback stops the candidate and restores its slot but leaves
      // the original process stopped until the original stores are back.
      if (apiStarting) await candidate.restoreApiSlot();
      if (engineStarting) await candidate.engine.undo();
      if (archiving) await moveStorage('restore');
      await legacy.resume(assertBound);
    },
    resumeLocalWriters: async () => {
      // commit() writes the durable installed receipt but must retain the live
      // installation claim until this final authenticated verification finishes.
      if (stripeTouched) await stripe.resume(assertBound);
    },
    verifyPublic: details => candidate.verifyPublic(details),
  }});
}

module.exports = {runCutover,runRegisteredCutover,recoverRegisteredCutover,migratePrimary};
