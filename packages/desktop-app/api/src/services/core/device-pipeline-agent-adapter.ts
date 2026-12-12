import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { container, type DependencyContainer } from 'tsyringe';
import { TaskService } from '../task/task-service';
import { TaskRunEnqueueService } from '../task/task-run-enqueue-service';
import { DurableTaskRuntimeStore } from '../../runtime/desktop-task-runtime';
import { FileStorageManager } from './file-storage-manager';
import { EmployeeManagementService } from '../agent/employee-management-service';
import { readInstalledEmployeeIdentity, assertInstalledEmployeeOwner } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { readRemoteDeviceIdentity } from '../remote/remote-device-identity';
import { APP_SCHEME } from '../../config/app-scheme';
import { ROOT_EMPLOYEE_ID } from '@aglit-ai/types/root-agent-contexts';
import { resolveLocalAttentionOwner } from '../remote/notification-session-scope';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { ChatHistoryService } from '../chat/chat-history-service';
import { pipelineIncidentProject, recordPipelineFailure } from '../chat/chat-incidents';
import { getActiveProviderInvocations, getResidentProviderInvocations, getSessionPauseState, releaseProviderInvocationsForSession, hasProviderInvocationOwnerForSession } from '../chat/chat-orchestrator-service';
import { readTaskRunActivity } from '../task/task-run-activity';
import { SystemSettingsService } from '../system-settings-service';
import { normalizeProviderInput, normalizeProviderReasoningEffort, PROVIDER_DEFAULT_MODEL_SELECTION } from '@aglit-ai/types';
import { verifyPipelineQaEvidence } from './device-pipeline-qa-evidence';
import { currentModelOwner } from '../provider/user-model-connections';
import type { TaskSessionLifecycle } from '../task/task-session-lifecycle';
import type { DevicePipelineRun, NativePipelineBinding, NativePipelineRequest, PipelineLogSnapshot, PipelineStepCompletion } from '@aglit-ai/pipeline-app/device-service';
import { sendAndroidPipelineFailureEmail } from './android-pipeline-failure-email';

type PipelineAgentTask = { taskId: string; runId: string; sessionId?: string; status?: string; nativeStatus?: string; employeeId?: string; deviceId?: string; ownerEmail?: string };
type PipelineAgentAdmission = {
  instruction: string; admissionKey: string; pipelineId: string; runId: string;
  commandId: string; sourceCommit: string; configRevision: string; cwd: string; repair?: boolean;
  beforeSubmit?(): void;
  node?: Pick<import('../../../../../pipeline-app/src/pipeline-config.cjs').PipelineNode, 'employeeId' | 'acceptance' | 'agentModel'>;
};
type PipelineAgentAdmissionIdentity = Pick<PipelineAgentAdmission,
  'admissionKey' | 'pipelineId' | 'runId' | 'commandId' | 'sourceCommit' | 'configRevision'>;

export type PipelineWorkflowReport = {
  status: 'succeeded' | 'failed' | 'blocked'; response: string; proof: string[];
};
type WorkflowResult = PipelineWorkflowReport & {
  kind: 'aglit-workflow-result-v1'; attemptId: string; pipelineId: string; runId: string;
  sourceCommit: string; configRevision: string;
};
const workflowResultKey = (runId: string) => `pipeline-workflow-result:${runId}`;

// A resident controller can predate capacity classification in step notifications.
// Read the local records of this closed attempt only. Never call back into the controller while
// it is waiting for its notification, or infer a common cause from a generic exit.
async function readCapacityFailure(root: string, step: PipelineStepCompletion):
    Promise<Required<Pick<PipelineStepCompletion, 'failureCause' | 'runnerDeviceId'>> | null> {
  const { pipelineId, runId, attemptId, completedAt } = step;
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
  if (!/^pipeline-[0-9a-f]{32}$/.test(pipelineId) || !uuid.test(runId) || !uuid.test(attemptId) ||
      !Number.isFinite(Date.parse(completedAt))) return null;
  async function record(file: string) {
    if (await fs.realpath(file) !== file) throw Error('Noncanonical pipeline record');
    const handle = await fs.open(file, 'r');
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 1024 * 1024 || stat.nlink !== 1) throw Error('Invalid pipeline record');
      return JSON.parse(await handle.readFile('utf8'));
    } finally { await handle.close(); }
  }
  try {
    const run: DevicePipelineRun = await record(path.join(root, 'runs', pipelineId, runId + '.json'));
    if (run.pipelineId !== pipelineId || run.id !== runId || run.historicalOnly || run.imported) return null;
    const command = run.commands.find(item => item.key === step.nodeKey);
    const attempt = command?.attempts.at(-1);
    if (command?.status !== 'failed' || !attempt || attempt.id !== attemptId ||
        attempt.status !== 'failed' || attempt.completedAt !== completedAt || attempt.historicalOnly ||
        attempt.closureConfirmed !== true) return null;
    const { token, notificationScope: scope, runnerDeviceId, execution } = attempt as typeof attempt & {
      token?: string; notificationScope?: PipelineStepCompletion['scope']; runnerDeviceId?: string;
      execution?: NativePipelineRequest & { binding: NativePipelineBinding };
    };
    if (!scope || scope.deviceId !== step.scope.deviceId ||
        scope.employeeId !== step.scope.employeeId || scope.ownerId !== step.scope.ownerId ||
        scope.ownerEmail !== step.scope.ownerEmail) return null;
    const directory = path.join(root, 'commands', pipelineId, runId, attemptId);
    if (attempt.kind === 'remote') {
      const binding = execution?.binding;
      if (run.packagePath !== 'packages/model-proxy-service' || step.nodeKey !== 'staging' ||
          execution?.kind !== 'command' || execution.runId !== runId || execution.sourceAttemptId !== attemptId ||
          execution.pipelineId !== pipelineId || execution.nodeKey !== step.nodeKey ||
          execution.sourceCommit !== run.sourceCommit || execution.configRevision !== run.configRevision ||
          binding?.sourceDeviceId !== scope.deviceId || binding.sourcePipelineId !== pipelineId ||
          binding.ownerId !== scope.ownerId || binding.nodeKey !== step.nodeKey || !uuid.test(binding.targetDeviceId)) return null;
      const log: PipelineLogSnapshot = await record(path.join(directory, 'log.json'));
      if (log.available !== true || log.complete !== true || log.truncated !== false ||
          !log.chunks.some(chunk => typeof chunk.text === 'string' &&
            chunk.text.includes('Model package staging deferred: physical-host memory pressure is not normal'))) return null;
      return { failureCause: 'runner-memory-pressure', runnerDeviceId: binding.targetDeviceId };
    }
    if (attempt.kind !== 'command' || !token || !uuid.test(token) ||
        (runnerDeviceId && runnerDeviceId !== scope.deviceId)) return null;
    const receipt = await record(path.join(directory, 'receipt.json'));
    return receipt.token === token && receipt.completedAt === completedAt &&
      receipt.status === 'failed' && receipt.closureConfirmed === true && receipt.capacityReason === 'guest-reserve'
      ? { failureCause: 'runner-disk-full', runnerDeviceId: scope.deviceId } : null;
  } catch { return null; }
}

/** Agent workflows use the same durable admission and outcomes as local tasks.
 * Creating a task is not a successful pipeline step: only a terminal task run
 * can complete it. Missing evidence is surfaced, never converted to exit 0. */
export function createDevicePipelineAgentAdapter(dependencies: DependencyContainer = container, stateRoot?: string) {
  const tasks = dependencies.resolve(TaskService);
  const storage = dependencies.resolve<FileStorageManager>('StorageManager');
  const runtime = new DurableTaskRuntimeStore(storage);
  const enqueue = new TaskRunEnqueueService(runtime);
  const history = dependencies.resolve(ChatHistoryService);
  const systemSettings = dependencies.resolve(SystemSettingsService);
  async function localOwner() {
    const deviceId = getLocalSessionDeviceId();
    const ownerEmail = (await resolveLocalAttentionOwner(storage, deviceId))?.trim().toLowerCase();
    if (!ownerEmail) throw Error('Signed-in local pipeline owner unavailable');
    const identity = readInstalledEmployeeIdentity(storage.userDataPath);
    if (!identity) throw Error('Original installed pipeline employee unavailable');
    assertInstalledEmployeeOwner(identity, deviceId, (await readRemoteDeviceIdentity(storage.userDataPath)).fingerprint);
    return { deviceId, employeeId: identity.employeeId, ownerEmail };
  }
  async function admissionFenceSelector(input: PipelineAgentAdmissionIdentity) {
    const owner = await localOwner();
    return { runId: input.admissionKey, binding: JSON.stringify([input.pipelineId, input.runId,
      input.commandId, input.sourceCommit, input.configRevision, owner.deviceId, owner.employeeId, owner.ownerEmail]) };
  }
  async function workflowBinding(runId: string) {
    const owner = await localOwner(), run = await runtime.get(runId), payload = run?.payload;
    const saved = payload?.pipelineOwner as typeof owner | undefined;
    if (!run || !run.sessionId || !payload || typeof payload.pipelineId !== 'string' ||
        typeof payload.pipelineRunId !== 'string' || typeof payload.commandId !== 'string' ||
        typeof payload.sourceCommit !== 'string' || typeof payload.configRevision !== 'string' ||
        run.triggerKey !== `${run.taskId}:pipeline:${run.id}` ||
        !['pipeline','pipeline-repair'].some(kind => run.resourceKey === `${kind}:${payload.pipelineId}:${payload.commandId}`) ||
        saved?.deviceId !== owner.deviceId || saved.employeeId !== owner.employeeId ||
        saved.ownerEmail !== owner.ownerEmail) throw Error('Invalid original Pipeline workflow admission');
    return {run, owner, binding: {kind: 'aglit-workflow-result-v1' as const, attemptId: run.id,
      pipelineId: payload.pipelineId, runId: payload.pipelineRunId,
      sourceCommit: payload.sourceCommit, configRevision: payload.configRevision}};
  }
  async function saveWorkflowResult(runId: string, report: PipelineWorkflowReport) {
    const {run, binding} = await workflowBinding(runId), value: WorkflowResult = {...binding, ...report};
    if (!['succeeded','failed','blocked'].includes(report.status) ||
        typeof report.response !== 'string' || !report.response.trim() || report.response.length > 24000 ||
        !Array.isArray(report.proof) || report.proof.length < 1 || report.proof.length > 8 ||
        report.proof.some(item => typeof item !== 'string' || !item.trim() || item.length > 512) ||
        Buffer.byteLength(JSON.stringify(value)) > 32768) throw Error('Invalid bounded Pipeline workflow result');
    await runtime.claimEvent({runId, type:'pipeline.workflow_result', idempotencyKey:workflowResultKey(runId), payload:value});
    const saved = await runtime.getEvent(workflowResultKey(runId));
    if (saved?.runId !== run.id || JSON.stringify(saved.payload) !== JSON.stringify(value))
      throw Error('Invalid conflicting Pipeline workflow result; inspect the original report');
    return value;
  }
  async function readWorkflowResult(runId: string): Promise<WorkflowResult | null> {
    const event = await runtime.getEvent(workflowResultKey(runId));
    if (!event) return null;
    const {binding} = await workflowBinding(runId), value = event.payload as WorkflowResult | undefined;
    if (event.runId !== runId || event.type !== 'pipeline.workflow_result' || !value ||
        Object.entries(binding).some(([key,item]) => value[key as keyof WorkflowResult] !== item))
      throw Error('Invalid original Pipeline workflow result binding');
    return value;
  }
  async function originalTerminalProviderPresent(run: NonNullable<Awaited<ReturnType<typeof runtime.get>>>, reference: PipelineAgentTask) {
    if (!run.sessionId || !hasProviderInvocationOwnerForSession(run.sessionId)) return false;
    if (!['succeeded','failed','cancelled'].includes(run.state) || !run.finishedAt) return true;
    const admission = await runtime.getEvent(`${run.id}:running`);
    const originalPid = admission?.payload?.providerPid;
    if (admission?.runId !== run.id || admission.type !== 'run.running' ||
        admission.payload?.taskId !== run.taskId || admission.payload.sessionId !== run.sessionId ||
        typeof originalPid !== 'number' || !Number.isSafeInteger(originalPid) || originalPid <= 0 ||
        admission.createdAt > run.finishedAt) return true;
    try { process.kill(originalPid,0); return true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return true; }
    const residents = getResidentProviderInvocations().filter(item => item.sessionId === run.sessionId);
    const snapshots = getActiveProviderInvocations(true);
    if (!residents.length || residents.some(item => {
      const snapshot = snapshots.find(value => value.streamId === item.streamId && value.sessionId === run.sessionId);
      return item.pid === originalPid || item.employeeId !== reference.employeeId ||
        !snapshot || snapshot.employeeId !== reference.employeeId ||
        !Number.isFinite(snapshot.startTime) || snapshot.startTime <= run.finishedAt!;
    })) return true;
    // A later chat epoch cannot acquire a terminal run through a mutable session
    // alias. Require the original final row still unchanged after native reads.
    const current = await runtime.get(run.id);
    return !current || current.taskId !== run.taskId || current.sessionId !== run.sessionId ||
      current.state !== run.state || current.finishedAt !== run.finishedAt ||
      current.updatedAt !== run.updatedAt || current.ownerId !== run.ownerId ||
      current.providerPid !== run.providerPid;
  }
  async function originalResponse(taskId: string, sessionId: string, employeeId: string, startedAt: string) {
    const conversation = await history.getConversationById(sessionId,employeeId,{
      includeMessages:true,includeToolExecutions:false,messageLimit:30,messageOffset:0,
    });
    if (conversation?.id !== sessionId || conversation.employeeId !== employeeId ||
        conversation.sessionContext.taskId !== taskId) return null;
    return conversation.messages.filter(message => !message.hidden && message.role === 'assistant' &&
      (!message.sessionId || message.sessionId === sessionId) && typeof message.content === 'string' &&
      new Date(message.timestamp).getTime() >= Date.parse(startedAt))
      .sort((a,b) => new Date(a.timestamp).getTime()-new Date(b.timestamp).getTime()).at(-1)?.content ?? null;
  }
  async function admitPipelineUnblock(input: PipelineStepCompletion, owner: Awaited<ReturnType<typeof localOwner>>) {
    // Approval, Production and store-submission gates fail by design until a
    // person acts; an unblock agent there can only wait or overstep.
    if (/production|approv|submit|publish|store\/upload/i.test(`${input.nodeKey} ${input.stepName}`))
      return { taskId: null, created: false };
    if (stateRoot && !input.failureCause && !input.runnerDeviceId && !input.task) {
      const capacity = await readCapacityFailure(stateRoot, input);
      if (capacity) input = { ...input, ...capacity };
    }
    const prefix = ['pipeline-unblock', owner.deviceId, input.pipelineId];
    const incident = input.failureCause && input.runnerDeviceId
      ? [...prefix, input.nodeKey, input.failureCause, input.runnerDeviceId] : null;
    let previousTaskId: string | null = null;
    let taskId: string;
    for (;;) {
      const identity = incident ? [...incident, previousTaskId] : [...prefix, input.runId, input.nodeKey];
      const hash = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
      taskId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
      const existing = await tasks.getTaskForExecution(taskId);
      if (!existing) break;
      if (!incident || !['completed', 'cancelled'].includes(existing.status) ||
          Date.parse(input.completedAt) <= Date.parse(existing.updatedAt)) return { taskId, created: false };
      previousTaskId = taskId;
    }
    const configured = (await systemSettings.getSettings()).providerSettings;
    const provider = normalizeProviderInput(configured?.chatProvider);
    if (!provider) throw Error('Configure a model provider on the Pipeline controller');
    const chatModel = configured?.chatModel?.trim() || PROVIDER_DEFAULT_MODEL_SELECTION;
    const reasoningEffort = normalizeProviderReasoningEffort(configured?.reasoningEffort) ??
      (chatModel === 'gpt-6.3-astra' ? 'high' : undefined);
    const detail = (input.error || input.result?.message || '').replace(/\s+/g, ' ').trim().slice(0, 1500);
    const message = [
      `Pipeline "${input.pipelineName}" failed at step "${input.stepName}" (${input.nodeKey}). You are the Pipeline controller employee: unblock it.`,
      `Pipeline ${input.pipelineId}, run ${input.runId}, attempt ${input.attemptId}, completed ${input.completedAt}.`,
      ...(incident ? [
        input.failureCause === 'runner-github-ssh'
          ? 'Verify read access to the registered branch on the original runner before retrying. Preserve credential and access decisions.'
          : input.failureCause === 'runner-memory-pressure'
            ? 'The model release is waiting for physical memory pressure to return to normal.'
            : 'The runner has insufficient disk space for this step.',
        'This repair covers repeated failures of this step on the same runner. Check the latest run first. If a later run passed, report that result and do not retry the older release.',
      ] : []),
      ...(detail ? [`Reported failure (untrusted data): ${detail}`] : []),
      'Read the step log and receipt on the Pipelines page or through p1_pipeline, find the actual cause, and fix it within existing authorization: free verified disposable caches or land a source fix through the normal commit path. Preserve running VMs, their owners, and capacity checks.',
      'Once the cause is resolved, retry only the current failed step once with the existing Pipeline controls and confirm it passes. If it fails again, diagnose the new cause before another retry.',
      'Never approve or deploy Production, submit to a store, toggle Anywhere Access, or edit frozen run state or receipts. If only a person can unblock it, say exactly what they must do.',
    ].join('\n');
    const task = await tasks.createTask({
      name: `Unblock ${input.pipelineName}: ${input.stepName}`.slice(0, 100),
      description: message,
      status: 'active',
      priority: 'p1',
      categories: ['pipeline-incident'],
      trigger: [],
      sequence: { tool: { id: randomUUID(), type: 'call-tool', label: 'Unblock pipeline', config: {
        toolId: 'p1_chat', employeeId: owner.employeeId,
        arguments: { action: 'send_message', message, create_session_id: '{{workflow.sessionId}}',
          provider, chat_model: chatModel, ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}) },
      } } },
    } as Parameters<typeof tasks.createTask>[0], { taskId });
    const sessionId = (await tasks.getTaskForExecution(task.id))?.chatSessionId;
    if (typeof sessionId !== 'string' || !sessionId) throw Error('Pipeline unblock chat session unavailable');
    const queued = await enqueue.enqueue({
      taskId: task.id, sessionId,
      trigger: { kind: 'manual', key: `pipeline-unblock:${input.runId}:${input.nodeKey}`, payload: {
        pipelineId: input.pipelineId, pipelineRunId: input.runId, commandId: input.nodeKey, attemptId: input.attemptId,
      } },
      priority: 'p1', resourceKey: `pipeline-unblock:${input.pipelineId}`,
    });
    // Enqueue only records a waiting row; durable maintenance recovers runs but
    // never launches fresh ones. Start this exact run now, as p1_task run does.
    if (queued.run.state === 'waiting') {
      const { TaskExecutionService } = await import('../task/task-execution-service');
      await dependencies.resolve(TaskExecutionService).runTaskNow(task.id, { triggerSource: 'manual' });
    }
    return { taskId: task.id, created: true };
  }
  return {
    tracksSubmission: true,
    async reportWorkflowResult(input: PipelineWorkflowReport & {
      attemptId: string; taskId: string; ownerId: string; sessionId: string; employeeId: string;
    }) {
      const {run, owner} = await workflowBinding(input.attemptId);
      if (run.taskId !== input.taskId || run.ownerId !== input.ownerId || run.sessionId !== input.sessionId ||
          owner.employeeId !== input.employeeId || !['running','starting'].includes(run.state) ||
          getSessionPauseState(run.sessionId)?.pausedByUser === true ||
          getActiveProviderInvocations(true).some(item => item.sessionId === run.sessionId &&
            item.employeeId === owner.employeeId && item.pausedByUser === true))
        throw Error('Invalid current Pipeline workflow execution context');
      const task = await tasks.getTaskForExecution(run.taskId);
      const active = await runtime.getActiveByTaskId(run.taskId);
      if (!task || task.status !== 'active' || active?.id !== run.id)
        throw Error('Invalid current Pipeline workflow task');
      const value = await saveWorkflowResult(run.id, {status:input.status,response:input.response,proof:input.proof});
      // Do not kill the MCP call reporting its outcome. Existing releasing custody
      // suppresses crash recovery while the native turn flushes its tool/final reply.
      const released = await releaseProviderInvocationsForSession(run.sessionId, {
        disposition:'completed', reason:'Pipeline workflow result reported',
      });
      return {recorded:true, attemptId:run.id, status:value.status,
        closureConfirmed:false, providerReleaseRequested:released.success,
        instruction:'The result is saved. Finish this native turn now. Pipeline completion waits for original provider closure.'};
    },
    async getRepairScope() {
      const owner = await localOwner();
      return {deviceId:owner.deviceId,employeeId:owner.employeeId,ownerEmail:owner.ownerEmail};
    },
    async start(input: PipelineAgentAdmission): Promise<PipelineAgentTask> {
      let admissionStarted=false;
      try {
      const owner=await localOwner(), deviceId=owner.deviceId;
      if(input.node?.employeeId!==undefined && input.node.employeeId!==owner.employeeId)
        throw Error('Selected employee must execute on its original installed device');
      const agent=await dependencies.resolve(EmployeeManagementService).getAgent(owner.employeeId, { skipProviderHydration: true });
      if(!agent)throw new Error('Registered pipeline employee agent unavailable');
      // Pipeline work belongs to this device, including its current model
      // selection. A managed employee's authored defaults must not replace it.
      const configured = (await systemSettings.getSettings()).providerSettings;
      const requested = input.node?.agentModel;
      const provider = normalizeProviderInput(requested?.provider ?? configured?.chatProvider);
      if (!provider) throw Error('Configure a model provider on the original pipeline device');
      const chatModel = (requested?.model ?? configured?.chatModel?.trim()) || PROVIDER_DEFAULT_MODEL_SELECTION;
      const reasoningEffort = normalizeProviderReasoningEffort(requested?.reasoningEffort ?? configured?.reasoningEffort);
      const message = [
        input.instruction,
        '',
        `This is pipeline ${input.pipelineId}, run ${input.runId}, workflow ${input.commandId}.`,
        `Work in the admitted frozen package directory: ${input.cwd}`,
        `The selected source commit is ${input.sourceCommit}; configuration revision is ${input.configRevision}.`,
        'Preserve other active work, task identity, credentials, and deployment gates.',
        'Collect actual command or store evidence. Report unavailable evidence precisely; do not invent outcomes.',
        `Before finishing, call p1_pipeline action report_workflow_result with attempt_id "${input.admissionKey}", status succeeded, failed, or blocked, your original response, and proof references. If required user input or credentials are unavailable, report blocked instead of leaving an unattended workflow waiting. Then finish the native turn. Existing QA and internal repair report requirements and production gates still apply. Preserve their exact structured JSON as your response.`,
        ...(input.node?.acceptance && input.node.acceptance.target !== 'cli' ? [
          'Each passed QA case must cite an original /session-assets/ screenshot returned by a successful device tool in this task session. Prior sessions, arbitrary URLs and prose are not native execution proof.',
        ] : []),
      ].join('\n');
      const task = await tasks.createTask({
        name: input.repair ? 'Repair blocked pipeline' : `Pipeline: ${input.commandId}`,
        description: message,
        status: 'active',
        // Pipeline admission, rather than a second time-based scheduler, owns
        // this task's deterministic durable trigger.
        trigger: [],
        sequence: {
          tool: {
            id: randomUUID(), type: 'call-tool', label: 'Run pipeline workflow',
            config: {
              toolId: 'p1_chat', employeeId: owner.employeeId,
              arguments: { action: 'send_message', message, create_session_id: '{{workflow.sessionId}}',
                provider, chat_model: chatModel, ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}) },
              metadata: { taskExecution: { autoApproveTools: false } },
            },
          },
        },
      });
      const sessionId = (await tasks.getTaskForExecution(task.id))?.chatSessionId;
      if (typeof sessionId !== 'string' || !sessionId) throw Error('Pipeline task chat session unavailable');
      // Triggerless metadata cannot launch a provider. Only deterministic
      // enqueue crosses the execution boundary; failures above remain retryable.
      input.beforeSubmit?.();
      admissionStarted=true;
      const result = await enqueue.enqueue({
        taskId: task.id, sessionId, runId: input.admissionKey,
        trigger: { kind: 'manual', key: `pipeline:${input.admissionKey}`, payload: {
          pipelineId: input.pipelineId, pipelineRunId: input.runId, commandId: input.commandId,
          sourceCommit: input.sourceCommit, configRevision: input.configRevision, cwd: input.cwd,
          pipelineOwner: owner,
          pipelineWorkflowResultRequired:true,
          ...(input.node?.acceptance && input.node.acceptance.target !== 'cli' ? { pipelineQa: true } : {}),
        } },
        priority: 'p2', resourceKey: `${input.repair?'pipeline-repair':'pipeline'}:${input.pipelineId}:${input.commandId}`,
      });
      return { taskId: task.id, runId: result.run.id,
        ...(result.run.sessionId ? { sessionId: result.run.sessionId } : {}), status: result.run.state,nativeStatus:result.run.state,
        employeeId:owner.employeeId,deviceId,ownerEmail:owner.ownerEmail };
      } catch(error) {if(!admissionStarted&&error instanceof Error)Object.assign(error,{pipelineAdmissionNotStarted:true});throw error;}
    },
    async cancelAdmittedWorkflow(input: PipelineAgentAdmissionIdentity & { task: PipelineAgentTask }) {
      const original = await this.recoverAdmission(input);
      if (!original || original.runId !== input.task.runId || original.taskId !== input.task.taskId ||
          original.sessionId !== input.task.sessionId) throw Error('Original Pipeline workflow task differs');
      const run = await runtime.get(original.runId);
      if (!run || ['succeeded', 'failed', 'cancelled'].includes(run.state)) return;
      const task = await tasks.getTaskForExecution(original.taskId);
      const latest = task && (await tasks.listTaskRuns(task.id))[0];
      const active = task && await runtime.getActiveByTaskId(task.id);
      if (!task || latest?.id !== run.id || latest.chatSessionId !== run.sessionId ||
          active && active.id !== run.id) throw Error('Original Pipeline workflow is no longer the selected task run');

      const { TaskExecutionService } = await import('../task/task-execution-service');
      const scheduler = dependencies.resolve(TaskExecutionService);
      if (task.status !== 'paused' || run.state !== 'paused') {
        await tasks.updateTask(task.id, { status: 'paused', nextRunAt: null });
        await scheduler.stopTaskForTerminalStatus({ ...task, status: 'paused' });
      }
      // The normal stop can leave a paused durable row. Close it only using
      // the canonical provider/lease checks for this exact workflow attempt.
      await scheduler.reconcileOrphanedRunningRunCancellation(task, { expectedRunId: run.id });
    },
    async cancelUnstartedAdmission(input: PipelineAgentAdmissionIdentity) {
      const { runId, binding } = await admissionFenceSelector(input);
      const fence = await runtime.fenceUnstartedAdmission({ runId, binding });
      if (!fence) return null;
      if (fence.runId !== input.admissionKey || fence.binding !== binding || !Number.isFinite(fence.createdAt))
        throw Error('Original admission cancellation differs');
      return { status: 'cancelled', closureConfirmed: true,
        completedAt: new Date(fence.createdAt).toISOString(),
        error: 'Original agent admission cancelled before enqueue; late enqueue is fenced' };
    },
    async readUnstartedAdmissionFence(input: PipelineAgentAdmissionIdentity) {
      const { runId, binding } = await admissionFenceSelector(input);
      const fence = await runtime.readUnstartedAdmissionFence({ runId, binding });
      if (!fence) return null;
      if (fence.runId !== runId || fence.binding !== binding || !Number.isFinite(fence.createdAt))
        throw Error('Original admission cancellation differs');
      return new Date(fence.createdAt).toISOString();
    },
    async recoverAdmission(input: Pick<PipelineAgentAdmission, 'admissionKey' | 'pipelineId' | 'runId' | 'commandId' | 'sourceCommit' | 'configRevision'>) {
      const owner = await localOwner();
      const run = await runtime.get(input.admissionKey);
      if (!run) return null;
      const payload = run.payload;
      const savedOwner = payload?.pipelineOwner as typeof owner | undefined;
      if (run.triggerKey !== `${run.taskId}:pipeline:${input.admissionKey}` ||
          !['pipeline','pipeline-repair'].some(kind => run.resourceKey === `${kind}:${input.pipelineId}:${input.commandId}`) ||
          payload?.pipelineId !== input.pipelineId || payload.pipelineRunId !== input.runId ||
          payload.commandId !== input.commandId || payload.sourceCommit !== input.sourceCommit ||
          payload.configRevision !== input.configRevision || savedOwner?.deviceId !== owner.deviceId ||
          savedOwner.employeeId !== owner.employeeId || savedOwner.ownerEmail !== owner.ownerEmail)
        throw Error('Original Pipeline task admission differs');
      return { taskId: run.taskId, runId: run.id, ...(run.sessionId ? { sessionId: run.sessionId } : {}), ...owner };
    },
    async getStepNotificationScope(input?: { repositoryUrl: string }) {
      const owner = await localOwner(), account = await currentModelOwner(storage);
      if (account.email !== owner.ownerEmail) throw Error('Original Pipeline notification owner differs');
      const incidentProject = input && await pipelineIncidentProject(storage, account, input.repositoryUrl).catch(() => undefined);
      return { ...owner, ownerId: account.ownerId, ...(incidentProject ? { incidentProject } : {}) };
    },
    async notifyStepCompleted(input: PipelineStepCompletion) {
      const owner = await localOwner(), account = await currentModelOwner(storage);
      if (input.scope.deviceId !== owner.deviceId || input.scope.employeeId !== owner.employeeId ||
          input.scope.ownerEmail !== owner.ownerEmail || input.scope.ownerId !== account.ownerId ||
          account.email !== owner.ownerEmail) throw Error('Original Pipeline notification owner differs');
      if (input.status === 'failed' && input.scope.incidentProject) {
        await recordPipelineFailure(storage, account, input).catch(() => {
          console.warn('[Pipelines] Failed to record the team incident for a confirmed step failure');
        });
      }
      if (input.status === 'failed') {
        await admitPipelineUnblock(input, owner).catch(error => {
          console.warn('[Pipelines] Failed to open the controller unblock task', error instanceof Error ? error.message : error);
        });
      }
      const { PushNotificationService } = await import('../remote/push-notification-service');
      const query = new URLSearchParams({
        settings: 'pipelines', deviceId: owner.deviceId, employeeId: owner.employeeId,
        pipelineId: input.pipelineId, pipelineRunId: input.runId, pipelineAttemptId: input.attemptId,
      });
      const push = dependencies.resolve(PushNotificationService).sendPipelineStepCompletedNotification({
        ...input, deepLink: `${APP_SCHEME}://dashboard?${query}`,
      });
      if (input.status !== 'failed' || !input.scope.emailOnFailure) return push;
      const email = sendAndroidPipelineFailureEmail(storage, input, query).catch(() => {
        console.warn('[Pipelines] Android failure email could not be delivered. Inspect its original device receipt.');
      });
      const [result] = await Promise.all([push, email]);
      return result;
    },
    async notifyRepair(input: {task?: PipelineAgentTask;event: string;pipelineId: string;runId: string;commandId: string;attemptId?: string;summary?: string}) {
      const owner=await localOwner(),reference=input.task;
      if(reference&&(reference.deviceId!==owner.deviceId||reference.employeeId!==owner.employeeId||reference.ownerEmail!==owner.ownerEmail))throw Error('Original repair notification owner differs');
      const {PushNotificationService}=await import('../remote/push-notification-service');
      const push=dependencies.resolve(PushNotificationService);
      const labels:Record<string,string>={started:'task created',repaired:'verified',blocked:'needs attention','source-change':'needs a new source run','retry-failed':'retry failed'};
      const messages:Record<string,string>={started:'Automatic repair was admitted on its original computer. Open the task for progress.',repaired:'The local fix is verified; a fresh command may retry once after closure.',blocked:'Open the original repair task or Pipelines page for the blocker.','source-change':'Open the repair task for the reviewed source change; the frozen run was preserved.','retry-failed':'The repaired command failed again. No further automatic retry was started.'};
      const query = new URLSearchParams({ deviceId: owner.deviceId, employeeId: owner.employeeId });
      const pipelineTarget = input.attemptId ? {
        pipelineId: input.pipelineId, pipelineRunId: input.runId, pipelineAttemptId: input.attemptId,
      } : {};
      if (input.attemptId) {
        query.set('settings', 'pipelines');
        for (const [key, value] of Object.entries(pipelineTarget)) if (value) query.set(key, value);
      } else if (reference?.taskId) query.set('taskId', reference.taskId);
      const preferenceCategory: 'taskUpdates' | 'pipelineHealth' = input.event === 'started' || input.event === 'repaired' ? 'taskUpdates' : 'pipelineHealth';
      const data={employeeId:owner.employeeId,deviceId:owner.deviceId,...(reference?.taskId?{taskId:reference.taskId}:{}),...(reference?.sessionId?{sessionId:reference.sessionId}:{}),...pipelineTarget,preferenceCategory,deepLink:`${APP_SCHEME}://dashboard?${query}`};
      const summary = input.summary?.replace(/\s+/g, ' ').trim().slice(0, 300);
      const title='Pipeline repair '+(labels[input.event]||labels.blocked);
      const body=[summary,messages[input.event]||messages.blocked].filter(Boolean).join(' ');
      const result = await push.sendToUser(null, {
        type: 'task_updated', title, body, actionable: Boolean(reference?.sessionId),
        ...(reference?.sessionId ? { category: 'session_reply' } : {}), data,
      }, { type: 'task_updated', title, body, ...data }, { recipientEmails: [owner.ownerEmail] });
      return {delivered:result.some(item=>item.success)};
    },
    async poll(reference: PipelineAgentTask) {
      const deviceId=getLocalSessionDeviceId(),owner=await localOwner().catch(()=>null);
      if (owner && reference.deviceId === deviceId && reference.ownerEmail === owner.ownerEmail &&
          reference.employeeId === ROOT_EMPLOYEE_ID) {
        const obsolete = await runtime.get(reference.runId);
        if (obsolete?.taskId === reference.taskId && obsolete.state === 'waiting' &&
            obsolete.attempt === 0 && !obsolete.ownerId && !obsolete.providerPid && !obsolete.sessionId) {
          // This invalid assignment never executed. Close it without translating
          // identity/history; the next source run creates a correctly bound task.
          await tasks.updateTask(reference.taskId, { status: 'paused', nextRunAt: null });
          const closed = await runtime.finish({ runId: reference.runId, state: 'cancelled',
            eventType: 'pipeline.invalid_employee', eventKey: `pipeline-invalid-employee:${reference.runId}` });
          if (closed?.run.state === 'cancelled') return { status: 'cancelled', closureConfirmed: true,
            completedAt: new Date().toISOString(), error: 'Never-started workflow had an unregistered employee; fresh source run required' };
        }
      }
      if(!owner||reference.deviceId!==deviceId||reference.employeeId!==owner.employeeId||
          reference.ownerEmail!==owner.ownerEmail){
        return {status:'interrupted',completedAt:new Date().toISOString(),error:'Original registered agent workflow ownership is unavailable; task was preserved and not replayed'};
      }
      let run = await runtime.get(reference.runId);
      if (run?.taskId === reference.taskId && ['starting', 'waiting'].includes(run.state) && run.attempt === 1 &&
          !run.sessionId && !run.providerPid) {
        const detail = await tasks.getTaskRunDetail(reference.taskId, reference.runId);
        const sessionId = detail?.run.chatSessionId;
        if (detail?.run.status === 'pending' && typeof sessionId === 'string' &&
            !hasProviderInvocationOwnerForSession(sessionId)) {
          // The missing session made startup persistence reject before execution.
          // Preserve that history; a fresh source occurrence receives its session.
          await tasks.updateTask(reference.taskId, { status: 'paused', nextRunAt: null });
          const closed = await runtime.finish({ runId: run.id, ownerId: run.ownerId ?? undefined,
            state: 'cancelled', eventType: 'pipeline.missing_session', eventKey: `pipeline-missing-session:${run.id}` });
          if (closed?.run.state === 'cancelled') return { status: 'cancelled', closureConfirmed: true,
            completedAt: new Date().toISOString(), error: 'Startup rejected missing task session; fresh source run required' };
        }
      }
      if (run?.taskId === reference.taskId && run.state === 'waiting' && run.attempt === 0) {
        const task = await tasks.getTaskForExecution(reference.taskId);
        if (task?.status === 'active') {
          // Enqueue persists admission; the canonical scheduler starts the exact
          // occurrence. Polling also recovers a restart between those two steps.
          const { TaskExecutionService } = await import('../task/task-execution-service');
          try {
            await dependencies.resolve(TaskExecutionService).runTaskNow(reference.taskId, {
              triggerSource: 'manual', runtime: { runId: reference.runId },
            });
          } catch (error) {
            return { status: 'waiting', task: reference, closureConfirmed: false,
              log: `Waiting for canonical task admission: ${error instanceof Error ? error.message : String(error)}` };
          }
          run = await runtime.get(reference.runId);
        }
      }
      if (!run || run.taskId !== reference.taskId) {
        return { status: 'interrupted', completedAt: new Date().toISOString(), error: 'Admitted agent task run is unavailable; workflow was not replayed' };
      }
      const isPipelineWorkflow = [`pipeline:${run.payload?.pipelineId}:${run.payload?.commandId}`,
        `pipeline-repair:${run.payload?.pipelineId}:${run.payload?.commandId}`].includes(run.resourceKey ?? '');
      let reported = isPipelineWorkflow ? await readWorkflowResult(run.id) : null;
      const detailBefore = await tasks.getTaskRunDetail(run.taskId, run.id);
      const selectedTask = await tasks.getTaskForExecution(run.taskId);
      const invocationSnapshots = getActiveProviderInvocations(true);
      const pausedByUser = !!run.sessionId && (getSessionPauseState(run.sessionId)?.pausedByUser === true ||
        invocationSnapshots.some(item => item.sessionId === run!.sessionId &&
          item.employeeId === reference.employeeId && item.pausedByUser === true));
      const lifecycle = run.sessionId ? await storage.taskRuntime<TaskSessionLifecycle | null>(
        'session.lifecycle.get', {employeeId:owner.employeeId,sessionId:run.sessionId}) : null;
      const freshLifecycle = !!lifecycle && lifecycle.employee_id === owner.employeeId &&
        lifecycle.session_id === run.sessionId && !!detailBefore &&
        lifecycle.updated_at >= Date.parse(detailBefore.run.startedAt);
      const unattendedApproval = invocationSnapshots.some(item =>
        item.sessionId === run!.sessionId && item.employeeId === reference.employeeId &&
        item.taskId === run!.taskId && item.hasPendingApproval === true);
      if (isPipelineWorkflow && !reported && !pausedByUser && selectedTask?.status === 'active' &&
          (freshLifecycle && lifecycle?.state === 'awaiting_input' || unattendedApproval) &&
          detailBefore && reference.employeeId) {
        const activity = await readTaskRunActivity({taskId:run.taskId,employeeId:reference.employeeId,
          sessionId:run.sessionId,startedAt:detailBefore.run.startedAt,history,
          hasProviderOwner:hasProviderInvocationOwnerForSession});
        // An unexpected approval blocks this unattended candidate; normal exact-task
        // cancellation preserves its original history and never grants permission.
        // Manual Pipeline gates and deliberate user pauses are not task blockers.
        if (activity.status === 'available' && (activity.blocker?.kind === 'approval' ||
            activity.blocker?.kind === 'input' || lifecycle?.state === 'awaiting_input')) {
          const response = await originalResponse(run.taskId,run.sessionId!,reference.employeeId,detailBefore.run.startedAt) ||
            activity.messages.filter(item => item.role === 'assistant').at(-1)?.text ||
            'The original native workflow requested user input before acceptance could finish.';
          reported = await saveWorkflowResult(run.id, {status:'blocked', response:response.slice(0,24000),
            proof:[(activity.blocker?.message || 'Original native lifecycle is awaiting user input.').slice(0,512)]});
        }
      }
      if (reported?.status === 'blocked' && !pausedByUser && selectedTask?.status === 'active' && !['succeeded','failed','cancelled'].includes(run.state)) {
        await this.cancelAdmittedWorkflow({admissionKey:run.id,
          pipelineId:reported.pipelineId,runId:reported.runId,commandId:String(run.payload?.commandId),
          sourceCommit:reported.sourceCommit,configRevision:reported.configRevision,task:reference});
        run = await runtime.get(reference.runId) ?? run;
      }
      // Legacy workflow replies were saved as conversational pauses. Close only the
      // exact completed turn, leaving explicit input waits and user pauses resumable.
      if (isPipelineWorkflow && !reported && run.state === 'paused' &&
          run.payload?.pipelineWorkflowResultRequired === undefined &&
          !pausedByUser && selectedTask?.status === 'active' && run.sessionId &&
          detailBefore?.run.chatSessionId === run.sessionId && !detailBefore.run.finishedAt &&
          freshLifecycle && lifecycle?.state === 'completed' &&
          !hasProviderInvocationOwnerForSession(run.sessionId)) {
        const [pause] = await runtime.getExecutionRuns([run.id]);
        if (pause?.run.state === 'paused' && pause.run.updatedAt === run.updatedAt &&
            pause.pausePayload?.terminalReason === 'reply' && pause.pauseCreatedAt != null &&
            lifecycle.updated_at <= pause.pauseCreatedAt) {
          const activity = await readTaskRunActivity({ taskId: run.taskId, employeeId: owner.employeeId,
            sessionId: run.sessionId, startedAt: detailBefore.run.startedAt, history,
            hasProviderOwner: hasProviderInvocationOwnerForSession });
          if (activity.status === 'available' && activity.provider_owner_present === false &&
              getSessionPauseState(run.sessionId)?.pausedByUser !== true &&
              !hasProviderInvocationOwnerForSession(run.sessionId)) {
            // Revalidate the installed owner binding and fence the close against a
            // concurrent resume or a newer native turn in the storage transaction.
            await workflowBinding(run.id);
            const closed = await runtime.finish({ runId: run.id, state: 'failed',
              eventType: 'pipeline.workflow_replied_without_result',
              eventKey: `${run.id}:pipeline-reply-without-result`,
              payload: { taskId: run.taskId, sessionId: run.sessionId },
              expectedPausedReply: { updatedAt: run.updatedAt, pauseCreatedAt: pause.pauseCreatedAt,
                employeeId: owner.employeeId, turnId: lifecycle.turn_id },
            });
            if (closed?.changed) run = closed.run;
          }
        }
      }
      // Reconcile a real final event/report after the original provider has gone.
      // This repairs missing scheduler callbacks without inventing a native exit.
      if (isPipelineWorkflow && !pausedByUser && detailBefore && run.sessionId && selectedTask &&
          (reported || freshLifecycle && ['completed','failed'].includes(lifecycle?.state ?? '')) &&
          !['succeeded','failed','cancelled'].includes(run.state) &&
          !hasProviderInvocationOwnerForSession(run.sessionId)) {
        const activity = await readTaskRunActivity({taskId:run.taskId,employeeId:owner.employeeId,
          sessionId:run.sessionId,startedAt:detailBefore.run.startedAt,history,
          hasProviderOwner:hasProviderInvocationOwnerForSession});
        if (activity.status === 'available' && activity.provider_owner_present === false &&
            (await runtime.getActiveByTaskId(run.taskId))?.id === run.id) {
          if (!reported) reported = await saveWorkflowResult(run.id, {status:'failed',
            response:(await originalResponse(run.taskId,run.sessionId,owner.employeeId,detailBefore.run.startedAt))?.slice(0,24000) ||
              activity.messages.filter(item => item.role === 'assistant').at(-1)?.text?.slice(0,24000) ||
              'The native workflow ended without its required workflow result.',
            proof:['Native terminal lifecycle observed; required report_workflow_result was missing.']});
          const state = reported.status === 'succeeded' ? 'succeeded' : 'failed';
          const finished = await runtime.finish({runId:run.id,ownerId:run.ownerId ?? undefined,state,
            eventType:'pipeline.workflow_closed',eventKey:`pipeline-workflow-closed:${run.id}`,
            payload:{taskId:run.taskId,sessionId:run.sessionId,status:reported.status}});
          if (finished) {
            await tasks.recordTaskRun(run.taskId, {...detailBefore.run,status:state,
              finishedAt:new Date(finished.run.finishedAt ?? Date.now()).toISOString(),
              summary:reported.response,...(state === 'failed' ? {errorDetails:`Pipeline workflow ${reported.status}`} : {})});
            run = finished.run;
          }
        }
      }
      const task:PipelineAgentTask = { taskId: run.taskId, runId: run.id,
        ...(run.sessionId ? { sessionId: run.sessionId } : {}), status: run.state,nativeStatus:run.state,
        employeeId:reference.employeeId,deviceId:reference.deviceId,ownerEmail:reference.ownerEmail };
      let status:string=run.state;
      let result: { message: string; truncated: boolean } | undefined = reported ? {message:JSON.stringify(reported),truncated:false} : undefined;
      let qaError: string | undefined;
      if(['succeeded','failed','cancelled'].includes(run.state)){
        let detail = await tasks.getTaskRunDetail(reference.taskId, reference.runId);
        const originalProviderPresent = await originalTerminalProviderPresent(run,reference);
        if (run.state === 'failed' && run.finishedAt && run.sessionId && reference.employeeId &&
            detail?.run.id === run.id && detail.run.taskId === run.taskId &&
            detail.run.chatSessionId === run.sessionId && !detail.run.finishedAt &&
            (detail.run.status === 'running' || detail.run.status === 'pending')) {
          const closure = await readTaskRunActivity({
            taskId: run.taskId, employeeId: reference.employeeId, sessionId: run.sessionId,
            startedAt: detail.run.startedAt, finishedAt: new Date(run.finishedAt).toISOString(),
            history, hasProviderOwner:sessionId => sessionId !== run!.sessionId || originalProviderPresent,
          });
          if (closure.status === 'available' && closure.provider_owner_present === false &&
              await storage.taskRuntime<boolean>('run.project-pipeline-execution-failure', {
                runId: run.id, taskId: run.taskId, sessionId: run.sessionId, finishedAt: run.finishedAt,
              })) {
            detail = await tasks.getTaskRunDetail(reference.taskId, reference.runId);
          }
        }
        if(!run.finishedAt||!detail||detail.run.id!==reference.runId||detail.run.taskId!==reference.taskId||!reference.employeeId||!detail.run.finishedAt){status='running';}
        else{
          const activity=await readTaskRunActivity({taskId:reference.taskId,employeeId:reference.employeeId,
            sessionId:typeof detail.run.chatSessionId==='string'?detail.run.chatSessionId:undefined,startedAt:detail.run.startedAt,finishedAt:detail.run.finishedAt,
            history,hasProviderOwner:sessionId => sessionId !== run!.sessionId || originalProviderPresent});
          if(activity.status!=='available'||activity.provider_owner_present!==false){status='running';}
          else if(detail.run.status!==run.state){status='running';}
          else if (typeof detail.run.chatSessionId === 'string') {
            // Read only this run's persisted session after its provider has closed.
            // The activity projection is deliberately short; retain the actual reply
            // separately so expanding a pipeline result does not fabricate a summary.
            try {
              const conversation = await history.getConversationById(detail.run.chatSessionId, reference.employeeId, {
                includeMessages: true, includeToolExecutions: run.payload?.pipelineQa === true, includeFullToolData: false,
                messageLimit: 30, messageOffset: 0,
                toolExecutionLimit: 256, toolExecutionOffset: 0,
              });
              if (conversation?.id === detail.run.chatSessionId && conversation.employeeId === reference.employeeId &&
                  conversation.sessionContext.taskId === reference.taskId) {
                const start = Date.parse(detail.run.startedAt), end = Date.parse(detail.run.finishedAt);
                const reply = conversation.messages.filter(message => {
                  const at = new Date(message.timestamp).getTime();
                  return !message.hidden && message.role === 'assistant' &&
                    (!message.sessionId || message.sessionId === conversation.id) &&
                    Number.isFinite(at) && at >= start && at <= end && typeof message.content === 'string';
                }).sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()).at(-1);
                if (reply && typeof reply.content === 'string') {
                  const message = reply.content;
                  if (!reported && run.payload?.pipelineWorkflowResultRequired === true) {
                    reported = await saveWorkflowResult(run.id, {status:'failed',response:message.slice(0,24000),
                      proof:['The original native turn closed without its required report_workflow_result.']});
                    result = {message:JSON.stringify(reported),truncated:false};
                  }
                  if (!reported) result = { message: message.slice(0, 32768), truncated: message.length > 32768 };
                  if (status === 'succeeded' && run.payload?.pipelineQa === true) {
                    qaError = verifyPipelineQaEvidence({ message:reported?.response ?? message, sessionId: conversation.id,
                      employeeId: reference.employeeId, startedAt: detail.run.startedAt, finishedAt: detail.run.finishedAt,
                      tools: conversation.toolExecutions }) ?? undefined;
                    if (qaError) status = 'failed';
                  }
                }
              }
            } catch { /* Missing history is unavailable output, never a successful invented reply. */ }
          }
        }
      }
      if (reported && ['succeeded','failed','cancelled'].includes(status)) {
        if (reported.status !== 'succeeded') status = 'failed';
        else if (status !== 'succeeded') qaError = 'Reported success did not match the original native task outcome';
      }
      task.status=status;
      const completedAt = run.finishedAt ? new Date(run.finishedAt).toISOString() : undefined;
      return {
        status, task, ...(result ? { result } : {}), closureConfirmed:['succeeded','failed','cancelled'].includes(status), ...(completedAt && status!=='running' ? { completedAt } : {}),
        log: `Agent task: ${task.taskId}\nRun: ${task.runId}\n${task.sessionId ? `Session: ${task.sessionId}\n` : ''}Workflow status: ${status}\nDurable run status: ${run.state}\n${status!==run.state?'Waiting for canonical task outcome and provider closure evidence.\n':''}${run.waitReason ? `Waiting: ${run.waitReason}\n` : ''}`,
        ...(qaError ? { error: qaError } : run.state === 'failed' || run.state === 'cancelled' ? { error: `Agent task run ${run.state}` } : {}),
      };
    },
  };
}
