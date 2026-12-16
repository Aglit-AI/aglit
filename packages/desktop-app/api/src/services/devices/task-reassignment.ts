import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { container } from 'tsyringe';
import { checkCodexHistoryTransfer, exportCodexHistory } from '@aglit-ai/runtime-api/provider/codex-history-transfer';
import { assertCanonicalChatScope } from '@aglit-ai/runtime-api/node/conversations/canonical-chat-scope';
import { getLocalSessionDeviceId, patchSessionConfigFile } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { FileStorageManager } from '../core/file-storage-manager';
import { EmployeeManagementService } from '../agent/employee-management-service';
import { TaskService } from '../task/task-service';
import { describeReassignmentFailure } from './task-reassignment-receiver';
import { TaskExecutionService } from '../task/task-execution-service';
import { getTaskDefinitionEmployeeId } from '../task/task-definition-contract';
import { explicitTaskReassignment } from '../tool/first-party-providers/system/tools/task-action-authorization';
import { DurableTaskRuntimeStore } from '../../runtime/desktop-task-runtime';
import { PausedToolService } from '../../runtime/desktop-approvals';
import {
  emitEventToSession,
  getResidentProviderInvocations,
  hasProviderInvocationOwnerForSession,
  isRequestFromOutsideSession,
  pruneReusedInMemoryProviderPidsForSession,
  releaseProviderInvocationsForSession,
  setActiveSessionsChangeCallback,
} from '../chat/chat-orchestrator-service';
import { currentModelOwner } from '../provider/user-model-connections';
import { prepareNativeSessionHistory } from '../provider/codex-session-history';
import { readClaudeSessionId } from '../provider/claude-code-invocation';
import { exportClaudeConversation } from './task-reassignment-claude';
import { replaceJsonFileDurably } from '@aglit-ai/runtime-api/node/approvals/native-mcp-durable-json';
import { requestPrivateDevice } from '../provider/remote-model-connection-client';
import { privateAccountDeviceChannel } from '../remote/private-account-device-channel';
import { wakeHeldHandoffMessages } from './task-handoff-message-forward';
import type { CallToolResult } from '@aglit-ai/types';
import { privateEmployeeRoster, executePrivateEmployeeTool, type PrivateEmployee } from './private-employee-tools';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { readTaskReassignment, writeTaskReassignment, taskReassignmentPath, readTaskReassignmentConfig, taskReassignmentActivity, readReassignmentModel, readReassignmentSourceModel, type TaskReassignment,
  SINGLE_STAGE_BYTES, STAGE_PART_BYTES, MAX_CHUNKED_SNAPSHOT_BYTES, updateTaskReassignmentSettlement, getTaskReassignmentHistory } from './task-reassignment-state';

import { requireReassignmentProject, REASSIGNMENT_PROJECT_NOT_READY } from './task-reassignment-project';

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
async function saveState(storage: FileStorageManager, value: TaskReassignment) {
  await writeTaskReassignment(storage.userDataPath, value);
  await container.resolve(TaskService).recordTaskReassignment(value.taskId, {
    requestId: value.requestId, status: value.status, destination: value.destination,
  });
}
const inFlight = new Map<string, Promise<void>>();
const admissions = new Map<string, Promise<unknown>>();
const RETRY_BASE_MS = 30_000, RETRY_MAX_MS = 15 * 60_000;
type TrackedReassignment = TaskReassignment & { failures?: number };
const retryDelay = (failures: number) => Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, failures - 1));
const receipt = (value: TaskReassignment) => ({
  action: 'reassign_task', request_id: value.requestId, task_id: value.taskId, status: value.status,
  destination: { employee_id: value.destination.employeeId, device_id: value.destination.deviceId,
    session_id: value.destination.sessionId },
  advisory: value.error ?? (value.status === 'completed' ? 'Task ownership and future references now follow the receiving employee.'
    : 'Durable transfer pending. The original execution is fenced. Reuse request_id to inspect this transfer.'),
});
async function exchange(storage: FileStorageManager, value: TaskReassignment,
  operation: 'preflight' | 'stage' | 'stage_part' | 'activate' | 'status' | 'abandon', extra: Record<string, unknown> = {},
  timeoutMs = 90000) {
  const response = await requestPrivateDevice(privateAccountDeviceChannel(storage, {
    device_id: value.destination.deviceId, identity_fingerprint: value.fingerprint,
  }), 'exchangeTaskReassignment', {
    version: 1, operation, request_id: value.requestId, task_id: value.taskId,
    employee_id: value.destination.employeeId,
    ...(value.project && operation !== 'status' ? { project: value.project } : {}), ...extra,
  }, AbortSignal.timeout(timeoutMs));
  if (!response.ok) {
    const result = await response.json().catch(() => null) as {
      code?: unknown; error?: unknown; reason?: unknown;
    } | null;
    const prefix = 'Destination reassignment ' + operation + ' failed (HTTP ' + response.status + ')';
    if (value.project && response.status === 409 && result?.code === REASSIGNMENT_PROJECT_NOT_READY)
      throw Error(prefix + '. Check Sync on the destination and confirm the registered project is Current before retrying this reassignment.');
    if (value.project && operation === 'preflight' && response.status === 400)
      throw Error(prefix + '. The destination does not support this synced project reassignment.');
    if (response.status === 409 && result?.code === 'TASK_REASSIGNMENT_CONFLICT') {
      const reasons: Record<string, string> = {
        capacity: 'Destination computer resource readiness is unavailable.',
        task_identity: 'Destination task identity conflicts with this reassignment.',
        state: 'Destination transfer state conflicts with this reassignment.',
      };
      const reason = typeof result.reason === 'string' && Object.hasOwn(reasons, result.reason)
        ? reasons[result.reason] : undefined;
      if (reason) throw Error(prefix + '. ' + reason);
    }
    // Remote descriptions may contain private paths or account details. Keep
    // only bounded machine identifiers, and retain sanitized access denials.
    const candidate = result?.code ?? result?.error;
    const code = response.status !== 401 && response.status !== 403 &&
      typeof candidate === 'string' && /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(candidate)
      ? candidate : undefined;
    throw Error(prefix + (code ? ' [' + code + ']' : ''));
  }
  const result = await response.json() as Record<string, unknown>;
  if (result.request_id !== value.requestId || result.task_id !== value.taskId ||
      result.employee_id !== value.destination.employeeId || result.device_id !== value.destination.deviceId ||
      result.session_id !== value.destination.sessionId) throw Error('Destination reassignment identity changed');
  return result;
}
async function assertSource(storage: FileStorageManager, value: TaskReassignment) {
  const owner = await currentModelOwner(storage);
  const employee = await container.resolve(EmployeeManagementService).getInstalledEmployee();
  if (owner.ownerId !== value.ownerId || owner.sessionId !== value.ownerSessionId ||
      employee.id !== value.sourceEmployeeId || getLocalSessionDeviceId() !== value.sourceDeviceId)
    throw Error('Original reassignment account or device changed');
}
async function assertNoPendingApprovals(sessionId: string, employeeId: string) {
  const paused = container.resolve(PausedToolService);
  await paused.ensureStorageLoaded();
  if ((await paused.rehydratePendingApprovalsForSession(sessionId, employeeId)).length)
    throw Error('Resolve the original pending tool approvals before reassigning this task. Approval grants cannot move between computers.');
}
const chatAdoptions = new Map<string, Promise<string>>();
const readSessionTaskId = (file: string): string => {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'))?.taskId;
    return typeof value === 'string' ? value.trim() : '';
  } catch { return ''; }
};
/** A plain chat has no task record. It becomes a paused p1_chat task bound to the
 * same session, so the existing transfer moves its full history and todos. */
async function adoptChatForReassignment(sessionId: string, context: ToolExecutionContext & { employeeId: string; sessionId: string }) {
  if (sessionId !== context.sessionId) throw Error('Reassign a chat from inside that chat');
  const storage = container.resolve(FileStorageManager), tasks = container.resolve(TaskService);
  assertCanonicalChatScope({ userDataPath: storage.userDataPath, sessionId,
    authorizedEmployeeId: context.employeeId, requirePersistedScope: true });
  const key = storage.userDataPath + ':' + sessionId;
  const pending = chatAdoptions.get(key);
  if (pending) return pending;
  const adopt = (async () => {
    const configFiles = [path.join(storage.userDataPath, 'sessions', sessionId),
      resolveSessionPath(storage, { employeeId: context.employeeId, sessionId })]
      .map(directory => path.join(directory, 'session-config.json'));
    const bound = configFiles.map(readSessionTaskId).find(Boolean);
    if (bound) return bound;
    const open = (await tasks.listTasks({ includeLatestRuns: false, includeSessionMetadata: false }))
      .find(candidate => candidate.chatSessionId === sessionId && candidate.status !== 'completed');
    if (open) return open.id;
    let title = '';
    for (const file of configFiles) {
      try {
        const value = JSON.parse(fs.readFileSync(file, 'utf8'))?.title;
        if (!title && typeof value === 'string') title = value.trim();
      } catch { /* missing config */ }
    }
    const task = await tasks.createTask({
      name: title || 'Reassigned chat',
      description: 'A chat handed to another employee. Continue its remaining work.',
      status: 'paused', trigger: [], chatSessionId: sessionId,
      sequence: { tool: { id: randomUUID(), type: 'call-tool', label: 'Continue chat',
        config: { toolId: 'p1_chat', employeeId: context.employeeId,
          arguments: { action: 'send_message', message: 'Continue this chat\u2019s remaining work.', session_id: sessionId },
          metadata: { taskExecution: { autoApproveTools: false } } } } },
    } as never);
    for (const file of configFiles) await patchSessionConfigFile(file, () => ({ taskId: task.id }));
    return task.id;
  })().finally(() => chatAdoptions.delete(key));
  chatAdoptions.set(key, adopt);
  return adopt;
}
const returnedRequestsDirectory = (root: string) => path.join(root, 'task-reassignments', 'returned');
const returnedRequestPath = (root: string, requestId: string) => {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(requestId)) throw Error('Invalid reassignment identity');
  return path.join(returnedRequestsDirectory(root), requestId);
};
/** The UI matches this text to start the next attempt under a new request id. */
export const RETURNED_REQUEST_MESSAGE = 'This reassignment returned to the original chat. Reassign again to start a new transfer.';
function returnedReason(file: string, taskId: string): string {
  // Older versions left an empty marker. Never disclose another task's failure.
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || !stat.size || stat.size > 4096 || fs.realpathSync(file) !== file) return '';
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved.taskId === taskId && typeof saved.reason === 'string') return saved.reason + ' ';
  } catch { /* A missing detail must not make the request reusable. */ }
  return '';
}
export async function reassignEmployeeTask(args: Record<string, unknown>, context?: ToolExecutionContext & { [explicitTaskReassignment]?: boolean }) {
  if (!context?.employeeId || !context.sessionId || context.employeeTaskDelegation)
    throw Error('An original employee session is required for task reassignment');
  if (Boolean(args.task_id) === Boolean(args.session_id))
    throw Error('Give either task_id or session_id to reassign');
  if (typeof args.session_id === 'string')
    args = { ...args, task_id: await adoptChatForReassignment(args.session_id,
      context as ToolExecutionContext & { employeeId: string; sessionId: string }), session_id: undefined };
  const storage = container.resolve(FileStorageManager), tasks = container.resolve(TaskService);
  const task = await tasks.getTaskForExecution(args.task_id as string);
  if (!task || getTaskDefinitionEmployeeId(task) !== context.employeeId ||
      task.delegatedExecution?.role === 'manager') throw Error('Only the original local task owner can reassign this task');
  const key = storage.userDataPath + ':' + task.id;
  const pending = admissions.get(key);
  if (pending) { await pending; return reassignEmployeeTask(args, context); }
  const admit = async () => {
    const modelSettings = readReassignmentModel(args.model, args.reasoning_effort);
    const previous = readTaskReassignment(storage.userDataPath, task.id, true);
    if (previous) {
      if (previous.returning || previous.resumeRunId) throw Error('The original task is resuming on this computer.');
      if (previous.requestId !== args.request_id || previous.destination.employeeId !== args.employee_id)
        throw Error('This task already has a reassignment. Reuse its original request_id and destination.');
      if (modelSettings && JSON.stringify(previous.modelSettings) !== JSON.stringify(modelSettings))
        throw Error('The model settings for this reassignment are already fixed.');
      if (previous.status === 'pending' && (context[explicitTaskReassignment] === true ||
          isRequestFromOutsideSession(previous.sourceSessionId, context)) &&
          hasProviderInvocationOwnerForSession(previous.sourceSessionId)) {
        await assertSource(storage, previous);
        await assertNoPendingApprovals(previous.sourceSessionId, previous.sourceEmployeeId);
        await releaseProviderInvocationsForSession(previous.sourceSessionId, {
          reason: 'Task reassignment retry', pausedByUser: true,
        });
      }
      void advanceTaskReassignment(storage, previous).catch(() => undefined);
      return receipt(previous);
    }
    const returned = returnedRequestPath(storage.userDataPath, args.request_id as string);
    if (fs.existsSync(returned)) throw Error(returnedReason(returned, task.id) + RETURNED_REQUEST_MESSAGE);
    if (task.kind === 'project' || task.status === 'completed' || task.isSystemTask ||
        task.sequence?.tool?.config?.toolId !== 'p1_chat')
      throw Error('Only unfinished employee chat tasks can be reassigned');
    if ((await tasks.getIncompleteDependencyIds(task)).length)
      throw Error('Resolve this task’s original dependencies before moving its execution to another computer');
    const employee = await container.resolve(EmployeeManagementService).getInstalledEmployee();
    if (employee.id !== context.employeeId) throw Error('Original installed task owner required');
    const roster = await privateEmployeeRoster(storage, context);
    const matches = roster.employees.filter(entry => entry.employeeId === args.employee_id && !entry.local);
    if (matches.length !== 1 || !matches[0].fingerprint) throw Error('One available enrolled destination computer is required');
    const runs = await tasks.listTaskRuns(task.id);
    const runSessionId = runs[0]?.chatSessionId;
    const sourceSessionId = task.reassignmentOrigin && task.chatSessionId
      ? task.chatSessionId
      : typeof runSessionId === 'string' && runSessionId.trim() ? runSessionId : task.chatSessionId;
    if (!sourceSessionId) throw Error('Persisted original task chat required');
    assertCanonicalChatScope({ userDataPath: storage.userDataPath, sessionId: sourceSessionId,
      authorizedEmployeeId: context.employeeId, requiredTaskId: task.id, requirePersistedScope: true });
    const related = await tasks.listTasks({ includeLatestRuns: false, includeSessionMetadata: false });
    if (related.some(candidate => candidate.id !== task.id && candidate.status !== 'completed' &&
        candidate.chatSessionId === sourceSessionId))
      throw Error('Another unfinished task shares this chat; preserve its owner before reassigning');
    await assertNoPendingApprovals(sourceSessionId, context.employeeId);
    const sourcePath = resolveSessionPath(storage, { employeeId: context.employeeId, sessionId: sourceSessionId });
    const claudeSessionId = readClaudeSessionId(sourcePath);
    const native = claudeSessionId ? undefined : await prepareNativeSessionHistory(storage, context.employeeId, sourceSessionId);
    if (claudeSessionId) exportClaudeConversation(sourcePath, claudeSessionId, true);
    else if (!native?.binding) throw Error('Save the original Codex or Claude conversation before reassigning this task.');
    // A chat with a real project folder never hands off without its synced project:
    // this throws before the destination is contacted or the source is paused.
    const project = await requireReassignmentProject(storage, context.employeeId, sourcePath);
    const owner = await currentModelOwner(storage);
    const value: TaskReassignment = { version: 1, requestId: args.request_id as string, taskId: task.id, ticketId: task.ticketId,
      sourceEmployeeId: context.employeeId, sourceDeviceId: getLocalSessionDeviceId(), sourceSessionId,
      ownerId: owner.ownerId, ownerSessionId: owner.sessionId,
      destination: { employeeId: matches[0].employeeId, deviceId: matches[0].deviceId, sessionId: args.request_id as string },
      sourceName: roster.employees.find(entry => entry.local)?.name,
      destinationName: matches[0].name,
      fingerprint: matches[0].fingerprint, reason: args.reason as string, status: 'pending',
      originalStatus: task.status, originalWaitingReason: task.waitingReason ?? undefined,
      ...(claudeSessionId ? { claudeSessionId } : {}),
      startedAt: Date.now(), updatedAt: Date.now(), ...(project ? { project } : {}),
      ...(modelSettings ? { modelSettings } : {}) };
    // Unsupported/old/offline destinations fail before touching the source.
    const ready = await exchange(storage, value, 'preflight');
    if (ready.status !== 'ready') throw Error('Destination is not ready for reassignment');
    if (claudeSessionId && ready.claude_conversation_supported !== true)
      throw Error('Update the receiving computer before moving a Claude conversation. The task is still here.');
    if (modelSettings && ready.model_settings_supported !== true)
      throw Error('The destination does not support reassignment with model and effort overrides.');
    if (ready.text_history_supported === true) value.historyText = true;
    if (ready.chunked_stage_supported === true) value.chunkedStage = true;
    await assertSource(storage, value);
    if (native?.binding) await checkCodexHistoryTransfer(native.scope, native.binding);
    await assertNoPendingApprovals(sourceSessionId, context.employeeId);
    // Persist the fence before pausing, so another direct chat or scheduler launch
    // cannot race the transfer. A restart recovers this same durable intent.
    await saveState(storage, value);
    await container.resolve(TaskExecutionService).pauseTaskRunForProviderRelease(sourceSessionId, 'Reassigning task: ' + value.reason);
    await tasks.updateTask(task.id, { status: 'paused', nextRunAt: null, waitingReason: 'Reassigning task: ' + value.reason });
    // A person reassigning from the chat UI is not this turn's own tool call, so
    // stop the running turn now instead of waiting for it to finish by itself.
    await releaseProviderInvocationsForSession(sourceSessionId, {
      reason: 'Task reassignment', pausedByUser: context[explicitTaskReassignment] === true ||
        isRequestFromOutsideSession(sourceSessionId, context),
    });
    // A self-handoff must let this exact native tool response finish before its
    // original writer exits. Recovery observes that release; it never forks live bytes.
    void advanceTaskReassignment(storage, value).catch(() => undefined);
    return receipt(value);
  };
  const work = admit(); admissions.set(key, work);
  try { return await work; } finally { if (admissions.get(key) === work) admissions.delete(key); }
}
// The native tool response must be persisted before taking a snapshot. Wake
// this request when its last writer exits, even if it exits during saveState.
// The scheduler still handles a crash, a different generation or a missed event.
function wakeAfterRelease(storage: FileStorageManager, value: TaskReassignment) {
  const key = storage.userDataPath + ':' + value.taskId;
  const pending = inFlight.get(key);
  if (!pending) return;
  let done = false;
  const check = () => {
    if (done || hasProviderInvocationOwnerForSession(value.sourceSessionId)) return;
    dispose();
    void pending.then(async () => {
      const saved: TrackedReassignment | null = readTaskReassignment(storage.userDataPath, value.taskId, true);
      if (saved?.requestId !== value.requestId || saved.status !== 'pending' ||
          saved.returning || saved.resumeRunId || saved.failures) return;
      await advanceTaskReassignment(storage, saved);
    }).catch(error => console.warn('[TaskReassignment] Release reconciliation failed', describeReassignmentFailure(error)));
  };
  const unsubscribe = setActiveSessionsChangeCallback(reason => {
    if (reason === 'session-end') queueMicrotask(check);
  });
  const dispose = () => {
    done = true;
    clearTimeout(expiry);
    unsubscribe();
  };
  // Catch a release written by a different runtime that emitted no local event.
  const expiry = setTimeout(() => { check(); if (!done) dispose(); }, RETRY_BASE_MS);
  expiry.unref();
  check();
}
export function advanceTaskReassignment(storage: FileStorageManager, value: TaskReassignment): Promise<void> {
  const key = storage.userDataPath + ':' + value.taskId;
  const pending = inFlight.get(key); if (pending) return pending;
  const work = (async () => {
    let current: TrackedReassignment | null = readTaskReassignment(storage.userDataPath, value.taskId, true);
    if (!current || current.status === 'completed') return;
    const failedBeforeCommit = !current.returning && current.status !== 'committed' && Boolean(current.failures);
    // Only a clean wait for source release may finish early. Never bypass
    // transfer failure backoff, return processing or another request's fence.
    if (current.requestId !== value.requestId) return;
    if ((current.retryAt ?? 0) > Date.now() &&
        (current.status !== 'pending' || current.failures || current.returning || current.resumeRunId ||
         hasProviderInvocationOwnerForSession(current.sourceSessionId))) return;
    try {
      await assertSource(storage, current);
      if (current.returning || current.resumeRunId || failedBeforeCommit) {
        await returnTaskReassignmentToSource(storage, current);
        return;
      }
      await assertNoPendingApprovals(current.sourceSessionId, current.sourceEmployeeId);
      if (hasProviderInvocationOwnerForSession(current.sourceSessionId)) {
        if (current.status === 'pending') {
          // Recover a crash between the durable fence and the initial release.
          // Deferred release lets an in-flight native tool response finish safely.
          await container.resolve(TaskExecutionService).pauseTaskRunForProviderRelease(current.sourceSessionId, 'Task reassignment recovery');
          // A deferred release waits for the native turn to exit. A warm Codex parked
          // between turns (awaiting a user message, no approval) never exits by itself,
          // so the transfer stayed "waiting for the running turn" forever. Nothing is in
          // flight there: stop it now, as the return path retires the same idle owner.
          const residents = getResidentProviderInvocations().filter(invocation =>
            invocation.sessionId === current!.sourceSessionId);
          const idle = residents.length > 0 && residents.every(invocation => invocation.provider === 'codex' &&
            invocation.awaitingUserMessage === true && !invocation.hasPendingApproval);
          await releaseProviderInvocationsForSession(current.sourceSessionId, {
            reason: 'Task reassignment recovery', pausedByUser: false, stopNow: idle,
          });
          // Say why nothing moved yet instead of staying silently pending.
          if (!current.error) {
            current = { ...current, updatedAt: Date.now(), retryAt: Date.now() + RETRY_BASE_MS,
              error: 'Waiting for the original chat to release its running turn before transferring' };
            await saveState(storage, current);
          }
          wakeAfterRelease(storage, current);
        }
        return;
      }
      const tasks = container.resolve(TaskService);
      const task = await tasks.getTaskForExecution(current.taskId);
      if (!task || getTaskDefinitionEmployeeId(task) !== current.sourceEmployeeId) throw Error('Original task ownership changed');
      if (current.status === 'pending') {
        const snapshotFile = taskReassignmentPath(storage.userDataPath, current.taskId) + '.snapshot.gz';
        let bytes: Buffer;
        if (fs.existsSync(snapshotFile)) {
          const stat = fs.lstatSync(snapshotFile);
          if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_CHUNKED_SNAPSHOT_BYTES || fs.realpathSync(snapshotFile) !== snapshotFile)
            throw Error('Invalid immutable task snapshot');
          bytes = fs.readFileSync(snapshotFile);
          if (current.snapshotSha256 && digest(bytes) !== current.snapshotSha256) throw Error('Immutable task snapshot changed');
        } else {
          if (current.snapshotSha256) throw Error('Persisted immutable task snapshot is unavailable');
        const source = resolveSessionPath(storage, { employeeId: current.sourceEmployeeId, sessionId: current.sourceSessionId });
        let history;
        if (current.claudeSessionId) {
          history = exportClaudeConversation(source, current.claudeSessionId, current.historyText === true);
        } else {
          const native = await prepareNativeSessionHistory(storage, current.sourceEmployeeId, current.sourceSessionId);
          if (!native.binding) throw Error('Original persisted Codex history is unavailable; source remains preserved.');
          history = await exportCodexHistory(native.scope, native.binding, { text: current.historyText === true });
        }
        let todos: unknown = null;
        const todoPath = path.join(source, 'todo-list.json');
        try {
          const stat = fs.lstatSync(todoPath);
          if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4 * 1024 * 1024) throw Error('Invalid task todo snapshot');
          todos = JSON.parse(fs.readFileSync(todoPath, 'utf8'));
        } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        const sourceConfig = readTaskReassignmentConfig(source);
        const earlierHandoffs = getTaskReassignmentHistory(sourceConfig, {
          employeeId: current.sourceEmployeeId, deviceId: current.sourceDeviceId,
          sessionId: current.sourceSessionId, name: current.sourceName,
        }, task.createdAt);
        // A chat waiting for review is handed over to continue its work: the receiver accepts
        // only draft, active or paused and starts a run only for active, so it refused these.
        const handedStatus = current.originalStatus === 'ready_for_review' ? 'active' : current.originalStatus;
        bytes = gzipSync(Buffer.from(JSON.stringify({ version: 1, requestId: current.requestId,
          task: { ...task, status: handedStatus }, sourceEmployeeId: current.sourceEmployeeId,
          sourceSessionId: current.sourceSessionId, reason: current.reason, history, todos,
          ...(current.claudeSessionId ? { importedClaudeConversation: true } : {}),
          ...(current.project ? { project: current.project } : {}),
          reassignmentHistory: [...earlierHandoffs, taskReassignmentActivity(current, Date.now(), readReassignmentSourceModel(source))],
          ...(sourceConfig.useModelProxy === undefined ? {} : { useModelProxy: sourceConfig.useModelProxy }),
          ...(current.modelSettings ? { modelSettings: current.modelSettings } : {}),
        })));
        const limit = current.chunkedStage ? MAX_CHUNKED_SNAPSHOT_BYTES : SINGLE_STAGE_BYTES;
        if (bytes.length > limit) throw Error('Full task history (' + Math.round(bytes.length / 1048576) +
          ' MiB compressed) exceeds the ' + limit / 1048576 + ' MiB transfer size' + (current.chunkedStage ? '' :
          '. Update the receiving app to accept larger histories') + '. Continue in the original chat.');
        const descriptor = fs.openSync(snapshotFile, 'wx', 0o600);
        try { fs.writeFileSync(descriptor, bytes); fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
        }
        current = { ...current, snapshotSha256: digest(bytes) };
        await saveState(storage, current);
        await assertSource(storage, current);
        // The receiver imports and natively indexes the whole history before replying, so a
        // fixed 90 s budget aborted long chats on slower teammates. Scale with the snapshot,
        // up to the private device channel's own 5 minute request lifetime.
        let staged: Record<string, unknown>;
        if (current.chunkedStage && bytes.length > STAGE_PART_BYTES) {
          // Large histories travel as bounded, individually verified parts so no single
          // encrypted request approaches the channel's size or lifetime limits. The
          // receiver reassembles and checks the whole-snapshot digest before importing.
          const partCount = Math.ceil(bytes.length / STAGE_PART_BYTES);
          for (let index = 0; index < partCount; index += 1) {
            const part = bytes.subarray(index * STAGE_PART_BYTES, (index + 1) * STAGE_PART_BYTES);
            const stored = await exchange(storage, current, 'stage_part', { bundle: part.toString('base64'),
              sha256: digest(part), part_index: index, part_count: partCount }, 120_000);
            if (stored.status === 'staged' || stored.status === 'activated') break;
            if (stored.status !== 'ready') throw Error('Destination did not persist task snapshot part ' + (index + 1) + ' of ' + partCount);
          }
          staged = await exchange(storage, current, 'stage', { sha256: digest(bytes), part_count: partCount }, 5 * 60_000);
        } else {
          staged = await exchange(storage, current, 'stage', { bundle: bytes.toString('base64'), sha256: digest(bytes) },
            Math.min(5 * 60_000, 120_000 + Math.ceil(bytes.length / 1048576) * 30_000));
        }
        if (staged.status !== 'staged' && staged.status !== 'activated') throw Error('Destination did not persist the complete task snapshot');
        current = { ...current, status: 'staged', updatedAt: Date.now(), error: undefined, failures: undefined } as TrackedReassignment;
        await saveState(storage, current);
      }
      if (current.status === 'staged') {
        // This is the ownership cutover. The receiver has already verified its
        // native fork. Old links now point there; source execution stays fenced.
        current = { ...current, status: 'committed', updatedAt: Date.now() };
        await saveState(storage, current);
      }
      if (current.status === 'committed') {
        const activated = await exchange(storage, current, 'activate');
        if (activated.status !== 'activated') throw Error('Destination activation is not yet confirmed');
        current = { ...current, status: 'completed', updatedAt: Date.now(), retryAt: undefined, error: undefined };
        await saveState(storage, current);
        emitEventToSession(current.sourceSessionId, { type: 'history_refresh' }, current.sourceEmployeeId);
        wakeHeldHandoffMessages(current.sourceSessionId);
        const snapshotFile = taskReassignmentPath(storage.userDataPath, current.taskId) + '.snapshot.gz';
        if (fs.existsSync(snapshotFile) && fs.realpathSync(snapshotFile) === snapshotFile &&
            fs.lstatSync(snapshotFile).isFile() && digest(fs.readFileSync(snapshotFile)) === current.snapshotSha256)
          fs.unlinkSync(snapshotFile);
      }
    } catch (error) {
      // Re-read the durable state. A write may have succeeded before its projection failed.
      const saved: TrackedReassignment | null = readTaskReassignment(storage.userDataPath, value.taskId, true);
      // The record (and its error) is deleted once a failed transfer returns: keep the reason in the log.
      console.warn('[TaskReassignment] Transfer attempt failed for', value.requestId + ':', describeReassignmentFailure(error));
      if (!saved || saved.status === 'completed') throw error;
      const failures = (saved.failures ?? 0) + 1;
      const failed: TrackedReassignment = {
        ...saved, startedAt: saved.startedAt ?? saved.updatedAt, updatedAt: Date.now(),
        retryAt: Date.now() + retryDelay(failures), failures,
        error: saved.returning || saved.resumeRunId ? saved.error
          : error instanceof Error ? error.message : 'Task reassignment failed',
      };
      // Return a failed transfer to its original owner now. A committed transfer
      // with unknown activation retains its fence until the destination answers.
      await writeTaskReassignment(storage.userDataPath, failed);
      if (!failed.returning && !failed.resumeRunId && await returnTaskReassignmentToSource(storage, failed)) return;
      throw error;
    }
  })().finally(() => { if (inFlight.get(key) === work) inFlight.delete(key); });
  inFlight.set(key, work); return work;
}
const lastRecoveryFile = new Map<string, string>();

/** Existing scheduler supervision recovers intents; no extra daemon or timer. */
export async function recoverTaskReassignments(storage: FileStorageManager): Promise<void> {
  const directory = path.join(storage.userDataPath, 'task-reassignments', 'outgoing');
  let files: string[];
  try { files = fs.readdirSync(directory); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; throw e; }
  const receipts = files.filter(file => /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}\.json$/.test(file)).sort();
  const previous = lastRecoveryFile.get(directory);
  const next = previous === undefined ? 0 : receipts.findIndex(file => file > previous);
  const start = next < 0 ? 0 : next;
  for (let offset = 0; offset < Math.min(500, receipts.length); offset++) {
    const file = receipts[(start + offset) % receipts.length];
    // Keep the next scan moving even when this transfer is still releasing,
    // its peer fails or the per-pass scan limit is reached.
    lastRecoveryFile.set(directory, file);
    const taskId = file.slice(0, -5);
    if (inFlight.has(storage.userDataPath + ':' + taskId)) continue;
    const value: TrackedReassignment | null = readTaskReassignment(storage.userDataPath, taskId, true);
    if (!value) continue;
    if (value.status !== 'completed') {
      if ((value.retryAt ?? 0) > Date.now()) continue;
      await advanceTaskReassignment(storage, value).catch(() => undefined);
      return; // Bound recovery to one transfer per scheduler pass.
    }
    if (value.sourceSettledAt || (value.settleCheckAt ?? 0) > Date.now()) continue;
    if (await updateTaskReassignmentSettlement(storage.userDataPath, value, {
      settleCheckAt: Date.now() + SETTLE_CHECK_INTERVAL_MS,
    })) await settleReassignedSourceTask(storage, value).catch(() => undefined);
    return;
  }
}

const SETTLE_CHECK_INTERVAL_MS = 10 * 60 * 1000;
const RESOLUTIONS = new Set(['completed', 'cancelled', 'duplicate', 'wont_do', 'not_reproducible', 'merged', 'other']);
type ForwardedTask = { status?: unknown; resolution?: unknown; resolutionNote?: unknown };
const destinationEmployee = (value: TaskReassignment): PrivateEmployee => ({
  employeeId: value.destination.employeeId, deviceId: value.destination.deviceId,
  fingerprint: value.fingerprint, name: value.destinationName ?? 'Receiving employee', local: false,
});
const destinationLabel = (value: TaskReassignment) => value.destinationName ?? 'the receiving employee';
const resultError = (result: CallToolResult) => typeof result._meta?.error === 'string' ? result._meta.error
  : result.content?.[0]?.type === 'text' ? result.content[0].text : '';

/** Close the fenced source record. It never runs again; the receiver owns its outcome. */
async function resolveSourceRecord(storage: FileStorageManager, value: TaskReassignment,
  resolution: unknown, note: string) {
  const tasks = container.resolve(TaskService);
  const source = await tasks.getTaskForLifecycle(value.taskId);
  if (readTaskReassignment(storage.userDataPath, value.taskId)?.requestId !== value.requestId ||
      (source?.reassignmentOrigin && source.chatSessionId !== value.sourceSessionId)) return;
  if (source && source.status !== 'completed' && source.status !== 'cancelled') {
    await tasks.updateTask(value.taskId, { status: 'completed', nextRunAt: null,
      resolution: typeof resolution === 'string' && RESOLUTIONS.has(resolution) ? resolution : 'completed',
      resolutionNote: note.slice(0, 2000) } as Parameters<TaskService['updateTask']>[1], undefined,
      { expectedChatSessionId: source.chatSessionId });
  }
  await updateTaskReassignmentSettlement(storage.userDataPath, value, { sourceSettledAt: Date.now() });
}

/** Mirror the receiving task's terminal state onto the original record. */
export async function settleReassignedSourceTask(storage: FileStorageManager, value: TaskReassignment): Promise<boolean> {
  const source = await container.resolve(TaskService).getTaskForLifecycle(value.taskId);
  if (!source || source.status === 'completed' || source.status === 'cancelled') {
    await resolveSourceRecord(storage, value, undefined, '');
    return true;
  }
  const result = await executePrivateEmployeeTool(storage, destinationEmployee(value), 'p1_task', {
    action: 'get', taskId: value.taskId,
    x_aglit_ai_tool_reason: 'Mirror a reassigned task outcome onto its original record',
  }, { id: randomUUID(), abortSignal: AbortSignal.timeout(30000) });
  const task = (result.isError ? undefined : result._meta?.result?.task) as ForwardedTask | undefined;
  if (task?.status !== 'completed' && task?.status !== 'cancelled') return false;
  await resolveSourceRecord(storage, value, task.status === 'cancelled' ? 'cancelled' : task.resolution, typeof task.resolutionNote === 'string' &&
    task.resolutionNote.trim() ? task.resolutionNote : 'Resolved by ' + destinationLabel(value) + ' after reassignment.');
  return true;
}

/** Task operations on a moved task go to the receiving employee named by the
 * transfer journal. SDK and CLI callers need no chat session for this. */
export async function forwardReassignedTaskOperation(storage: FileStorageManager, taskId: string,
  args: Record<string, unknown>, context?: ToolExecutionContext): Promise<CallToolResult> {
  const value = readTaskReassignment(storage.userDataPath, taskId);
  if (!value || (value.status !== 'committed' && value.status !== 'completed'))
    throw Error('Task reassignment changed; retry this operation');
  const resolves = args.action === 'update' && (args.status === 'completed' ||
    (args.resolution !== undefined && args.resolution !== null));
  const forwarded = Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'employee_id'));
  const result = await executePrivateEmployeeTool(storage, destinationEmployee(value), 'p1_task', forwarded, context ?? { id: randomUUID() });
  const meta = { remoteEmployeeId: value.destination.employeeId, remoteDeviceId: value.destination.deviceId };
  if (!result.isError) {
    await settleReassignedSourceTask(storage, value).catch(error =>
      console.warn('[TaskReassignment] Original record not yet settled:', error instanceof Error ? error.message : 'unknown'));
    return { ...result, _meta: { ...result._meta, ...meta } } as CallToolResult;
  }
  if (!/^Task not found\b/.test(resultError(result))) return { ...result, _meta: { ...result._meta, ...meta } } as CallToolResult;
  // The receiving task was deleted. Only an explicit resolution closes this record.
  if (!resolves) return { ...result, isError: true, content: [{ type: 'text', text:
    'The reassigned task no longer exists on ' + destinationLabel(value) +
    '. Resolve this original record with update status "completed" and a resolution.' }],
    _meta: { ...result._meta, ...meta } } as CallToolResult;
  const note = typeof args.resolutionNote === 'string' && args.resolutionNote.trim() ? args.resolutionNote
    : 'The reassigned task no longer exists on ' + destinationLabel(value) + '.';
  await resolveSourceRecord(storage, value, args.resolution ?? 'other', note);
  const outcome = { success: true, action: 'update', taskId, resolvedOriginalRecord: true,
    advisory: 'The reassigned task no longer exists on ' + destinationLabel(value) + '; this original record is now resolved.' };
  return { content: [{ type: 'text', text: JSON.stringify(outcome, null, 2) }], isError: false,
    _meta: { toolName: 'p1_task', result: outcome, ...meta } } as CallToolResult;
}

/** Persist Resume before removing the transfer fence or waiting for the old provider. */
export async function requestTaskReassignmentResume(
  storage: FileStorageManager, taskId: string, runId?: string
): Promise<{ runId: string; sessionId: string }> {
  const key = storage.userDataPath + ':' + taskId;
  if (inFlight.has(key) || admissions.has(key)) throw Error('This task reassignment is advancing now; retry shortly.');
  const work = (async () => {
    const current = readTaskReassignment(storage.userDataPath, taskId, true);
    if (!current || (current.status !== 'pending' && current.status !== 'staged'))
      throw Error('Task reassignment changed; retry Resume.');
    await assertSource(storage, current);
    if (current.resumeRunId) {
      if (runId && runId !== current.resumeRunId) throw Error('Another run is already queued to resume.');
      return { runId: current.resumeRunId, sessionId: current.sourceSessionId };
    }
    const runtime = container.resolve(DurableTaskRuntimeStore);
    const run = runId ? await runtime.get(runId) : await runtime.getResumableBySessionId(current.sourceSessionId);
    if (!run || run.taskId !== taskId || run.sessionId !== current.sourceSessionId || run.state !== 'paused')
      throw Error('No paused run matches the original task and chat.');
    await writeTaskReassignment(storage.userDataPath, {
      ...current, resumeRunId: run.id, retryAt: undefined, updatedAt: Date.now(),
    });
    return { runId: run.id, sessionId: current.sourceSessionId };
  })();
  const fence = work.then(() => undefined, () => undefined);
  inFlight.set(key, fence);
  try { return await work; } finally { if (inFlight.get(key) === fence) inFlight.delete(key); }
}

/** Abandon a transfer before its ownership cutover. The receiver activates only
 * after this source commits, so a pending or staged transfer still belongs here. */
export async function abandonTaskReassignment(storage: FileStorageManager, taskId: string): Promise<{ advisory?: string }> {
  const key = storage.userDataPath + ':' + taskId;
  if (inFlight.has(key) || admissions.has(key)) throw Error('This task reassignment is advancing now; retry shortly.');
  let outcome: { advisory?: string } = {};
  const work = (async () => {
    const current = readTaskReassignment(storage.userDataPath, taskId, true);
    if (!current) return;
    if (current.status !== 'pending' && current.status !== 'staged')
      throw Error('This task already moved to the receiving employee.');
    try {
      const abandoned = await exchange(storage, current, 'abandon');
      if (abandoned.status !== 'abandoned' && abandoned.status !== 'missing') throw Error('Destination did not confirm');
    } catch (error) {
      // Safe without the receiver: it never activates an uncommitted transfer.
      outcome = { advisory: destinationLabel(current) + ' did not confirm discarding its staged copy (' +
        (error instanceof Error ? error.message : 'unavailable') + '). It cannot run without this computer.' };
    }
    const file = taskReassignmentPath(storage.userDataPath, taskId);
    fs.rmSync(file + '.snapshot.gz', { force: true });
    fs.rmSync(file, { force: true });
    wakeHeldHandoffMessages(current.sourceSessionId);
    const tasks = container.resolve(TaskService);
    await tasks.recordTaskReassignment(taskId, null);
    const task = await tasks.getTaskForLifecycle(taskId);
    if (task && task.status !== 'completed' && task.status !== 'cancelled')
      await tasks.updateTask(taskId, { status: current.originalStatus === 'draft' ? 'draft' : 'paused',
        waitingReason: 'Task reassignment was cancelled' });
  })();
  const fence = work.then(() => undefined, () => undefined);
  inFlight.set(key, fence);
  try { await work; return outcome; } finally { if (inFlight.get(key) === fence) inFlight.delete(key); }
}

/** Called under the source transfer's single-flight guard. */
async function returnTaskReassignmentToSource(storage: FileStorageManager, value: TrackedReassignment): Promise<boolean> {
  await assertSource(storage, value);
  if (value.status === 'committed' && !value.returning) return false;
  if (value.resumeRunId) {
    await pruneReusedInMemoryProviderPidsForSession(value.sourceSessionId);
    const residents = getResidentProviderInvocations().filter(invocation =>
      invocation.sessionId === value.sourceSessionId);
    if (residents.length) {
      // Codex can keep a finished turn's process warm indefinitely. Retire only
      // the verified idle native owner once its tool reply and history are safe.
      if (residents.some(invocation => invocation.provider !== 'codex' ||
          invocation.status !== 'stopped' || !invocation.awaitingUserMessage ||
          invocation.pausedByUser || invocation.hasPendingApproval)) return true;
      const native = await prepareNativeSessionHistory(storage, value.sourceEmployeeId, value.sourceSessionId);
      if (!native.binding) return true;
      await native.scope.assertCurrent();
      const { ProviderProcessManagerService } = await import('../provider/provider-process-manager-service');
      await container.resolve(ProviderProcessManagerService).retireIdleNativeHistoryOwner({
        home: native.scope.originalCodexHome,
        employeeId: value.sourceEmployeeId,
        threadId: native.binding.threadId,
      });
      if (getResidentProviderInvocations().some(invocation => invocation.sessionId === value.sourceSessionId))
        return true;
    }
  }
  if (!value.returning) {
    try {
      const abandoned = await exchange(storage, value, 'abandon', {}, 5_000);
      if (abandoned.status !== 'abandoned' && abandoned.status !== 'missing')
        throw Error('Destination did not confirm abandonment');
    } catch (error) {
      // An uncommitted transfer cannot activate on the receiver.
      console.warn('[TaskReassignment] Returning the uncommitted task without destination cleanup:', value.requestId);
    }
    value = { ...value, returning: true, updatedAt: Date.now() };
    await writeTaskReassignment(storage.userDataPath, value);
  }

  const tasks = container.resolve(TaskService);
  await tasks.recordTaskReassignment(value.taskId, null);
  const task = await tasks.getTaskForLifecycle(value.taskId);
  if (!task || getTaskDefinitionEmployeeId(task) !== value.sourceEmployeeId)
    throw Error('Original task owner changed');
  assertCanonicalChatScope({ userDataPath: storage.userDataPath, sessionId: value.sourceSessionId,
    authorizedEmployeeId: value.sourceEmployeeId, requiredTaskId: task.id, requirePersistedScope: true });
  if (task.status !== 'completed' && task.status !== 'cancelled') {
    if (value.resumeRunId) {
      const runtime = container.resolve(DurableTaskRuntimeStore);
      const scheduler = container.resolve(TaskExecutionService);
      const run = await runtime.get(value.resumeRunId);
      if (!run || run.taskId !== task.id || run.sessionId !== value.sourceSessionId)
        throw Error('Original resume run identity changed');
      const resumed = run.state === 'paused'
        ? await scheduler.resumeTaskRun(task, run.id, { deferTick: true }) : run;
      if (!resumed) throw Error('Original task run has not resumed yet');
      // A run parked before its first launch has attempt=0. Normal recovery skips
      // it, so use the same exact-run launch path as a satisfied durable wait.
      if (resumed.state === 'waiting') {
        await scheduler.runTaskNow(task.id, {
          triggerSource: 'manual', runtime: { runId: run.id, sessionId: value.sourceSessionId },
        });
      }
    } else if (value.originalStatus === 'active') {
      const scheduler = container.resolve(TaskExecutionService);
      const runtime = container.resolve(DurableTaskRuntimeStore);
      const live = (await runtime.list(500))
        .filter(run => run.taskId === task.id && run.sessionId === value.sourceSessionId &&
          ['waiting', 'starting', 'running', 'paused'].includes(run.state))
        .sort((a, b) => b.updatedAt - a.updatedAt)[0];
      if (live?.state === 'paused') {
        if (!(await scheduler.resumeTaskRun(task, live.id))) throw Error('Original task run has not resumed yet');
      } else {
        await tasks.updateTask(task.id, { status: 'active', waitingReason: null });
        const recoveryRun = await runtime.get(value.requestId);
        if (recoveryRun && (recoveryRun.taskId !== task.id || recoveryRun.sessionId !== value.sourceSessionId))
          throw Error('Original recovery run identity changed');
        if (!live && !recoveryRun && !hasProviderInvocationOwnerForSession(value.sourceSessionId)) {
          await scheduler.runTaskNow(task.id, {
            triggerSource: 'manual', runtime: { runId: value.requestId, sessionId: value.sourceSessionId },
          });
        }
      }
    } else {
      await tasks.updateTask(task.id, { status: value.originalStatus === 'draft' ? 'draft' : 'paused',
        waitingReason: value.originalWaitingReason ?? null });
    }
  }

  const file = taskReassignmentPath(storage.userDataPath, value.taskId);
  // The receiver may still hold this request's staged copy or native fork (its abandon can be
  // lost while it restarts). Retire the id so a retry starts a new transfer instead of reusing it.
  fs.mkdirSync(returnedRequestsDirectory(storage.userDataPath), { recursive: true, mode: 0o700 });
  await replaceJsonFileDurably(returnedRequestPath(storage.userDataPath, value.requestId), JSON.stringify({
    taskId: value.taskId,
    ...(value.error && !value.resumeRunId ? { reason: describeReassignmentFailure(Error(value.error)) } : {}),
  }));
  fs.rmSync(file + '.snapshot.gz', { force: true });
  fs.rmSync(file, { force: true });
  wakeHeldHandoffMessages(value.sourceSessionId);
  return true;
}
