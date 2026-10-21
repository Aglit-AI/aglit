import type { Task } from '@aglit-ai/types';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import {
  AideControllerService,
  aideTaskDefinitionSha256,
  aideTaskGoal,
  type AideControllerJournal,
} from '../services/task/aide-controller-service';
import { getTaskDefinitionAgentId } from '../services/task/task-definition-contract';
import { assertCanonicalChatScope } from './canonical-chat-scope';

export type CustomerGuestAideEvidence = Readonly<{
  taskId: string;
  parentTaskId: string;
  sessionId: string;
  runId: string;
}>;

/** Called only by consolidated private SDK authorization for task get/get_run.
 * A task's source tag or a caller-selected ID never establishes this authority.
 */
export async function readCustomerGuestAideEvidence(input: {
  storage: FileStorageManager;
  task: Task;
  agentId: string;
  deviceId: string;
  requestedRunId?: string;
  readRoot(taskId: string): Promise<Task | null>;
  canReadRoot(task: Task): boolean;
}): Promise<CustomerGuestAideEvidence | null> {
  const { storage, task, agentId, deviceId } = input;
  const sessionId = (task as unknown as Record<string, unknown>).chatSessionId;
  if (task.source !== 'aide-experiment' || getTaskDefinitionAgentId(task) !== agentId ||
      !task.parentTaskId || typeof sessionId !== 'string') return null;
  const binding = await storage.get<{
    kind: string; taskId: string; runId: string; sessionId: string;
    agentId: string; rootRunId: string;
  }>('task-aide-controller', `leaf:${task.id}`);
  if (!binding || binding.kind !== 'experiment' || binding.taskId !== task.id ||
      binding.agentId !== agentId || binding.sessionId !== sessionId ||
      !binding.runId || !binding.rootRunId ||
      input.requestedRunId !== undefined && input.requestedRunId !== binding.runId) return null;
  const controller = new AideControllerService(storage);
  const ownsJournal = (journal: AideControllerJournal | null): journal is AideControllerJournal =>
    !!journal && journal.rootTaskId === task.parentTaskId &&
    journal.root?.taskId === task.parentTaskId && journal.root.agentId === agentId &&
    journal.root.runId === binding.rootRunId && Array.isArray(journal.records);
  const hasRecordedOccurrence = (journal: AideControllerJournal): boolean =>
    journal.records.some(record => record.taskId === task.id &&
      record.runId === binding.runId && record.sessionId === binding.sessionId);
  const hasPendingIntent = (journal: AideControllerJournal, child: Task): boolean => {
    const intent = journal.intent;
    if (journal.terminal || journal.hold || !intent || intent.kind !== 'experiment' ||
        intent.taskId !== task.id || intent.runId !== binding.runId ||
        intent.sessionId !== binding.sessionId || intent.agentId !== agentId ||
        !intent.prompt || aideTaskGoal(child) !== intent.prompt ||
        journal.stoppedChild?.runId === binding.runId ||
        journal.failedChild?.runId === binding.runId) return false;
    const records = journal.records.filter(record => record.id === intent.recordId);
    return records.length === 1 && records[0].taskId === undefined &&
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
        !currentRoot || currentRoot.id !== task.parentTaskId || currentRoot.status !== 'active' ||
        currentRoot.source === 'aide-experiment' || !input.canReadRoot(currentRoot) ||
        !currentChild || currentChild.id !== task.id || currentChild.status !== 'active' ||
        currentChild.source !== 'aide-experiment' || currentChild.parentTaskId !== task.parentTaskId ||
        getTaskDefinitionAgentId(currentChild) !== agentId ||
        (currentChild as unknown as Record<string, unknown>).chatSessionId !== sessionId ||
        !ownsJournal(currentJournal) || currentJournal.terminal || currentJournal.hold ||
        currentJournal.stoppedChild?.runId === binding.runId ||
        currentJournal.failedChild?.runId === binding.runId ||
        (currentRoot as unknown as Record<string, unknown>).chatSessionId !== currentJournal.root.sessionId ||
        aideTaskDefinitionSha256(currentRoot) !== currentJournal.definitionSha256 ||
        (!hasRecordedOccurrence(currentJournal) && !hasPendingIntent(currentJournal, currentChild))) return null;
    journal = currentJournal;
  }
  for (const scope of [
    { sessionId: journal.root.sessionId, taskId: journal.rootTaskId },
    { sessionId: binding.sessionId, taskId: binding.taskId },
  ]) {
    assertCanonicalChatScope({ userDataPath: storage.userDataPath, sessionId: scope.sessionId,
      authorizedAgentId: agentId, authorizedDeviceId: deviceId,
      requiredTaskId: scope.taskId, requirePersistedScope: true });
  }
  return { taskId: task.id, parentTaskId: task.parentTaskId,
    sessionId: binding.sessionId, runId: binding.runId };
}
