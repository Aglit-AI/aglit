import { randomUUID } from 'node:crypto';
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
import { hasProviderInvocationOwnerForSession } from '../chat/chat-orchestrator-service';
import { readTaskRunActivity } from '../task/task-run-activity';
import { SystemSettingsService } from '../system-settings-service';
import { normalizeProviderInput, normalizeProviderReasoningEffort, PROVIDER_DEFAULT_MODEL_SELECTION } from '@aglit-ai/types';
import { verifyPipelineQaEvidence } from './device-pipeline-qa-evidence';
import { currentModelOwner } from '../provider/user-model-connections';
import type { PipelineStepCompletion } from '@aglit-ai/pipeline-app/device-service';

type PipelineAgentTask = { taskId: string; runId: string; sessionId?: string; status?: string; nativeStatus?: string; employeeId?: string; deviceId?: string; ownerEmail?: string };
type PipelineAgentAdmission = {
  instruction: string; admissionKey: string; pipelineId: string; runId: string;
  commandId: string; sourceCommit: string; configRevision: string; cwd: string; repair?: boolean;
  beforeSubmit?(): void;
  node?: Pick<import('../../../../../pipeline-app/src/pipeline-config.cjs').PipelineNode, 'employeeId' | 'acceptance' | 'agentModel'>;
};
type PipelineAgentAdmissionIdentity = Pick<PipelineAgentAdmission,
  'admissionKey' | 'pipelineId' | 'runId' | 'commandId' | 'sourceCommit' | 'configRevision'>;

/** Agent workflows use the same durable admission and outcomes as local tasks.
 * Creating a task is not a successful pipeline step: only a terminal task run
 * can complete it. Missing evidence is surfaced, never converted to exit 0. */
export function createDevicePipelineAgentAdapter(dependencies: DependencyContainer = container) {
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
  return {
    tracksSubmission: true,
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
                provider, chat_model: chatModel, model_connection_source: 'device', ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}) },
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
          run.resourceKey !== `pipeline:${input.pipelineId}:${input.commandId}` ||
          payload?.pipelineId !== input.pipelineId || payload.pipelineRunId !== input.runId ||
          payload.commandId !== input.commandId || payload.sourceCommit !== input.sourceCommit ||
          payload.configRevision !== input.configRevision || savedOwner?.deviceId !== owner.deviceId ||
          savedOwner.employeeId !== owner.employeeId || savedOwner.ownerEmail !== owner.ownerEmail)
        throw Error('Original Pipeline task admission differs');
      return { taskId: run.taskId, runId: run.id, ...(run.sessionId ? { sessionId: run.sessionId } : {}), ...owner };
    },
    async getStepNotificationScope() {
      const owner = await localOwner(), account = await currentModelOwner(storage);
      if (account.email !== owner.ownerEmail) throw Error('Original Pipeline notification owner differs');
      return { ...owner, ownerId: account.ownerId };
    },
    async notifyStepCompleted(input: PipelineStepCompletion) {
      const owner = await localOwner(), account = await currentModelOwner(storage);
      if (input.scope.deviceId !== owner.deviceId || input.scope.employeeId !== owner.employeeId ||
          input.scope.ownerEmail !== owner.ownerEmail || input.scope.ownerId !== account.ownerId ||
          account.email !== owner.ownerEmail) throw Error('Original Pipeline notification owner differs');
      const { PushNotificationService } = await import('../remote/push-notification-service');
      const query = new URLSearchParams({ deviceId: owner.deviceId });
      return dependencies.resolve(PushNotificationService).sendPipelineStepCompletedNotification({
        ...input, deepLink: `${APP_SCHEME}://dashboard?${query}`,
      });
    },
    async notifyRepair(input: {task?: PipelineAgentTask;event: string;pipelineId: string;runId: string;commandId: string;summary?: string}) {
      const owner=await localOwner(),reference=input.task;
      if(reference&&(reference.deviceId!==owner.deviceId||reference.employeeId!==owner.employeeId||reference.ownerEmail!==owner.ownerEmail))throw Error('Original repair notification owner differs');
      const {PushNotificationService}=await import('../remote/push-notification-service');
      const push=dependencies.resolve(PushNotificationService);
      const labels:Record<string,string>={started:'task created',repaired:'verified',blocked:'needs attention','source-change':'needs a new source run','retry-failed':'retry failed'};
      const messages:Record<string,string>={started:'Automatic repair was admitted on its original computer. Open the task for progress.',repaired:'The local fix is verified; a fresh command may retry once after closure.',blocked:'Open the original repair task or Pipelines page for the blocker.','source-change':'Open the repair task for the reviewed source change; the frozen run was preserved.','retry-failed':'The repaired command failed again. No further automatic retry was started.'};
      const query=new URLSearchParams({deviceId:owner.deviceId,...(reference?.taskId?{taskId:reference.taskId}:{})});
      const data={employeeId:owner.employeeId,deviceId:owner.deviceId,...(reference?.taskId?{taskId:reference.taskId}:{}),...(reference?.sessionId?{sessionId:reference.sessionId}:{}),preferenceCategory:'taskUpdates' as const,deepLink:`${APP_SCHEME}://dashboard?${query}`};
      const title='Pipeline repair '+(labels[input.event]||labels.blocked),body=messages[input.event]||messages.blocked;
      const result=await push.sendToUser(null,{type:'task_updated',title,body,actionable:false,data},{type:'task_updated',title,body,...data},{recipientEmails:[owner.ownerEmail]});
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
      const task:PipelineAgentTask = { taskId: run.taskId, runId: run.id,
        ...(run.sessionId ? { sessionId: run.sessionId } : {}), status: run.state,nativeStatus:run.state,
        employeeId:reference.employeeId,deviceId:reference.deviceId,ownerEmail:reference.ownerEmail };
      let status:string=run.state;
      let result: { message: string; truncated: boolean } | undefined;
      let qaError: string | undefined;
      if(['succeeded','failed','cancelled'].includes(run.state)){
        let detail = await tasks.getTaskRunDetail(reference.taskId, reference.runId);
        if (run.state === 'failed' && run.finishedAt && run.sessionId && reference.employeeId &&
            detail?.run.id === run.id && detail.run.taskId === run.taskId &&
            detail.run.chatSessionId === run.sessionId && !detail.run.finishedAt &&
            (detail.run.status === 'running' || detail.run.status === 'pending')) {
          const closure = await readTaskRunActivity({
            taskId: run.taskId, employeeId: reference.employeeId, sessionId: run.sessionId,
            startedAt: detail.run.startedAt, finishedAt: new Date(run.finishedAt).toISOString(),
            history, hasProviderOwner: hasProviderInvocationOwnerForSession,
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
            history,hasProviderOwner:hasProviderInvocationOwnerForSession});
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
                  result = { message: message.slice(0, 32768), truncated: message.length > 32768 };
                  if (status === 'succeeded' && run.payload?.pipelineQa === true) {
                    qaError = verifyPipelineQaEvidence({ message, sessionId: conversation.id,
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
