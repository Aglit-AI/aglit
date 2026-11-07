import type { Task } from '@aglit-ai/types';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import {
  AideControllerService,
  aideTaskDefinitionSha256,
  aideTaskGoal,
  type AideControllerJournal,
} from '../services/task/aide-controller-service';
import { getTaskDefinitionEmployeeId } from '../services/task/task-definition-contract';
import { assertCanonicalChatScope } from '@aglit-ai/runtime-api/node/conversations/canonical-chat-scope';

export type CustomerGuestAideEvidence = Readonly<{
  taskId: string;
  parentTaskId: string;
  sessionId: string;
  runId: string;
  producerSessionId?: string;
}>;

/** Called only by consolidated private SDK authorization for scoped task actions.
 * A task's source tag or a caller-selected ID never establishes this authority.
 */
export async function readCustomerGuestAideEvidence(input: {
  storage: FileStorageManager;
  task: Task;
  employeeId: string;
  deviceId: string;
  requestedRunId?: string;
  readRoot(taskId: string): Promise<Task | null>;
  canReadRoot(task: Task): boolean;
}): Promise<CustomerGuestAideEvidence | null> {
  const { storage, task, employeeId, deviceId } = input;
  const sessionId = (task as unknown as Record<string, unknown>).chatSessionId;
  if (task.source !== 'aide-experiment' || getTaskDefinitionEmployeeId(task) !== employeeId ||
      !task.parentTaskId || typeof sessionId !== 'string') return null;
  const binding = await storage.get<{
    kind: string; taskId: string; runId: string; sessionId: string;
    employeeId: string; rootRunId: string;
  }>('task-aide-controller', `leaf:${task.id}`);
  if (!binding || !['experiment', 'review'].includes(binding.kind) || binding.taskId !== task.id ||
      binding.employeeId !== employeeId || binding.sessionId !== sessionId ||
      !binding.runId || !binding.rootRunId ||
      input.requestedRunId !== undefined && input.requestedRunId !== binding.runId) return null;
  const controller = new AideControllerService(storage);
  const ownsJournal = (journal: AideControllerJournal | null): journal is AideControllerJournal =>
    !!journal && journal.root?.taskId === journal.rootTaskId && journal.root.employeeId === employeeId &&
    journal.root.runId === binding.rootRunId && Array.isArray(journal.records);
  const hasRecordedOccurrence = (journal: AideControllerJournal): boolean =>
    binding.kind === 'experiment'
      ? journal.rootTaskId === task.parentTaskId && journal.records.some(record =>
          record.taskId === task.id && record.runId === binding.runId && record.sessionId === binding.sessionId)
      : journal.records.some(record => record.taskId === task.parentTaskId) &&
        journal.reviewer?.taskId === task.id && journal.reviewer.runId === binding.runId &&
        journal.reviewer.sessionId === binding.sessionId && journal.reviewer.employeeId === employeeId;
  const hasPendingIntent = (journal: AideControllerJournal, child: Task): boolean => {
    const intent = journal.intent;
    if (journal.terminal || journal.hold || !intent || intent.kind !== binding.kind ||
        intent.taskId !== task.id || intent.runId !== binding.runId ||
        intent.sessionId !== binding.sessionId || intent.employeeId !== employeeId ||
        !intent.prompt || aideTaskGoal(child) !== intent.prompt ||
        journal.stoppedChild?.runId === binding.runId ||
        journal.failedChild?.runId === binding.runId) return false;
    const records = journal.records.filter(record => record.id === intent.recordId);
    if (binding.kind === 'review') return records.length === 1 &&
      records[0].taskId === child.parentTaskId && Boolean(records[0].runId && records[0].sessionId) &&
      records[0].review === undefined;
    return journal.rootTaskId === child.parentTaskId && records.length === 1 && records[0].taskId === undefined &&
      records[0].runId === undefined && records[0].sessionId === undefined &&
      records[0].startedAt === undefined && records[0].review === undefined &&
      records[0].generationError === undefined;
  };
  let journal = await controller.read(binding.rootRunId);
  if (!ownsJournal(journal)) return null;
  const recorded = hasRecordedOccurrence(journal);
  if (!recorded && !hasPendingIntent(journal, task)) return null;
  const root = await input.readRoot(journal.rootTaskId);
  if (!root || root.source === 'aide-experiment' || !input.canReadRoot(root) ||
      (root as unknown as Record<string, unknown>).chatSessionId !== journal.root.sessionId) return null;
  if (!recorded) {
    // bindIntent persists the exact occurrence before dispatch. A live child can
    // read before dispatch returns and records that occurrence. Recheck the
    // authoritative active intent and task lifecycle after the root read yields;
    // an archived, replaced or stopped intent cannot grant this startup read.
    const [currentRoot, currentChild] = await Promise.all([
      input.readRoot(journal.rootTaskId),
      input.readRoot(task.id),
    ]);
    const [currentBinding, currentJournal] = await Promise.all([
      storage.get<typeof binding>('task-aide-controller', `leaf:${task.id}`),
      controller.active(journal.rootTaskId),
    ]);
    if (!currentBinding || JSON.stringify(currentBinding) !== JSON.stringify(binding) ||
        !currentRoot || currentRoot.id !== journal.rootTaskId || currentRoot.status !== 'active' ||
        currentRoot.source === 'aide-experiment' || !input.canReadRoot(currentRoot) ||
        !currentChild || currentChild.id !== task.id || currentChild.status !== 'active' ||
        currentChild.source !== 'aide-experiment' || currentChild.parentTaskId !== task.parentTaskId ||
        getTaskDefinitionEmployeeId(currentChild) !== employeeId ||
        (currentChild as unknown as Record<string, unknown>).chatSessionId !== sessionId ||
        !ownsJournal(currentJournal) || currentJournal.terminal || currentJournal.hold ||
        currentJournal.stoppedChild?.runId === binding.runId ||
        currentJournal.failedChild?.runId === binding.runId ||
        (currentRoot as unknown as Record<string, unknown>).chatSessionId !== currentJournal.root.sessionId ||
        aideTaskDefinitionSha256(currentRoot) !== currentJournal.definitionSha256 ||
        (!hasRecordedOccurrence(currentJournal) && !hasPendingIntent(currentJournal, currentChild))) return null;
    journal = currentJournal;
  }
  if (binding.kind === 'review') {
    const producer = journal.records.find(record => record.taskId === task.parentTaskId);
    const parent = await input.readRoot(task.parentTaskId);
    if (!producer?.sessionId || !parent || parent.source !== 'aide-experiment' ||
        parent.parentTaskId !== journal.rootTaskId || getTaskDefinitionEmployeeId(parent) !== employeeId ||
        (parent as unknown as Record<string, unknown>).chatSessionId !== producer.sessionId) return null;
    assertCanonicalChatScope({ userDataPath: storage.userDataPath, sessionId: producer.sessionId,
      authorizedEmployeeId: employeeId, authorizedDeviceId: deviceId,
      requiredTaskId: parent.id, requirePersistedScope: true });
  }
  for (const scope of [
    { sessionId: journal.root.sessionId, taskId: journal.rootTaskId },
    { sessionId: binding.sessionId, taskId: binding.taskId },
  ]) {
    assertCanonicalChatScope({ userDataPath: storage.userDataPath, sessionId: scope.sessionId,
      authorizedEmployeeId: employeeId, authorizedDeviceId: deviceId,
      requiredTaskId: scope.taskId, requirePersistedScope: true });
  }
  return { taskId: task.id, parentTaskId: task.parentTaskId,
    sessionId: binding.sessionId, runId: binding.runId,
    ...(binding.kind === 'review' ? { producerSessionId: journal.records.find(record => record.taskId === task.parentTaskId)?.sessionId } : {}) };
}
