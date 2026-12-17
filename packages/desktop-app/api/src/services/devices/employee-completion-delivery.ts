import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { container } from 'tsyringe';
import type { Task } from '@aglit-ai/types';
import { delegationCompletion } from '@aglit-ai/runtime-api/provider/session-store';
import { appendSessionTimelineEntry, readFirstSessionTimelineMatches } from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import { FileStorageManager } from '../core/file-storage-manager';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { broadcastSessionEventGlobally } from '../chat/chat-orchestrator-service';
import { executeEmployeeTaskOperation } from './employee-task-dispatch';
import { linkEmployeeCompletionRun, listOutboundReceipts, readEmployeeTaskReference, safeEmployeeReferenceId,
  type EmployeeTaskReference } from './employee-task-receipts';
import { EmployeeManagementService } from '../agent/employee-management-service';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { getTaskDefinitionEmployeeId } from '../task/task-definition-contract';

// This observes accepted delegations through the same signed read path as p1_employee.
// It never accepts/reopens the manager task or runs the employee again; it wakes the
// still-active manager task once per completion with the delegate's report.
let running = false;
let checkedAt = 0;
let cursor = 0;
const deviceBackoff = new Map<string, { failures: number; until: number }>();
// Completion events already present in (or just written to) the origin timeline.
// The timeline entry stays the durable de-duplication key; this only stops the
// 15 s pass from re-scanning the same timelines for every delivered receipt.
const deliveredCompletionIds = new Set<string>();
// Completion events this process already looked for in their origin timeline and did not
// find. Only deliverCompletion writes these events, and it records each write above, so
// one scan per process is enough; re-scanning every 15 s re-parsed whole manager
// timelines and was a top source of main-process garbage.
const scannedCompletionIds = new Set<string>();
// Unlinked receipts are observed for a bounded time; older ones stay readable but are no longer polled.
const UNLINKED_RECEIPT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** An active delegated task is launched by the employee's own scheduler, so the manager
 * may never call `run`. Read the employee's runs over the same signed path and bind the
 * newest succeeded run of exactly this task to the original receipt. */
async function linkLaunchedRun(storage: FileStorageManager, reference: EmployeeTaskReference) {
  const scope = reference.delegation;
  const result = await executeEmployeeTaskOperation(
    {action:'list_runs',employee_id:scope.employeeId,taskId:scope.employeeTaskId,limit:5},
    {id:randomUUID(),employeeId:scope.managerEmployeeId,sessionId:scope.originSessionId,abortSignal:AbortSignal.timeout(8000)});
  if (result.isError || result._meta?.remoteDeviceId !== scope.targetDeviceId || result._meta?.remoteEmployeeId !== scope.employeeId) return null;
  const outcome = result._meta?.result as { success?: unknown; action?: unknown; taskId?: unknown; runs?: unknown } | undefined;
  if (outcome?.success !== true || outcome.action !== 'list_runs' || outcome.taskId !== scope.employeeTaskId ||
      !Array.isArray(outcome.runs)) return null;
  const run = (outcome.runs as Array<Record<string, unknown> | null>).find(value => value?.status === 'succeeded');
  if (!run || run.taskId !== scope.employeeTaskId || !safeEmployeeReferenceId(run.id) ||
      !safeEmployeeReferenceId(run.chatSessionId)) return null;
  await linkEmployeeCompletionRun(storage, scope.managerEmployeeId, scope.sourceDeviceId, scope.employeeTaskId,
    scope.employeeTaskId, scope.employeeId, scope.targetDeviceId, run.id, run.chatSessionId);
  return { runId: run.id, sessionId: run.chatSessionId };
}

export type ResumeOriginTask = (task: Task, input: { sessionId: string; message: string; isMarkdown: boolean;
  author: { kind: 'agent'; id: string; displayName: string } }) => Promise<unknown>;

// The delegate's own closing report, so the manager reads the outcome rather than only "Completed".
function finalReport(outcome: unknown): string | undefined {
  const messages = (outcome as { activity?: { messages?: unknown } } | undefined)?.activity?.messages;
  if (!Array.isArray(messages)) return undefined;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index] as { role?: unknown; text?: unknown } | null;
    if (message?.role === 'assistant' && typeof message.text === 'string' && message.text.trim())
      return message.text.trim().slice(0, 6000);
  }
  return undefined;
}

/** A delegated step finishing must move the delegating task on. Wake the original task
 * in its own chat with the delegate's report; it decides whether the step really passed. */
async function resumeOrigin(tasks: Task[], resume: ResumeOriginTask | undefined, reference: EmployeeTaskReference,
  employeeName: string, ticketId: string, outcome: unknown) {
  const scope = reference.delegation;
  const origin = tasks.find(task => task.status === 'active' && task.chatSessionId === scope.originSessionId &&
    getTaskDefinitionEmployeeId(task) === scope.managerEmployeeId);
  if (!resume || !origin) return;
  const report = finalReport(outcome);
  await resume(origin, {
    sessionId: scope.originSessionId,
    isMarkdown: true,
    author: { kind: 'agent', id: scope.employeeId, displayName: employeeName },
    message: `${employeeName} finished ${ticketId}, the step you handed off.` +
      (report ? `\n\nTheir final report:\n\n${report}` : ' They left no final report; read their run with p1_employee get_run.') +
      '\n\nA finished run only means it ended. Check the report against what this task needs, then continue: ' +
      'finish the task, or if they were blocked, clear the blocker or hand the step to someone who can.',
  });
}

async function deliverCompletion(storage: FileStorageManager, reference: EmployeeTaskReference,
  runId: string, sessionId: string, ticketId: string, tasks: Task[], resume?: ResumeOriginTask) {
  const scope = reference.delegation;
  const binding = {deviceId:scope.targetDeviceId,employeeId:scope.employeeId,sessionId,
    taskId:scope.employeeTaskId,runId,employeeName:reference.employeeDisplayName,
    originName:reference.handoff?.manager_name || 'Originating employee',ticketId};
  const id = `employee-completed:${binding.deviceId}:${binding.taskId}:${binding.runId}`;
  if (deliveredCompletionIds.has(id)) return;
  const sessionPath = resolveSessionPath(storage, {employeeId:scope.managerEmployeeId,sessionId:scope.originSessionId,ensureDirectory:false});
  if (!existsSync(sessionPath)) return;
  if (!scannedCompletionIds.has(id)) {
    if (readFirstSessionTimelineMatches(sessionPath, {roles:['system'],limit:1,predicate:entry => (entry.metadata as {taskLifecycle?:{eventId?:string}} | undefined)?.taskLifecycle?.eventId === id}).length) {
      deliveredCompletionIds.add(id);
      return;
    }
    scannedCompletionIds.add(id);
  }
  const backoff = deviceBackoff.get(scope.targetDeviceId);
  if (backoff && Date.now() < backoff.until) return;
  let result: Awaited<ReturnType<typeof executeEmployeeTaskOperation>>;
  try {
    result = await executeEmployeeTaskOperation({action:'get_run',employee_id:scope.employeeId,taskId:scope.employeeTaskId,runId},
      {id:randomUUID(),employeeId:scope.managerEmployeeId,sessionId:scope.originSessionId,abortSignal:AbortSignal.timeout(8000)});
    deviceBackoff.delete(scope.targetDeviceId);
  } catch (error) {
    // An unreachable computer is retried less often instead of every 15s per pending
    // run; repeated reads to a struggling peer kept its connection saturated.
    const failures = (backoff?.failures ?? 0) + 1;
    deviceBackoff.set(scope.targetDeviceId, { failures, until: Date.now() + Math.min(15_000 * 2 ** failures, 10 * 60_000) });
    throw error;
  }
  if (result.isError || result._meta?.remoteDeviceId !== scope.targetDeviceId || result._meta?.remoteEmployeeId !== scope.employeeId) return;
  const message = delegationCompletion(binding, result._meta?.result);
  if (!message || !existsSync(sessionPath)) return;
  appendSessionTimelineEntry(sessionPath, {...message,timestamp:new Date().toISOString()});
  deliveredCompletionIds.add(id);
  broadcastSessionEventGlobally(scope.originSessionId, scope.managerEmployeeId,
    {type:'message_added',message:{...message,sessionId:scope.originSessionId},data:{...message,sessionId:scope.originSessionId}});
  // Once per completion: the timeline event above is the de-duplication key.
  await resumeOrigin(tasks, resume, reference, binding.employeeName || 'Your teammate', ticketId, result._meta?.result);
}

export async function deliverEmployeeCompletions(tasks: Task[], resume?: ResumeOriginTask) {
  if (running || Date.now() - checkedAt < 15000) return;
  running = true; checkedAt = Date.now();
  try {
    const storage = container.resolve(FileStorageManager);
    const owner = await container.resolve(EmployeeManagementService).getInstalledEmployee();
    const sourceDeviceId = getLocalSessionDeviceId();
    const receipts = sourceDeviceId ? await listOutboundReceipts(storage, owner.id) : [];
    type ReceiptItem = { reference: EmployeeTaskReference; runId?: string; sessionId?: string; ticketId: string };
    const pending: Array<{ task: Task } | ReceiptItem> = [
      ...tasks.filter(task => task.delegatedExecution?.role === 'manager').map(task => ({ task })),
      ...receipts.flatMap((reference): ReceiptItem[] => {
        const { delegation, completionDelivery } = reference;
        if (delegation.managerEmployeeId !== owner.id || delegation.sourceDeviceId !== sourceDeviceId || !completionDelivery) return [];
        if (completionDelivery.runId && completionDelivery.sessionId)
          return [{ reference, runId: completionDelivery.runId, sessionId: completionDelivery.sessionId, ticketId: completionDelivery.ticketId }];
        const since = Date.parse(reference.createdAt ?? reference.updatedAt);
        return Number.isFinite(since) && Date.now() - since < UNLINKED_RECEIPT_WINDOW_MS
          ? [{ reference, ticketId: completionDelivery.ticketId }] : [];
      }),
    ];
    const batch = Array.from({length:Math.min(8,pending.length)},(_,index)=>pending[(cursor+index)%pending.length]);
    cursor = pending.length ? (cursor+batch.length)%pending.length : 0;
    for (const item of batch) {
      try {
        if ('reference' in item) {
          if (!item.runId || !item.sessionId) {
            const scope = item.reference.delegation;
            if (!existsSync(resolveSessionPath(storage, {employeeId:scope.managerEmployeeId,sessionId:scope.originSessionId,ensureDirectory:false}))) continue;
            const linked = await linkLaunchedRun(storage, item.reference);
            if (linked) await deliverCompletion(storage, item.reference, linked.runId, linked.sessionId, item.ticketId, tasks, resume);
            continue;
          }
          await deliverCompletion(storage, item.reference, item.runId, item.sessionId, item.ticketId, tasks, resume);
          continue;
        }
        const task = item.task;
        const execution = task.delegatedExecution!;
        if (!execution.runId || !execution.sessionId) continue;
        const reference = await readEmployeeTaskReference(storage, execution.managerEmployeeId, task.id);
        const scope = reference.delegation;
        if (scope.employeeTaskId !== task.id || scope.originSessionId !== execution.originSessionId ||
            scope.targetDeviceId !== execution.employeeDeviceId || scope.employeeId !== execution.employeeId) continue;
        const ticketId = scope.canonicalTicketId || task.ticketId;
        if (ticketId && scope.managerEmployeeId === execution.managerEmployeeId)
          await deliverCompletion(storage, reference, execution.runId, execution.sessionId, ticketId, tasks, resume);
      } catch (error) { console.warn('[EmployeeCompletion] Original delegation unavailable:', error instanceof Error ? error.message : String(error)); }
    }
  } catch (error) { console.warn('[EmployeeCompletion] Could not load completion bindings:', error); }
  finally {running=false;}
}
