import { createHash } from 'node:crypto';
import { container } from 'tsyringe';
import { parseEmployeeTaskDiscoveryRequest, type EmployeeTaskDiscoveryRequest } from '@aglit-ai/types/employee-task-delegation';
import { FileStorageManager } from '../core/file-storage-manager';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { privateEmployeeRoster, privateEmployeeRosterFor, executePrivateEmployeeTool, type PrivateEmployee } from './private-employee-tools';

const TASK_READ_TIMEOUT_MS = 10_000;
const TASK_READ_CONCURRENCY = 4;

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
  const allowed = new Set(['action','employee_id','search','status','project_id','teamConcurrencyId','employeeConcurrencyId','limit','cursor','view','read_task','swarm_until','swarm_minutes',
    'x_aglit_ai_tool_reason','x_aglit_ai_risk_score','x_aglit_ai_approval_request','x_aglit_ai_tool_approval_image']);
  if (Object.keys(args).some(key => !allowed.has(key))) throw Error('Unknown employee discovery input');
  const reporting = args.swarm_until !== undefined || args.swarm_minutes !== undefined;
  const current = args.view === 'current_work';
  if (args.view !== undefined && args.view !== 'all' && !current)
    throw Error('Choose view "all" or "current_work" when listing employee tasks.');
  if (args.read_task !== undefined && typeof args.read_task !== 'boolean')
    throw Error('Set read_task to true or false when listing employee tasks.');
  if (current && args.cursor !== undefined)
    throw Error('The current-work view has no next page. Remove the cursor or start a new lookup with view "all".');
  // Preserve the requested list scope. A detail read needs a separate exact
  // selection when the caller is still discovering owners or paging results.
  const summaryOnly = args.read_task === true &&
    (!args.employee_id || current || args.cursor !== undefined);
  if (summaryOnly && !args.employee_id && !current && args.cursor === undefined &&
      !(typeof args.search === 'string' && args.search.trim()))
    throw Error('Select an employee or search for a task before requesting details.');
  const readDetails = args.read_task === true && !summaryOnly;
  const limit = args.limit === undefined ? 50 : args.limit;
  if (!Number.isInteger(limit) || Number(limit) < 1 || Number(limit) > 100) throw Error('Invalid task limit');
  const storage = container.resolve(FileStorageManager);
  // One employee's tasks need only that employee's computer, never every computer's roster.
  const roster = typeof args.employee_id === 'string'
    ? await privateEmployeeRosterFor(storage, context, args.employee_id)
    : await privateEmployeeRoster(storage, context);
  const owners = roster.employees.filter(e => args.employee_id === undefined || e.employeeId === args.employee_id)
    .sort((a,b) => a.employeeId.localeCompare(b.employeeId) || a.deviceId.localeCompare(b.deviceId));
  if (current && Number(limit) < owners.length) throw Error('Current-work limit must cover the selected devices');
  const signature = createHash('sha256').update(JSON.stringify([owners, args.search, args.status, args.project_id, current, ...(args.teamConcurrencyId || args.employeeConcurrencyId ? [args.teamConcurrencyId,args.employeeConcurrencyId] : [])])).digest('hex');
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
  const firstIndex = index, firstCursor = cursor;
  const pageLimit = current ? Math.min(3, Math.floor(Number(limit) / Math.max(1, owners.length))) : Number(limit);
  // Each computer gets its own deadline and up to four are read at once, so one slow or
  // offline computer is reported unavailable instead of holding every later computer.
  let readsActive = 0;
  const waiting: Array<() => void> = [];
  const limited = async <T>(run: () => Promise<T>): Promise<T> => {
    if (readsActive < TASK_READ_CONCURRENCY) readsActive++; else await new Promise<void>(resolve => waiting.push(resolve));
    try { return await run(); } finally { const next = waiting.shift(); if (next) next(); else readsActive--; }
  };
  const readOwner = (owner: PrivateEmployee, ownerLimit: number, ownerCursor?: string) => limited(async () => {
    context.abortSignal?.throwIfAborted();
    const deadline = AbortSignal.timeout(TASK_READ_TIMEOUT_MS);
    const ownerContext = { ...context, abortSignal: context.abortSignal ? AbortSignal.any([context.abortSignal, deadline]) : deadline };
    const query: any = Object.fromEntries(['search','status','project_id','teamConcurrencyId','employeeConcurrencyId','swarm_until','swarm_minutes'].filter(k => args[k] !== undefined).map(k => [k,args[k]]));
    query.limit = ownerLimit;
    if (ownerCursor) query.cursor = ownerCursor;
    if (readDetails) query.details = true;
    if (current) query.current_only = true;
    let page: any;
    if (owner.local) page = await storage.queryTaskDiscovery({ employeeId: owner.employeeId, authorizedEmployeeIds: [owner.employeeId], query });
    else {
      const input: any = { action:'list', summary_only:true, ...Object.fromEntries(['search','status','project_id','teamConcurrencyId','employeeConcurrencyId','limit','cursor','swarm_until','swarm_minutes'].filter(k => query[k] !== undefined).map(k => [k,query[k]])),
        ...(current ? {prioritize_actionable:true} : {}) };
      const data = privateToolData(await executePrivateEmployeeTool(storage, owner, 'p1_task', input, ownerContext));
      if (reporting) {
        if (!Array.isArray(data.swarm?.questions) || data.swarm.questions.length > ownerLimit ||
            data.swarm.until !== args.swarm_until || !Array.isArray(data.swarm.windows) ||
            !Array.isArray(data.swarm.interventions) || data.swarm.interventions.length > ownerLimit)
          throw Error('Owner needs a runtime supporting swarm reports');
        return {tasks:[],has_more:false,swarm:data.swarm};
      }
      if (!Array.isArray(data.tasks)) throw Error('Invalid private task list');
      const remote = current ? data.tasks.filter((t: any) => ['active','paused'].includes(t.status)).slice(0,query.limit) : data.tasks;
      page = { tasks: remote.map((task: any) => {
        if ((query.teamConcurrencyId && task.teamConcurrencyId !== query.teamConcurrencyId) ||
            (query.employeeConcurrencyId && task.employeeConcurrencyId !== query.employeeConcurrencyId))
          throw Error('Employee does not support the requested concurrency filter');
        const execution = task.latestRunExecution;
        const runId = typeof task.latestRunId === 'string' && task.latestRunId ? task.latestRunId : null;
        const state = runId && execution?.runId === runId ? execution.state : null;
        const live = state === 'starting' || state === 'running';
        const active = live && execution.isActive === true;
        const available = active || ['waiting', 'paused', 'succeeded', 'failed', 'cancelled'].includes(state);
        return {
          ...(task.teamConcurrencyId ? {teamConcurrencyId:task.teamConcurrencyId} : {}),
          ...(task.employeeConcurrencyId ? {employeeConcurrencyId:task.employeeConcurrencyId} : {}),
          task_id:task.id,ticket_id:task.ticketId ?? '',name:task.name,status:task.status,parent_id:task.parentTaskId ?? '',kind:task.kind ?? 'task',
          updated_at:Date.parse(task.updatedAt ?? task.createdAt) || 0,chat_session_id:task.latestRunChatSessionId ?? task.chatSessionId ?? '',
          run_id:runId,run_state:available ? state : runId ? 'unavailable' : null,
          run_is_active:active,run_availability:available ? 'available' : 'unavailable',
          run_reason:available
            ? (typeof execution.reason === 'string' ? execution.reason.slice(0, 240) : null)
            : 'Use get_run to verify current execution',
        };
      }), has_more: !current && data.hasMore === true, next_cursor:data.nextCursor };
      if (readDetails && page.tasks.length === 1) {
        const detail = privateToolData(await executePrivateEmployeeTool(storage, owner, 'p1_task', { action:'get',taskId:page.tasks[0].task_id }, ownerContext));
        page.tasks[0].task_details = detail.task;
      }
    }
    if (!Array.isArray(page.tasks) || page.tasks.length > query.limit || page.has_more && typeof page.next_cursor !== 'string')
      throw Error('Invalid private employee task page');
    return page;
  });
  type OwnerRead = { page?: any; error?: unknown };
  const settle = (read: Promise<any>): Promise<OwnerRead> => read.then(page => ({ page }), error => ({ error }));
  const reads = new Map<number, Promise<OwnerRead>>();
  // Read ahead only as far as the parallel slots reach; a filled page stops the walk.
  const prefetch = (from: number) => {
    for (let at = from; at < Math.min(owners.length, from + TASK_READ_CONCURRENCY); at++)
      if (!reads.has(at)) reads.set(at, settle(readOwner(owners[at], pageLimit, at === firstIndex ? firstCursor : undefined)));
  };
  while (index < owners.length && tasks.length < Number(limit)) {
    context.abortSignal?.throwIfAborted();
    const owner = owners[index];
    const info = { employee_id: owner.employeeId, employee_name: owner.name, device_id: owner.deviceId };
    const ownerCursor = index === firstIndex ? firstCursor : undefined;
    prefetch(index);
    let { page, error } = await reads.get(index)!;
    // A read-ahead page larger than the room left is read again at the remaining size,
    // so the next cursor resumes exactly where this page stops.
    const room = current ? pageLimit : Number(limit) - tasks.length;
    if (page && page.tasks.length > room) ({ page, error } = await settle(readOwner(owner, room, ownerCursor)));
    context.abortSignal?.throwIfAborted();
    if (reporting && page?.swarm) {
      employees.push({...info,availability:'available',swarm:page.swarm});
    } else if (page && !reporting) {
      for (const task of page.tasks) tasks.push({ ...task, ...info, ticket_id:task.ticket_id || null,
        chat_session_id:task.chat_session_id || null,
        next_read:{tool:'p1_employee',action:'list_tasks',employee_id:owner.employeeId,search:task.task_id,view:'all',read_task:true},
        next_follow_up:{tool:owner.local?'p1_task':'p1_employee',arguments:{action:'continue',task_id:task.task_id,
          ...(!owner.local?{employee_id:owner.employeeId}:{}),...(task.chat_session_id?{session_id:task.chat_session_id}:{})}} });
      employees.push({ ...info, availability:'available',task_ids:page.tasks.map((t:any)=>t.task_id) });
      if (page.has_more) { cursor=page.next_cursor; break; }
    } else {
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      const outdated = error instanceof Error && /(?:teamConcurrencyId|employeeConcurrencyId|swarm_until|swarm_minutes) is not allowed/i.test(error.message);
      unavailable.push({ ...info, availability:'unavailable', advisory:outdated
        ? `${owner.name} needs an updated runtime for this filter. Its tasks are excluded. Do not dispatch replacements.`
        : timedOut
        ? `${owner.name} did not answer within ${TASK_READ_TIMEOUT_MS / 1000} s`
        : error instanceof Error ? error.message.slice(0,500) : 'Private task discovery unavailable' } as any);
    }
    index++; cursor=undefined;
  }
  const more = index < owners.length;
  return { success:true,action:'list_tasks',tasks,...(current||reporting?{employees}:{}),has_more:more,partial:summaryOnly || unavailable.length>0 || (reporting && employees.length===0),
    ...(summaryOnly ? { advisory:'Only task summaries were requested from the selected devices. Use next_read on the matching task for details.' } : {}),
    unavailable_owners:unavailable,observed_at:new Date().toISOString(),ordering:'employee_id ascending',
    ...(more?{next_cursor:Buffer.from(JSON.stringify({signature,index,...(cursor?{cursor}:{})})).toString('base64url')}:{}) };
}
