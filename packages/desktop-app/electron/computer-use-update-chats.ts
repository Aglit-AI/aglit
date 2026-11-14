import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { container } from 'tsyringe';
import { hasRecentCodexFailure } from '@aglit-ai/runtime-api/node/conversations/codex-failure-state';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { PausedToolService } from '../api/src/runtime/desktop-approvals';
import { readSessionTerminalReason } from '../api/src/runtime/desktop-conversation-lifecycle';
import type { FileStorageManager } from '../api/src/services/core/file-storage-manager';
import { readSessionConfig } from '../api/src/services/chat/chat-history-service';
import {
  getActiveProviderInvocations, hasProviderInvocationOwnerForSession, invokeSession,
  isSessionProviderExplicitlyReleased, readCodexNativeSessionId,
  wasSessionClarificationRequested, wasSessionUserCancelled,
} from '../api/src/services/chat/chat-orchestrator-service';

type InterruptedChat = { employeeId: string; sessionId: string; startedAt: number; threadId: string };
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,255}$/;
const validId = (value: unknown): value is string => typeof value === 'string' && identifier.test(value);
const providerCooldownMs = 30 * 60 * 1000;
const recoveryPrompt = 'A Desktop update interrupted this turn. Continue the unfinished work in this chat. Check the existing conversation and the results of in-progress tools before repeating an operation.';

export function createComputerUseUpdateChatRecovery(storage: FileStorageManager) {
  const file = path.join(storage.userDataPath, 'update-chat-recovery.json');
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;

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
      validId(chat.sessionId) && validId(chat.threadId) && Number.isFinite(chat.startedAt) && chat.startedAt > 0);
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

  function inspect(chat: Omit<InterruptedChat, 'threadId'>) {
    const sessionPath = resolveSessionPath(storage, chat);
    const config = readSessionConfig(sessionPath);
    const pendingApproval = container.resolve(PausedToolService).listPendingApprovalSessionIds().includes(chat.sessionId);
    const terminal = readSessionTerminalReason(chat.sessionId, chat.employeeId, sessionPath, chat.startedAt);
    // The durable task scheduler is already responsible for chats bound to a task run.
    if (config && !config.taskRunId && !config.pausedByUser && !config.awaitingUserMessage &&
        !pendingApproval && !terminal && !wasSessionUserCancelled(chat.sessionId) &&
        !wasSessionClarificationRequested(chat.sessionId) && !isSessionProviderExplicitlyReleased(chat.sessionId)) {
      return { sessionPath, threadId: readCodexNativeSessionId(sessionPath) };
    }
    return null;
  }

  function remove(chat: InterruptedChat) {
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
    for (const chat of chats) {
      if (stopped) return;
      try {
        const current = inspect(chat);
        if (!current || current.threadId !== chat.threadId) {
          remove(chat);
          continue;
        }
        if (hasProviderInvocationOwnerForSession(chat.sessionId) ||
            hasRecentCodexFailure(current.sessionPath, 'auth', providerCooldownMs) ||
            hasRecentCodexFailure(current.sessionPath, 'quota', providerCooldownMs)) continue;
        const started = await invokeSession({
          employeeId: chat.employeeId, sessionId: chat.sessionId, provider: 'codex',
          query: recoveryPrompt, suppressUserMessageLog: true, recordUserMessage: false,
          isRecoverySession: true, returnAfterStart: true, codexResumeSessionId: chat.threadId,
        });
        if (started && hasProviderInvocationOwnerForSession(chat.sessionId)) remove(chat);
      } catch (error) {
        console.warn('[Update chat recovery] Will retry the saved chat', chat.sessionId, error);
      }
    }
    if (!stopped && chats.length) schedule(10_000);
  }

  function schedule(delay: number) {
    timer = setTimeout(() => { void recover(); }, delay);
    timer.unref();
  }

  return {
    checkpoint() {
      const chats = new Map(read().map(chat => [chat.sessionId, chat]));
      for (const turn of getActiveProviderInvocations(false, 'runtime')) {
        if (turn.provider !== 'codex' || !validId(turn.sessionId) || !validId(turn.employeeId) ||
            (turn.status !== 'active' && turn.status !== 'starting') || turn.pausedByUser ||
            turn.awaitingUserMessage || turn.hasPendingApproval || turn.prewarm) continue;
        const chat = { employeeId: turn.employeeId, sessionId: turn.sessionId, startedAt: turn.startTime };
        const threadId = inspect(chat)?.threadId;
        if (threadId) chats.set(chat.sessionId, { ...chat, threadId });
      }
      write([...chats.values()]);
    },
    start: () => schedule(2000),
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
