import { createHash } from 'node:crypto';
import { container } from 'tsyringe';
import { parseEmployeeTaskDiscoveryRequest, type EmployeeTaskDiscoveryRequest } from '@aglit-ai/types/employee-task-delegation';
import { FileStorageManager } from '../core/file-storage-manager';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { privateEmployeeRoster, executePrivateEmployeeTool } from './private-employee-tools';

export async function readEmployeeTaskDiscovery(request: EmployeeTaskDiscoveryRequest) {
  const { delegation: scope, query } = parseEmployeeTaskDiscoveryRequest(request);
  const page = await container.resolve(FileStorageManager).queryTaskDiscovery({
    employeeId: scope.employeeId, authorizedEmployeeIds: [scope.employeeId], query,
  });
  return { ...page, observed_at: new Date().toISOString(), availability: 'available' as const };
}
export const privateToolData = (result: any): any => {
  if (result.isError) throw Error('Private employee task operation failed');
  return result._meta?.result ?? result.structuredContent ?? {};
};
/** Discovery uses the same private-channel tool call as the product UI.
 * No company pack, reporting-line ACL or second task RPC protocol. */
export async function listEmployeeTasks(args: Record<string, unknown>, context?: ToolExecutionContext) {
  if (!context?.employeeId || context.employeeTaskDelegation) throw Error('Original employee session required');
  const allowed = new Set(['action','employee_id','search','status','project_id','limit','cursor','view','read_task',
    'x_aglit_ai_tool_reason','x_aglit_ai_risk_score','x_aglit_ai_approval_request','x_aglit_ai_tool_approval_image']);
  if (Object.keys(args).some(key => !allowed.has(key))) throw Error('Unknown employee discovery input');
  const current = args.view === 'current_work';
  if (args.view !== undefined && args.view !== 'all' && !current)
    throw Error('Choose view "all" or "current_work" when listing employee tasks.');
  if (args.read_task !== undefined && typeof args.read_task !== 'boolean')
    throw Error('Set read_task to true or false when listing employee tasks.');
  if (current && args.cursor !== undefined)
    throw Error('The current-work view has no next page. Remove the cursor or start a new lookup with view "all".');
  if (args.read_task && (!args.employee_id || current || args.cursor !== undefined))
    throw Error('To read task details, select one employee, use view "all", and remove the cursor. Otherwise leave read_task off.');
  const limit = args.limit === undefined ? 50 : args.limit;
  if (!Number.isInteger(limit) || Number(limit) < 1 || Number(limit) > 100) throw Error('Invalid task limit');
  const storage = container.resolve(FileStorageManager);
  const roster = await privateEmployeeRoster(storage, context);
  const owners = roster.employees.filter(e => args.employee_id === undefined || e.employeeId === args.employee_id)
    .sort((a,b) => a.employeeId.localeCompare(b.employeeId) || a.deviceId.localeCompare(b.deviceId));
  if (current && Number(limit) < owners.length) throw Error('Current-work limit must cover the selected devices');
  const signature = createHash('sha256').update(JSON.stringify([owners, args.search, args.status, args.project_id, current])).digest('hex');
  let index = 0, cursor: string | undefined;
  if (args.cursor !== undefined) {
    if (typeof args.cursor !== 'string' || args.cursor.length > 2048) throw Error('Invalid task cursor');
    const value = JSON.parse(Buffer.from(args.cursor, 'base64url').toString());
    if (value.signature !== signature || !Number.isInteger(value.index) || value.index < 0 || value.index >= owners.length ||
        value.cursor !== undefined && typeof value.cursor !== 'string') throw Error('Private device inventory changed; restart discovery');
    index = value.index; cursor = value.cursor;
  }
  const tasks: any[] = [], employees: any[] = [];
  const unavailable = [...roster.unavailable];
  while (index < owners.length && tasks.length < Number(limit)) {
    context.abortSignal?.throwIfAborted();
    const owner = owners[index];
    const info = { employee_id: owner.employeeId, employee_name: owner.name, device_id: owner.deviceId };
    const query: any = Object.fromEntries(['search','status','project_id'].filter(k => args[k] !== undefined).map(k => [k,args[k]]));
    query.limit = current ? Math.min(3, Math.floor(Number(limit) / Math.max(1, owners.length))) : Number(limit) - tasks.length;
    if (cursor) query.cursor = cursor;
    if (args.read_task) query.details = true;
    if (current) query.current_only = true;
    try {
      let page: any;
      if (owner.local) page = await storage.queryTaskDiscovery({ employeeId: owner.employeeId, authorizedEmployeeIds: [owner.employeeId], query });
      else {
        const input: any = { action:'list', summary_only:true, ...Object.fromEntries(['search','status','project_id','limit','cursor'].filter(k => query[k] !== undefined).map(k => [k,query[k]])),
          ...(current ? {prioritize_actionable:true} : {}) };
        const data = privateToolData(await executePrivateEmployeeTool(storage, owner, 'p1_task', input, context));
        if (!Array.isArray(data.tasks)) throw Error('Invalid private task list');
        const remote = current ? data.tasks.filter((t: any) => ['active','paused'].includes(t.status)).slice(0,query.limit) : data.tasks;
        page = { tasks: remote.map((task: any) => {
          const execution = task.latestRunExecution;
          const runId = typeof task.latestRunId === 'string' && task.latestRunId ? task.latestRunId : null;
          const state = runId && execution?.runId === runId ? execution.state : null;
          const live = state === 'starting' || state === 'running';
          const active = live && execution.isActive === true;
          const available = active || ['waiting', 'paused', 'succeeded', 'failed', 'cancelled'].includes(state);
          return {
            task_id:task.id,ticket_id:task.ticketId ?? '',name:task.name,status:task.status,parent_id:task.parentTaskId ?? '',kind:task.kind ?? 'task',
            updated_at:Date.parse(task.updatedAt ?? task.createdAt) || 0,chat_session_id:task.latestRunChatSessionId ?? task.chatSessionId ?? '',
            run_id:runId,run_state:available ? state : runId ? 'unavailable' : null,
            run_is_active:active,run_availability:available ? 'available' : 'unavailable',
            run_reason:available
              ? (typeof execution.reason === 'string' ? execution.reason.slice(0, 240) : null)
              : 'Use get_run to verify current execution',
          };
        }), has_more: !current && data.hasMore === true, next_cursor:data.nextCursor };
        if (args.read_task && page.tasks.length === 1) {
          const detail = privateToolData(await executePrivateEmployeeTool(storage, owner, 'p1_task', { action:'get',taskId:page.tasks[0].task_id }, context));
          page.tasks[0].task_details = detail.task;
        }
      }
      if (!Array.isArray(page.tasks) || page.tasks.length > query.limit || page.has_more && typeof page.next_cursor !== 'string')
        throw Error('Invalid private employee task page');
      for (const task of page.tasks) tasks.push({ ...task, ...info, ticket_id:task.ticket_id || null,
        chat_session_id:task.chat_session_id || null,
        next_read:{tool:'p1_employee',action:'list_tasks',employee_id:owner.employeeId,search:task.task_id,read_task:true},
        next_follow_up:{tool:owner.local?'p1_task':'p1_employee',arguments:{action:'continue',task_id:task.task_id,
          ...(!owner.local?{employee_id:owner.employeeId}:{}),...(task.chat_session_id?{session_id:task.chat_session_id}:{})}} });
      employees.push({ ...info, availability:'available',task_ids:page.tasks.map((t:any)=>t.task_id) });
      if (page.has_more) { cursor=page.next_cursor; break; }
    } catch (error) {
      context.abortSignal?.throwIfAborted();
      unavailable.push({ ...info, availability:'unavailable', advisory:error instanceof Error ? error.message.slice(0,500) : 'Private task discovery unavailable' } as any);
    }
    index++; cursor=undefined;
  }
  const more = index < owners.length;
  return { success:true,action:'list_tasks',tasks,...(current?{employees}:{}),has_more:more,partial:unavailable.length>0,
    unavailable_owners:unavailable,observed_at:new Date().toISOString(),ordering:'employee_id ascending',
    ...(more?{next_cursor:Buffer.from(JSON.stringify({signature,index,...(cursor?{cursor}:{})})).toString('base64url')}:{}) };
}
