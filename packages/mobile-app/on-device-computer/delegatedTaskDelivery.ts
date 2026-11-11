import { delegationMessage, delegationCompletion, type DelegationBinding } from '@aglit-ai/runtime-api/provider/session-store';
import type { ToolExecutionRecord } from '@aglit-ai/types';
import type { NativeSessionStore } from './sessionStore';
import type { MobileEmployeeTool } from './employeeTool';

const record = (v: unknown): Record<string, any> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : {};
const present = (v: unknown): v is string => typeof v === 'string' && Boolean(v.trim());

/** Compatibility projection for old saved employee receipts; original arguments/result stay intact. */
export function projectMobileDelegation(tool: ToolExecutionRecord, originName: string): ToolExecutionRecord {
  if (tool.isError || tool.metadata?.isExecuting || tool.metadata?.nativeDelegation) return tool;
  const args = record(tool.arguments);
  let reply = record(tool.result);
  if (typeof reply.text === 'string') { try { reply = record(JSON.parse(reply.text)); } catch { return tool; } }
  if (!['create_task','continue_task','run_task'].includes(args.action) || reply.success !== true || reply.approval_pending ||
      reply.source_device_id !== args.source_device_id || (reply.target_device_id ?? reply.employee_id) !== args.employee_id ||
      ![reply.task_id,reply.session_id,args.employee_id].every(present) ||
      args.task_id && args.task_id !== reply.task_id || args.session_id && args.session_id !== reply.session_id ||
      args.run_id && reply.run_id && args.run_id !== reply.run_id) return tool;
  const meta = record(reply._meta), reference = record(meta.employeeTask), employee = record(reference.employee);
  const employeeName = reply.employee_name || reference.employeeDisplayName || record(reference.handoff).employee_name || 'Employee';
  const binding = {deviceId:reply.target_device_id || employee.deviceId || args.employee_id,
    employeeId:reply.employee_id || employee.employeeId, sessionId:reply.session_id,taskId:reply.task_id,
    runId:reply.run_id || args.run_id,ticketId:reply.ticket_id || record(reference.delegation).canonicalTicketId,
    employeeName,originName};
  if (binding.deviceId !== args.employee_id) return tool;
  const presentation = delegationMessage({...binding,senderName:originName,recipientName:employeeName,
    message:args.user_summary || args.delegation_message || args.objective || args.name});
  return {...tool,toolName:'p1_employee',presentation:{...tool.presentation,resolvedToolId:'p1_employee',displayName:'Employees'},
    metadata:{...tool.metadata,...meta,...presentation,
      ...([binding.employeeId,binding.runId,args.source_device_id,args.source_employee_id,args.source_session_id].every(present)
        ? {nativeDelegation:{...binding,source:{source_device_id:args.source_device_id,source_employee_id:args.source_employee_id,source_session_id:args.source_session_id},employeeId:args.employee_id}}:{})}};
}

/** Native-owned origin; remote tool arguments can never choose another phone chat. */
export function sessionEmployeeTool(store: NativeSessionStore, sessionId: string, name: () => string,
  current: () => MobileEmployeeTool | undefined): MobileEmployeeTool | undefined {
  const tool = current();
  if (!tool) return undefined;
  return { ...tool, get description() {
    const active = current();
    if (!active) return '';
    return active.description + ' For task actions from this phone chat, omit source_device_id, source_employee_id, and source_session_id. The native runtime supplies the saved origin. Use list_roster and its exact teammate employee_id for Personal Team delegation.';
  },
    async execute(input, signal, callMetadata) {
      store.conversation(sessionId);
      const active = current();
      if (!active) throw new Error('Employee account is unavailable');
      const origin = { deviceId: store.deviceId, employeeId: store.employeeId, sessionId, name: name(),
        assertCurrent() {
          if (active !== current()) throw new Error('Employee account changed');
          store.conversation(sessionId);
        } };
      const args = { ...record(input), source_device_id: origin.deviceId,
        source_employee_id: origin.employeeId, source_session_id: origin.sessionId };
      const result = await active.execute(input, signal, callMetadata, origin);
      if (active !== current()) throw new Error('Employee account changed');
      store.conversation(sessionId);
      const projected = projectMobileDelegation({id:'receipt',toolName:'p1_employee',arguments:args,result,
        isError:false,timestamp:new Date(),filePath:'',presentation:{resolvedToolId:'p1_employee',displayName:'Employees'}}, name());
      return {...result,_meta:{...record(result._meta),...projected.metadata}};
    } };
}

/** Saved tool receipts are the outbox. No cloud state, credential copies or duplicate task launches. */
export function watchDelegatedTasks(store: NativeSessionStore, current: () => MobileEmployeeTool | undefined,
  active: () => boolean, report: (error:string) => void) {
  let closed = false, checking = false, cursor = 0;
  const lifetime = new AbortController();
  const check = async () => {
    if (closed || checking || !active()) return;
    checking = true;
    try {
      const pending: Array<{originSessionId:string;binding:Record<string,any>}> = [];
      const seen = new Set<string>();
      for (const summary of store.summaries()) {
        const conversation = store.conversation(summary.id);
        for (const tool of conversation.toolExecutions) {
          const binding = record(tool.metadata?.nativeDelegation);
          if (!binding.runId || !binding.taskId || !binding.sessionId || !binding.source || !binding.employeeId) continue;
          const id = `employee-completed:${binding.deviceId}:${binding.taskId}:${binding.runId}`;
          const key = summary.id + ':' + id;
          const notice = conversation.messages.find(message => message.id === id);
          if (seen.has(key) || binding.ticketId && record(notice?.metadata?.taskLifecycle).ticketId) continue;
          seen.add(key); pending.push({originSessionId:summary.id,binding});
        }
      }
      const batch = Array.from({length:Math.min(8,pending.length)},(_,index)=>pending[(cursor+index)%pending.length]);
      cursor = pending.length ? (cursor+batch.length)%pending.length : 0;
      for (const {originSessionId,binding} of batch) {
        if (closed || !active()) return;
        const employee = current();
        if (!employee) return;
        try {
          const reply = await employee.execute({action:'get_run',...binding.source,employee_id:binding.employeeId,
            task_id:binding.taskId,run_id:binding.runId}, lifetime.signal, undefined, {
              deviceId: store.deviceId, employeeId: store.employeeId, sessionId: originSessionId, name: binding.originName,
              assertCurrent() {
                if (closed || employee !== current() || !active()) throw new Error('Employee account changed');
                store.conversation(originSessionId);
              },
            });
          if (closed || employee !== current() || !active()) return;
          const resolved = {...binding,
            employeeName:typeof reply.employee_name === 'string' ? reply.employee_name : binding.employeeName,
            ticketId:typeof reply.ticket_id === 'string' ? reply.ticket_id : binding.ticketId} as DelegationBinding;
          if (binding.ticketId !== resolved.ticketId) await store.receiveDelegationTicket(originSessionId, resolved);
          const receipt = delegationCompletion(resolved, record(reply).result);
          if (receipt) await store.receiveDelegationNotice(originSessionId, receipt);
        } catch (error) { report(error instanceof Error ? error.message : 'Delegated task read failed'); }
      }
    } finally {checking = false;}
  };
  const timer = setInterval(() => { void check().catch(error => report(String(error))); }, 15000);
  void check().catch(error => report(String(error)));
  return {wake:()=>{void check().catch(error=>report(String(error)));},close:()=>{closed=true;lifetime.abort();clearInterval(timer);}};
}
