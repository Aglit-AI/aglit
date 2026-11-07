import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { container } from 'tsyringe';
import { validateCodexUserInputRequest, type CodexUserInputRequest, type CodexUserInputResponse } from '@aglit-ai/runtime-api/provider/codex-adapter';
import { writeSessionConfigFile } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { PendingApprovalEntry } from '../../runtime/desktop-approvals';
import type { FileStorageManager } from '../core/file-storage-manager';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';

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
  const entry: PendingApprovalEntry = {
    id: randomUUID(), employeeId: options.employeeId, sessionId: options.sessionId, sessionPath,
    toolName: 'request_user_input', presentation: {
      resolvedToolId: 'request_user_input', displayName: 'Your input', actionLabel: null, appIcon: null, appId: null,
    },
    arguments: options.request, userInputRequest: options.request,
    requestedAt: new Date().toISOString(), status: 'pending', pausedType: 'manual',
    message: options.request.questions.map(question => question.question).join('\n'),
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
    // The original pausedAction is the waiting authority; task catalogue reads
    // must not delay presenting or answering the native RPC.
    if (options.signal.aborted) throw new Error('Native question cancelled');
    approvals.registerUserInputRequest(entry);
    registered = Boolean(approvals.getPendingApproval(entry.id));
    if (!registered) throw new Error('Native question could not be registered');
    const resolution = await approvals.waitForApprovalResolution(entry.id, { abortSignal: options.signal });
    if (resolution.status !== 'approved' || !resolution.entry?.userInputAnswers)
      throw new Error('Native question cancelled');
    return { answers: resolution.entry.userInputAnswers };
  } finally {
    if (!registered) {
      await writeSessionConfigFile(filePath, {
        request: { toolName: entry.toolName, arguments: entry.arguments },
        response: { status: 'rejected', message: 'Original native question closed before presentation' },
        isError: false, metadata: { ...entry, status: 'rejected', isExecuting: false, resolvedAt: new Date().toISOString() },
      });
    }
    if (approvals.getPendingApproval(entry.id)?.status === 'pending') {
      approvals.consumePendingApproval(entry.id, { status: 'rejected', message: 'Original native question closed' });
    }
  }
}
