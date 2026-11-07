import { randomUUID } from 'node:crypto';
import { container } from 'tsyringe';
import type { Task } from '@aglit-ai/types';
import { delegationCompletion } from '@aglit-ai/runtime-api/provider/session-store';
import { appendSessionTimelineEntry, readFirstSessionTimelineMatches } from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import { FileStorageManager } from '../core/file-storage-manager';
import { getAgentSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { broadcastSessionEventGlobally } from '../chat/chat-orchestrator-service';
import { executeEmployeeTaskOperation } from './employee-task-dispatch';
import { readEmployeeTaskReference } from './employee-task-receipts';

// This observes accepted delegations through the same signed read path as p1_employee.
// It never accepts/reopens the manager task or runs the employee again.
let running = false;
let checkedAt = 0;
let cursor = 0;
export async function deliverEmployeeCompletions(tasks: Task[]) {
  if (running || Date.now() - checkedAt < 15000) return;
  running = true; checkedAt = Date.now();
  try {
    const storage = container.resolve(FileStorageManager);
    const pending = tasks.filter(task => task.delegatedExecution?.role === 'manager');
    const batch = Array.from({length:Math.min(8,pending.length)},(_,index)=>pending[(cursor+index)%pending.length]);
    cursor = pending.length ? (cursor+batch.length)%pending.length : 0;
    for (const task of batch) {
      const execution = task.delegatedExecution!;
      if (!execution.runId || !execution.sessionId) continue;
      try {
        const reference = await readEmployeeTaskReference(storage, execution.managerEmployeeId, task.id);
        const scope = reference.delegation;
        if (scope.employeeTaskId !== task.id || scope.originSessionId !== execution.originSessionId ||
            scope.targetDeviceId !== execution.employeeDeviceId || scope.employeeId !== execution.employeeId) continue;
        const binding = {deviceId:scope.targetDeviceId,employeeId:scope.employeeId,sessionId:execution.sessionId,
          taskId:task.id,runId:execution.runId,employeeName:reference.employeeDisplayName,
          originName:reference.handoff?.manager_name || 'Originating employee', ticketId:scope.canonicalTicketId || task.ticketId};
        const id = `employee-completed:${binding.deviceId}:${binding.taskId}:${binding.runId}`;
        const sessionPath = getAgentSessionPath(storage, execution.managerEmployeeId, scope.originSessionId, {ensureDirectory:false});
        if (readFirstSessionTimelineMatches(sessionPath, {roles:['system'],limit:1,predicate:entry => (entry.metadata as {taskLifecycle?:{eventId?:string}} | undefined)?.taskLifecycle?.eventId === id}).length) continue;
        const result = await executeEmployeeTaskOperation({action:'get_run',employee_id:scope.employeeId,taskId:task.id,runId:execution.runId},
          {id:randomUUID(),employeeId:execution.managerEmployeeId,sessionId:scope.originSessionId});
        if (result.isError) continue;
        const message = delegationCompletion(binding, result._meta?.result);
        if (!message) continue;
        // The synchronous timeline commit precedes publication. Restart/retry finds the same event ID.
        appendSessionTimelineEntry(sessionPath, {...message,timestamp:new Date().toISOString()});
        broadcastSessionEventGlobally(scope.originSessionId, execution.managerEmployeeId,
          {type:'message_added',message:{...message,sessionId:scope.originSessionId},data:{...message,sessionId:scope.originSessionId}});
      } catch (error) { console.warn('[EmployeeCompletion] Original delegation unavailable:', task.id, error instanceof Error ? error.message : String(error)); }
    }
  } finally {running=false;}
}
