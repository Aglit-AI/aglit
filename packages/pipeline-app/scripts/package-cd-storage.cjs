'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const budget = require('../../../scripts/deploy/pipeline-disk-budget.cjs');
const { parseWaitingFrame } = require('../../../scripts/deploy/heavy-deploy-lease-disk-admission.cjs');

function terminalCapacityObserver() {
  const maximum = 128 * 1024, pending = new Map();
  // lastFrame/linesAfterLastFrame back trailingWaitingFrame below: the last
  // validated waiting frame and how many non-empty lines followed it.
  let frame, invalid = false, footerExit, footers = 0, lastFrame, linesAfterLastFrame = 0;
  const line = bytes => {
    if (bytes.at(-1) === 13) bytes = bytes.subarray(0, -1);
    const text = bytes.toString('utf8');
    if (!Buffer.from(text).equals(bytes)) { invalid = true; if (lastFrame) linesAfterLastFrame++; return; }
    if (!text.trim()) return;
    const parsed = parseWaitingFrame(bytes);
    if (parsed && parsed.state === 'waiting') { lastFrame = parsed; linesAfterLastFrame = 0; }
    else if (lastFrame) linesAfterLastFrame++;
    if (parsed) { if (frame) invalid = true; else frame = parsed; return; }
    // These exact pnpm 11/12 native failure trailers may follow a terminal
    // package error. An unrelated later line can never inherit an earlier wait.
    const footer = /^\[ELIFECYCLE\] Command failed with exit code (1|75)\.$/.exec(text);
    if (footer) {
      const exit = Number(footer[1]);
      if (footerExit !== undefined && footerExit !== exit || ++footers > 2) invalid = true;
      footerExit = exit; return;
    }
    // The heavy lease reports releasing its own lease after refusing admission
    // (scripts/deploy/with-heavy-deploy-lease.js). That exact line follows every
    // real waiting frame, so it must not disqualify the wait.
    if (frame && /^\[HeavyDeployLease\] Released [A-Za-z0-9._-]{1,80}\.$/.test(text)) return;
    if (frame || text.includes('heavy-deploy-disk-capacity-v1') && text.includes('"waiting"')) invalid = true;
  };
  const feed = (stream, bytes) => {
    let value = pending.get(stream) || { bytes: Buffer.alloc(0), overflow: false }, offset = 0;
    while (offset < bytes.length) {
      const newline = bytes.indexOf(10, offset), end = newline < 0 ? bytes.length : newline;
      if (!value.overflow) {
        const piece = bytes.subarray(offset, end);
        if (value.bytes.length + piece.length > maximum) { invalid = true; value = { bytes: Buffer.alloc(0), overflow: true }; }
        else value.bytes = Buffer.concat([value.bytes, piece]);
      }
      if (newline < 0) break;
      if (!value.overflow) line(value.bytes);
      else if (lastFrame) linesAfterLastFrame++;
      value = { bytes: Buffer.alloc(0), overflow: false }; offset = newline + 1;
    }
    pending.set(stream, value);
  };
  return {
    feed,
    finish(code, signal) {
      for (const value of pending.values()) if (!value.overflow && value.bytes.length) line(value.bytes);
      pending.clear();
      if (invalid || !frame || signal || ![1, 75].includes(code) || footers && footerExit !== code || code === 1 && footers !== 1) return null;
      return frame;
    },
    // Call after finish. Exit 75 is the capacity-wait exit code, but the code
    // alone proves nothing: require the last validated waiting frame near the
    // end of the output. pnpm prints its ELIFECYCLE trailer (and nested runs,
    // lease release lines or lane notes may add more) after the frame, so the
    // frame need not be the literal last line. Exit 1, signals and output
    // without a frame still fail.
    trailingWaitingFrame(code, signal) {
      if (code !== 75 || signal || !lastFrame || linesAfterLastFrame > TRAILING_FRAME_LINE_LIMIT) return null;
      return lastFrame;
    },
  };
}
const TRAILING_FRAME_LINE_LIMIT = 200;

function configuration(directory, stateDirectory, runnerConfig) {
  // Reuse an existing original-host binding when present; standalone physical
  // builders still enforce their native filesystem reserve without a controller.
  if(runnerConfig!==undefined&&(typeof runnerConfig!=='string'||!path.isAbsolute(runnerConfig)))throw Error('Original absolute native capacity configuration required');
  const file = runnerConfig || process.env.AGLIT_PIPELINE_RUNNER_CONFIG || path.join(os.homedir(), '.aglit-ai/pipeline/config.json');
  let original = {}, found = false;
  try {
    if (!path.isAbsolute(file)) throw Error('Absolute existing capacity configuration required');
    const named = fs.lstatSync(file); found = true;
    if (!named.isFile() || named.isSymbolicLink() || named.nlink !== 1 || typeof process.getuid === 'function' && (named.uid !== process.getuid() || (named.mode & 0o077)) || named.size > 1024 * 1024) throw Error('Private existing capacity configuration required');
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const held = fs.fstatSync(fd);
      if (held.ino !== named.ino || held.dev !== named.dev) throw Error('Capacity configuration changed');
      const bytes = Buffer.alloc(1024 * 1024 + 1), count = fs.readSync(fd, bytes, 0, bytes.length, 0);
      if (count !== held.size || count > 1024 * 1024) throw Error('Capacity configuration changed');
      original = JSON.parse(bytes.subarray(0, count).toString('utf8'));
      const after = fs.fstatSync(fd), current = fs.lstatSync(file);
      if (after.ino !== held.ino || after.mtimeMs !== held.mtimeMs || after.ctimeMs !== held.ctimeMs || current.ino !== held.ino || current.dev !== held.dev) throw Error('Capacity configuration changed');
      if (!original || typeof original !== 'object' || Array.isArray(original)) throw Error('Invalid capacity configuration');
    } finally { fs.closeSync(fd); }
  } catch (error) {
    if (found || error.code !== 'ENOENT' || process.env.AGLIT_PIPELINE_RUNNER_CONFIG) throw Object.assign(Error('Native disk capacity configuration unavailable; keep package work waiting'), { capacityReason: 'configuration' });
  }
  return { ...original, stateDirectory: original.stateDirectory || stateDirectory, releasePipelineDirectory: directory, artifactDirectory: stateDirectory };
}
function assertCapacity(config) {
  try { return budget.assertBuildCapacity(config); }
  catch (error) { throw Object.assign(error, { capacityReason: error.capacityReason || 'inventory', packageCommandStarted: false }); }
}
// cancellation, when given, receives requestCancel(reason) once the package
// command has spawned. It stops the command exactly as disk pressure does:
// SIGTERM to the detached group, SIGKILL after 10 s, and closure only once the
// group is gone (a forced kill stays unconfirmed for inspection).
async function run(command, args, options, config, beforeStart, onOutput, forwardOutput = true, onSpawn, cancellation) {
  if(typeof forwardOutput!=='boolean'||!forwardOutput&&typeof onOutput!=='function')throw Error('Private output capture requires its bounded consumer');
  if(onOutput!==undefined&&(typeof onOutput!=='function'||options.stdio!=='inherit'))throw Error('Command output capture requires an inherited terminal');
  let admission;
  let result,outcome;
  let child, pressure, spawnFailure, spawnCloseDeadline, closed = false, ready = false, windowsTreeStop, escalation, abort, rejectCommand, pressureAt, forced = false, closureReported = false;
  const logPressure = message => {
    if(onOutput&&child?.pid)try{onOutput('stderr',Buffer.from(message+'\n'));}catch{onOutput=undefined;console.error('Package command log capture unavailable.');}
  };
  const unconfirmedClosure = error => {
    if(pressure){
      if(!closureReported){
        closureReported=true;
        const warning='Native package closure unconfirmed; inspect detached descendants before retry';
        pressure.message+='; '+warning;logPressure(warning);
      }
      error=pressure;
    }
    return Object.assign(error,outcome,{nativeClosureUnconfirmed:true,capacityReason:pressure?.capacityReason||error.capacityReason,packageCommandStarted:Boolean(child?.pid),packageCommandClosed:false});
  };
  const groupAlive = () => {
    if (!child?.pid) return false;
    try { process.kill(-child.pid, 0); return true; }
    catch (error) { if (error.code === 'ESRCH') return false; throw error; }
  };
  const signal = name => {
    if (!child?.pid) return;
    try {
      if (process.platform !== 'win32') {
        process.kill(-child.pid, name);
        if (name === 'SIGKILL') forced = true;
      }
      else if (!closed && windowsTreeStop === undefined) {
        const tool = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
        windowsTreeStop = spawnSync(tool, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 10000 });
        if (windowsTreeStop.error || windowsTreeStop.status !== 0) child.kill('SIGKILL');
      }
    } catch (error) { if (error.code !== 'ESRCH') windowsTreeStop = { error }; }
  };
  const requestCancel = reason => {
    if (pressure || closed || !child?.pid) return false;
    pressureAt = Date.now();
    pressure = Object.assign(Error(String(reason).slice(0, 200)), { cancelled: true });
    logPressure(pressure.message);
    signal('SIGTERM');
    escalation = setTimeout(() => signal('SIGKILL'), 10000);
    escalation.unref?.();
    abort = setTimeout(() => rejectCommand?.(Object.assign(Error('Owned package closure timed out; inspect before retry'), { nativeClosureUnconfirmed: true })), 25000);
    abort.unref?.();
    return true;
  };
  let stop;
  try {
    admission = assertCapacity(config);
    stop = budget.watch(config, error => {
      if(pressure)return;
      pressureAt = Date.now();
      pressure = Object.assign(error, { capacityReason: error.capacityReason || 'inventory' });
      const diagnostics=pressure.capacityDiagnostics;
      if(Number.isSafeInteger(diagnostics?.lastFreeBytes)&&diagnostics.lastFreeBytes>=0&&diagnostics.minimumBytes===budget.RUNNING_RESERVE_BYTES)
        pressure.message+='; originalHostFreeBytes='+diagnostics.lastFreeBytes+'; requiredBytes='+diagnostics.minimumBytes;
      logPressure(pressure.message);
      signal('SIGTERM');
      // The native heavy-lease owner drains its detached group after five
      // seconds. Let that owner finish before escalating its enclosing group.
      escalation = setTimeout(() => signal('SIGKILL'), 10000);
      escalation.unref?.();
      abort = setTimeout(() => rejectCommand?.(Object.assign(Error('Owned package closure timed out; inspect before retry'), { nativeClosureUnconfirmed: true })), 25000);
      abort.unref?.();
    });
    await stop.ready;
    if (pressure) throw pressure;
    admission = assertCapacity(config);
    beforeStart?.();
    if (pressure) throw pressure;
    ready = true;
    console.log(JSON.stringify({ kind: 'package-cd-disk-reserve-v1', pid: process.pid, requiredBytes: admission.requiredBytes, guestFreeBytes: admission.volumes.map(volume => volume.freeBytes), originalPhysicalHostFreeBytes: admission.physicalHost?.freeBytes }));
    result = await new Promise((resolve, reject) => {
      rejectCommand = reject;
      const terminal = options.stdio === 'inherit' ? terminalCapacityObserver() : null;
      child = spawn(command, args, { ...options, ...(terminal ? { stdio: ['inherit', 'pipe', 'pipe'] } : {}), detached: process.platform !== 'win32' });
      if(onSpawn)child.once('spawn',()=>{try{onSpawn();}catch{console.error('Package command start receipt unavailable.');}});
      if(cancellation)child.once('spawn',()=>{try{cancellation.bind(requestCancel);}catch{console.error('Package command cancellation unavailable.');}});
      if (terminal) for (const name of ['stdout', 'stderr']) {
        child[name].on('data', bytes => {
          terminal.feed(name, bytes);
          if(onOutput)try{onOutput(name,bytes);}catch{onOutput=undefined;console.error('Package command log capture unavailable.');}
          if (forwardOutput && !process[name].write(bytes)) { child[name].pause(); process[name].once('drain', () => child[name].resume()); }
        });
      }
      child.once('error', error => {
        if (child.pid) { reject(error); return; }
        // Native spawn failures emit error before close. No PID was admitted,
        // but still await that terminal event before recording retry closure.
        spawnFailure = error;
        spawnCloseDeadline = setTimeout(() => reject(Object.assign(error, { nativeClosureUnconfirmed: true })), 25000);
      });
      child.once('close', (code, signal) => {
        clearTimeout(spawnCloseDeadline);
        closed = true;
        outcome={packageCommandExitCode:code,packageCommandSignal:signal};
        if (pressure) reject(Object.assign(pressure,outcome));
        else if (spawnFailure) reject(Object.assign(spawnFailure,outcome));
        else if (code === 0) resolve({exitCode:code,signal});
        else {
          const frame = terminal ? terminal.finish(code, signal) || terminal.trailingWaitingFrame(code, signal) : null;
          reject(Object.assign(Error(`Package command exited ${signal || code}`), outcome, frame ? { capacityReason: frame.capacityReason, capacityFrame: true } : {}));
        }
      });
    });
  } catch (error) {
    error.packageCommandStarted = Boolean(child?.pid);
    // An exited wrapper with a still-live native group cannot admit a retry.
    // A cancel stop instead waits for that group below (finally), which
    // throws an unconfirmed closure if it outlives the deadline or needed SIGKILL.
    if (child?.pid && closed && process.platform !== 'win32' && !pressure?.cancelled && groupAlive()) error.nativeClosureUnconfirmed = true;
    // A reserve refusal before spawn owns no package process. The watcher
    // still closes in finally; an unconfirmed watcher overrides this outcome.
    const sourceRefused = !child && !ready && error.code === 'PACKAGE_SOURCE_READ_REFUSED' && error.nativeClosureUnconfirmed !== true;
    const beforeSpawn = !child && !ready && error.capacityReason === 'low-space' && error.nativeClosureUnconfirmed !== true;
    error.packageCommandClosed = (closed || beforeSpawn || sourceRefused) && error.nativeClosureUnconfirmed !== true;
    if(sourceRefused)throw Object.assign(error,{packageCommandStarted:false,packageCommandPreSpawn:true});
    if (!child && !ready) throw Object.assign(error, { capacityReason: error.capacityReason || 'inventory', packageCommandStarted: false, packageCommandPreSpawn: beforeSpawn });
    throw error;
  } finally {
    clearTimeout(escalation); clearTimeout(abort); clearTimeout(spawnCloseDeadline);
    try {
      if (pressure && child?.pid) {
        if (process.platform === 'win32') {
          if (!windowsTreeStop || windowsTreeStop.error || windowsTreeStop.status !== 0) throw Object.assign(Error('Owned package tree closure unconfirmed; inspect before retry'), { nativeClosureUnconfirmed: true });
        } else {
          const deadline = pressureAt + 25000;
          while (groupAlive()) {
            if (Date.now() >= deadline) throw Object.assign(Error('Owned package group closure unconfirmed; inspect before retry'), { nativeClosureUnconfirmed: true });
            if (Date.now() - pressureAt >= 10000) signal('SIGKILL');
            await new Promise(resolve => setTimeout(resolve, 100));
          }
          if (forced) throw Object.assign(Error(`Forced package group ${child.pid} shutdown requires detached-descendant inspection before retry`), { nativeClosureUnconfirmed: true });
        }
      }
    } catch (error) { throw unconfirmedClosure(error); }
    finally {
      if (stop) {
        try { await stop(); }
        catch (error) { throw unconfirmedClosure(error); }
      }
    }
  }
  return result;
}
module.exports = { configuration, assertCapacity, run, terminalCapacityObserver };
