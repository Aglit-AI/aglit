import { createHash, randomUUID } from 'node:crypto';
import type { CreateTaskRequest, Task, TaskRunDetail } from '@aglit-ai/types';
import type { FileStorageManager } from '../core/file-storage-manager';
import {
  AIDE_UPSTREAM_REVISION, selectAideSearchNode,
  type AideTaskJournal, type AideExperimentRecord, type AideExperimentReview,
  type AideSearchDecision,
} from './aide-search-policy';

// Retain original controllers while ordinary chats and tasks use Codex directly.
export const AIDE_ADMISSION_ENABLED = false;

const DATABASE = 'task-aide-controller';
const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const key = (runId: string) => `run:${runId}`;
const roleKey = (taskId: string) => `leaf:${taskId}`;
const activeKey = (taskId: string) => `active:${taskId}`;

type Occurrence = { taskId: string; runId: string; sessionId: string; employeeId: string };
type Intent = Occurrence & { kind: 'experiment' | 'review'; recordId: string; prompt: string; name: string };
type LeafBinding = Occurrence & { rootRunId: string; kind: Intent['kind'] };
export interface AideControllerJournal extends AideTaskJournal {
  version: 1;
  upstreamRevision: string;
  root: Occurrence;
  goal: string;
  definitionSha256: string;
  startedAt: string;
  decision?: AideSearchDecision;
  intent?: Intent;
  reviewer?: Occurrence;
  terminal?: 'accepted';
  hold?: string;
  stoppedChild?: { taskId: string; runId: string; pausedUpdatedAt: string };
  failedChild?: { taskId: string; runId: string; observedUpdatedAt: string };
  rework?: { recordId: string; review: AideExperimentReview };
  reviewHistory?: Array<{ recordId: string; review: AideExperimentReview }>;
  continuedBlockedNodes?: Array<{ nodeId: string; authorizedAt: string }>;
  goalRevisions?: Array<{ goal: string; goalSha256: string; definitionSha256: string;
    criteria: AideTaskJournal['criteria']; records: AideExperimentRecord[]; intent?: Intent; reviewer?: Occurrence;
    stoppedChild?: AideControllerJournal['stoppedChild']; failedChild?: AideControllerJournal['failedChild'];
    rework?: AideControllerJournal['rework']; reviewHistory?: AideControllerJournal['reviewHistory']; amendedAt: string }>;
}

/** All callbacks belong to the existing authenticated scheduler owner. No model can
 * select an identity, grant permission, mark a review accepted, or write this store. */
export interface AideControllerHost {
  task(taskId: string): Promise<Task | null>;
  run(taskId: string, runId: string): Promise<TaskRunDetail | null>;
  occurrence(runId: string): Promise<{ taskId: string; sessionId: string | null; state: string } | null>;
  create(payload: CreateTaskRequest, taskId: string): Promise<Task>;
  dispatch(occurrence: Occurrence): Promise<{ runId: string; sessionId: string }>;
  continueWorker(occurrence: Occurrence, feedback: string, idempotencyKey: string): Promise<boolean>;
  inspect(input: {
    journal: AideControllerJournal; record: AideExperimentRecord;
    producerTask: Task; producerRun: TaskRunDetail; reviewerTask: Task; reviewerRun: TaskRunDetail;
  }): Promise<AideExperimentReview>;
}

export const aideTaskGoal = (task: Task): string => {
  const args = task.sequence?.tool?.config?.arguments;
  return typeof args?.message === 'string' ? args.message : '';
};
export const aideTaskDefinitionSha256 = (task: Task): string => digest({
  goal: aideTaskGoal(task), description: task.description,
  sequence: task.sequence, trigger: task.trigger, delegatedExecution: task.delegatedExecution,
});
const definitionHash = aideTaskDefinitionSha256;

/** A composer projection becomes executable only after the admission service
 * persists its complete human request and changes the source atomically with its goal. */
export function isAideTaskCandidate(task: Task): boolean {
  const node = task.sequence?.tool;
  return task.kind !== 'project' && task.source !== 'chat-session' &&
    task.reportHandoffPolicy !== 'hourly_persistent_chat' &&
    !task.systemTaskKey?.startsWith('daily-device-maintenance:') &&
    task.delegatedExecution?.role !== 'manager' && node?.type === 'call-tool' &&
    ['p1_chat', 'p1_system_chat'].includes(node.config.toolId) &&
    node.config.arguments?.action === 'send_message' && Boolean(aideTaskGoal(task).trim());
}

/** One durable transition per scheduler maintenance pass. Codex and native task
 * admission still execute every worker and review; there is no second daemon. */
export class AideControllerService {
  private static readonly locks = new Map<string, Promise<unknown>>();
  constructor(private readonly storage: Pick<FileStorageManager, 'get' | 'put'>) {}

  private async serialized<T>(runId: string, operation: () => Promise<T>): Promise<T> {
    const prior = AideControllerService.locks.get(runId) ?? Promise.resolve();
    const current = prior.catch(() => undefined).then(operation);
    AideControllerService.locks.set(runId, current);
    try { return await current; }
    finally { if (AideControllerService.locks.get(runId) === current) AideControllerService.locks.delete(runId); }
  }

  async read(runId: string, taskId?: string): Promise<AideControllerJournal | null> {
    const active = taskId ? await this.active(taskId) : null;
    if (active?.root.runId === runId) return active;
    return this.storage.get<AideControllerJournal>(DATABASE, key(runId));
  }
  async active(taskId: string): Promise<AideControllerJournal | null> {
    return this.storage.get<AideControllerJournal>(DATABASE, activeKey(taskId));
  }
  private async save(journal: AideControllerJournal): Promise<void> {
    // One atomic canonical row contains both active identity and the journal.
    // The per-run archive is secondary; a crash between writes cannot lose the
    // active intent or authorize a duplicate root admission.
    await this.storage.put(DATABASE, activeKey(journal.rootTaskId), journal);
    await this.storage.put(DATABASE, key(journal.root.runId), journal);
  }
  async isLeaf(task: Task): Promise<boolean> {
    const binding = await this.storage.get<LeafBinding>(DATABASE, roleKey(task.id));
    if (!binding) return false;
    if (binding.taskId !== task.id || binding.sessionId !== task.chatSessionId ||
        binding.employeeId !== task.sequence.tool.config.employeeId)
      throw new Error('AIDE leaf ownership changed; reconcile instead of starting a nested controller');
    return true;
  }
  /** Read-only attribution from the scheduler-owned binding, never task arguments. */
  async creationSource(task: Task): Promise<Occurrence | null> {
    const binding = await this.storage.get<LeafBinding>(DATABASE, roleKey(task.id));
    if (!binding) return null;
    if (binding.taskId !== task.id || binding.sessionId !== task.chatSessionId ||
        binding.employeeId !== task.sequence?.tool?.config?.employeeId)
      throw new Error('AIDE leaf ownership changed; historical creator is unavailable');
    const journal = await this.read(binding.rootRunId);
    if (!journal || journal.root.runId !== binding.rootRunId ||
        journal.root.taskId !== journal.rootTaskId) return null;
    return journal.root;
  }
  async begin(task: Task, root: Occurrence, startedAt: string, resolvedGoal?: string): Promise<boolean> {
    if (!isAideTaskCandidate(task) || await this.isLeaf(task)) return false;
    return this.serialized(`task:${task.id}`, async () => {
      const existing = await this.read(root.runId, task.id);
      if (existing) {
        if (digest(existing.root) !== digest(root) || existing.definitionSha256 !== definitionHash(task))
          throw new Error('AIDE original occurrence changed; preserved journal needs reconciliation');
        return true;
      }
      const active = await this.active(task.id);
      if (active && !active.terminal && active.root.runId !== root.runId)
        throw new Error('AIDE original goal already has a controller occurrence; resume that occurrence');
      const entryGoal = resolvedGoal ?? aideTaskGoal(task);
      const goal = task.description?.trim() && task.description.trim() !== entryGoal.trim()
        ? `${entryGoal}\n\nOriginal task description and criteria:\n${task.description}` : entryGoal;
      const goalSha256 = digest({ goal, description: task.description });
      await this.save({
        version: 1, upstreamRevision: AIDE_UPSTREAM_REVISION, root,
        rootTaskId: task.id, goal, goalSha256, definitionSha256: definitionHash(task), startedAt,
        // The whole original request stays an immutable acceptance requirement.
        // Workers may decompose it into todos, but cannot shrink this criterion.
        criteria: [{ id: 'goal', descriptionSha256: digest(goal) }], records: [],
      } satisfies AideControllerJournal);
      return true;
    });
  }

  async step(runId: string, rootTaskId: string, host: AideControllerHost): Promise<AideControllerJournal | null> {
    return this.serialized(runId, async () => {
      const journal = await this.read(runId, rootTaskId);
      if (!journal || journal.terminal) return journal;
      const save = async () => { await this.save(journal); return journal; };
      const rootTask = await host.task(journal.rootTaskId);
      if (!rootTask || rootTask.status !== 'active') {
        journal.hold = 'Original task stopped or unavailable'; return save();
      }
      if (definitionHash(rootTask) !== journal.definitionSha256) {
        journal.hold = 'Original definition changed; reconcile preserved criteria before continuing'; return save();
      }
      delete journal.hold;
      if (journal.records.some(record => record.review?.outcome === 'accepted')) {
        journal.terminal = 'accepted'; return save();
      }
      // An intent is written BEFORE both creation and admission. Reconcile exact
      // persisted task/run identities, never retry an unknown dispatch by cloning.
      if (journal.intent) {
        const intent = journal.intent;
        await this.bindIntent(journal);
        let leaf = await host.task(intent.taskId);
        if (!leaf) {
          const node = structuredClone(rootTask.sequence.tool);
          node.config.employeeId = intent.employeeId;
          node.config.arguments = { ...node.config.arguments, message: intent.prompt };
          for (const field of ['session_id', 'sessionId', 'create_session_id', 'createSessionId'])
            delete node.config.arguments[field];
          // Normal creation is explicitly pinned to the preallocated intent.
          // The native chat tool must never invent a replacement execution SID.
          node.config.arguments.create_session_id = intent.sessionId;
          leaf = await host.create({
            name: intent.name, description: intent.prompt, status: 'active',
            source: 'aide-experiment', parentTaskId: intent.kind === 'review'
              ? journal.records.find(record => record.id === intent.recordId)!.taskId : rootTask.id,
            chatSessionId: intent.sessionId, trigger: [], sequence: { tool: node },
            ...(rootTask.priority ? { priority: rootTask.priority } : {}),
            ...(rootTask.complexity ? { complexity: rootTask.complexity } : {}),
            ...(intent.kind === 'experiment' && rootTask.requiredResources
              ? { requiredResources: rootTask.requiredResources } : {}),
          }, intent.taskId);
        }
        const expectedParent = intent.kind === 'review'
          ? journal.records.find(record => record.id === intent.recordId)!.taskId : rootTask.id;
        if (leaf.parentTaskId !== expectedParent || leaf.chatSessionId !== intent.sessionId ||
            leaf.sequence.tool.config.employeeId !== intent.employeeId || aideTaskGoal(leaf) !== intent.prompt)
          throw new Error('AIDE admission identity/definition mismatch; reconcile original intent');
        const persistedRun = await host.run(intent.taskId, intent.runId);
        const durable = await host.occurrence(intent.runId);
        if (durable && (durable.taskId !== intent.taskId || durable.sessionId !== intent.sessionId))
          throw new Error('AIDE durable admission binding mismatch');
        if ((!durable || durable.state === 'waiting') && !persistedRun) {
          // Normal admission rechecks capacity, agent, dependencies and approvals.
          const admitted = await host.dispatch(intent);
          if (admitted.runId !== intent.runId || admitted.sessionId !== intent.sessionId)
            throw new Error('AIDE native dispatcher returned a different occurrence');
        }
        const run = await host.run(intent.taskId, intent.runId);
        if (!run) { journal.hold = 'Awaiting exact native admission receipt'; return save(); }
        if (run.chatSessionId !== intent.sessionId || !run.startedAt)
          throw new Error('AIDE persisted run receipt mismatch');
        const record = journal.records.find(record => record.id === intent.recordId)!;
        if (intent.kind === 'experiment') Object.assign(record, {
          taskId: intent.taskId, runId: intent.runId, sessionId: intent.sessionId, startedAt: run.startedAt,
        });
        else journal.reviewer = {
          taskId: intent.taskId, runId: intent.runId, sessionId: intent.sessionId, employeeId: intent.employeeId,
        };
        delete journal.intent;
        return save();
      }
      // Persist the negative review before handing its findings back to the exact
      // producer. Reconciliation never creates a replacement worker/chat.
      const lastReviewed = journal.records.at(-1);
      if (!journal.rework && lastReviewed?.review?.outcome === 'rework')
        journal.rework = { recordId: lastReviewed.id, review: lastReviewed.review };
      if (journal.rework) {
        const { recordId, review } = journal.rework;
        const record = journal.records.find(item => item.id === recordId);
        if (!record?.taskId || !record.runId || !record.sessionId)
          throw new Error('Rework lost its original producer binding');
        const resumed = await host.continueWorker({ taskId: record.taskId, runId: record.runId,
          sessionId: record.sessionId, employeeId: journal.root.employeeId },
          review.feedback, digest([runId, recordId, review.inspectionReceipt]));
        if (!resumed) { journal.hold = 'Waiting to continue the original worker; native holds are preserved'; return save(); }
        journal.reviewHistory = [...journal.reviewHistory ?? [], { recordId, review }];
        delete record.review;
        delete journal.rework;
        return save();
      }
      const pending = journal.records.find(record => !record.review && !record.generationError);
      if (pending) {
        if (!pending.taskId || !pending.runId) throw new Error('AIDE pending record has no durable admission intent');
        const producerTask = await host.task(pending.taskId);
        const producerRun = await host.run(pending.taskId, pending.runId);
        const durable = await host.occurrence(pending.runId);
        if (!producerTask || !producerRun || !durable) { journal.hold = 'Original worker receipt unavailable'; return save(); }
        pending.hypothesis = producerTask.name;
        if (['paused', 'cancelled'].includes(durable.state)) {
          journal.hold = durable.state === 'paused' ? 'Work is paused.' : 'Work was cancelled.'; return save();
        }
        if (durable.state === 'failed') {
          if (journal.failedChild?.runId !== pending.runId) journal.failedChild = {
            taskId: producerTask.id, runId: pending.runId, observedUpdatedAt: producerTask.updatedAt,
          };
          journal.hold = 'Native worker failed; repair and resume its exact task/run instead of generating more experiments';
          return save();
        }
        if (journal.failedChild?.runId === pending.runId && ['waiting', 'starting', 'running'].includes(durable.state)) {
          delete journal.failedChild; await save();
        }
        if (!['succeeded', 'failed'].includes(durable.state) || !producerRun.finishedAt) return journal;
        if (!journal.reviewer) {
          journal.intent = this.intent(journal, rootTask, pending, 'review', this.reviewPrompt(journal, pending));
          await this.bindIntent(journal); return save();
        }
        const reviewerTask = await host.task(journal.reviewer.taskId);
        const reviewerRun = await host.run(journal.reviewer.taskId, journal.reviewer.runId);
        const reviewOccurrence = await host.occurrence(journal.reviewer.runId);
        if (!reviewerTask || !reviewerRun || !reviewOccurrence) { journal.hold = 'Original reviewer receipt unavailable'; return save(); }
        if (['paused', 'cancelled'].includes(reviewOccurrence.state)) {
          journal.hold = reviewOccurrence.state === 'paused'
            ? 'The result check is paused.' : 'The result check was cancelled.'; return save();
        }
        if (reviewOccurrence.state === 'failed') {
          if (journal.failedChild?.runId !== reviewerRun.id) journal.failedChild = {
            taskId: reviewerTask.id, runId: reviewerRun.id, observedUpdatedAt: reviewerTask.updatedAt,
          };
          journal.hold = 'Native reviewer failed; repair and resume the same review occurrence'; return save();
        }
        if (journal.failedChild?.runId === reviewerRun.id && ['waiting', 'starting', 'running'].includes(reviewOccurrence.state)) {
          delete journal.failedChild; await save();
        }
        if (!['succeeded', 'failed'].includes(reviewOccurrence.state) || !reviewerRun.finishedAt) return journal;
        pending.review = await host.inspect({ journal, record: pending, producerTask, producerRun, reviewerTask, reviewerRun });
        delete journal.reviewer;
        const currentRoot = await host.task(journal.rootTaskId);
        if (!currentRoot || currentRoot.status !== 'active' || definitionHash(currentRoot) !== journal.definitionSha256) {
          journal.hold = 'Original goal stopped or changed during review; preserve the inspected result'; return save();
        }
        if (pending.review.outcome === 'rework') journal.rework = { recordId: pending.id, review: pending.review };
        if (pending.review.outcome === 'accepted') journal.terminal = 'accepted';
        if (pending.review.outcome === 'blocked') journal.hold = pending.review.feedback;
        return save();
      }
      if (journal.records.at(-1)?.review?.outcome === 'blocked' &&
          !journal.continuedBlockedNodes?.some(item => item.nodeId === journal.records.at(-1)!.id)) {
        journal.hold = journal.records.at(-1)!.review!.feedback; return save();
      }
      const random = { debugRoll: Math.random(), choiceRoll: Math.random() };
      const decision = selectAideSearchNode(journal, { numDrafts: 2, debugProbability: 0.5, maxDebugDepth: 8 }, random);
      if (decision.mode === 'wait') return journal;
      journal.decision = decision;
      const record: AideExperimentRecord = {
        id: randomUUID(), parentNodeId: decision.parentNodeId, mode: decision.mode,
        hypothesis: `${decision.mode} ${journal.records.length + 1}: ${rootTask.name}`,
      };
      journal.records.push(record);
      journal.intent = this.intent(journal, rootTask, record, 'experiment', this.workerPrompt(journal, record));
      await this.bindIntent(journal);
      return save();
    });
  }

  async recordControllerStop(runId: string, rootTaskId: string, child: { taskId: string; runId: string; pausedUpdatedAt: string }): Promise<void> {
    await this.serialized(runId, async () => {
      const journal = await this.read(runId, rootTaskId);
      if (journal && !journal.terminal) {
        journal.stoppedChild = child;
        await this.save(journal);
      }
    });
  }
  /** Only the admission service's persisted authenticated chat amendment may replace
   * criteria. Its acceptedManagedGoal preserves a package's immutable definition.
   * Existing leaves settle first; pauses/failures never authorize a new worker. */
  async reconcileAcceptedChatGoal(task: Task, runId: string, occurrence: AideControllerHost['occurrence'], nativeRun: AideControllerHost['run'], acceptedManagedGoal?: string, persistAcceptedDefinition?: () => Promise<unknown>): Promise<boolean> {
    return this.serialized(runId, async () => {
      const journal = await this.read(runId, task.id);
      const managedSource = (task as Task & { managedSource?: unknown }).managedSource;
      if (acceptedManagedGoal !== undefined &&
          (!acceptedManagedGoal.trim() || !managedSource || typeof managedSource !== 'object' || Array.isArray(managedSource)))
        throw new Error('Accepted managed chat goal requires its canonical package task');
      if (!journal || acceptedManagedGoal === undefined && task.source !== 'aide-chat-request' || task.status !== 'active' ||
          journal.root.sessionId !== task.chatSessionId || journal.root.employeeId !== task.sequence.tool.config.employeeId)
        throw new Error('Chat goal amendment lost its canonical controller binding');
      if (journal.definitionSha256 === definitionHash(task) &&
          (acceptedManagedGoal === undefined || journal.goal === acceptedManagedGoal)) return true;
      const children = [journal.intent, journal.reviewer,
        ...journal.records.filter(record => !record.review && !record.generationError)];
      for (const child of children) {
        if (!child?.runId) continue;
        const current = await occurrence(child.runId);
        if (!current && child === journal.intent && !await nativeRun(child.taskId!, child.runId)) {
          // The normal dispatcher cannot execute without its durable admission.
          // Preserve this unadmitted intent in the revision, then supersede it.
          continue;
        }
        if (!current || current.state !== 'succeeded') return false;
        if (current.taskId !== child.taskId || current.sessionId !== child.sessionId)
          throw new Error('Original child occurrence binding changed during goal reconciliation');
      }
      // Do not replace the live definition while a prior child still owns work.
      // The authenticated admission projects it only after every child settles.
      await persistAcceptedDefinition?.();
      journal.goalRevisions = [...journal.goalRevisions ?? [], {
        goal: journal.goal, goalSha256: journal.goalSha256, definitionSha256: journal.definitionSha256,
        criteria: journal.criteria, records: journal.records, intent: journal.intent, reviewer: journal.reviewer,
        stoppedChild: journal.stoppedChild, failedChild: journal.failedChild,
        rework: journal.rework, reviewHistory: journal.reviewHistory, amendedAt: new Date().toISOString(),
      }];
      journal.goal = acceptedManagedGoal ?? aideTaskGoal(task);
      journal.goalSha256 = digest({ goal: journal.goal, description: task.description });
      journal.definitionSha256 = definitionHash(task);
      journal.criteria = [{ id: 'goal', descriptionSha256: digest(journal.goal) }];
      journal.records = [];
      delete journal.intent;
      delete journal.reviewer;
      delete journal.terminal;
      delete journal.stoppedChild;
      delete journal.failedChild;
      delete journal.rework;
      delete journal.reviewHistory;
      delete journal.continuedBlockedNodes;
      delete journal.decision;
      delete journal.hold;
      await this.save(journal);
      return true;
    });
  }
  async authorizeContinuation(runId: string, rootTaskId: string): Promise<void> {
    await this.serialized(runId, async () => {
      const journal = await this.read(runId, rootTaskId);
      const last = journal?.records.at(-1);
      if (journal && last?.review?.outcome === 'blocked') {
        journal.continuedBlockedNodes = [...journal.continuedBlockedNodes ?? [],
          { nodeId: last.id, authorizedAt: new Date().toISOString() }];
        await this.save(journal);
      }
    });
  }

  private intent(journal: AideControllerJournal, task: Task, record: AideExperimentRecord,
    kind: Intent['kind'], prompt: string): Intent {
    const taskId = randomUUID(), runId = randomUUID(), sessionId = randomUUID();
    return { kind, recordId: record.id, taskId, runId, sessionId,
      employeeId: journal.root.employeeId,
      prompt: `Your current execution task/run/session: ${taskId}/${runId}/${sessionId}.\n\n` +
        'Rename or finish only your current execution task. The original controller and producer identities below are references, not your task.\n\n' + prompt,
      name: `${kind === 'review' ? 'Review: ' : ''}${task.name.replace(/^(?:\[AIDE\s+(?:draft|debug|improve|QA)\s*\d+\]\s*)+/i, '')}`.slice(0, 200) };
  }
  private async bindIntent(journal: AideControllerJournal): Promise<void> {
    const intent = journal.intent!;
    // Save the intent before its role binding: a crash can replay only this exact
    // preallocated occurrence. Role records are backend-owned, never source tags.
    await this.save(journal);
    await this.storage.put(DATABASE, roleKey(intent.taskId), {
      taskId: intent.taskId, runId: intent.runId, sessionId: intent.sessionId, employeeId: intent.employeeId,
      rootRunId: journal.root.runId, kind: intent.kind,
    } satisfies LeafBinding);
  }
  private workerPrompt(journal: AideControllerJournal, record: AideExperimentRecord): string {
    const parent = journal.records.find(item => item.id === record.parentNodeId);
    return [
      'You are an AIDE execution leaf running through the normal Aglit Codex harness and tools.',
      'Execute one concrete strategy toward the immutable goal below. Do not create another search controller.',
      'First rename this task with p1_task update to describe your specific hypothesis and what differs from the parent. Keep implementation steps as granular todos. Delegate normal bounded work if useful.',
      'Fix broken behavior and validate the actual delivered result. Preserve original task/authorization boundaries. Never deploy or send mail without authorization contained in the original goal.',
      'Keep generated reports in this task session with p1_file action=session_write. If the user requests another destination, deliver the report there and retain an identical full task-owned copy for the audit. Inspect both copies and compare their original server-issued checksums; give QA both paths and the successful task-copy view execution. This is artifact retention, not a replacement for verifying the requested destination. Do not copy source files or fabricate product proof to satisfy this rule.',
      'Before handoff use p1_file action=view on original outcome artifacts, including actual UI screenshots when visual behavior matters. Keep original absolute paths and execution IDs, not reconstructed summaries. Independently inspect the result yourself; a separate QA occurrence will repeat inspection.',
      'Finish this experiment with evidence and an honest result. The controller will choose the next strategy; a failed branch does not prove the goal impossible.',
      'The branch may finish even when its strategy fails; keep its result honest. Only the separate controller can accept the original goal.',
      `Selected policy: ${record.mode}; parent: ${record.parentNodeId ?? 'none'}`,
      `Original task/run/session: ${journal.root.taskId}/${journal.root.runId}/${journal.root.sessionId}`,
      parent ? `Parent task/run: ${parent.taskId}/${parent.runId}; feedback: ${parent.review?.feedback ?? parent.generationError}` : '',
      `Recent measured strategy history (read original task evidence before reusing it): ${JSON.stringify(journal.records.slice(-11, -1).map(item => ({
        id: item.id, title: item.hypothesis, taskId: item.taskId, runId: item.runId,
        outcome: item.review?.outcome, feedback: item.review?.feedback.slice(0, 600) ?? item.generationError,
      }))).slice(0, 8000)}`,
      journal.goalRevisions?.length ? `Preserved prior goal revisions and exact execution receipts: ${JSON.stringify(journal.goalRevisions)}` : '',
      journal.goalRevisions?.length ? 'The human added scope to this existing controller. Inspect the preserved original task/run evidence before acting. Reuse completed outcomes, preserve outstanding approvals and user holds, and never blindly replay a mutation or create duplicate workers.' : '',
      `Original goal SHA256: ${journal.goalSha256}`, 'Original goal:', journal.goal,
    ].filter(Boolean).join('\n\n');
  }
  private reviewPrompt(journal: AideControllerJournal, record: AideExperimentRecord): string {
    return [
      'You are the separate AIDE QA execution leaf. Inspect the original worker outcome; do not implement changes or start another controller.',
      `Producer task/run/session: ${record.taskId}/${record.runId}/${record.sessionId}`,
      'Use p1_task get_run and the original task chat/tool results to locate original artifacts. Read them with p1_file action=view. For UI requirements inspect actual image pixels and actual product behavior; commits, todos, claims, fabricated paths and resource links alone are insufficient. Reject regressions even if other todos completed.',
      'If a generated report has a task-owned audit copy, inspect both that copy and its user-requested destination and verify their server-issued checksums match. Use the task-owned copy for formal artifact proof. A missing or different requested destination is rework; an audit copy alone does not satisfy delivery.',
      'Review the ENTIRE original request, not a reduced child objective. accepted requires all requested behavior and high quality original evidence; otherwise rework. blocked requires a concrete external input/approval blocker. Exhaustion is not impossibility.',
      `Original goal SHA256: ${journal.goalSha256}`, 'Original goal:', journal.goal,
      'Your final assistant message must be only JSON with exactly these fields:',
      JSON.stringify({ outcome: 'accepted|rework|blocked', goalSha256: journal.goalSha256,
        feedback: 'Specific verified findings and next correction', criterionPassed: false, disqualified: false,
        proofs: [{ producerExecutionId: 'original successful p1_file view execution ID',
          reviewerExecutionId: 'your separate successful p1_file view execution ID',
          artifactPath: '/exact/original/path', artifactSha256: 'SHA256 of original bytes' }] }),
      'No valid inspection proof means rework, never accepted. Do not email or publish during this review.',
    ].join('\n\n');
  }
}
