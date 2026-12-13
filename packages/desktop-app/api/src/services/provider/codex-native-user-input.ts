import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { container } from 'tsyringe';
import { codexUserInputHistory, validateCodexUserInputRequest, type CodexUserInputRequest, type CodexUserInputResponse } from '@aglit-ai/runtime-api/provider/codex-adapter';
import { appendSessionTimelineEntry } from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import { emitEventToSession } from '../chat/chat-orchestrator-service';
import { writeSessionConfigFile } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { PendingApprovalEntry } from '../../runtime/desktop-approvals';
import type { FileStorageManager } from '../core/file-storage-manager';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { isDesktopAppQuitting } from '../../utils/desktop-app-quitting';
import { taskSessionLifecycle } from '../task/task-session-lifecycle';
import { getLatestSessionResourceUri } from '../tool/session-resource-links';

const liveNativeQuestionSignals = new Map<string, AbortSignal>();

export type NativeQuestionRelease =
  | { released: true }
  | { released: false; reason: string; pendingApproval?: boolean };

const sameSessionPath = (left: string | undefined, right: string): boolean => {
  if (!left) return false;
  if (left === right) return true;
  try {
    return fs.realpathSync(left) === fs.realpathSync(right);
  } catch {
    return path.resolve(left) === path.resolve(right);
  }
};

/** Close the chat's single live native question so a teammate continuation can be read.
 * Every decline carries a reason; callers report it instead of claiming delivery. */
export async function releaseNativeQuestionForTaskContinuation(options: {
  employeeId: string;
  sessionId: string;
  sessionPath: string;
  canDeliver: () => boolean;
}): Promise<NativeQuestionRelease> {
  const declined = (reason: string, pendingApproval = false): NativeQuestionRelease => {
    try {
      fs.appendFileSync(path.join(options.sessionPath, 'provider-routing-debug.jsonl'), `${JSON.stringify({
        timestamp: new Date().toISOString(), event: 'native_question_release_declined', reason,
      })}\n`, 'utf8');
    } catch { /* diagnostics only */ }
    return { released: false, reason, ...(pendingApproval ? { pendingApproval } : {}) };
  };
  const { PausedToolService } = await import('../../runtime/desktop-approvals');
  const approvals = container.resolve(PausedToolService);
  await approvals.ensureStorageLoaded();
  if (!options.canDeliver()) return declined('the chat was stopped or paused');
  const pending = approvals.listPendingApprovalsForSession(options.sessionId);
  if (pending.length === 0) return declined('no pending question was found');
  if (pending.length > 1) return declined(`${pending.length} requests are pending`);
  const entry = pending[0];
  if (entry.employeeId !== options.employeeId || !sameSessionPath(entry.sessionPath, options.sessionPath))
    return declined('the pending question belongs to a different chat');
  if (entry.toolName !== 'request_user_input') {
    return declined('the pending request is a tool approval, not a question', true);
  }
  if (!approvals.hasExecutionOwner(entry.id)) return declined('the question has no live owner in this app');
  const signal = liveNativeQuestionSignals.get(entry.id);
  if (!signal) return declined('the question was not asked by this app process');
  if (signal.aborted) return declined('the question was already cancelled');
  const questions = entry.userInputRequest?.questions;
  const question = questions?.length === 1 ? questions[0] : undefined;
  if (!question) return declined('the question has more than one part');
  if (question.isSecret) return declined('the question asks for a secret');

  return approvals.consumePendingApproval(entry.id, {
    status: 'rejected',
    rejectionSource: { kind: 'system' },
    message: 'A teammate continuation is pending. This question was closed without a user answer.',
  })
    ? { released: true }
    : declined('the question was resolved concurrently');
}

/** Present the original native question; only its live RPC owns the answer waiter. */
export async function requestCodexUserInput(options: {
  employeeId: string; sessionId: string; request: CodexUserInputRequest; signal: AbortSignal;
}): Promise<CodexUserInputResponse> {
  if (options.signal.aborted) throw new Error('Native question cancelled');
  validateCodexUserInputRequest(options.request, { threadId: options.request.threadId, turnId: options.request.turnId });
  const { PausedToolService } = await import('../../runtime/desktop-approvals');
  const approvals = container.resolve(PausedToolService);
  await approvals.ensureStorageLoaded();
  const storage = container.resolve<FileStorageManager>('StorageManager');
  const sessionPath = resolveSessionPath(storage, { employeeId: options.employeeId, sessionId: options.sessionId });
  const questionText = options.request.questions.map(question => question.question).join('\n');
  const resourceUri = questionText.includes('/session-resources/')
    ? undefined : getLatestSessionResourceUri(options.employeeId, options.sessionId);
  const resource = resourceUri ? { uri: resourceUri, label: 'Open and take over' } : undefined;
  const recordHistory = (answers?: CodexUserInputResponse['answers'], author?: import('@aglit-ai/types/generated/runtime-api-types').MessageAuthor) => {
    const nativeHistory = codexUserInputHistory(options.request, answers, resource);
    const history = {
      ...nativeHistory,
      metadata: { ...nativeHistory.metadata, ...(answers && author ? { author } : {}) },
    };
    const entry = appendSessionTimelineEntry(sessionPath, { ...history, timestamp: new Date().toISOString() });
    // Deliver the persisted question/answer to mounted timelines immediately. A
    // history refresh alone can leave the resolved input card without its reply.
    emitEventToSession(options.sessionId, {
      type: 'message_added',
      message: {
        id: history.metadata.messageId, role: history.role, content: history.content,
        timestamp: entry.timestamp, messageType: 'message',
        metadata: { ...history.metadata, timelineSequence: entry.sequence },
      },
    });
    emitEventToSession(options.sessionId, {
      type: 'history_refresh', sessionId: options.sessionId, employeeId: options.employeeId,
    });
  };
  const entry: PendingApprovalEntry = {
    id: randomUUID(), employeeId: options.employeeId, sessionId: options.sessionId, sessionPath,
    toolName: 'request_user_input', presentation: {
      resolvedToolId: 'request_user_input', displayName: 'Your input', actionLabel: null, appIcon: null, appId: null,
    },
    arguments: options.request, userInputRequest: options.request,
    requestedAt: new Date().toISOString(), status: 'pending', pausedType: 'manual',
    message: questionText,
    ...(resource ? { approvalResource: resource } : {}),
    executionOwnerPid: process.pid,
  };
  const directory = path.join(sessionPath, 'tool-use');
  await fs.promises.mkdir(directory, { recursive: true });
  const filePath = path.join(directory, `${entry.requestedAt.replace(/[:.]/g, '-')}_${entry.id}.json`);
  await writeSessionConfigFile(filePath, {
    request: { toolName: entry.toolName, arguments: entry.arguments },
    response: { status: 'pending_approval', approvalRequired: true }, isError: false, metadata: entry,
  });
  let registered = false;
  try {
    await taskSessionLifecycle('input', {
      employeeId: options.employeeId, sessionId: options.sessionId,
      turnId: options.request.turnId, requestId: options.request.itemId, pending: true,
    });
    // The original pausedAction is the waiting authority; task catalogue reads
    // must not delay presenting or answering the native RPC.
    if (options.signal.aborted) throw new Error('Native question cancelled');
    recordHistory();
    approvals.registerUserInputRequest(entry);
    registered = Boolean(approvals.getPendingApproval(entry.id));
    if (!registered) throw new Error('Native question could not be registered');
    liveNativeQuestionSignals.set(entry.id, options.signal);
    // Notification delivery must not delay the original native answer waiter.
    void import('../agent/employee-management-service').then(({ EmployeeManagementService }) => {
      if (options.signal.aborted || !approvals.getPendingApproval(entry.id)) return;
      const question = options.request.questions.length === 1 ? options.request.questions[0] : undefined;
      const eligibleQuestion = question?.isSecret ? undefined : question;
      return container.resolve(EmployeeManagementService).sendTaskClarificationRequiredPushNotification(
        options.employeeId, '', options.sessionId, entry.message!, undefined, entry.id, 'question',
        eligibleQuestion?.id ?? null,
        eligibleQuestion?.options?.map(option => option.label)
      );
    }).catch(error => console.warn('[CodexUserInput] Failed to notify pending question:', error));
    const resolution = await approvals.waitForApprovalResolution(entry.id, { abortSignal: options.signal });
    if (resolution.status !== 'approved' || !resolution.entry?.userInputAnswers)
      throw new Error('Native question cancelled');
    recordHistory(resolution.entry.userInputAnswers, resolution.entry.userInputAuthor);
    return { answers: resolution.entry.userInputAnswers };
  } finally {
    liveNativeQuestionSignals.delete(entry.id);
    if (!registered) {
      await writeSessionConfigFile(filePath, {
        request: { toolName: entry.toolName, arguments: entry.arguments },
        response: { status: 'rejected', message: 'Original native question closed before presentation' },
        isError: false, metadata: { ...entry, status: 'rejected', isExecuting: false, resolvedAt: new Date().toISOString() },
      });
    }
    const pending = approvals.getPendingApproval(entry.id)?.status === 'pending';
    const interruptedQuestion = registered && pending && isDesktopAppQuitting();
    if (pending) {
      approvals.consumePendingApproval(entry.id, { status: 'rejected', message: interruptedQuestion
        ? 'Desktop restarted while waiting for your input. Continue in the original chat when ready.'
        : 'Original native question closed' });
    }
    // The RPC cannot survive its process. A shutdown is not a human answer:
    // the next explicit chat turn supersedes this durable input handoff.
    if (!interruptedQuestion) await taskSessionLifecycle('input', {
      employeeId: options.employeeId, sessionId: options.sessionId,
      turnId: options.request.turnId, requestId: options.request.itemId, pending: false,
    });
  }
}
