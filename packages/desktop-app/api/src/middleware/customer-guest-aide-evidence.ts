import type { Task } from '@aglit-ai/types';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import { AideControllerService } from '../services/task/aide-controller-service';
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
  const journal = await new AideControllerService(storage).read(binding.rootRunId);
  if (!journal || journal.rootTaskId !== task.parentTaskId ||
      journal.root.taskId !== task.parentTaskId || journal.root.agentId !== agentId ||
      journal.root.runId !== binding.rootRunId || !journal.records.some(record =>
        record.taskId === task.id && record.runId === binding.runId &&
        record.sessionId === binding.sessionId)) return null;
  const root = await input.readRoot(journal.rootTaskId);
  if (!root || root.source === 'aide-experiment' || !input.canReadRoot(root) ||
      (root as unknown as Record<string, unknown>).chatSessionId !== journal.root.sessionId) return null;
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
