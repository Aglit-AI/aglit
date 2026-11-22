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
import { listOutboundReceipts, readEmployeeTaskReference, type EmployeeTaskReference } from './employee-task-receipts';
import { EmployeeManagementService } from '../agent/employee-management-service';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';

// This observes accepted delegations through the same signed read path as p1_employee.
// It never accepts/reopens the manager task or runs the employee again.
let running = false;
let checkedAt = 0;
let cursor = 0;

async function deliverCompletion(storage: FileStorageManager, reference: EmployeeTaskReference,
  runId: string, sessionId: string, ticketId: string) {
  const scope = reference.delegation;
  const binding = {deviceId:scope.targetDeviceId,employeeId:scope.employeeId,sessionId,
    taskId:scope.employeeTaskId,runId,employeeName:reference.employeeDisplayName,
    originName:reference.handoff?.manager_name || 'Originating employee',ticketId};
  const id = `employee-completed:${binding.deviceId}:${binding.taskId}:${binding.runId}`;
  const sessionPath = resolveSessionPath(storage, {employeeId:scope.managerEmployeeId,sessionId:scope.originSessionId,ensureDirectory:false});
  if (!existsSync(sessionPath)) return;
  if (readFirstSessionTimelineMatches(sessionPath, {roles:['system'],limit:1,predicate:entry => (entry.metadata as {taskLifecycle?:{eventId?:string}} | undefined)?.taskLifecycle?.eventId === id}).length) return;
  const result = await executeEmployeeTaskOperation({action:'get_run',employee_id:scope.employeeId,taskId:scope.employeeTaskId,runId},
    {id:randomUUID(),employeeId:scope.managerEmployeeId,sessionId:scope.originSessionId,abortSignal:AbortSignal.timeout(8000)});
  if (result.isError || result._meta?.remoteDeviceId !== scope.targetDeviceId || result._meta?.remoteEmployeeId !== scope.employeeId) return;
  const message = delegationCompletion(binding, result._meta?.result);
  if (!message || !existsSync(sessionPath)) return;
  appendSessionTimelineEntry(sessionPath, {...message,timestamp:new Date().toISOString()});
  broadcastSessionEventGlobally(scope.originSessionId, scope.managerEmployeeId,
    {type:'message_added',message:{...message,sessionId:scope.originSessionId},data:{...message,sessionId:scope.originSessionId}});
}

export async function deliverEmployeeCompletions(tasks: Task[]) {
  if (running || Date.now() - checkedAt < 15000) return;
  running = true; checkedAt = Date.now();
  try {
    const storage = container.resolve(FileStorageManager);
    const owner = await container.resolve(EmployeeManagementService).getInstalledEmployee();
    const sourceDeviceId = getLocalSessionDeviceId();
    const receipts = sourceDeviceId ? await listOutboundReceipts(storage, owner.id) : [];
    const pending = [
      ...tasks.filter(task => task.delegatedExecution?.role === 'manager').map(task => ({ task })),
      ...receipts.flatMap(reference => {
        const { delegation, completionDelivery } = reference;
        return delegation.managerEmployeeId === owner.id && delegation.sourceDeviceId === sourceDeviceId &&
          completionDelivery?.runId && completionDelivery.sessionId
          ? [{ reference, runId: completionDelivery.runId, sessionId: completionDelivery.sessionId, ticketId: completionDelivery.ticketId }]
          : [];
      }),
    ];
    const batch = Array.from({length:Math.min(8,pending.length)},(_,index)=>pending[(cursor+index)%pending.length]);
    cursor = pending.length ? (cursor+batch.length)%pending.length : 0;
    for (const item of batch) {
      try {
        if ('reference' in item) {
          await deliverCompletion(storage, item.reference, item.runId, item.sessionId, item.ticketId);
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
          await deliverCompletion(storage, reference, execution.runId, execution.sessionId, ticketId);
      } catch (error) { console.warn('[EmployeeCompletion] Original delegation unavailable:', error instanceof Error ? error.message : String(error)); }
    }
  } catch (error) { console.warn('[EmployeeCompletion] Could not load completion bindings:', error); }
  finally {running=false;}
}
