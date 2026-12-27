import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { container } from 'tsyringe';
import type { CreateTaskRequest, Task, TaskReassignmentActivity, UpdateTaskRequest } from '@aglit-ai/types';
import { importCodexHistory, type CodexHistorySnapshot } from '@aglit-ai/runtime-api/provider/codex-history-transfer';
import { withColdCodexHistoryHome } from '@aglit-ai/runtime-api/provider/codex-history-custody';
import { normalizeNativeRolloutPath } from '@aglit-ai/runtime-api/node/conversations/native-session-history';
import { createNativeImportReader } from '@aglit-ai/runtime-api/provider/history-import';
import { getAgentSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { writeSessionConfigFile, patchSessionConfigFile, getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { replaceJsonFileDurably } from '@aglit-ai/runtime-api/node/approvals/native-mcp-durable-json';
import type { FileStorageManager } from '../core/file-storage-manager';
import { EmployeeManagementService } from '../agent/employee-management-service';
import { TaskService } from '../task/task-service';
import { TaskExecutionService } from '../task/task-execution-service';
import { DurableTaskRuntimeStore } from '../../runtime/desktop-task-runtime';
import { hasProviderInvocationOwnerForSession } from '../chat/chat-orchestrator-service';
import { admitNativeSessionHistory, nativeHistoryExecutable, persistNativeSessionHistory, withNativeSessionHistory } from '../provider/codex-session-history';
import { getTaskDefinitionEmployeeId } from '../task/task-definition-contract';
import { parseTaskReassignmentHistory, readReassignmentModel, SINGLE_STAGE_BYTES, STAGE_PART_BYTES,
  MAX_CHUNKED_SNAPSHOT_BYTES, MAX_STAGE_PARTS, readTaskReassignment, readCompletedSessionHandoff,
  readTaskReassignmentConfig,
  archiveCompletedTaskReassignment, releaseArchivedTaskReassignment, type ReassignmentTarget } from './task-reassignment-state';
import { parseReassignmentProject, resolveReassignmentProject, REASSIGNMENT_PROJECT_NOT_READY, type ReassignmentProject } from './task-reassignment-project';

type ExchangeInput = { version: 1; operation: 'preflight' | 'stage' | 'stage_part' | 'activate' | 'status' | 'abandon';
  request_id: string; task_id: string; employee_id: string; bundle?: string; sha256?: string; project?: ReassignmentProject;
  part_index?: number; part_count?: number };
type Incoming = { version: 1; requestId: string; taskId: string; sourceDeviceId: string;
  employeeId: string; status: 'staging' | 'staged' | 'activating' | 'activated' | 'abandoned'; sha256: string;
  originalStatus: string; reason: string; project?: ReassignmentProject; activationRunId?: string; replacesRequestId?: string;
  /** The last failed stage/activate attempt, kept on this computer so a stuck transfer is diagnosable. */
  lastError?: string; lastErrorAt?: number; lastErrorOperation?: string; failures?: number };
const flights = new Map<string, Promise<unknown>>();
const uuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const fail = (message: string, reason: 'state' | 'capacity' | 'task_identity' = 'state') =>
  Object.assign(Error(message), { status: 409, code: 'TASK_REASSIGNMENT_CONFLICT', reason });
/** One bounded line with local paths removed: safe to keep in the receipt and logs. */
const describeError = (error: Error) => (error.name && error.name !== 'Error' ? error.name + ': ' : '') + error.message.split('\n')[0];
// Name the first cause too: a wrapped mount or SSH failure is otherwise only "Could not open ...".
export const describeReassignmentFailure = (error: unknown) =>
  (error instanceof Error ? describeError(error) + (error.cause instanceof Error ? ' (' + describeError(error.cause) + ')' : '') : 'Unknown failure').replace(/(?:[A-Za-z]:\\|\/)(?:Users|home|private|var|tmp|Volumes)[^'"\n]*/g, '<path>').slice(0, 240);
async function noteIncomingFailure(file: string, operation: string, error: unknown) {
  try {
    const saved = readIncoming(file);
    const lastError = describeReassignmentFailure(error);
    // A refusal before anything is stored (a first stage) was otherwise silent on this computer.
    if (!saved) { console.warn('[TaskReassignment] Incoming', operation, 'refused for', path.basename(file, '.json') + ':', lastError); return; }
    if (saved.status === 'activated' || saved.status === 'abandoned') return;
    await replaceJsonFileDurably(file, JSON.stringify({ ...saved, lastError, lastErrorAt: Date.now(),
      lastErrorOperation: operation, failures: (saved.failures ?? 0) + 1 }));
    console.warn('[TaskReassignment] Incoming', operation, 'failed for', saved.requestId, '(attempt', (saved.failures ?? 0) + 1 + '):', lastError);
  } catch { /* diagnostics never change the transfer outcome */ }
}
const sameSession = (a: ReassignmentTarget, b: ReassignmentTarget) =>
  a.deviceId === b.deviceId && a.employeeId === b.employeeId && a.sessionId === b.sessionId;

function continuesLocalHandoff(
  history: TaskReassignmentActivity[],
  previous: NonNullable<ReturnType<typeof readTaskReassignment>>
) {
  const index = history.findIndex(entry => entry.id === previous.requestId &&
    entry.source.deviceId === previous.sourceDeviceId && entry.source.employeeId === previous.sourceEmployeeId &&
    entry.source.sessionId === previous.sourceSessionId && sameSession(entry.destination, previous.destination));
  return index >= 0 && index < history.length - 1 && history.slice(index + 1).every((entry, step) =>
    sameSession(history[index + step].destination, entry.source));
}

const forkId = (id: string) => {
  const hex = createHash('sha256').update('task-reassignment-native:' + id).digest('hex');
  return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-4' + hex.slice(13, 16) + '-8' + hex.slice(17, 20) + '-' + hex.slice(20, 32);
};
function readIncoming(file: string): Incoming | null {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16384 || fs.realpathSync(file) !== file) throw fail('Invalid incoming reassignment');
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}
export async function receiveTaskReassignment(storage: FileStorageManager, body: ExchangeInput,
  principal: { deviceId: string; assertCurrent(): Promise<void> }) {
  if (!uuid(body.request_id)) throw fail('Invalid reassignment identity');
  const key = storage.userDataPath + ':' + body.task_id;
  const existingFlight = flights.get(key);
  if (existingFlight) { await existingFlight; return receiveTaskReassignment(storage, body, principal); }
  const incomingFile = path.join(storage.userDataPath, 'task-reassignments', 'incoming', body.request_id + '.json');
  const work = async () => {
    await principal.assertCurrent();
    const employee = await container.resolve(EmployeeManagementService).getInstalledEmployee();
    if (employee.id !== body.employee_id || principal.deviceId === getLocalSessionDeviceId()) throw fail('Exact destination employee required');
    const reply = (status: string) => ({ request_id: body.request_id, task_id: body.task_id,
      employee_id: body.employee_id, device_id: getLocalSessionDeviceId(), session_id: body.request_id, status });
    const directory = path.join(storage.userDataPath, 'task-reassignments', 'incoming');
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (fs.realpathSync(directory) !== directory) throw fail('Canonical transfer directory required');
    const file = path.join(directory, body.request_id + '.json');
    let saved = readIncoming(file);
    if (saved && (saved.requestId !== body.request_id || saved.taskId !== body.task_id ||
        saved.sourceDeviceId !== principal.deviceId || saved.employeeId !== employee.id))
      throw fail('Reassignment source or destination changed');
    if (body.operation !== 'stage' && body.operation !== 'stage_part' && (body.bundle !== undefined || body.sha256 !== undefined))
      throw fail('Snapshot is accepted only during staging');
    if (body.operation !== 'stage' && body.operation !== 'stage_part' && (body.part_index !== undefined || body.part_count !== undefined))
      throw fail('Snapshot parts are accepted only during staging');
    const partsDirectory = path.join(directory, body.request_id + '.parts');
    const removeParts = () => fs.rmSync(partsDirectory, { recursive: true, force: true });
    const project = parseReassignmentProject(body.project);
    const resolveProject = async () => project && resolveReassignmentProject(storage, employee.id, project)
      .catch(error => {
        // Keep the real cause (registration, snapshot match or mount failure): a generic message hid every
        // synced-project failure on teammates and made delegation undiagnosable.
        const cause = describeReassignmentFailure(error);
        console.warn('[TaskReassignment] Synced project unavailable for', body.request_id + ':', cause);
        throw Object.assign(fail('The registered synced project is unavailable on the destination (' + cause + ')'),
          { code: REASSIGNMENT_PROJECT_NOT_READY, projectReason: (error as { reason?: string })?.reason });
      });
    if (saved && body.operation !== 'status' && JSON.stringify(saved.project) !== JSON.stringify(project))
      throw fail('Reassignment project changed');
    const tasks = container.resolve(TaskService);
    const localDeviceId = getLocalSessionDeviceId();
    const previousLocalHandoff = () => {
      const prior = readTaskReassignment(storage.userDataPath, body.task_id, true);
      return prior?.status === 'completed' && prior.sourceDeviceId === localDeviceId &&
        prior.sourceEmployeeId === employee.id ? prior : null;
    };
    const returnTaskFile = path.join(directory, body.request_id + '.return.json');
    if (body.operation === 'preflight') {
      const existing = await tasks.getTaskForLifecycle(body.task_id);
      const prior = existing && previousLocalHandoff();
      if (existing && (!prior || existing.id !== body.task_id || existing.chatSessionId !== prior.sourceSessionId))
        throw fail('Destination task identity already exists', 'task_identity');
      const space = await fs.promises.statfs(directory);
      if (space.bavail * space.bsize < 1024 ** 3)
        throw fail('Destination computer resource readiness is unavailable', 'capacity');
      await resolveProject();
      // Provider admission remains canonical at activation; a full provider pool
      // queues this task rather than starting a duplicate provider.
      return { ...reply('ready'), model_settings_supported: true, text_history_supported: true,
        chunked_stage_supported: true, claude_conversation_supported: true };
    }
    if (body.operation === 'status') return reply(saved?.status === 'activated' ? 'activated' :
      saved?.status === 'staged' || saved?.status === 'activating' ? 'staged' :
      saved?.status === 'abandoned' ? 'abandoned' : 'missing');
    if (saved?.status === 'abandoned' && body.operation !== 'abandon') throw fail('The source abandoned this reassignment');
    if (body.operation === 'abandon') {
      // The source never committed, so this staged copy never owned the task.
      // Uploaded parts exist before anything is staged; drop them too.
      if (!saved) { removeParts(); return reply('missing'); }
      if (saved.status === 'activated') throw fail('The destination already owns this task');
      if (saved.status === 'activating') {
        // A crash after the activation intent can precede actual run admission.
        // Keep a possibly executing run on this device, and only return an
        // activation that never acquired an execution record or a provider.
        const runtime = container.resolve(DurableTaskRuntimeStore);
        const runs = await tasks.listTaskRuns(body.task_id);
        if (saved.activationRunId !== body.request_id || await runtime.get(body.request_id) ||
            runs.some(run => run.id === body.request_id) || hasProviderInvocationOwnerForSession(body.request_id))
          throw fail('The destination already owns this task');
      }
      if (saved.status !== 'abandoned') {
        const staged = await tasks.getTaskForLifecycle(body.task_id);
        if (saved.replacesRequestId) {
          if (staged?.chatSessionId === body.request_id) throw fail('The return handoff already owns this task');
        } else if (staged && (getTaskDefinitionEmployeeId(staged) !== employee.id || staged.chatSessionId !== body.request_id)) {
          throw fail('Staged task identity changed', 'task_identity');
        }
        await principal.assertCurrent();
        // Persist first so a retried stage or activation cannot revive the copy.
        await replaceJsonFileDurably(file, JSON.stringify({ ...saved, status: 'abandoned' }));
        if (staged && !saved.replacesRequestId) await tasks.deleteTask(staged.id);
        if (saved.replacesRequestId) fs.rmSync(returnTaskFile, { force: true });
      }
      removeParts();
      return reply('abandoned');
    }
    const partCount = body.part_count;
    if (partCount !== undefined && (!Number.isInteger(partCount) || partCount < 2 || partCount > MAX_STAGE_PARTS))
      throw fail('Invalid task snapshot part count');
    if (body.operation === 'stage_part') {
      // Store one verified part durably. Nothing is imported until 'stage' reassembles every
      // part and verifies the whole-snapshot digest, so a partial upload never owns the task.
      const index = body.part_index;
      if (saved?.status === 'staged' || saved?.status === 'activated') return reply(saved.status);
      if (saved?.status === 'activating') return reply('staged');
      if (partCount === undefined || index === undefined || !Number.isInteger(index) || index < 0 || index >= partCount ||
          !body.bundle || !body.sha256 || body.bundle.length > Math.ceil(STAGE_PART_BYTES / 3) * 4)
        throw fail('Bounded task snapshot part required');
      const part = Buffer.from(body.bundle, 'base64');
      if (!part.length || part.length > STAGE_PART_BYTES || createHash('sha256').update(part).digest('hex') !== body.sha256)
        throw fail('Task snapshot part integrity failure');
      fs.mkdirSync(partsDirectory, { recursive: true, mode: 0o700 });
      if (fs.realpathSync(partsDirectory) !== partsDirectory) throw fail('Canonical transfer directory required');
      const target = path.join(partsDirectory, String(index));
      const temporary = target + '.tmp';
      const descriptor = fs.openSync(temporary, 'w', 0o600);
      try { fs.writeFileSync(descriptor, part); fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
      fs.renameSync(temporary, target);
      return reply('ready');
    }
    if (body.operation === 'stage') {
      if (!body.sha256 || (partCount === undefined) === !body.bundle || (body.bundle && body.bundle.length > 22369624))
        throw fail('Full bounded task snapshot required');
      if (saved && saved.sha256 !== body.sha256) throw fail('Conflicting task snapshot');
      if (saved?.status === 'staged' || saved?.status === 'activated') { removeParts(); return reply(saved.status); }
      if (saved?.status === 'activating') return reply('staged');
      let compressed: Buffer;
      if (partCount === undefined) compressed = Buffer.from(body.bundle!, 'base64');
      else {
        const parts: Buffer[] = [];
        let total = 0;
        for (let index = 0; index < partCount; index += 1) {
          const partFile = path.join(partsDirectory, String(index));
          let stat: fs.Stats;
          try { stat = fs.lstatSync(partFile); } catch { throw fail('Task snapshot part ' + (index + 1) + ' of ' + partCount + ' is missing'); }
          if (!stat.isFile() || stat.isSymbolicLink() || stat.size > STAGE_PART_BYTES || (total += stat.size) > MAX_CHUNKED_SNAPSHOT_BYTES)
            throw fail('Invalid task snapshot part');
          parts.push(fs.readFileSync(partFile));
        }
        compressed = Buffer.concat(parts);
      }
      if (compressed.length > (partCount === undefined ? SINGLE_STAGE_BYTES : MAX_CHUNKED_SNAPSHOT_BYTES) ||
          createHash('sha256').update(compressed).digest('hex') !== body.sha256)
        throw fail('Task snapshot integrity failure');
      // A 64 MiB native history grows when JSON-escaped (text) or base64-encoded (legacy).
      const snapshot = JSON.parse(gunzipSync(compressed, { maxOutputLength: 160 * 1024 * 1024 }).toString('utf8')) as {
        version: 1; requestId: string; task: Task; sourceEmployeeId: string; sourceSessionId: string;
        reason: string; history: CodexHistorySnapshot | null; todos: { items?: unknown[] } | null;
        importedClaudeConversation?: true;
        reassignmentHistory?: unknown; project?: unknown; useModelProxy?: unknown;
        modelSettings?: { chatModel?: unknown; reasoningEffort?: unknown };
      };
      const modelSettings = readReassignmentModel(snapshot.modelSettings?.chatModel, snapshot.modelSettings?.reasoningEffort);
      const fromClaude = snapshot.importedClaudeConversation === true;
      if (fromClaude && !snapshot.history) throw fail('Missing Claude conversation');
      if (snapshot.version !== 1 || snapshot.requestId !== body.request_id || snapshot.task?.id !== body.task_id ||
          snapshot.task.kind === 'project' || snapshot.task.isSystemTask || snapshot.task.status === 'completed' ||
          snapshot.task.sequence?.tool?.config?.toolId !== 'p1_chat' ||
          getTaskDefinitionEmployeeId(snapshot.task) !== snapshot.sourceEmployeeId ||
          typeof snapshot.reason !== 'string' || !snapshot.reason.trim() || snapshot.reason.length > 2000 ||
          (snapshot.useModelProxy !== undefined && typeof snapshot.useModelProxy !== 'boolean') ||
          !['draft', 'active', 'paused'].includes(snapshot.task.status) ||
          (snapshot.todos !== null && !Array.isArray(snapshot.todos?.items))) throw fail('Invalid employee chat task snapshot');
      if (JSON.stringify(parseReassignmentProject(snapshot.project)) !== JSON.stringify(project))
        throw fail('Task snapshot project differs from the reassignment request');
      const workingDirectory = await resolveProject();
      const sourceTask = snapshot.task;
      const reassignmentHistory = parseTaskReassignmentHistory(snapshot.reassignmentHistory);
      const activity = reassignmentHistory.at(-1);
      const destinationDeviceId = localDeviceId;
      if (activity && (activity.id !== body.request_id ||
          activity.source.deviceId !== principal.deviceId ||
          activity.source.employeeId !== snapshot.sourceEmployeeId ||
          activity.source.sessionId !== snapshot.sourceSessionId ||
          activity.destination.deviceId !== destinationDeviceId ||
          activity.destination.employeeId !== employee.id ||
          activity.destination.sessionId !== body.request_id)) throw fail('Reassignment activity identity mismatch');
      let task = await tasks.getTaskForLifecycle(body.task_id);
      const prior = task && task.chatSessionId !== body.request_id ? previousLocalHandoff() : null;
      if (task && task.chatSessionId !== body.request_id &&
          (!prior || task.id !== body.task_id || task.chatSessionId !== prior.sourceSessionId ||
          !activity || !continuesLocalHandoff(reassignmentHistory, prior))) {
        throw fail('Unrelated destination task identity already exists', 'task_identity');
      }
      if (task?.chatSessionId === body.request_id && !saved) throw fail('Destination session is already in use');
      if (saved && saved.replacesRequestId !== prior?.requestId) throw fail('The prior handoff changed during staging');
      saved ??= { version: 1, requestId: body.request_id, taskId: body.task_id, sourceDeviceId: principal.deviceId,
        employeeId: employee.id, status: 'staging', sha256: body.sha256,
        originalStatus: snapshot.task.status, reason: snapshot.reason, ...(project ? { project } : {}),
        ...(prior ? { replacesRequestId: prior.requestId } : {}) };
      await principal.assertCurrent();
      await replaceJsonFileDurably(file, JSON.stringify(saved));
      const sessionPath = getAgentSessionPath(storage, employee.id, body.request_id, { ensureDirectory: true });
      if (activity) activity.destination = { ...activity.destination, name: employee.name };
      await writeSessionConfigFile(path.join(sessionPath, 'session-config.json'), {
        employeeId: employee.id, agentName: employee.name, deviceId: destinationDeviceId,
        sessionId: body.request_id,
        taskId: body.task_id, title: sourceTask.name, titleSource: 'task',
        requestedByEmail: sourceTask.requestedByEmail, participantEmails: sourceTask.allowedNotificationRecipientEmails ?? [],
        reassignedFrom: { deviceId: principal.deviceId, employeeId: snapshot.sourceEmployeeId,
          sessionId: snapshot.sourceSessionId, requestId: body.request_id },
        taskReassignmentHistory: reassignmentHistory,
        // Carry the routing preference only. The receiver resolves its own authorized model connection.
        ...(typeof snapshot.useModelProxy === 'boolean' || modelSettings || fromClaude ? {
          providerSettings: { ...(typeof snapshot.useModelProxy === 'boolean' ? { useModelProxy: snapshot.useModelProxy } : {}),
            ...(modelSettings || fromClaude ? { chatProvider: 'codex' as const, ...modelSettings } : {}) },
        } : {}),
        ...(workingDirectory ? {
          project: workingDirectory, workingDirectory, workingDirectorySource: 'user', reassignedProject: project,
        } : {}),
      });
      // Only locally admitted homes can receive history. Sender paths and native
      // account bindings are deliberately excluded from the destination binding.
      const scope = await admitNativeSessionHistory(storage, employee.id, body.request_id);
      if (snapshot.history) {
        const historySnapshot = snapshot.history;
        const binding = await withColdCodexHistoryHome(scope.originalCodexHome, async () => {
          const fork = await importCodexHistory(scope, historySnapshot, forkId(body.request_id));
          const reader = createNativeImportReader(nativeHistoryExecutable(), scope.originalCodexHome, { handoff: true });
          try {
            await reader.initialize?.();
            await scope.assertCurrent();
            // A native resume indexes the copied events without submitting a model turn.
            const result = await reader.request('thread/resume', {
              threadId: fork.threadId, path: fork.rolloutPath,
              cwd: workingDirectory ?? scope.employeeRoot, excludeTurns: true,
            });
            const resumed = result?.thread;
            if (resumed?.id !== fork.threadId || typeof resumed.path !== 'string' ||
                normalizeNativeRolloutPath(resumed.path) !== fork.rolloutPath)
              throw fail('Destination native fork verification failed');
            await scope.assertCurrent();
          } finally {
            await reader.close();
          }
          return fork;
        });
        await withNativeSessionHistory(scope, history => history.read(binding.threadId, { limit: 1 }));
        await principal.assertCurrent();
        await persistNativeSessionHistory(storage, scope, binding);
      }
      if (snapshot.todos) await replaceJsonFileDurably(path.join(sessionPath, 'todo-list.json'), JSON.stringify(snapshot.todos));
      if (!task || prior) {
        const sequence = structuredClone(sourceTask.sequence);
        sequence.tool.config.employeeId = employee.id;
        const args = sequence.tool.config.arguments ?? {};
        if (fromClaude) {
          // Resume the imported fork on a local connection, never a source Claude session.
          delete args.chat_model;
          delete args.chat_provider;
          delete args.model_connection_id;
        }
        if (modelSettings?.chatModel) args.chat_model = modelSettings.chatModel;
        if (modelSettings?.reasoningEffort) args.reasoning_effort = modelSettings.reasoningEffort;
        for (const field of ['employee_id', 'employeeId']) if (field in args) args[field] = employee.id;
        for (const field of ['session_id', 'sessionId']) if (field in args) args[field] = body.request_id;
        sequence.tool.config.arguments = args;
        const payload: CreateTaskRequest = {
          name: sourceTask.name, description: sourceTask.description + '\n\nReassignment context: ' + snapshot.reason, categories: sourceTask.categories,
          teamConcurrencyId: sourceTask?.teamConcurrencyId, teamMaxConcurrency: sourceTask?.teamMaxConcurrency,
          employeeConcurrencyId: sourceTask?.employeeConcurrencyId, employeeMaxConcurrency: sourceTask?.employeeMaxConcurrency,
          complexity: sourceTask.complexity, priority: sourceTask.priority, trigger: sourceTask.trigger,
          icon: sourceTask.icon, source: sourceTask.source,
          parentTaskId: sourceTask.parentTaskId, requiredResources: sourceTask.requiredResources,
          reportHandoffPolicy: sourceTask.reportHandoffPolicy,
          sequence, status: 'paused', requestedByEmail: sourceTask.requestedByEmail,
          allowedNotificationRecipientEmails: sourceTask.allowedNotificationRecipientEmails,
          chatSessionId: body.request_id,
        };
        const origin = { deviceId: principal.deviceId, employeeId: snapshot.sourceEmployeeId,
          taskId: sourceTask.id, sessionId: snapshot.sourceSessionId };
        if (prior) {
          // The old task and forwarding receipt remain authoritative until the new source commits.
          await replaceJsonFileDurably(returnTaskFile, JSON.stringify({ ...payload, reassignmentOrigin: origin }));
        } else {
          task = await tasks.createTask(payload, { taskId: body.task_id, ticketId: sourceTask.ticketId,
            ticketNumber: sourceTask.ticketNumber, reassignmentOrigin: origin });
        }
      }
      if (!prior && (!task || getTaskDefinitionEmployeeId(task) !== employee.id || task.chatSessionId !== body.request_id))
        throw fail('Destination task owner changed', 'task_identity');
      await principal.assertCurrent();
      await replaceJsonFileDurably(file, JSON.stringify({ ...saved, status: 'staged' }));
      removeParts();
      return reply('staged');
    }
    if (!saved || saved.status === 'staging') throw fail('A verified staged task is required');
    if (saved.status === 'activated') return reply('activated');
    await principal.assertCurrent();
    let task = await tasks.getTaskForExecution(body.task_id);
    if (saved.replacesRequestId) {
      const current = previousLocalHandoff();
      // An older receiver could resume its archived run during activation and
      // overwrite the task's chat. Recover only this staged return's exact chain.
      const sessionPath = getAgentSessionPath(storage, employee.id, body.request_id);
      const history = readTaskReassignmentConfig(sessionPath).history;
      const replaced = history.find(entry => entry.id === saved?.replacesRequestId);
      const prior = current ?? (replaced && readCompletedSessionHandoff(storage.userDataPath, body.task_id, replaced.source));
      if (!prior || !continuesLocalHandoff(history, prior) || prior.sourceDeviceId !== localDeviceId ||
          prior.sourceEmployeeId !== employee.id || prior.requestId !== saved.replacesRequestId)
        throw fail('The prior handoff changed before activation');
      if (!task || getTaskDefinitionEmployeeId(task) !== employee.id ||
          (task.chatSessionId !== prior.sourceSessionId && task.chatSessionId !== body.request_id))
        throw fail('The prior handoff changed before activation');
      if (!current && (readTaskReassignment(storage.userDataPath, body.task_id, true) ||
          (task.chatSessionId === prior.sourceSessionId &&
           (saved.status !== 'activating' || saved.activationRunId !== body.request_id || task.status !== 'active'))))
        throw fail('The returning task changed after activation began');
      await principal.assertCurrent();
      await container.resolve(TaskExecutionService).retireTransferredRun(body.task_id, prior.sourceSessionId);
      if (current) {
        await archiveCompletedTaskReassignment(storage.userDataPath, prior);
        await principal.assertCurrent();
        const updates = JSON.parse(fs.readFileSync(returnTaskFile, 'utf8')) as UpdateTaskRequest;
        task = await tasks.bindReturningTask(body.task_id, prior.sourceSessionId, body.request_id, updates);
        await releaseArchivedTaskReassignment(storage.userDataPath, prior);
      } else if (task.chatSessionId === prior.sourceSessionId) {
        await principal.assertCurrent();
        task = await tasks.updateTask(body.task_id, { chatSessionId: body.request_id }, undefined,
          { expectedChatSessionId: prior.sourceSessionId });
      }
    }
    if (!task || getTaskDefinitionEmployeeId(task) !== employee.id || task.chatSessionId !== body.request_id)
      throw fail('Staged task identity changed');
    if (saved.originalStatus === 'active') {
      // The preallocated run ID makes ambiguous activation retries resume the
      // same durable execution. Native provider capacity/approvals stay intact.
      const previousRun = (await tasks.listTaskRuns(task.id)).find(run => run.id === body.request_id);
      const durableRun = await container.resolve(DurableTaskRuntimeStore).get(body.request_id);
      if ((saved.status === 'activating' && saved.activationRunId !== body.request_id) ||
          (previousRun && previousRun.chatSessionId !== body.request_id) ||
          (durableRun && (durableRun.taskId !== task.id || durableRun.sessionId !== body.request_id)))
        throw fail('Activation run identity changed');
      // A waiting durable row without a projection may have been enqueued before a crash.
      // The canonical scheduler can claim it again using the same run ID.
      if (!previousRun && (!durableRun || durableRun.state === 'waiting')) {
        const workingDirectory = await resolveProject();
        await principal.assertCurrent();
        if (workingDirectory) {
          const sessionPath = getAgentSessionPath(storage, employee.id, body.request_id, { ensureDirectory: true });
          let patched = false;
          await patchSessionConfigFile(path.join(sessionPath, 'session-config.json'), current => {
            if (current.taskId !== task.id || current.employeeId !== employee.id || current.sessionId !== body.request_id ||
                JSON.stringify(current.reassignedProject) !== JSON.stringify(project))
              throw fail('Staged task project binding changed');
            patched = true;
            return { project: workingDirectory, workingDirectory, workingDirectorySource: 'user' };
          });
          if (!patched) throw fail('Staged task project binding is unavailable');
        }
        if (saved.status === 'staged') {
          await tasks.updateTask(task.id, { status: 'active' });
          await principal.assertCurrent();
          // The original source has committed. Persist this exact admission before
          // the scheduler opens a separate localhost provider request.
          saved = { ...saved, status: 'activating', activationRunId: body.request_id };
          await replaceJsonFileDurably(file, JSON.stringify(saved));
        }
        await principal.assertCurrent();
        const launched = await container.resolve(TaskExecutionService).runTaskNow(task.id, {
          triggerSource: 'manual', runtime: { handoffActivation: true, runId: body.request_id, sessionId: body.request_id },
        });
        if (launched.runId !== body.request_id || launched.sessionId !== body.request_id)
          throw fail('Activation run identity changed');
      }
    } else if (saved.originalStatus === 'draft') await tasks.updateTask(task.id, { status: 'draft' });
    await principal.assertCurrent();
    await replaceJsonFileDurably(file, JSON.stringify({ ...saved, status: 'activated' }));
    if (saved.replacesRequestId) fs.rmSync(returnTaskFile, { force: true });
    return reply('activated');
  };
  const pending = work().catch(async (error: unknown) => {
    if (body.operation === 'stage' || body.operation === 'activate') await noteIncomingFailure(incomingFile, body.operation, error);
    throw error;
  });
  flights.set(key, pending);
  try { return await pending; } finally { if (flights.get(key) === pending) flights.delete(key); }
}
