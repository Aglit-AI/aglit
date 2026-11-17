import type { Task } from '@aglit-ai/types';
import type { MessageAuthor } from '@aglit-ai/types/generated/runtime-api-types';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { container, inject, singleton } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';
import { TaskService } from './task-service';
import { DurableTaskRuntimeStore } from '../../runtime/desktop-task-runtime';
import { AIDE_ADMISSION_ENABLED, AideControllerService } from './aide-controller-service';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { ChatHistoryService, readSessionConfig } from '../chat/chat-history-service';
import { writeSessionConfigFile } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { appendSessionTimelineEntry, readRecentSessionTimelineEntries } from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import { emitEventToSession, getActiveProviderInvocations, registerProviderInvocation, unregisterProviderInvocation, hasProviderInvocationOwnerForSession, isCurrentManagedGenerationProcess } from '../chat/chat-orchestrator-service';

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const isChatControlTurn = (message: string, hasAttachments = false): boolean =>
  !hasAttachments && /^(?:stop|pause|cancel|resume|continue)[.!?\s]*$/iu.test(message.trim());
export interface AcceptedChatRequest {
  employeeId: string;
  sessionId: string;
  messageId: string;
  message: string;
  attachments: readonly unknown[];
  requestedByEmail?: string;
  sender: MessageAuthor;
}
interface ChatRequest extends AcceptedChatRequest {
  acceptedAt: string;
  runId: string;
  state: 'pending' | 'admitted' | 'accepted';
}
interface Admission {
  version: 1;
  employeeId: string;
  sessionId: string;
  taskId?: string;
  initialGoal?: string;
  requests: ChatRequest[];
  hold?: string;
  lastProgressId?: string;
  pendingResultRunIds?: string[];
}
export interface ChatAideReceipt {
  taskId?: string;
  runId: string;
  sessionId: string;
  status: 'pending' | 'admitted' | 'accepted';
  message: string;
}

/** This store contains acceptance intents, never approval or provider authority. */
@singleton()
export class ChatAideAdmissionService {
  private readonly locks = new Map<string, Promise<unknown>>();
  constructor(@inject('StorageManager') private readonly storage: FileStorageManager) {}
  private key(employeeId: string, sessionId: string): string {
    return `session:${digest([employeeId, sessionId])}`;
  }
  private async locked<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const prior = this.locks.get(key) ?? Promise.resolve();
    const current = prior.catch(() => undefined).then(operation);
    this.locks.set(key, current);
    try { return await current; }
    finally { if (this.locks.get(key) === current) this.locks.delete(key); }
  }
  private async save(key: string, admission: Admission, deliveredRunId?: string): Promise<void> {
    const saved = await this.storage.taskRuntime<Admission>('chat-aide.save', { key, admission, deliveredRunId });
    Object.assign(admission, saved);
  }

  /** Every authenticated chat turn uses durable admission. Execution leaves and
   * internal continuations retain their existing owner instead of nesting controllers. */
  async willControl(employeeId: string, sessionId?: string): Promise<boolean> {
    if (!AIDE_ADMISSION_ENABLED || !sessionId) return false;
    const runtime = container.resolve(DurableTaskRuntimeStore);
    const occurrence = await runtime.getActiveBySessionId(sessionId) ??
      await runtime.getResumableBySessionId(sessionId);
    if (occurrence) {
      const task = await container.resolve(TaskService).getTaskForLifecycle(occurrence.taskId);
      if (task && await new AideControllerService(this.storage).isLeaf(task)) return false;
    }
    // Validate any retained binding before admitting a new goal in this chat.
    await this.ownsControl(employeeId, sessionId);
    return true;
  }

  /** Ownership check for internal dispatch, which cannot admit a new human request. */
  async ownsControl(employeeId: string, sessionId?: string): Promise<boolean> {
    if (!sessionId) return false;
    const admission = await this.storage.taskRuntime<Admission | null>('chat-aide.get', {
      key: this.key(employeeId, sessionId),
    });
    if (admission && (admission.employeeId !== employeeId || admission.sessionId !== sessionId))
      throw new Error('Original chat admission binding changed');
    if (AIDE_ADMISSION_ENABLED && admission?.requests.some(request => request.state !== 'accepted')) return true;
    const runtime = container.resolve(DurableTaskRuntimeStore);
    const occurrence = await runtime.getActiveBySessionId(sessionId) ??
      await runtime.getResumableBySessionId(sessionId);
    if (!occurrence) return false;
    const journal = await new AideControllerService(this.storage).read(occurrence.id, occurrence.taskId);
    if (!journal) return false;
    if (journal.root.employeeId !== employeeId || journal.root.sessionId !== sessionId ||
        journal.root.taskId !== occurrence.taskId || journal.root.runId !== occurrence.id)
      throw new Error('Original chat controller binding changed');
    return journal.terminal !== 'accepted' || occurrence.state !== 'succeeded';
  }
  async accept(input: AcceptedChatRequest): Promise<ChatAideReceipt | null> {
    if (!AIDE_ADMISSION_ENABLED) return null;
    const sender = input.sender;
    if (!sender?.id || !(sender.kind === 'user' && input.requestedByEmail === sender.id ||
        sender.kind === 'agent' && sender.id === 'local-sdk-operator' && sender.role === 'operator'))
      throw new Error('Controlled chat admission requires its authenticated user or local SDK operator principal');
    if (!input.employeeId || !input.sessionId || !input.messageId || !input.message.trim())
      throw new Error('AIDE chat admission requires the original accepted user turn');
    const controller = new AideControllerService(this.storage);
    const key = this.key(input.employeeId, input.sessionId);
    return this.locked(key, async () => {
      const existing = await this.storage.taskRuntime<Admission | null>('chat-aide.get', { key });
      if (existing && (existing.employeeId !== input.employeeId || existing.sessionId !== input.sessionId))
        throw new Error('Original chat admission binding changed');
      const runtime = container.resolve(DurableTaskRuntimeStore);
      const occurrence = existing?.taskId ? null : await runtime.getActiveBySessionId(input.sessionId) ??
        await runtime.getResumableBySessionId(input.sessionId);
      const taskId = existing?.taskId ?? occurrence?.taskId;
      const task = taskId ? await container.resolve(TaskService).getTaskForLifecycle(taskId) : null;
      if (task && await controller.isLeaf(task)) return null;
      const priorController = task ? await controller.active(task.id) : null;
      // Fresh and completed chats also persist their accepted turn before dispatch.
      // A backend-bound execution leaf above is the only provider-level exemption.
      if (isChatControlTurn(input.message, input.attachments.length > 0) && (existing?.taskId || priorController && !priorController.terminal)) {
        const original = await container.resolve(TaskService).getTaskForLifecycle(existing?.taskId ?? task!.id);
        const request = existing?.requests.find(entry => entry.state !== 'accepted') ?? existing?.requests.at(-1) ??
          (priorController ? { ...input, acceptedAt: new Date().toISOString(), runId: priorController.root.runId, state: 'admitted' as const } : undefined);
        if (!original || !request) throw new Error('Original controller is unavailable');
        const { TaskSchedulerService } = await import('./task-scheduler-service');
        const scheduler = container.resolve(TaskSchedulerService);
        const control = input.message.trim().replace(/[.!?]+$/u, '').toLowerCase();
        if (control === 'resume' || control === 'continue') {
          // An explicit user request uses the native continuation path. It cannot
          // resolve a pending approval or fabricate an accepted execution record.
          if (request.state === 'accepted' && existing) return this.receipt(existing, request);
          const canonical = await controller.active(original.id);
          if (canonical?.root.runId !== request.runId || canonical.root.sessionId !== input.sessionId)
            throw new Error('Original controller identity changed before continuation');
          const resumed = await scheduler.runTaskNow(original.id, { triggerSource: 'manual',
            runtime: { runId: request.runId, sessionId: input.sessionId } });
          if (resumed.runId !== request.runId || resumed.sessionId !== input.sessionId)
            throw new Error('Native continuation did not preserve the original controller occurrence');
        } else {
          const stopped = await container.resolve(TaskService).updateTask(original.id, {
            status: control === 'cancel' ? 'completed' : 'paused',
            ...(control === 'cancel' ? { resolution: 'cancelled' as const } : {}),
          });
          await scheduler.stopTaskForTerminalStatus(stopped);
        }
        const message = `Original controller received the user request: ${control}`;
        if (!existing) return { taskId: original.id, runId: request.runId, sessionId: input.sessionId, status: 'admitted', message };
        existing.hold = message;
        await this.save(key, existing);
        return this.receipt(existing, request);
      }
      if (isChatControlTurn(input.message, input.attachments.length > 0)) return null;
      const originalController = task ? await controller.active(task.id) : null;
      const originalOccurrence = originalController ? await container.resolve(DurableTaskRuntimeStore).get(originalController.root.runId) : null;
      const continueOriginal = originalController && (!originalController.terminal || originalOccurrence?.state !== 'succeeded');
      if (continueOriginal && (originalController.root.sessionId !== input.sessionId || originalController.root.employeeId !== input.employeeId))
        throw new Error('Original chat controller binding changed');
      const admission = await this.storage.taskRuntime<Admission>('chat-aide.accept', {
        key, request: structuredClone(input), acceptedAt: new Date().toISOString(),
        runId: continueOriginal ? originalController.root.runId : randomUUID(),
        ...(continueOriginal ? { originalController: { taskId: task!.id, goal: originalController.goal } } : {}),
      });
      const request = admission.requests.find(entry => entry.messageId === input.messageId)!;
      await this.advance(key, admission);
      return this.receipt(admission, request);
    });
  }

  private receipt(admission: Admission, request: ChatRequest): ChatAideReceipt {
    request = admission.requests.find(entry => entry.messageId === request.messageId) ?? request;
    return { taskId: admission.taskId, runId: request.runId, sessionId: admission.sessionId,
      status: request.state, message: admission.hold ?? (request.state === 'accepted'
        ? 'The requested work passed independent review.'
        : 'Your request is saved. Work will continue in this chat.') };
  }
  private async advance(key: string, admission: Admission): Promise<void> {
    // Only the current generation may dispatch; an HTTP acceptance never starts another daemon.
    if (!(await isCurrentManagedGenerationProcess())) return;
    const tasks = container.resolve(TaskService);
    if (!admission.taskId) {
      const linked = await tasks.ensureTaskForChatSession({ sessionId: admission.sessionId,
        employeeId: admission.employeeId, startedByUserTurn: true,
        title: admission.requests[0].message.split('\n')[0].slice(0, 100),
        requestedByEmail: admission.requests[0].requestedByEmail });
      if (!linked) throw new Error('Original chat task could not be persisted');
      admission.taskId = linked.taskId;
      await this.save(key, admission);
    }
    const task = await tasks.getTaskForLifecycle(admission.taskId);
    if (!task) { admission.hold = 'Original chat task is unavailable'; await this.save(key, admission); return; }
    if (task.status === 'paused' || task.resolution === 'cancelled') {
      admission.hold = 'Original chat task is paused or cancelled; preserve its explicit hold';
      await this.save(key, admission); return;
    }
    const request = admission.requests.find(entry => entry.state !== 'accepted');
    if (!request) return;
    const runtime = container.resolve(DurableTaskRuntimeStore);
    const controller = new AideControllerService(this.storage);
    const active = await controller.active(task.id);
    const goal = (admission.initialGoal ? [`Preserved original controller goal and criteria:\n${admission.initialGoal}`] : []).concat(admission.requests.map(entry => `Original accepted user turn (${entry.messageId}):\nSender (attribution only): ${JSON.stringify(entry.sender ?? { kind: 'unknown' })}\n${entry.message}\n\nOriginal attachments:\n${JSON.stringify(entry.attachments)}`)).join('\n\n');
    const goalUpdate = {
      status: 'active', source: 'aide-chat-request', description: goal, chatSessionId: admission.sessionId,
      sequence: { tool: { ...task.sequence.tool, config: { ...task.sequence.tool.config,
        employeeId: admission.employeeId, toolId: 'p1_chat', arguments: { action: 'send_message',
          message: goal, create_session_id: admission.sessionId, await_final_message: true } } } },
    } satisfies Partial<Task>;
    const projectGoal = async () => tasks.updateTask(task.id, goalUpdate);
    const activeOccurrence = active ? await runtime.get(active.root.runId) : null;
    if (active && (!active.terminal || activeOccurrence?.state !== 'succeeded')) {
      if (active.root.runId !== request.runId || active.root.sessionId !== admission.sessionId)
        throw new Error('An existing controller owns a different original occurrence');
      if (admission.requests.some(entry => entry.runId === request.runId && entry.state === 'pending')) {
        // Project the accepted goal onto the canonical saved task.
        const needsProjection = (task.description !== goal || task.source !== 'aide-chat-request');
        const amendedTask = needsProjection ? { ...task, ...goalUpdate } : task;
        const reconciled = await controller.reconcileAcceptedChatGoal(amendedTask, request.runId,
          runId => runtime.get(runId), (taskId, runId) => tasks.getTaskRun(taskId, runId),
          undefined, needsProjection ? projectGoal : undefined);
        admission.hold = reconciled ? undefined : 'Original execution must settle before reconciling the added request; native pauses and approvals are preserved';
        if (reconciled) for (const entry of admission.requests)
          if (entry.runId === request.runId) entry.state = 'admitted';
        await this.save(key, admission);
      }
      this.attachStream(this.receipt(admission, request), admission.employeeId);
      return;
    }
    if (hasProviderInvocationOwnerForSession(admission.sessionId)) {
      admission.hold = 'Waiting for the original chat provider to release its occurrence';
      await this.save(key, admission); return;
    }
    const durable = await runtime.get(request.runId);
    if (durable) {
      if (durable.taskId !== task.id || durable.sessionId !== admission.sessionId)
        throw new Error('AIDE chat occurrence binding changed');
      if (['failed', 'paused', 'cancelled', 'succeeded'].includes(durable.state)) {
        admission.hold = `Original occurrence is ${durable.state}; reconcile or explicitly resume its native task`;
      } else {
        request.state = 'admitted';
        this.attachStream(this.receipt(admission, request), admission.employeeId);
      }
      await this.save(key, admission); return;
    }
    await projectGoal();
    const sessionPath = resolveSessionPath(this.storage, { employeeId: admission.employeeId, sessionId: admission.sessionId });
    await writeSessionConfigFile(path.join(sessionPath, 'session-config.json'), {
      ...readSessionConfig(sessionPath), taskId: task.id, aideChatAdmission: true,
    });
    delete admission.hold;
    await this.save(key, admission);
    try {
      const { TaskSchedulerService } = await import('./task-scheduler-service');
      await container.resolve(TaskSchedulerService).runTaskNow(task.id, {
        triggerSource: 'scenario', runtime: { runId: request.runId, sessionId: admission.sessionId },
      });
      for (const entry of admission.requests) if (entry.runId === request.runId) entry.state = 'admitted';
      this.attachStream(this.receipt(admission, request), admission.employeeId);
    } catch (error) {
      admission.hold = error instanceof Error ? error.message : 'Original controller admission is unresolved';
    }
    await this.save(key, admission);
  }
  /** Called by the existing scheduler against its canonical task snapshot. */
  async reconcile(): Promise<void> {
    // This index contains unfinished admissions only, including a crash before task linking.
    for (const pointer of await this.storage.taskRuntime<Array<{ key: string }>>('chat-aide.pending')) {
      if (AIDE_ADMISSION_ENABLED) {
        await this.locked(pointer.key, async () => {
          const admission = await this.storage.taskRuntime<Admission | null>('chat-aide.get', { key: pointer.key });
          if (admission) await this.advance(pointer.key, admission);
        });
      }
      // Previously accepted results can still need delivery after admission is disabled.
      const admission = await this.storage.taskRuntime<Admission | null>('chat-aide.get', { key: pointer.key });
      for (const runId of admission?.pendingResultRunIds ?? []) {
        const journal = await new AideControllerService(this.storage).read(runId, admission!.taskId);
        const review = journal?.records.find(record => record.review?.outcome === 'accepted')?.review;
        if (!review?.inspectionReceipt || journal?.terminal !== 'accepted') continue;
        const receipt = JSON.parse(review.inspectionReceipt) as { proofs?: Array<{ artifactPath: string; artifactSha256: string }> };
        await this.progress(admission!.taskId!, runId, review.feedback, true,
          (receipt.proofs ?? []).map(proof => ({ path: proof.artifactPath, sha256: proof.artifactSha256 })));
      }
    }
  }
  attachStream(receipt: ChatAideReceipt, employeeId: string, writeEvent?: (event: Record<string, unknown>) => void, streamId = receipt.sessionId): void {
    if (!receipt.taskId || receipt.status !== 'admitted') return;
    const existing = getActiveProviderInvocations(true).find(entry => entry.sessionId === receipt.sessionId && entry.provider === 'task');
    if (existing && !writeEvent) return;
    registerProviderInvocation(streamId, { employeeId, sessionId: receipt.sessionId,
      taskId: receipt.taskId, startTime: Date.now(), provider: 'task', status: 'active',
      title: 'Working on your request', ...(writeEvent ? { writeEvent } : {}) }, { persist: false });
  }
  async progress(taskId: string, runId: string, summary: string, accepted: boolean, artifacts: readonly { path: string; sha256: string }[] = []): Promise<void> {
    const pointer = await this.storage.taskRuntime<{ key: string } | null>('chat-aide.get', { key: `task:${taskId}` });
    if (!pointer) return;
    await this.locked(pointer.key, async () => {
      const admission = await this.storage.taskRuntime<Admission | null>('chat-aide.get', { key: pointer.key });
      const request = admission?.requests.find(entry => entry.runId === runId);
      if (!admission || !request) return;
      let content = summary;
      if (accepted) {
        const journal = await new AideControllerService(this.storage).read(runId, taskId);
        const producer = journal?.records.find(record => record.review?.outcome === 'accepted');
        if (!producer?.taskId || !producer.runId || !producer.sessionId || journal?.terminal !== 'accepted')
          throw new Error('Accepted controller has no canonical independently reviewed producer');
        const originalRun = await container.resolve(TaskService).getTaskRun(producer.taskId, producer.runId);
        const durable = await container.resolve(DurableTaskRuntimeStore).get(producer.runId);
        if (durable?.taskId !== producer.taskId || durable.sessionId !== producer.sessionId ||
            durable.state !== 'succeeded' || originalRun?.chatSessionId !== producer.sessionId || !originalRun.finishedAt)
          throw new Error('Reviewed producer occurrence is unavailable for final reply delivery');
        const history = await container.resolve(ChatHistoryService).getConversationById(producer.sessionId,
          journal.root.employeeId, { includeMessages: true, includeToolExecutions: false, includeFullToolData: false, messageLimit: 100 });
        const start = Date.parse(originalRun.startedAt), end = Date.parse(originalRun.finishedAt);
        const reply = history?.messages.filter(message => message.role === 'assistant' && !message.hidden &&
          (message.messageType === 'message' || message.finalized === true) &&
          Date.parse(String(message.timestamp)) >= start && Date.parse(String(message.timestamp)) <= end).at(-1);
        if (!reply?.content) throw new Error('Canonical reviewed worker final reply is not yet available');
        // Proofs may be source files or audit JSON. Keep them as artifacts; publish
        // the producer's user-facing final reply instead of dumping file bytes.
        const links = artifacts.map(proof => `[Reviewed artifact](${proof.path})`).join('\n');
        content = `${reply.content}\n\nIndependent review: ${producer.review!.feedback}${links ? `\n\n${links}` : ''}`;
      }
      const messageId = `aide-${digest([runId, content])}`;
      if (admission.lastProgressId !== messageId) {
        const sessionPath = resolveSessionPath(this.storage, { employeeId: admission.employeeId, sessionId: admission.sessionId });
        const metadata = { messageId, taskId, taskRunId: runId, source: 'aide-controller',
          messageType: 'message', chatDelivery: accepted ? 'reply' : 'progress' };
        const entry = readRecentSessionTimelineEntries(sessionPath, { limit: 100 })
          .find(entry => (entry.metadata as Record<string, unknown> | undefined)?.messageId === messageId) ??
          appendSessionTimelineEntry(sessionPath, { role: 'assistant', content,
            timestamp: new Date().toISOString(), metadata });
        admission.lastProgressId = messageId;
        emitEventToSession(admission.sessionId, { type: 'message_added', message: {
          id: messageId, role: 'assistant', content, timestamp: entry.timestamp,
          messageType: 'message', metadata: { ...metadata, timelineSequence: entry.sequence },
        } });
      }
      if (accepted) for (const entry of admission.requests) if (entry.runId === runId) entry.state = 'accepted';
      await this.save(pointer.key, admission, accepted ? runId : undefined);
      if (accepted) {
        if (admission.requests.every(entry => entry.state === 'accepted'))
          emitEventToSession(admission.sessionId, { type: 'session_finalized', finalMessage: content, summary: content, source: 'aide-controller' });
        for (const entry of getActiveProviderInvocations(true))
          if (entry.sessionId === admission.sessionId && entry.provider === 'task' && entry.taskId === taskId)
            unregisterProviderInvocation(entry.streamId, { persist: false });
      }
    });
  }
}
