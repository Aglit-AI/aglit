import fs from 'node:fs';
import { container } from 'tsyringe';
import { PausedToolService } from '../api/src/runtime/desktop-approvals';
import { desktopVmUpdateBlocked, reserveDesktopUpdate } from '../api/src/services/computers/vm';
import path from 'node:path';
import { taskSubmissionBusy } from '../api/src/services/task/task-submission-activity';
import { activeFolderSyncTransfers } from '../api/src/services/devices/folder-sync-service';

// Electron's require.main can name its internal `electron` bootstrap. Resolve
// the entry from the loaded CommonJS ancestry instead of a mutable selector.
function loadedSourceEntry(): string | undefined {
  const seen = new Set<NodeModule>();
  for (let current: NodeModule | null | undefined = module; current && !seen.has(current); current = current.parent) {
    seen.add(current);
    if (path.basename(current.filename) === 'main.js' && path.basename(path.dirname(current.filename)) === 'electron') {
      try { return fs.realpathSync(current.filename); } catch { return undefined; }
    }
  }
  return undefined;
}

const PROVIDER_UPDATE_RETIREMENT = Symbol.for('aglit.provider-update-retirement.v1');
const PIPELINE_PREPARATION_TIMEOUT_MS = 7000;

type PipelinePromotion = { resume: () => Promise<void> } | null;
type PipelinePreparationProgress = { detail: string; custodyUncertain: boolean };
type PipelinePreparation = {
  signal: AbortSignal;
  report: (detail: string, custodyUncertain: boolean) => void;
};

// Read by packages/cli/src/update-worker.cjs. Best effort: a missing record only
// leaves the relaunch to the CLI that requested the restart, as before.
function recordUpdateRestart(root: string, pid: number) {
  const file = path.join(root, 'update-restart.json'), staged = file + '.' + pid + '.tmp';
  try {
    fs.writeFileSync(staged, JSON.stringify({ kind: 'aglit-computer-use-update-restart-v1', pid, at: new Date().toISOString() }) + '\n', { mode: 0o600 });
    fs.renameSync(staged, file);
  } catch (error) {
    try { fs.unlinkSync(staged); } catch { /* Nothing staged. */ }
    console.warn('[ComputerUseUpdate] Could not record the update restart', error);
  }
}

// Read by packages/cli/src/update-worker.cjs to tell a crash from a quit.
// 'running' is written once this runtime is up; 'quit' replaces it as soon as
// the app is asked to quit (tray or menu Quit, a signal, logout, an update, a
// chat that clicks Quit). A process that is gone while its record still says
// 'running' was never asked to quit, and only that one is relaunched. Best
// effort: a missing or unwritable record means no relaunch, as before.
export function recordRuntimeLiveness(root: string, pid: number, state: 'running' | 'quit') {
  const file = path.join(root, 'runtime-liveness.json'), staged = file + '.' + pid + '.tmp';
  try {
    fs.writeFileSync(staged, JSON.stringify({ kind: 'aglit-computer-use-liveness-v1', pid, state, at: new Date().toISOString() }) + '\n', { mode: 0o600 });
    fs.renameSync(staged, file);
  } catch (error) {
    try { fs.unlinkSync(staged); } catch { /* Nothing staged. */ }
    console.warn('[ComputerUseUpdate] Could not record runtime liveness', error);
  }
}

const UPDATER_WATCHDOG_FIRST_MS = 2 * 60_000, UPDATER_WATCHDOG_INTERVAL_MS = 15 * 60_000;
const UPDATE_WAIT_REPORT_MS = 24 * 60 * 60_000;
function liveProcess(pid: unknown): boolean {
  if (!Number.isSafeInteger(pid) || (pid as number) <= 0) return false;
  try { process.kill(pid as number, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}
function readSmallJson(file: string): any {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) throw Error('Unexpected updater record');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
// The CLI's update worker is the only thing that installs Desktop updates. It
// ends for good when the Desktop is unreachable for 10 minutes or after repeated
// crashes, and only a CLI command starts it again, so a Desktop that keeps
// running would stay on its build. While this runtime lives, check the worker
// and, when it is gone, run the installation's own CLI launcher with `status`,
// which starts it again (aglit.cjs ensureWorker). A deliberate stop or an
// uninstall in progress is left alone.
export function startUpdaterWatchdog(root: string): () => void {
  let running = false;
  // The CLI holds a staged update while this app hosts a running VM, and each
  // newer build restarts the clock in its record. Keep the first time this
  // process saw a staged update and name a wait of a day or more in main.log,
  // once a day, so a computer that stays on old software says why.
  let stagedSince = 0, stagedReportedAt = 0;
  const reportLongStagedWait = () => {
    try {
      const file = path.join(root, 'pending-update.json');
      const pending = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
      if (pending?.kind !== 'aglit-cli-pending-update-v1') { stagedSince = 0; return; }
      // A newer build is written without an activation while the CLI prepares it; keep the clock.
      if (pending.activation !== 'next-launch') return;
      const now = Date.now(), recorded = Date.parse(pending.waiting?.since);
      stagedSince = Math.min(stagedSince || now, Number.isFinite(recorded) ? recorded : now);
      if (now - stagedSince < UPDATE_WAIT_REPORT_MS || now - stagedReportedAt < UPDATE_WAIT_REPORT_MS) return;
      stagedReportedAt = now;
      console.warn('[ComputerUseUpdate] Update ' + String(pending.runtimeVersion ?? 'unknown').slice(0, 40) +
        ' has been staged since ' + new Date(stagedSince).toISOString() + ' and this app (PID ' + process.pid +
        ') still runs the older build; waiting for ' +
        String(pending.waiting?.reason ?? 'the next Desktop launch').replace(/\s+/g, ' ').slice(0, 200));
    } catch { /* The CLI is replacing its record; the next check reads it. */ }
  };
  const check = () => {
    reportLongStagedWait();
    if (running) return;
    try {
      if (['uninstalling.json', 'updater-stop.json'].some(name => fs.existsSync(path.join(root, name)))) return;
      const workerFile = path.join(root, 'updater-worker.json');
      if (fs.existsSync(workerFile) && liveProcess(readSmallJson(workerFile)?.pid)) return;
      const startupFile = path.join(root, 'cli-startup.json');
      if (!fs.existsSync(startupFile)) return;
      const startup = readSmallJson(startupFile);
      if (startup?.kind !== 'aglit-computer-use-cli-startup-v1' || typeof startup.nodeExecutable !== 'string' ||
          startup.launcher !== path.join(root, 'cli-launcher.cjs') || !path.isAbsolute(startup.nodeExecutable) ||
          !fs.existsSync(startup.nodeExecutable) || !fs.existsSync(startup.launcher)) return;
      const env = { ...process.env };
      for (const key of Object.keys(env)) if (/^AGLIT_|^VITE_|^NODE_OPTIONS$|^NODE_PATH$|^ELECTRON_RUN_AS_NODE$/.test(key)) delete env[key];
      running = true;
      process.stderr.write('[ComputerUseUpdate] Update worker is not running; asking the installed CLI to start it\n');
      const { spawn } = require('node:child_process') as typeof import('node:child_process');
      // Keep the CLI's error: a launcher that cannot start the worker (for example
      // "Original CLI startup installation required") otherwise fails unseen.
      const child = spawn(startup.nodeExecutable, [startup.launcher, 'status', '--json'],
        { detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env, cwd: root });
      let stderr = '';
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk: string) => { if (stderr.length < 4000) stderr += chunk; });
      const done = () => { running = false; };
      child.once('error', error => { done(); console.warn('[ComputerUseUpdate] Could not start the update worker', error); });
      child.once('exit', code => {
        done();
        const worker = path.join(root, 'updater-worker.json');
        if (code !== 0 || stderr.trim() || !fs.existsSync(worker))
          console.warn('[ComputerUseUpdate] Update worker did not start', { exitCode: code, error: stderr.trim().slice(0, 1000) || undefined });
      });
      child.unref();
    } catch (error) {
      running = false;
      console.warn('[ComputerUseUpdate] Update worker check failed', error);
    }
  };
  const first = setTimeout(check, UPDATER_WATCHDOG_FIRST_MS);
  const interval = setInterval(check, UPDATER_WATCHDOG_INTERVAL_MS);
  first.unref?.(); interval.unref?.();
  return () => { clearTimeout(first); clearInterval(interval); };
}

// Invoked only through the authenticated native control dispatcher. Keep the
// updater's continuity receipt bound to this exact executable and occurrence.
export function createComputerUseUpdateControl(deps: {
  root: string;
  profile: string;
  installation: Record<string, unknown>;
  pid: number;
  status: () => Promise<Record<string, unknown>>;
  drain: () => Promise<{ activeProviderInvocations: number; activeWebRtcSessions: number }>;
  checkpointChats?: () => void;
  stopProviders?: (checkpoint: () => void) => Promise<void>;
  preparePipelinePromotion: (updateKey: string | undefined, attempt: PipelinePreparation) => Promise<PipelinePromotion>;
  forceInstalledRestart?: () => boolean;
  announceRemoteUpdate?: (signal: AbortSignal) => Promise<void>;
  quit: () => void | Promise<void>;
  retirementFailed?: () => void;
}) {
  let accepted: Record<string, unknown> | null = null;
  let restartScheduled = false;
  let pipelinePreparation: PipelinePreparationProgress | null = null;
  let latePipelinePreparation: PipelinePreparationProgress | null = null;
  let retirementHeld = false;
  // Name every deferred restart. The CLI stages the update and shows this
  // reason; runtime.log (stderr) records each change of reason once.
  let waiting: { reason: string; since: string } | null = null;
  const deferred = (state: Record<string, unknown>, reason: string, cause?: unknown) => {
    const current = waiting?.reason === reason ? waiting : { reason, since: new Date().toISOString() };
    if (current !== waiting) {
      const detail = cause instanceof Error ? ': ' + cause.message : '';
      process.stderr.write('[ComputerUseUpdate] Update staged; restart waiting for ' + reason + detail.slice(0, 300) + '\n');
    }
    waiting = current;
    // The full cause names what the controller counted (see prepareInstalledPromotion).
    const busyDetail = cause instanceof Error ? cause.message.slice(0, 2000) : undefined;
    return { ...state, busy: true, quitting: false, busyReason: current.reason, busySince: current.since, ...(busyDetail ? { busyDetail } : {}) };
  };
  const preparationTimeout = Symbol('pipeline preparation timeout');
  async function preparePipeline(updateKey: string | undefined, progress: PipelinePreparationProgress): Promise<PipelinePromotion | typeof preparationTimeout> {
    const cancellation = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<typeof preparationTimeout>(resolve => {
      timer = setTimeout(() => resolve(preparationTimeout), PIPELINE_PREPARATION_TIMEOUT_MS);
    });
    const preparation = Promise.resolve().then(() => deps.preparePipelinePromotion(updateKey, {
      signal: cancellation.signal,
      report(detail, custodyUncertain) {
        progress.detail = detail;
        progress.custodyUncertain = custodyUncertain;
      },
    }));
    try {
      const result = await Promise.race([preparation, deadline]);
      if (result !== preparationTimeout) return result;
      if (progress.custodyUncertain) latePipelinePreparation = progress;
      cancellation.abort();
      void preparation.then(async promotion => {
        await promotion?.resume();
        if (latePipelinePreparation === progress) latePipelinePreparation = null;
      }, error => {
        if (latePipelinePreparation !== progress) return;
        if (!progress.custodyUncertain) latePipelinePreparation = null;
        else progress.detail += `; ${error instanceof Error ? error.message : 'pipeline custody is unconfirmed'}`;
      }).catch(error => {
        retirementHeld = true;
        progress.detail += `; ${error instanceof Error ? error.message : 'pipeline restoration failed'}`;
        console.warn('[ComputerUseUpdate] Late pipeline restoration failed; retirement remains held', error);
      });
      return preparationTimeout;
    } finally {
      clearTimeout(timer);
    }
  }
  // The approval record survives a restart, but its waiting tool call cannot.
  // Persisted records alone must never hold a future update.
  // A request someone is about to answer is worth a short delay. One that
  // nobody answers must not keep this computer on old software: a single
  // unanswered request held a computer two releases behind for ten hours.
  // After the limit the restart proceeds and the request shows as
  // disconnected in its chat, where it can be rejected and asked again.
  const APPROVAL_UPDATE_HOLD_MS = 30 * 60_000;
  const taskWait = 'task submissions to finish and stay quiet for 30 seconds';
  const submitting = () => process.env.NODE_ENV !== 'development' && taskSubmissionBusy();
  const approvalWait = 'a live tool approval to be resolved';
  const approvalPending = () => container.resolve(PausedToolService).hasLiveToolApproval(APPROVAL_UPDATE_HOLD_MS);
  const logOverdueApprovals = () => {
    for (const overdue of container.resolve(PausedToolService).overdueLiveToolApprovals(APPROVAL_UPDATE_HOLD_MS))
      process.stderr.write('[ComputerUseUpdate] Update restart no longer waits for tool approval ' + overdue.id +
        ' (' + overdue.toolName + ', chat ' + (overdue.sessionId ?? 'unknown') + ', asked ' + overdue.requestedAt +
        '); unanswered for over ' + APPROVAL_UPDATE_HOLD_MS / 60_000 + ' minutes, it will show as disconnected\n');
  };
  const readiness = async () => {
    const drain = await deps.drain();
    // Installed guests also report activity before a native VM restart.
    // Read the current profile's in-memory count without starting sync.
    const syncing = activeFolderSyncTransfers(deps.profile);
    const restartOnUpdate = Boolean(deps.checkpointChats && deps.stopProviders);
    const waitingForApproval = restartOnUpdate && approvalPending();
    const taskBusy = restartOnUpdate && submitting();
    const busy = waitingForApproval || taskBusy || desktopVmUpdateBlocked();
    const source = (process as any)[Symbol.for('aglit.native-source-router-handoff.v1')];
    return { supported: true, restartOnUpdate, busy, pid: deps.pid, activeProviderInvocations: drain.activeProviderInvocations,
      ...(waitingForApproval ? { busyReason: approvalWait } : taskBusy ? { busyReason: taskWait } : {}),
      activeWebRtcSessions: drain.activeWebRtcSessions, activeFolderSyncTransfers: syncing,
      ...(process.env.NODE_ENV === 'development' && source?.version === 1 && Object.isFrozen(source)
        ? { sourceApi: source.read() } : {}),
      // Report the loaded entry, not source-app/package.json: preparation can
      // select a newer candidate while this occurrence is still executing work.
      ...(process.env.NODE_ENV === 'development' && deps.installation.sourceRoot
        ? { sourceEntry: loadedSourceEntry(),
            sourceRendererOrigin: URL.canParse(process.env.VITE_DEV_SERVER_URL ?? '')
              ? new URL(process.env.VITE_DEV_SERVER_URL!).origin : null } : {}),
    };
  };
  return async (action: string, clientSignal?: AbortSignal) => {
    if (action === 'update-status') return readiness();
    if (action === 'update-prepare') {
      const localDevSource = process.env.NODE_ENV === 'development' && Boolean(deps.installation.sourceRoot);
      const prepareStartedAt = performance.now();
      const checkDevPrepare = () => {
        if (!localDevSource) return;
        clientSignal?.throwIfAborted();
        if (performance.now() - prepareStartedAt >= 8000) throw Error('Dev reload preparation exceeded 8 seconds; running app preserved');
      };
      const logDevPhase = (phase: string, startedAt: number) => {
        if (localDevSource) process.stderr.write(`[ComputerUseUpdate] Dev ${phase}: ${Math.round(performance.now() - startedAt)}ms\n`);
      };
      checkDevPrepare();
      const state = await readiness();
      logDevPhase('readiness', prepareStartedAt);
      checkDevPrepare();
      const vmWait = 'the VM to stop or its state to be confirmed';
      if (state.busy) return deferred(state, state.busyReason ?? vmWait);
      const { checkpointChats, stopProviders } = deps;
      if (!checkpointChats || !stopProviders)
        return { ...state, quitting: false, activation: 'next-launch' };
      if (retirementHeld) return deferred(state, 'pipeline restoration after a failed retirement',
        latePipelinePreparation ? new Error(latePipelinePreparation.detail) : undefined);
      if (latePipelinePreparation) return deferred(state, 'pipeline custody confirmation after preparation timed out', new Error(latePipelinePreparation.detail));
      if (pipelinePreparation) return deferred(state, 'in-flight pipeline preparation', new Error(pipelinePreparation.detail));
      if (!restartScheduled) {
        // Close admission and positively release pipeline owners before retiring
        // this API parent. An unstarted/unavailable controller is not an empty one.
        const progress = { detail: `native pipeline retirement coordinator (app PID ${deps.pid})`, custodyUncertain: true };
        pipelinePreparation = progress;
        let pipelinePromotion: PipelinePromotion;
        try {
          let updateKey: string | undefined;
          let forceInstalledRestart = false;
          try {
            const pending = JSON.parse(fs.readFileSync(path.join(deps.root, 'pending-update.json'), 'utf8'));
            if (pending?.kind === 'aglit-cli-pending-update-v1' && /^[a-f0-9]{64}$/.test(pending.runtime?.sha256)) {
              updateKey = pending.runtime.sha256;
              forceInstalledRestart = deps.forceInstalledRestart?.() === true &&
                pending.previousArchive === deps.installation.sha256 &&
                pending.runtimeVersion === pending.runtime.version;
            }
          } catch { /* Application relaunches need no staged runtime identity. */ }
          // Windows Staging and local Dev source reloads install even if Pipeline must
          // recover its interrupted custody on startup; release-grade pipeline handoff
          // made every Dev reload wait. Chat checkpointing and provider retirement
          // below still gate the restart.
          const result = forceInstalledRestart || localDevSource ? null : await preparePipeline(updateKey, progress);
          if (result === preparationTimeout) {
            pipelinePreparation = null;
            return deferred(state, 'pipeline preparation timed out', new Error(progress.detail));
          }
          pipelinePromotion = result;
        } catch (error) {
          pipelinePreparation = null;
          // The controller names how long new steps have been held; keep that in the
          // reason the updater shows (it stays stable while the same hold lasts).
          const message = error instanceof Error ? error.message : '';
          const held = /held since (\S+?)[ ;)]/.exec(message)?.[1], retry = /retrying at (\S+)$/.exec(message)?.[1];
          // The controller defers an update, without holding anything, while a
          // release is running. Say so: the device is behind on purpose.
          const releasing = /deferred while \d+ pipeline run\(s\) are working; installs when idle \(deferred since (\S+?),/.exec(message)?.[1];
          if (releasing) return deferred(state, `a running release to finish (update deferred since ${releasing}; installs when idle)`, error);
          return deferred(state, held && !retry ? `pipeline owners to close (new steps held since ${held})`
            : retry ? `queued pipeline work before the next attempt at ${retry}` : 'pipeline retirement readiness', error);
        }
        // A boot may have begun while Pipeline was handing off. Reserve
        // before checkpointing chats, notifying peers or stopping providers.
        const waitingForApproval = approvalPending();
        const taskBusy = submitting();
        const releaseRestart = waitingForApproval || taskBusy ? null : reserveDesktopUpdate();
        if (!releaseRestart) {
          try { await pipelinePromotion?.resume(); }
          catch (error) {
            retirementHeld = true;
            return deferred(state, 'pipeline restoration after a deferred restart', error);
          } finally { pipelinePreparation = null; }
          return deferred(state, waitingForApproval ? approvalWait : taskBusy ? taskWait : vmWait);
        }
        try {
          const checkpointStartedAt = performance.now();
          checkpointChats();
          logDevPhase('checkpoint', checkpointStartedAt);
          checkDevPrepare();
        } catch (error) {
          releaseRestart();
          try { await pipelinePromotion?.resume(); } catch (restoreError) {
            retirementHeld = true;
            console.warn('[ComputerUseUpdate] Pipeline restoration outcome is unknown; retirement remains held', restoreError);
            return deferred(state, 'pipeline restoration after a failed retirement', restoreError);
          } finally { pipelinePreparation = null; }
          throw error;
        }
        restartScheduled = true;
        pipelinePreparation = null;
        if (waiting) process.stderr.write('[ComputerUseUpdate] Restarting for the staged update; waited since ' + waiting.since + '\n');
        waiting = null;
        // Give the CLI time to receive the acknowledgement. Take the final
        // checkpoint after closing provider admission and before any signals.
        setTimeout(async () => {
          // Providers stop before quit() sets app.isQuitting. Mark the retirement so
          // their exits are not recorded as task failures; recovery requeues them.
          (process as any)[PROVIDER_UPDATE_RETIREMENT] = true;
          let quitInvoked = false;
          try {
            // The relay can retain the update reason while this process is
            // absent. An older or offline relay cannot hold local updates.
            if (deps.announceRemoteUpdate) {
              const notificationSignal = AbortSignal.timeout(1_500);
              await Promise.race([
                deps.announceRemoteUpdate(notificationSignal).catch(() => {
                  console.warn('[ComputerUseUpdate] Remote update announcement unavailable');
                }),
                new Promise<void>(resolve => notificationSignal.addEventListener('abort', () => resolve(), { once: true })),
              ]);
            }
            const providerStopStartedAt = performance.now();
            await stopProviders(() => {
              // Admission is now closed. Abort retirement before signalling any
              // provider if a tool paused during the remote announcement.
              if (approvalPending()) throw new Error('Restart waiting for ' + approvalWait);
              if (submitting()) throw new Error('Restart waiting for ' + taskWait);
              logOverdueApprovals();
              checkpointChats();
            });
            logDevPhase('provider stop', providerStopStartedAt);
            // Name this exit as an update restart. The CLI that asked usually
            // relaunches it; the detached updater relaunches it if that CLI is gone.
            recordUpdateRestart(deps.root, deps.pid);
            quitInvoked = true;
            await deps.quit();
          } catch (error) {
            if (quitInvoked) {
              console.warn('[ComputerUseUpdate] Parent quit outcome is unknown; pipeline remains retired', error);
              return;
            }
            releaseRestart();
            (process as any)[PROVIDER_UPDATE_RETIREMENT] = false;
            retirementHeld = true;
            try { deps.retirementFailed?.(); } catch (cancelError) {
              console.warn('[ComputerUseUpdate] Application activation rollback failed', cancelError);
            }
            // Restore the exact drained controller before admitting another
            // update attempt. A failed restore must remain fail-closed.
            try { await pipelinePromotion?.resume(); } catch (restoreError) {
              console.warn('[ComputerUseUpdate] Pipeline restoration is pending; retirement remains held', restoreError);
              return;
            }
            restartScheduled = false;
            retirementHeld = false;
            console.warn('[ComputerUseUpdate] Could not retire the original provider processes', error);
          }
        }, 500);
      }
      return { ...state, quitting: true };
    }
    if (action !== 'update-accept') throw Error('Unsupported updater command');
    const current = await deps.status();
    const file = path.join(deps.root, 'update-activation.json');
    const stat = accepted ? null : fs.lstatSync(file);
    if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 65536 ||
      (process.platform !== 'win32' && (stat.uid !== process.getuid?.() || stat.mode & 0o077))))
      throw Error('Private update activation receipt required');
    const hold = accepted || JSON.parse(fs.readFileSync(file, 'utf8'));
    if (hold.kind !== 'aglit-computer-use-update-activation-v1' || hold.root !== deps.root || hold.profile !== deps.profile ||
      ['executable', 'sha256', 'sourceCommit', 'version'].some(key => hold[key] !== deps.installation[key]) ||
      current.running !== true || current.pid !== deps.pid || current.version !== hold.version ||
      ['deviceId', 'email', 'enabled', 'provider'].some(key => current[key] !== hold[key]))
      throw Error('Updated runtime continuity differs');
    // This native occurrence acknowledges restored account/device state. The CLI
    // retains its transaction until this acknowledgement reaches it.
    if (!accepted) fs.unlinkSync(file);
    accepted = hold;
    return { accepted: true, pid: deps.pid, version: current.version };
  };
}
