import fs from 'node:fs';
import { recordDesktopStartupPhase } from '../api/src/utils/desktop-startup-phase';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { container } from 'tsyringe';
import { isHiddenEmployeeId, isHiddenSessionId } from '@aglit-ai/types';
import { patchSessionConfigFile } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { codexFailureCooldownRemaining } from '@aglit-ai/runtime-api/node/conversations/codex-failure-state';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { PausedToolService } from '../api/src/runtime/desktop-approvals';
import { readSessionTerminalReason } from '../api/src/runtime/desktop-conversation-lifecycle';
import { taskSessionLifecycle, type TaskSessionLifecycle } from '../api/src/services/task/task-session-lifecycle';
import { DurableTaskRuntimeStore } from '../api/src/runtime/desktop-task-runtime';
import type { FileStorageManager } from '../api/src/services/core/file-storage-manager';
import { readSessionConfig } from '../api/src/services/chat/chat-history-service';
import { readGeminiPendingTurn } from '../api/src/services/provider/gemini-antigravity-invocation';
import { readClaudeSessionId } from '../api/src/services/provider/claude-code-invocation';
import { PathManager } from '../api/src/utils/path-manager';
import {
  getActiveProviderInvocations, hasProviderInvocationOwnerForSession, invokeSession,
  isSessionProviderExplicitlyReleased, readCodexNativeSessionId,
  setActiveSessionsChangeCallback, wasSessionClarificationRequested, wasSessionUserCancelled,
} from '../api/src/services/chat/chat-orchestrator-service';

// Receipts written before Claude recovery have no provider and are Codex turns.
type RecoverableProvider = 'codex' | 'claude' | 'gemini';
type InterruptedChat = {
  employeeId: string; sessionId: string; startedAt: number; threadId: string;
  provider?: 'claude' | 'gemini'; taskRunId?: string; recoveryAttempts?: number; nextRecoveryAt?: number;
};
const recoverable = (provider: unknown): provider is RecoverableProvider =>
  provider === 'codex' || provider === 'claude' || provider === 'gemini';
const providerOf = (chat: { provider?: string }): RecoverableProvider =>
  recoverable(chat.provider) ? chat.provider : 'codex';
const providerField = (provider: RecoverableProvider) => (provider === 'codex' ? {} : { provider });
const RECOVERY_RETRY_MIN_MS = 10_000;
const RECOVERY_RETRY_MAX_MS = 5 * 60_000;
// Launches that never start a provider turn give up after this many tries.
const RECOVERY_MAX_ATTEMPTS = 6;
const PENDING_APPROVAL_RECHECK_MS = 30_000;
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,255}$/;
const validId = (value: unknown): value is string => typeof value === 'string' && identifier.test(value);
const providerCooldownMs = 30 * 60 * 1000;
const recoveryPrompt = 'A Desktop restart interrupted this turn. Continue the unfinished work in this chat. Check the existing conversation and the results of in-progress tools before repeating an operation. Check current approval and question requests; if a request was lost during restart, ask again. A restart does not grant approval.';

// Capture the old registry before services start pruning providers whose app has exited.
export async function readInterruptedComputerUseInvocations(signal: AbortSignal) {
  const scan = { entries: 0, unresolved: 0, missingDirectory: false, enumerated: false, candidates: 0 };
  try {
    return await scanInterruptedInvocations(signal, scan);
  } finally {
    const environment = process.env.AGLIT_DESKTOP_ENVIRONMENT;
    if (environment === "staging" || environment === "dev") {
      console.info("[Update chat recovery scan]", JSON.stringify({
        environment, observedAt: Date.now(), ...scan, aborted: signal.aborted,
      }));
    }
  }
}

async function scanInterruptedInvocations(signal: AbortSignal, scan: {
  entries: number; unresolved: number; missingDirectory: boolean; enumerated: boolean; candidates: number;
}) {
  const directory = PathManager.getActiveProviderInvocationsDir();
  const candidates = new Map<string, Omit<InterruptedChat, 'threadId'>>();
  let entries: fs.Dir;
  try { entries = await fs.promises.opendir(directory); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      scan.missingDirectory = true;
      return [];
    }
    throw error;
  }
  for await (const item of entries) {
    if (signal.aborted) break;
    if (!item.isFile() || !item.name.endsWith('.json')) continue;
    scan.entries++;
    try {
      const entry = path.join(directory, item.name);
      const stat = await fs.promises.lstat(entry);
      if (signal.aborted) break;
      if (!stat.isFile() || stat.size > 1024 * 1024) {
        scan.unresolved++;
        continue;
      }
      const contents = await fs.promises.readFile(entry, { encoding: 'utf8', signal });
      if (signal.aborted) break;
      const row = JSON.parse(contents);
      if (!Number.isSafeInteger(row.ownerProcessPid) || row.ownerProcessPid <= 0) {
        scan.unresolved++;
        continue;
      }
      try { process.kill(row.ownerProcessPid, 0); continue; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
          scan.unresolved++;
          continue;
        }
      }
      if (!recoverable(row.provider) || (row.status !== 'active' && row.status !== 'starting') ||
          !validId(row.employeeId) || !validId(row.sessionId) ||
          isHiddenEmployeeId(row.employeeId) || isHiddenSessionId(row.sessionId) ||
          !Number.isFinite(row.startTime) || row.startTime <= 0 ||
          row.hiddenUntilUserMessage || row.prewarm || row.finalized || row.pausedByUser ||
          row.awaitingUserMessage) continue;
      const prior = candidates.get(row.sessionId);
      if (!prior || row.startTime > prior.startedAt) {
        candidates.set(row.sessionId, {
          employeeId: row.employeeId, sessionId: row.sessionId, startedAt: row.startTime,
          ...providerField(row.provider),
        });
      }
    } catch (error) {
      if (signal.aborted) break;
      scan.unresolved++;
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('[Update chat recovery] Could not read a provider invocation', error);
      }
    }
  }
  scan.enumerated = !signal.aborted;
  scan.candidates = candidates.size;
  return [...candidates.values()];
}

export function createComputerUseUpdateChatRecovery(storage: FileStorageManager) {
  const file = path.join(storage.userDataPath, 'update-chat-recovery.json');
  const activationHold = path.join(storage.userDataPath, '..', 'update-activation.json');
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let scheduledAt = Infinity;
  let running = false;
  let rerun = false;
  let unsubscribe: (() => void) | undefined;
  let holdWatcher: fs.FSWatcher | undefined;
  const retryAfter = new Map<string, number>();
  const sessionWatchers = new Map<string, fs.FSWatcher>();

  function watchSession(chat: InterruptedChat) {
    if (sessionWatchers.has(chat.sessionId)) return;
    // A provider can publish its exit before its terminal config write completes.
    // The original session directory survives atomic config replacement.
    const directory = resolveSessionPath(storage, chat);
    const watcher = fs.watch(directory, { persistent: false }, (_event, name) => {
      if (!name || name === 'session-config.json') schedule(0);
    });
    watcher.on('error', () => {
      watcher.close();
      sessionWatchers.delete(chat.sessionId);
      schedule(1000);
    });
    sessionWatchers.set(chat.sessionId, watcher);
  }

  function read(): InterruptedChat[] {
    let stat: fs.Stats;
    try { stat = fs.lstatSync(file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 ||
        (process.platform !== 'win32' && (stat.uid !== process.getuid?.() || stat.mode & 0o077))) {
      throw Error('Private update chat receipt required');
    }
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data.kind !== 'aglit-computer-use-update-chats-v1' || !Array.isArray(data.chats)) {
      throw Error('Invalid update chat receipt');
    }
    return data.chats.filter((chat: InterruptedChat) => chat && validId(chat.employeeId) &&
      validId(chat.sessionId) && validId(chat.threadId) && Number.isFinite(chat.startedAt) && chat.startedAt > 0 &&
      (chat.provider === undefined || chat.provider === 'claude' || chat.provider === 'gemini') &&
      (chat.taskRunId === undefined || validId(chat.taskRunId)));
  }

  function write(chats: InterruptedChat[]) {
    if (!chats.length) {
      fs.rmSync(file, { force: true });
      return;
    }
    const temp = file + '.' + randomUUID();
    try {
      fs.writeFileSync(temp, JSON.stringify({ kind: 'aglit-computer-use-update-chats-v1', chats }),
        { flag: 'wx', mode: 0o600, flush: true });
      fs.renameSync(temp, file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }

  function inspect(chat: Omit<InterruptedChat, 'threadId'>, includePending = false) {
    const sessionPath = resolveSessionPath(storage, chat);
    const config = readSessionConfig(sessionPath);
    const terminal = readSessionTerminalReason(chat.sessionId, chat.employeeId, sessionPath, chat.startedAt);
    if (!config || config.pausedByUser || config.awaitingUserMessage ||
        config.hiddenUntilUserMessage || terminal || wasSessionUserCancelled(chat.sessionId) ||
        (!includePending && wasSessionClarificationRequested(chat.sessionId)) || isSessionProviderExplicitlyReleased(chat.sessionId) ||
        (!includePending && container.resolve(PausedToolService).listPendingApprovalSessionIds().includes(chat.sessionId))) return null;
    const provider = providerOf(chat);
    const threadId = provider === 'gemini' ? readGeminiPendingTurn(sessionPath)?.turnId
      : provider === 'claude' ? readClaudeSessionId(sessionPath) : readCodexNativeSessionId(sessionPath);
    return { sessionPath, threadId,
      taskRunId: typeof config.taskRunId === 'string' ? config.taskRunId : null,
      completedAt: config.terminalReason === 'completed' ? config.terminalAt : null };
  }

  async function taskRecoveryOwner(sessionId: string, runId: string) {
    const runtime = container.resolve(DurableTaskRuntimeStore);
    const run = await runtime.get(runId);
    if (run?.sessionId === sessionId &&
        ['waiting', 'starting', 'running'].includes(run.state)) return run;
    // The saved ID can refer to a previous occurrence. Check for a replacement
    // run before letting ordinary chat recovery resume the same thread.
    const [active, resumable] = await Promise.all([
      runtime.getActiveBySessionId(sessionId),
      runtime.getResumableBySessionId(sessionId),
    ]);
    return active ?? (resumable?.state === 'waiting' ||
      (resumable?.state === 'paused' && resumable.id !== runId) ? resumable : null);
  }
  const loggedRecovery = new Set<string>();
  function logRecoveryMeasurement(
    chat: Omit<InterruptedChat, 'threadId'>,
    phase: 'registry_candidate' | 'ineligible' | 'missing_thread' | 'eligible' | 'launch_accepted',
  ) {
    const environment = process.env.AGLIT_DESKTOP_ENVIRONMENT;
    if (environment !== 'staging' && environment !== 'dev') return;
    const interruptionId = createHash('sha256')
      .update(JSON.stringify([chat.employeeId, chat.sessionId, chat.startedAt]))
      .digest('hex');
    console.info('[Update chat recovery measurement]', JSON.stringify({
      environment,
      phase,
      observedAt: Date.now(),
      interruptionId,
      provider: providerOf(chat),
    }));
  }
  function logRecovery(chat: InterruptedChat, owner: string, outcome: 'resumed' | 'skipped', reason: string) {
    const key = `${chat.employeeId}:${chat.sessionId}:${chat.startedAt}`;
    if (loggedRecovery.has(key)) return;
    loggedRecovery.add(key);
    console.info(`[Update chat recovery] chat=${chat.sessionId} owner=${owner} outcome=${outcome} reason=${reason}`);
  }

  // Persist the delay before launching. An app crash must not reset a failing
  // provider to a tight retry loop. Older receipts without these fields start at 10s.
  function deferRetry(chat: InterruptedChat): number {
    const chats = read();
    const saved = chats.find(value => value.employeeId === chat.employeeId &&
      value.sessionId === chat.sessionId && value.startedAt === chat.startedAt);
    const attempts = Number.isSafeInteger(saved?.recoveryAttempts)
      ? Math.max(0, Math.min(6, saved!.recoveryAttempts!)) : 0;
    const delay = Math.min(RECOVERY_RETRY_MAX_MS, RECOVERY_RETRY_MIN_MS * 2 ** attempts);
    const nextRecoveryAt = Date.now() + delay;
    retryAfter.set(chat.sessionId, nextRecoveryAt);
    if (saved) {
      saved.recoveryAttempts = Math.min(6, attempts + 1);
      saved.nextRecoveryAt = nextRecoveryAt;
      write(chats);
    }
    return delay;
  }

  function retryState(previous: InterruptedChat | undefined, threadId: string) {
    return previous?.threadId === threadId
      ? { recoveryAttempts: previous.recoveryAttempts, nextRecoveryAt: previous.nextRecoveryAt }
      : {};
  }

  function remove(chat: InterruptedChat) {
    sessionWatchers.get(chat.sessionId)?.close();
    sessionWatchers.delete(chat.sessionId);
    retryAfter.delete(chat.sessionId);
    write(read().filter(value => value.employeeId !== chat.employeeId ||
      value.sessionId !== chat.sessionId || value.startedAt !== chat.startedAt));
  }

  async function recover() {
    let chats: InterruptedChat[];
    try { chats = read(); }
    catch (error) {
      console.warn('[Update chat recovery] Could not read saved chats', error);
      return;
    }
    // The CLI validates the new runtime and its identity before removing
    // this hold. Leave the saved turns available to recovery on rollback.
    if (chats.length && fs.existsSync(activationHold)) {
      if (!holdWatcher) {
        try {
          holdWatcher = fs.watch(path.dirname(activationHold), (_event, name) => {
            if (!name || name === path.basename(activationHold)) schedule(0);
          });
          holdWatcher.on('error', () => {
            holdWatcher?.close();
            holdWatcher = undefined;
            schedule(2000);
          });
        } catch { schedule(2000); }
      }
      // The CLI may release the hold between the first read and subscription.
      if (!fs.existsSync(activationHold)) schedule(0);
      return;
    }
    holdWatcher?.close();
    holdWatcher = undefined;
    if (chats.length) recordDesktopStartupPhase('chat_activation_released');
    for (const chat of chats) {
      if (stopped) return;
      let retryDelay: number | undefined;
      try {
        const current = inspect(chat, true);
        if (!current || current.threadId !== chat.threadId) {
          logRecovery(chat, 'none', 'skipped', 'session no longer recoverable');
          remove(chat);
          continue;
        }
        watchSession(chat);
        if (hasProviderInvocationOwnerForSession(chat.sessionId)) {
          logRecovery(chat, 'provider', 'skipped', 'provider already owns the chat');
          continue;
        }
        const wait = Math.max(providerOf(chat) === 'codex'
          ? codexFailureCooldownRemaining(current.sessionPath, providerCooldownMs) : 0,
          Math.max(retryAfter.get(chat.sessionId) ?? 0,
            typeof chat.nextRecoveryAt === 'number' && Number.isFinite(chat.nextRecoveryAt)
              ? Math.min(chat.nextRecoveryAt, Date.now() + RECOVERY_RETRY_MAX_MS) : 0) - Date.now());
        if (wait > 0) {
          logRecovery(chat, 'update', 'skipped', 'waiting for retry cooldown');
          schedule(wait);
          continue;
        }
        if ((chat.recoveryAttempts ?? 0) >= RECOVERY_MAX_ATTEMPTS) {
          logRecovery(chat, 'update', 'skipped', 'launch retry limit reached');
          remove(chat);
          continue;
        }
        const approvals = container.resolve(PausedToolService);
        await approvals.ensureStorageLoaded();
        if (stopped) return;
        const fresh = inspect(chat, true);
        if (fresh?.threadId !== chat.threadId) {
          logRecovery(chat, 'none', 'skipped', 'session changed before recovery');
          remove(chat);
          continue;
        }
        if (chat.taskRunId && fresh.taskRunId !== chat.taskRunId) {
          logRecovery(chat, 'none', 'skipped', 'checkpointed task run was replaced');
          remove(chat);
          continue;
        }
        if (providerOf(chat) === 'codex') {
          const handoff = await taskSessionLifecycle<TaskSessionLifecycle | null>('get', {
            employeeId: chat.employeeId, sessionId: chat.sessionId,
          });
          if (stopped) return;
          if (handoff?.state === 'awaiting_input' && handoff.updated_at >= chat.startedAt) {
            logRecovery(chat, 'user', 'skipped', 'original turn is waiting for input');
            remove(chat);
            continue;
          }
        }
        if (approvals.listPendingApprovalSessionIds().includes(chat.sessionId)) {
          // Keep the original request visible and retain continuation until its
          // durable decision arrives. Approval never authorizes replay here.
          // The session watcher wakes recovery on config changes; this is only a
          // backstop. A 2 s loop re-read every saved chat while an approval waited
          // on a person, which was most of idle Dev's file I/O.
          logRecovery(chat, 'update', 'skipped', 'pending approval');
          schedule(PENDING_APPROVAL_RECHECK_MS);
          continue;
        }
        if (hasProviderInvocationOwnerForSession(chat.sessionId)) {
          logRecovery(chat, 'provider', 'skipped', 'provider already owns the chat');
          continue;
        }
        // A saved run ID is a hint. Only a current run can own this recovery.
        if (fresh.taskRunId) {
          const taskOwner = await taskRecoveryOwner(chat.sessionId, fresh.taskRunId);
          if (stopped) return;
          const latest = inspect(chat);
          if (latest?.threadId !== chat.threadId) {
            logRecovery(chat, 'none', 'skipped', 'session changed before recovery');
            remove(chat);
            continue;
          }
          if (latest.taskRunId !== fresh.taskRunId) { schedule(0); continue; }
          if (taskOwner) {
            logRecovery(chat, 'task', 'skipped', `task runtime owns ${taskOwner.state} run`);
            remove(chat);
            continue;
          }
        }
        if (typeof fresh.completedAt === 'number' && fresh.completedAt < chat.startedAt) {
          // Only remove the old turn's completion marker. A concurrent Stop or a
          // completion written by a newer turn must win.
          await patchSessionConfigFile(path.join(current.sessionPath, 'session-config.json'), config =>
            config.terminalReason === 'completed' && config.terminalAt === fresh.completedAt
              ? { terminalReason: null, terminalAt: null } : null);
          if (stopped) return;
          const latest = inspect(chat);
          if (latest?.threadId !== chat.threadId || latest.taskRunId !== fresh.taskRunId) {
            schedule(0);
            continue;
          }
        }
        if (hasProviderInvocationOwnerForSession(chat.sessionId)) {
          logRecovery(chat, 'provider', 'skipped', 'provider already owns the chat');
          continue;
        }
        // Deliver the restart notice once per interrupted turn. A started turn is
        // owned by the normal provider lifecycle, which retries its own failures.
        // Keeping the receipt after a start re-sent the notice every few minutes
        // whenever the resumed turn ended without a durable completion marker.
        retryDelay = deferRetry(chat);
        const provider = providerOf(chat);
        recordDesktopStartupPhase('first_chat_launch_requested');
        const started = await invokeSession({
          employeeId: chat.employeeId, sessionId: chat.sessionId, provider,
          query: recoveryPrompt, suppressUserMessageLog: true, recordUserMessage: false,
          isRecoverySession: true, returnAfterStart: true,
          // Claude reads its saved conversation from the session; inspect() verified it matches.
          ...(provider === 'codex' ? { codexResumeSessionId: chat.threadId } : {}),
          ...(provider === 'gemini' ? { geminiResumeTurnId: chat.threadId } : {}),
        });
        if (started) {
          logRecoveryMeasurement(chat, 'launch_accepted');
          logRecovery(chat, 'update', 'resumed', 'provider accepted the restart turn');
          remove(chat);
          recordDesktopStartupPhase('first_chat_resumed');
        } else {
          const providerOwnsChat = hasProviderInvocationOwnerForSession(chat.sessionId);
          logRecovery(chat, providerOwnsChat ? 'provider' : 'update', 'skipped',
            providerOwnsChat ? 'provider already owns the chat' : 'provider did not start; retry scheduled');
          if (!providerOwnsChat) schedule(retryDelay);
        }
      } catch (error) {
        // Inspection/storage can fail before launch too. Keep a memory delay even
        // when persisting the receipt fails; never drop the original receipt.
        try { retryDelay ??= deferRetry(chat); }
        catch { retryDelay ??= RECOVERY_RETRY_MAX_MS; }
        retryAfter.set(chat.sessionId, Date.now() + retryDelay);
        schedule(retryDelay);
        const message = (error instanceof Error ? error.message : String(error)).replace(/[\r\n\u2028\u2029]+/g, ' ');
        logRecovery(chat, 'update', 'skipped', `recovery failed: ${message}; retry scheduled`);
      }
    }

  }

  function schedule(delay: number) {
    const when = Date.now() + delay;
    if (stopped || when >= scheduledAt) return;
    clearTimeout(timer);
    scheduledAt = when;
    timer = setTimeout(async () => {
      scheduledAt = Infinity;
      if (running) { rerun = true; return; }
      running = true;
      try { await recover(); }
      finally {
        running = false;
        if (rerun) { rerun = false; schedule(0); }
      }
    }, delay);
    timer.unref();
  }

  function checkpoint() {
    const chats = new Map(read().map(chat => [chat.sessionId, chat]));
    for (const turn of getActiveProviderInvocations(false, 'runtime')) {
      if (!recoverable(turn.provider) || !validId(turn.sessionId) || !validId(turn.employeeId) ||
          (turn.status !== 'active' && turn.status !== 'starting') || turn.pausedByUser ||
          turn.awaitingUserMessage || turn.prewarm) continue;
      const chat = { employeeId: turn.employeeId, sessionId: turn.sessionId, startedAt: turn.startTime,
        ...providerField(turn.provider) };
      const current = inspect(chat, true);
      if (current?.threadId) chats.set(chat.sessionId, {
        ...chat, threadId: current.threadId,
        ...(current.taskRunId ? { taskRunId: current.taskRunId } : {}),
        ...retryState(chats.get(chat.sessionId), current.threadId),
      });
    }
    write([...chats.values()]);
  }

  return {
    checkpoint,
    beforeQuit() {
      // Electron can cancel a quit. Keep recovery active until will-quit.
      try { checkpoint(); }
      catch (error) { console.warn('[Update chat recovery] Could not checkpoint chats before quit', error); }
    },
    start(interrupted: Omit<InterruptedChat, 'threadId'>[]) {
      for (const chat of interrupted) logRecoveryMeasurement(chat, 'registry_candidate');
      try {
        const chats = new Map(read().map(chat => [chat.sessionId, chat]));
        for (const chat of interrupted) {
          if ((chats.get(chat.sessionId)?.startedAt ?? 0) >= chat.startedAt) continue;
          const current = inspect(chat, true);
          if (!current?.threadId) {
            logRecoveryMeasurement(chat, current ? 'missing_thread' : 'ineligible');
            continue;
          }
          chats.set(chat.sessionId, {
            ...chat, threadId: current.threadId, ...retryState(chats.get(chat.sessionId), current.threadId),
          });
        }
        if (chats.size) {
          const candidates = [...chats.values()];
          for (const chat of candidates) logRecoveryMeasurement(chat, 'eligible');
          write(candidates);
        }
      } catch (error) {
        console.warn('[Update chat recovery] Could not save interrupted invocations', error);
      }
      unsubscribe = setActiveSessionsChangeCallback(reason => {
        if (reason === 'session-end' && fs.existsSync(file)) schedule(0);
      });
      schedule(0);
    },
    stop() {
      stopped = true;
      unsubscribe?.();
      for (const watcher of sessionWatchers.values()) watcher.close();
      sessionWatchers.clear();
      holdWatcher?.close();
      clearTimeout(timer);
    },
  };
}
