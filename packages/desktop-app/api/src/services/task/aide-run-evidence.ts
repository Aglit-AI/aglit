import { createHash } from 'node:crypto';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { P1TaskGetRunOutput, Task, TaskRunDetail } from '@aglit-ai/types';
import { AideControllerService, aideTaskDefinitionSha256 } from './aide-controller-service';
import { inspectAideReview } from './aide-review-evidence';
import { validateAideTaskJournal } from './aide-search-policy';
import type { DurableTaskRuntimeStore } from '../../runtime/desktop-task-runtime';
import type { TaskService } from './task-service';

type Evidence = NonNullable<P1TaskGetRunOutput['aideEvidence']>;
type History = Parameters<typeof inspectAideReview>[0]['history'];
const id = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(value);
const sha = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const timestamp = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));

/** Response-only projection after TaskTool's existing task authorization. Nothing
 * here dispatches, changes task state, accepts a claim, or opens an alternate store. */
export async function readAideRunEvidence(input: {
  task: Task;
  run: TaskRunDetail;
  deviceId: string;
  controller: AideControllerService;
  durable: Pick<DurableTaskRuntimeStore, 'get' | 'getEvent'>;
  tasks: Pick<TaskService, 'getTaskForLifecycle' | 'getTaskRun'>;
  history: History;
  storage: Pick<FileStorageManager, 'taskRuntime'>;
}): Promise<Evidence | undefined> {
  const { task, run, controller, durable, tasks } = input;
  const journal = await controller.read(run.id, task.id);
  if (!journal) return undefined;
  const employeeId = task.sequence?.tool?.config?.employeeId;
  const rootSessionId = run.chatSessionId;
  if (!id(task.id) || !id(run.id) || !id(rootSessionId) || !id(employeeId) || !id(input.deviceId) ||
      !sha(journal.goalSha256) || !sha(journal.definitionSha256)) return undefined;
  const result: Evidence = {
    kind: 'aglit-aide-run-evidence-v1', state: 'pending', reason: 'independent-review-pending',
    observedAt: new Date().toISOString(),
    root: { taskId: task.id, runId: run.id, sessionId: rootSessionId, employeeId, deviceId: input.deviceId },
    goalSha256: journal.goalSha256, definitionSha256: journal.definitionSha256,
    requests: [], acceptance: null, review: null,
  };
  const blocked = (reason: Evidence['reason']): Evidence => ({ ...result, state: 'blocked', reason, observedAt: new Date().toISOString() });
  try {
    if (run.taskId !== task.id || journal.rootTaskId !== task.id || journal.root.taskId !== task.id ||
        journal.root.runId !== run.id || journal.root.sessionId !== run.chatSessionId || journal.root.employeeId !== employeeId)
      return blocked('original-occurrence-mismatch');
    if (aideTaskDefinitionSha256(task) !== journal.definitionSha256)
      return blocked('original-definition-changed');
    if (journal.records.length > 1000 || journal.criteria.length !== 1) return blocked('original-review-evidence-unavailable');
    validateAideTaskJournal(journal);
    if (journal.terminal !== 'accepted') return result;
    const root = await durable.get(run.id);
    const eventKey = `${run.id}:aide-accepted`;
    const event = await durable.getEvent(eventKey);
    const accepted = event?.payload;
    if (root?.state !== 'succeeded' || root.taskId !== task.id || root.sessionId !== run.chatSessionId ||
        !root.finishedAt || run.status !== 'succeeded' || !timestamp(run.finishedAt) ||
        event?.runId !== run.id || event.type !== 'run.aide_accepted' || event.idempotencyKey !== eventKey ||
        accepted?.taskId !== task.id || accepted.runId !== run.id || accepted.sessionId !== run.chatSessionId ||
        typeof accepted.ownerId !== 'string' || !/^[A-Za-z0-9._-]{1,128}:[1-9][0-9]*$/.test(accepted.ownerId) ||
        !Number.isSafeInteger(event.sequence) || event.sequence < 1 || !Number.isSafeInteger(event.createdAt) ||
        event.createdAt < Date.parse(run.startedAt) || event.createdAt !== root.finishedAt)
      return { ...result, reason: 'canonical-acceptance-pending' };
    const record = journal.records.find(item => item.review?.outcome === 'accepted');
    if (!record || !id(record.taskId) || !id(record.runId) || !id(record.sessionId) ||
        !record.review || record.review.inspectionReceipt.length > 65536)
      return blocked('original-review-evidence-unavailable');
    const stored = JSON.parse(record.review.inspectionReceipt) as Record<string, unknown>;
    if (stored.version !== 1 || stored.goalSha256 !== journal.goalSha256 || stored.verified !== true ||
        stored.producerTaskId !== record.taskId || stored.producerRunId !== record.runId ||
        stored.producerSessionId !== record.sessionId || !id(stored.reviewerTaskId) ||
        !id(stored.reviewerRunId) || !id(stored.reviewerSessionId))
      return blocked('original-review-evidence-unavailable');
    const producerTask = await tasks.getTaskForLifecycle(record.taskId);
    const producerRun = await tasks.getTaskRun(record.taskId, record.runId);
    const reviewerTask = await tasks.getTaskForLifecycle(stored.reviewerTaskId);
    const reviewerRun = await tasks.getTaskRun(stored.reviewerTaskId, stored.reviewerRunId);
    const producerDurable = await durable.get(record.runId);
    const reviewerDurable = await durable.get(stored.reviewerRunId);
    if (!producerTask || !reviewerTask || !producerRun || !reviewerRun ||
        producerTask.parentTaskId !== task.id || reviewerTask.parentTaskId !== producerTask.id ||
        producerTask.sequence.tool.config.employeeId !== employeeId || reviewerTask.sequence.tool.config.employeeId !== employeeId ||
        producerRun.status !== 'succeeded' || reviewerRun.status !== 'succeeded' ||
        producerRun.chatSessionId !== record.sessionId || reviewerRun.chatSessionId !== stored.reviewerSessionId ||
        producerDurable?.taskId !== producerTask.id || producerDurable.sessionId !== producerRun.chatSessionId || producerDurable.state !== 'succeeded' ||
        reviewerDurable?.taskId !== reviewerTask.id || reviewerDurable.sessionId !== reviewerRun.chatSessionId || reviewerDurable.state !== 'succeeded' ||
        !timestamp(producerRun.finishedAt) || !timestamp(reviewerRun.finishedAt) ||
        Date.parse(producerRun.startedAt) < Date.parse(run.startedAt) || Date.parse(reviewerRun.finishedAt) > event.createdAt)
      return blocked('original-occurrence-mismatch');
    // The existing verifier obtains history with canonical owner/session keys and
    // checks actual artifact bytes plus both server-issued inspection receipts.
    // Its sessionContext device IDs are checked explicitly before reusing it.
    const history: History = { getConversationById: async (sessionId, owner, options) => {
      const value = await input.history.getConversationById(sessionId, owner, options);
      if (value && value.sessionContext.deviceId !== input.deviceId) throw new Error('Original device differs');
      return value;
    } };
    const fresh = await inspectAideReview({ goalSha256: journal.goalSha256,
      criterionSha256: journal.criteria[0].descriptionSha256,
      producerTask, producerRun, reviewerTask, reviewerRun, history });
    const freshReceipt = JSON.parse(fresh.inspectionReceipt) as { proofs?: Array<{
      producerExecutionId: string; reviewerExecutionId: string; artifactPath: string; artifactSha256: string;
    }> };
    if (fresh.outcome !== 'accepted' || fresh.disqualified || !freshReceipt.proofs?.length ||
        freshReceipt.proofs.length > 20 || freshReceipt.proofs.some(proof => !id(proof.producerExecutionId) || !id(proof.reviewerExecutionId) || !sha(proof.artifactSha256)) ||
        !fresh.criteria.length || fresh.criteria.length > 20 || fresh.criteria.some(item => !id(item.id) || !sha(item.descriptionSha256)) ||
        JSON.stringify(freshReceipt.proofs) !== JSON.stringify(stored.proofs) ||
        fresh.criteria.some(item => !item.passed || !sha(item.proofSha256)) ||
        JSON.stringify(fresh.criteria.map(({ id, descriptionSha256, proofSha256 }) => ({ id, descriptionSha256, proofSha256 }))) !==
          JSON.stringify(record.review.criteria.map(({ id, descriptionSha256, proofSha256 }) => ({ id, descriptionSha256, proofSha256 }))))
      return blocked('original-review-evidence-unavailable');
    // Exact pointer reads, never session enumeration. These are the persisted
    // authenticated accepted turns, not caller supplied expected text or hashes.
    const pointer = await input.storage.taskRuntime<{ key: string } | null>('chat-aide.get', { key: `task:${task.id}` });
    if (pointer) {
      const admission = await input.storage.taskRuntime<{
        taskId: string; employeeId: string; sessionId: string;
        requests: Array<{ runId: string; state: string; messageId: string; message: string; acceptedAt: string }>;
      } | null>('chat-aide.get', { key: pointer.key });
      if (!admission || admission.taskId !== task.id || admission.employeeId !== employeeId ||
          admission.sessionId !== run.chatSessionId || !Array.isArray(admission.requests) || admission.requests.length > 100)
        return blocked('original-occurrence-mismatch');
      for (const request of admission.requests.filter(item => item.runId === run.id)) {
        if (request.state !== 'accepted' || !id(request.messageId) || !timestamp(request.acceptedAt) ||
            Date.parse(request.acceptedAt) > event.createdAt ||
            typeof request.message !== 'string' || Buffer.byteLength(request.message) > 131072)
          return blocked('original-review-evidence-unavailable');
        result.requests.push({ messageId: request.messageId,
          messageSha256: createHash('sha256').update(request.message, 'utf8').digest('hex'), acceptedAt: request.acceptedAt });
      }
      if (!result.requests.length || new Set(result.requests.map(item => item.messageId)).size !== result.requests.length)
        return blocked('original-review-evidence-unavailable');
    }
    const currentTask = await tasks.getTaskForLifecycle(task.id);
    const currentJournal = await controller.read(run.id, task.id);
    const currentRoot = await durable.get(run.id);
    if (currentRoot?.state !== 'succeeded' || currentRoot.taskId !== task.id ||
        currentRoot.sessionId !== rootSessionId || currentRoot.finishedAt !== root.finishedAt)
      return blocked('canonical-acceptance-pending');
    if (!currentTask || aideTaskDefinitionSha256(currentTask) !== journal.definitionSha256 ||
        currentJournal?.root.runId !== run.id || currentJournal.definitionSha256 !== journal.definitionSha256 ||
        currentJournal.goalSha256 !== journal.goalSha256 || currentJournal.terminal !== 'accepted')
      return blocked('original-definition-changed');
    const occurrence = (value: TaskRunDetail) => {
      if (!id(value.chatSessionId) || !timestamp(value.finishedAt)) throw new Error('Original occurrence unavailable');
      return { taskId: value.taskId, runId: value.id, sessionId: value.chatSessionId,
        startedAt: value.startedAt, finishedAt: value.finishedAt };
    };
    return { ...result, state: 'verified', reason: 'none', observedAt: new Date().toISOString(),
      acceptance: { eventSequence: event.sequence, idempotencyKey: eventKey, createdAt: event.createdAt, ownerId: accepted.ownerId },
      review: { recordId: record.id, producer: occurrence(producerRun), reviewer: occurrence(reviewerRun),
        criteria: fresh.criteria.map(item => ({ id: item.id, descriptionSha256: item.descriptionSha256, proofSha256: item.proofSha256! })),
        proofs: freshReceipt.proofs.map(({ producerExecutionId, reviewerExecutionId, artifactSha256 }) =>
          ({ producerExecutionId, reviewerExecutionId, artifactSha256 })) } };
  } catch {
    // No raw verifier message, original paths, contents, goal or private history.
    return blocked('original-review-evidence-unavailable');
  }
}
