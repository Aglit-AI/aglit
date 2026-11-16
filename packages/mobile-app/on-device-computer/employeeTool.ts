import { buildEmployeeChatPath } from '@aglit-ai/types';
import { getRemoteSurfaceHostUrl } from '../config/mobileRuntimeConfig';
import { createMobileProjectSync } from './projectSync';
import { createMobileSsh, mobileSshDescription } from './mobileSsh';
import { createMobileSharedCodexModels, type MobileSharedCodexModels } from './mobileSharedCodexModels';
import { createMobileRemoteManagerTasks } from './remoteManagerTasks';
import { createMobileRemoteManagerTerminal } from './remoteManagerTerminal';
import schema from '@aglit-ai/types/schema/mobile-native-employee-tool.schema.json';
import { createRuntimeApiClient, RuntimeApiEndpoint } from '@aglit-ai/types';
import { performVerifiedMobileDeviceRequest, type NativeDeviceAssetContext } from '../utils/verifiedMobileDeviceRequest';
import { validateNativeInput } from './schemaValidation';

import type { MobileEmployee as Employee } from './personalTeamTasks';
type ChatSummary = Record<string, unknown> & { id: string; employeeId: string; title?: string };

function chatPage(result: Record<string, unknown>, offset: number, limit: number) {
  if (result.success !== true || result.historySource !== undefined && result.historySource !== 'codex')
    throw new Error('Employee chat history unavailable');
  const raw = Array.isArray(result.summaries) ? result.summaries : result.historySource === undefined && Array.isArray(result.sessions) ? result.sessions : null;
  if (!raw || raw.length > limit) throw new Error('Invalid employee chat page');
  const summaries: ChatSummary[] = raw.map((item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid employee chat identity');
    const entry = item as Record<string, unknown>;
    const id = typeof entry.id === 'string' ? entry.id : entry.sessionId;
    if (typeof id !== 'string' || !id || typeof entry.employeeId !== 'string' || !entry.employeeId)
      throw new Error('Invalid employee chat identity');
    return {
      id,
      employeeId: entry.employeeId,
      ...(typeof entry.title === 'string' ? { title: entry.title.slice(0, 200) } : {}),
      ...(typeof entry.preview === 'string' ? { preview: entry.preview.slice(0, 240) } : {}),
      status: entry.status,
      executionStatus: entry.executionStatus,
      lastActivity: entry.lastActivity,
      hasPendingApproval: entry.hasPendingApproval,
      awaitingUserMessage: entry.awaitingUserMessage,
    };
  });
  const reportedCount = Number.isSafeInteger(result.totalCount) ? result.totalCount as number : Number.isSafeInteger(result.total) ? result.total as number : null;
  if (reportedCount !== null && reportedCount < 0) throw new Error('Invalid employee chat count');
  const pageEnd = offset + summaries.length;
  const hasMore = typeof result.hasMore === 'boolean' ? result.hasMore : reportedCount !== null && pageEnd < reportedCount;
  const paginationConsistent = result.partial !== true && typeof result.hasMore === 'boolean' &&
    !(hasMore && !summaries.length) &&
    !(result.totalCountExact === false && !hasMore) &&
    (hasMore || reportedCount === null || reportedCount === pageEnd || !summaries.length && reportedCount <= offset);
  // Older scoped endpoints can report an unfiltered total with hasMore=false.
  // Preserve the page but explicitly mark it incomplete instead of claiming exhaustion.
  const totalCount = result.totalCountExact === true || paginationConsistent && !hasMore ? reportedCount : null;
  return { summaries, totalCount, hasMore, paginationConsistent, partial: result.partial === true,
    historySource: result.historySource === 'codex' ? 'codex' : 'unspecified' };
}

function scopedConversation(result: Record<string, unknown>, row: ChatSummary) {
  const conversation = result.conversation;
  if (result.success !== true || !conversation || typeof conversation !== 'object' || Array.isArray(conversation))
    throw new Error('Employee chat unavailable');
  const record = conversation as Record<string, unknown>;
  const chat = result.chat && typeof result.chat === 'object' && !Array.isArray(result.chat) ? result.chat as Record<string, unknown> : {};
  const id = record.id ?? record.sessionId ?? result.sessionId;
  const employeeId = record.employeeId ?? chat.employeeId;
  if (id !== row.id || employeeId !== row.employeeId) throw new Error('Chat identity mismatch');
  return conversation as { id?: string; employeeId?: string; sessionContext?: { hasOlderMessages?: boolean; nextMessageOffset?: number; nextMessageCursor?: string | null } };
}

export type MobileEmployeeOrigin = {
  deviceId: string;
  employeeId: string;
  sessionId: string;
  name: string;
  assertCurrent(): void;
};

export type MobileEmployeeExecutionMetadata = Readonly<{ riskScore?: number; toolReason?: string }>;

export type MobileEmployeeDevicePresentation = { name: string; icon?: string };
export type MobileEmployeeTool = { devicePresentation?(deviceId: string | null, employeeId: string, registeredId: string | null): MobileEmployeeDevicePresentation | undefined; promptContext(signal?: AbortSignal): Promise<Record<string, unknown>>; executePipeline(deviceId: string, body: Record<string, unknown>, signal: AbortSignal): Promise<Record<string, unknown>>; projectSync: ReturnType<typeof createMobileProjectSync>; inspectEmployee(deviceId:string):Promise<{deviceId:string;employeeId:string}>; removeRegistration(deviceId:string):Promise<void>; reserveTicket?(taskId:string):Promise<string|null>; sharedModels?: MobileSharedCodexModels; ssh: ReturnType<typeof createMobileSsh>; description: string; ensureSession(deviceId: string, signal?: AbortSignal, interactive?: boolean, forceRefresh?: boolean): Promise<void>; execute(input: unknown, signal?: AbortSignal, metadata?: MobileEmployeeExecutionMetadata, origin?: MobileEmployeeOrigin): Promise<Record<string, unknown>> };

/** Uses the signed-in account's existing employee grants and pinned device sessions. */
export function createMobileEmployeeTool(
  getContext: () => NativeDeviceAssetContext,
  roster: () => Employee[],
  ensureSession: (deviceId: string, signal?: AbortSignal, interactive?: boolean, forceRefresh?: boolean) => Promise<void>
): MobileEmployeeTool {
  const managerTasks = createMobileRemoteManagerTasks(getContext, ensureSession, roster);
  const managerTerminal = createMobileRemoteManagerTerminal(getContext, ensureSession);
  const ssh = createMobileSsh(getContext, ensureSession);
  async function requestEmployeeTool(deviceId: string, body: Record<string, unknown>, signal?: AbortSignal,
    interactive = true, timeoutMs?: number) {
    const original=getContext();
    const current=()=>{if(signal?.aborted)throw Error('Employee identity request cancelled');const now=getContext();if(!original.accountId||now.accountId!==original.accountId||now.scopeId!==original.scopeId||!now.deviceIds.includes(deviceId)||!roster().some(employee=>employee.id===deviceId))throw Error('Selected employee account changed');};
    current(); await ensureSession(deviceId,signal,interactive); current();
    const client=createRuntimeApiClient({baseUrl:original.runtimeBaseUrl,context:'remote'});
    const reply = await performVerifiedMobileDeviceRequest(original.scopeId, deviceId, {
      method: 'POST',
      path: client.url(RuntimeApiEndpoint.EXECUTE_TOOL_PUBLIC, {}, { query: { deviceId } }),
      body, timeoutMs,
    }, () => ({ ...getContext(), ...(signal ? { signal } : {}) }));
    current();
    return reply;
  }
  async function employeeToolCall(deviceId:string,toolName:string,args:Record<string,unknown>,employeeId?:string,execution?:MobileEmployeeExecutionMetadata,signal?:AbortSignal,interactive=true) {
    const reply = await requestEmployeeTool(deviceId, {jsonrpc:'2.0',id:'employee-settings-'+Date.now(),method:'tools/call',
      params:{name:toolName,arguments:{...args,x_aglit_ai_tool_reason:execution?(execution.toolReason??'Manage synced projects'):toolName==='p1_employee'?'Remove selected employee registration':'Read selected employee identity',...(execution?{x_aglit_ai_risk_score:execution.riskScore}:{__userInitiated:true})}},
      context:{...(employeeId?{employeeId}:{}),userHidden:true},_meta:{source:execution?'agent':'user',persistExecution:execution!==undefined||toolName==='p1_employee'}},signal,interactive);
    const result=reply.result as {isError?:boolean;_meta?:{result?:Record<string,unknown>};content?:{type:string;text?:string}[]}|undefined;
    if(reply.error||!result||result.isError)throw Error('Selected employee tool is unavailable or denied');
    const text=result.content?.find(item=>item.type==='text')?.text;
    const data=result._meta?.result??(text?JSON.parse(text):null);
    if(!data||typeof data!=='object')throw Error('Selected employee response unavailable');
    return data as Record<string,unknown>;
  }
  async function inspectEmployee(deviceId:string,signal?:AbortSignal,interactive=true) {
    const data=await employeeToolCall(deviceId,'p1_system',{action:'get_device_metadata'},undefined,undefined,signal,interactive);
    if(data.deviceId!==deviceId||typeof data.employeeId!=='string'||!data.employeeId.trim())throw Error('The selected computer could not identify its configured employee');
    return {deviceId,employeeId:data.employeeId};
  }
  const inventories = new Map<string, { scopeId: string; accountId: string; employeeId: string; devices: Record<string, unknown>[] }>();
  async function readDeviceInventory(deviceId: string, signal?: AbortSignal) {
    const original = getContext();
    const metadata = { riskScore: 0, toolReason: 'Read assigned employee devices' };
    const identity = await employeeToolCall(deviceId, 'p1_system', { action: 'get_device_metadata' }, undefined, metadata, signal, false);
    if (identity.deviceId !== deviceId || typeof identity.employeeId !== 'string') throw Error('Employee identity unavailable');
    const inventory = await employeeToolCall(deviceId, 'p1_employee', { action: 'list_devices', employee_id: identity.employeeId }, identity.employeeId, metadata, signal, false);
    const entries = Array.isArray(inventory.employees) ? inventory.employees : [];
    const entry = entries.find(value => value?.employee_id === identity.employeeId && value?.device_id === deviceId);
    if (inventory.success !== true || !entry || !Array.isArray(entry.devices)) throw Error('Device inventory unavailable');
    const current = getContext();
    if (original.accountId && current.accountId === original.accountId && current.scopeId === original.scopeId) {
      if (inventories.size >= 32) inventories.delete(inventories.keys().next().value!);
      inventories.set(deviceId, { accountId: original.accountId, scopeId: original.scopeId,
        employeeId: identity.employeeId, devices: entry.devices });
    }
    return { employeeId: identity.employeeId, devices: entry.devices, partial: inventory.partial === true };
  }
  return {
    devicePresentation(deviceId, employeeId, registeredId) {
      const current = getContext();
      const matching = [...inventories].filter(([id, entry]) =>
        (!deviceId || id === deviceId) && current.deviceIds.includes(id) && entry.employeeId === employeeId &&
        entry.accountId === current.accountId && entry.scopeId === current.scopeId);
      if (matching.length !== 1) return;
      const [runtimeId, inventory] = matching[0];
      const device = inventory.devices.find(item => item?.deviceId === (registeredId ?? runtimeId));
      if (typeof device?.displayName !== 'string' || !device.displayName.trim()) return;
      return { name: device.displayName.trim().slice(0, 256),
        ...(typeof device.icon === 'string' && device.icon.startsWith('data:image/') && device.icon.length <= 8192
          ? { icon: device.icon } : {}) };
    },
    async promptContext(signal) {
      const initial = getContext();
      if (!initial.accountId) return { success: false, partial: true, employees: [] };
      const owners = roster().filter(entry => initial.deviceIds.includes(entry.id));
      const employees: Record<string, unknown>[] = [], unavailable: Record<string, unknown>[] = [];
      for (let offset = 0; offset < owners.length; offset += 4) {
        await Promise.all(owners.slice(offset, offset + 4).map(async owner => {
          const controller = new AbortController();
          const cancel = () => controller.abort();
          const timer = setTimeout(cancel, 5000);
          signal?.addEventListener('abort', cancel, { once: true });
          if (signal?.aborted) cancel();
          const ownedSignal = controller.signal;
          try {
            // Noninteractive discovery uses the existing verified pairing. It
            // must never open login/approval UI during provider initialization.
            const inventory = await readDeviceInventory(owner.id, ownedSignal);
            employees.push({ employee_id: inventory.employeeId, device_id: owner.id, name: owner.name, devices: inventory.devices });
            if (inventory.partial) unavailable.push({ device_id: owner.id, employee_id: inventory.employeeId, employee_name: owner.name });
          } catch {
            if (signal?.aborted) throw new Error('Employee identity request cancelled');
            employees.push({ device_id: owner.id, name: owner.name, devices: [] });
            unavailable.push({ device_id: owner.id, employee_name: owner.name });
          } finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', cancel);
          }
        }));
      }
      // Discard the entire snapshot if the authenticated account changed while
      // awaiting peers; a previous account's names must not enter a new chat.
      const current = getContext();
      if (current.accountId !== initial.accountId || current.scopeId !== initial.scopeId ||
          owners.some(owner => !current.deviceIds.includes(owner.id) || !roster().some(entry => entry.id === owner.id)))
        return { success: false, partial: true, employees: [] };
      return { success: true, partial: unavailable.length > 0, employees, unavailable_devices: unavailable };
    },
    executePipeline: (deviceId, body, signal) => requestEmployeeTool(deviceId, body, signal, false, 40000),
    projectSync:createMobileProjectSync(getContext,roster,ensureSession,(deviceId,signal)=>inspectEmployee(deviceId,signal,false)),
    inspectEmployee,
    async removeRegistration(deviceId) {
      const {employeeId}=await inspectEmployee(deviceId);
      const data=await employeeToolCall(deviceId,'p1_employee',{action:'remove_registration',employee_id:employeeId,device_id:deviceId,confirm:true},employeeId);
      if(data.device_id!==deviceId||data.employee_id!==employeeId||data.removed!==true||data.data_deleted!==false)throw Error('Selected employee removal could not be verified');
    },
    async reserveTicket(taskId) {
      const initial = getContext();
      if (!initial.accountId || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(taskId)) return null;
      const managed = roster().filter(entry => entry.teamKind !== 'personal' && entry.teamId && initial.deviceIds.includes(entry.id));
      if (new Set(managed.map(entry=>entry.teamId)).size !== 1 || !managed.length) return null;
      const target = managed[0];
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const { signal } = controller;
      try {
        await ensureSession(target.id,signal,false);
        const client = createRuntimeApiClient({baseUrl:initial.runtimeBaseUrl,context:'remote'});
        const reply = await performVerifiedMobileDeviceRequest(initial.scopeId,target.id,{method:'POST',
          path:client.url(RuntimeApiEndpoint.ALLOCATE_TEAM_TASK_TICKET,{}, {query:{deviceId:target.id}}),body:{taskId},timeoutMs:4000},()=>({...getContext(),signal}));
        if (getContext().accountId !== initial.accountId || getContext().scopeId !== initial.scopeId || reply.available !== true ||
            typeof reply.ticketId !== 'string' || !/^[A-Z][A-Z0-9]*-[1-9][0-9]*$/.test(reply.ticketId)) return null;
        return reply.ticketId;
      } catch { return null; }
      finally { clearTimeout(timer); }
    },
    ssh,
    sharedModels: createMobileSharedCodexModels(getContext, roster, ensureSession),
    ensureSession,
    description: 'Coordinate ICs authorized by the signed-in account. list returns all available employee computers; list_agents discovers the configured agent ID. list_devices takes the computer ID from list as employee_id and returns the native runtime device_id, configured employee_id, and a fullscreen_url for each assigned device. Open that exact fullscreen_url for browser control. For summaries of Codex tasks, including active chats without a saved Aglit task, use list then list_chats on each authorized computer. list_tasks only discovers saved Aglit tasks. list_chats pages Codex history with offset/limit; use next_offset until exhausted and use get_chat only where more evidence is needed; If one computer or page fails, continue with the other authorized computers and report what you could not verify. paginationConsistent=false means the page cannot establish exhaustion. search_chats searches one employee page, including message content by default; iterate every listed employee and every next_offset to cover all accessible history, and report failed/truncated pages. search_chat searches a chat message window; follow next_message_cursor with next_message_offset for older messages, reducing message_limit if text is truncated. get_chat reads original evidence with message_offset/message_cursor/message_limit. create_chat initializes an empty chat on an explicit device employee_id and agent employee_id from list_agents; continue sends an ordinary chat follow-up. Use create_task/continue_task below for durable delegated implementation tasks. Initialization/send timeouts have unknown outcomes: inspect chats before retrying. An acknowledgement is not completion. Roles grant no access; no account, employee or permission changes. ' + mobileSshDescription + ' ' + managerTasks.description + ' ' + managerTerminal.description + ' initialize_project, rename_project and remove_project manage synced projects on an explicit authorized employee computer: use its native absolute path, with name required for rename; initialization enables sync, rename preserves project identity, and explicit removal stops account sync while retaining files. Other request_json actions must match: ' + JSON.stringify(schema),
    async execute(input, signal, metadata, origin) {
      if (metadata?.riskScore !== undefined && (!Number.isInteger(metadata.riskScore) || metadata.riskScore < 0 || metadata.riskScore > 100)) throw new Error('Invalid employee risk classification');
      if (signal?.aborted) throw new Error('Employee action stopped');
      if (input && typeof input === 'object' && !Array.isArray(input)) {
        const action = String((input as Record<string, unknown>).action);
        if (action === 'ssh_execute') return ssh(input, signal);
        if (['list_roster', 'list_tasks', 'get_task', 'get_run', 'create_task', 'continue_task', 'run_task'].includes(action))
          return managerTasks.execute(input, signal, metadata, origin);
        if (['open_terminal', 'execute_command', 'read_terminal', 'close_terminal'].includes(action))
          return managerTerminal.execute(input, signal, metadata);
      }
      validateNativeInput(schema, input);
      const value = input as { action: string;  employeeId?: string; sessionId?: string; limit?: number; offset?: number; message?: string; employee_id?: string; query?: string; path?: string; name?: string; project_id?: string; team_id?: string; search_content?: boolean; session_id?: string; message_offset?: number; message_limit?: number; message_cursor?: string };
      if (value.action==='initialize_project'||value.action==='rename_project'||value.action==='remove_project') {
        const target=await inspectEmployee(value.employee_id!);
        const result=await employeeToolCall(target.deviceId,'p1_system',{action:value.action,employee_id:target.employeeId,path:value.path,
          ...(value.name!==undefined?{name:value.name}:{}),...(value.project_id!==undefined?{project_id:value.project_id}:{}),...(value.team_id!==undefined?{team_id:value.team_id}:{})},target.employeeId,metadata??{});
        if(result.success!==true)throw Error('Project operation was not confirmed by its owning computer');
        return {...result,employee_id:target.deviceId};
      }
      const context = getContext();
      if (!context.accountId) throw new Error('Sign in to communicate with other employees');
      const employees = roster();
      if (value.action === 'list') return { success: true, action: 'list', coordination_role: 'manager', employees: employees.map(entry => ({ ...entry, coordination_role: 'ic' })) };
      const employee = employees.find(entry => entry.id === value.employee_id);
      if (!employee || !context.deviceIds.includes(employee.id)) throw new Error('Employee unavailable');
      if (value.action === 'list_devices') {
        const inventory = await readDeviceInventory(employee.id, signal);
        const devices = inventory.devices.map(device => {
          if (typeof device?.deviceId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(device.deviceId)) return device;
          const url = new URL(buildEmployeeChatPath(inventory.employeeId, {
            deviceId: device.deviceId === employee.id ? null : device.deviceId,
          }), getRemoteSurfaceHostUrl());
          url.searchParams.set('desktopFullscreen', '1');
          return { ...device, fullscreen_url: url.href };
        });
        return { success: true, action: 'list_devices', device_id: employee.id, employee_id: inventory.employeeId,
          devices, partial: inventory.partial };
      }
      const client = createRuntimeApiClient({ baseUrl: context.runtimeBaseUrl, context: 'remote' });
      const assertOriginalScope = () => {
        const current = getContext();
        if (current.accountId !== context.accountId || current.scopeId !== context.scopeId ||
            !current.deviceIds.includes(employee.id) || !roster().some(entry => entry.id === employee.id))
          throw new Error('Employee account scope changed');
        if (signal?.aborted) throw new Error('Employee action stopped');
      };
      await ensureSession(employee.id, signal);
      assertOriginalScope();
      const read = async (path: string) => {
        assertOriginalScope();
        const result = await performVerifiedMobileDeviceRequest(context.scopeId, employee.id, { method: 'GET', path },
          () => ({ ...getContext(), ...(signal ? { signal } : {}) }));
        assertOriginalScope(); return result;
      };
      const chatPageRequest = (limit: number, offset: number) => read(client.url(RuntimeApiEndpoint.LIST_CHATS, {},
        { query: { deviceId: employee.id, limit, offset } }));
      if (value.action === 'list_agents' || value.action === 'create_chat') {
        const result = await read(client.url(RuntimeApiEndpoint.LIST_AGENTS, {}, { query: { deviceId: employee.id } }));
        if (result.success !== true || !Array.isArray(result.agents)) throw new Error('Employee agent catalogue unavailable');
        const agents = result.agents.filter((entry: any) => typeof entry?.id === 'string').map((entry: any) => ({ employee_id: entry.id, name: entry.name }));
        if (value.action === 'list_agents') return { success: true, employee_id: employee.id, agents };
        if (!agents.some(entry => entry.employee_id === value.employee_id)) throw new Error('Select an agent returned by list_agents');
        assertOriginalScope();
        const created = await performVerifiedMobileDeviceRequest(context.scopeId, employee.id, {
          method: 'POST', path: client.url(RuntimeApiEndpoint.INIT_SESSION, {}, { query: { deviceId: employee.id } }),
          body: { employeeId: value.employee_id, remotelyInitiated: true, userInitiated: false, focus: false },
        }, () => ({ ...getContext(), ...(signal ? { signal } : {}) }));
        assertOriginalScope();
        if (created.success !== true || typeof created.sessionId !== 'string') throw new Error('Chat initialization did not return a session; inspect history before retrying');
        return { success: true,  employee_id: value.employee_id, session_id: created.sessionId, state: 'initialized', work_started: false };
      }
      const searchChat = async (row: ChatSummary, messageOffset = 0) => {
        const detail = await read(client.url(RuntimeApiEndpoint.GET_CHAT, { sessionId: row.id },
          { query: { deviceId: employee.id, employeeId: row.employeeId, messageOffset, includeToolExecutions: false, ...(value.message_cursor ? { messageCursor: value.message_cursor } : {}), messageLimit: value.message_limit ?? 20 } }));
        const conversation = scopedConversation(detail, row);
        const extracted = employeeConversationText(conversation), pagination = conversation.sessionContext;
        const hasMore = typeof pagination?.hasOlderMessages === 'boolean' ? pagination.hasOlderMessages : null;
        const next = pagination?.nextMessageOffset;
        const cursor = pagination?.nextMessageCursor;
        if (hasMore === true && (!Number.isSafeInteger(next) || next! < messageOffset ||
          (!(typeof cursor === 'string' && cursor.length > 0 && cursor !== value.message_cursor) && next! <= messageOffset))) throw new Error('Invalid chat message page');
        return { ...extracted, has_more: hasMore, next_message_offset: hasMore === true ? next : null,
          next_message_cursor: hasMore === true && typeof cursor === 'string' ? cursor : null };
      };
      if (value.action === 'search_chat') {
        const query = value.query!.trim().toLocaleLowerCase();
        if (!query) throw new Error('Enter a search query');
        const found = await searchChat({ id: value.session_id!, employeeId: value.employee_id! }, value.message_offset ?? 0);
        const at = found.text.toLocaleLowerCase().indexOf(query);
        return { success: true,  employee_id: value.employee_id, session_id: value.session_id,
          matched: at >= 0, excerpt: at >= 0 ? found.text.slice(Math.max(0, at - 120), at + query.length + 240) : null,
          has_more: found.has_more, next_message_offset: found.next_message_offset, next_message_cursor: found.next_message_cursor, text_truncated: found.truncated,
          message_offset: value.message_offset ?? 0, message_limit: value.message_limit ?? 100, snapshot_consistent: false };
      }
      if (value.action === 'search_chats') {
        const limit = value.limit ?? 5, offset = value.offset ?? 0;
        const page = chatPage(await chatPageRequest(limit, offset), offset, limit);
        const rows = page.summaries, query = value.query!.trim().toLocaleLowerCase();
        if (!query) throw new Error('Enter a search query');
        if (rows.length > limit || (page.hasMore === true && rows.length === 0)) throw new Error('Invalid native chat page');
        const matches: Record<string, unknown>[] = [], incomplete: Record<string, unknown>[] = [];
        if (!page.paginationConsistent) incomplete.push({ reason: 'chat_pagination_inconsistent', offset });
        for (const row of rows.slice(0, limit)) {
          assertOriginalScope();
          if (typeof row?.id !== 'string' || typeof row.employeeId !== 'string') throw new Error('Invalid native chat identity');
          let text = row.title ?? '', truncated = false;
          if (!text.toLocaleLowerCase().includes(query) && value.search_content !== false) {
            try {
              const extracted = await searchChat(row);
              text += '\n' + extracted.text; truncated = extracted.truncated;
              if (extracted.has_more === true) incomplete.push({ session_id: row.id, employee_id: row.employeeId, reason: 'chat_history_window', next_message_offset: extracted.next_message_offset, next_message_cursor: extracted.next_message_cursor });
              else if (extracted.has_more === null) incomplete.push({ session_id: row.id, employee_id: row.employeeId, reason: 'chat_pagination_unavailable' });
            } catch {
              assertOriginalScope();
              incomplete.push({ session_id: row.id, reason: 'chat_read_failed' }); continue;
            }
          }
          if (truncated) incomplete.push({ session_id: row.id, employee_id: row.employeeId, reason: 'chat_text_limit', message_offset: 0 });
          const at = text.toLocaleLowerCase().indexOf(query);
          if (at >= 0) matches.push({  employee_id: row.employeeId, session_id: row.id,
            title: row.title, excerpt: text.slice(Math.max(0, at - 120), at + query.length + 240) });
        }
        assertOriginalScope();
        return { success: true, employee_id: employee.id, matches, incomplete, scanned: rows.length,
          has_more: page.hasMore === true, next_offset: page.hasMore === true ? offset + rows.length : null,
          total_count: page.totalCount, search_content: value.search_content !== false, snapshot_consistent: false };
      }
      let request: { method: 'GET' | 'POST'; path: string; body?: unknown };
      if (value.action === 'list_chats') {
        const limit = value.limit ?? 20, offset = value.offset ?? 0;
        const page = chatPage(await chatPageRequest(limit, offset), offset, limit);
        const { summaries, ...pagination } = page;
        return { success: true, action: 'list_chats', employee_id: employee.id, ...pagination,
          next_offset: page.hasMore && summaries.length ? offset + summaries.length : null, summaries };
      } else if (value.action === 'get_chat') {
        request = { method: 'GET', path: client.url(RuntimeApiEndpoint.GET_CHAT, { sessionId: value.sessionId! }, { query: { deviceId: employee.id, employeeId: value.employeeId!, ...(value.message_offset !== undefined ? { messageOffset: value.message_offset } : {}), messageLimit: value.message_limit ?? 20, includeToolExecutions: false, ...(value.message_cursor ? { messageCursor: value.message_cursor } : {}) } }) };
      } else {
        request = { method: 'POST', path: client.url(RuntimeApiEndpoint.PROVIDER_STREAM_PUBLIC, {}, { query: { deviceId: employee.id } }), body: { employeeId: value.employeeId, sessionId: value.sessionId, query: value.message, message: value.message } };
      }
      const currentContext = () => ({ ...getContext(), ...(signal ? { signal } : {}) });
      if (value.action === 'continue') {
        const existing = await performVerifiedMobileDeviceRequest(context.scopeId, employee.id, {
          method: 'GET', path: client.url(RuntimeApiEndpoint.GET_CHAT, { sessionId: value.sessionId! }, { query: { deviceId: employee.id, employeeId: value.employeeId! } }),
        }, currentContext);
        scopedConversation(existing, { id: value.sessionId!, employeeId: value.employeeId! });
      }
      assertOriginalScope();
      const result = await performVerifiedMobileDeviceRequest(context.scopeId, employee.id, request, currentContext);
      assertOriginalScope();
      if (value.action === 'get_chat') {
        scopedConversation(result, { id: value.sessionId!, employeeId: value.employeeId! });
        return { ...result, action: 'get_chat' };
      }
      return result;
    },
  };
}


function employeeConversationText(conversation: unknown): { text: string; truncated: boolean } {
  const parts: string[] = [], stack: unknown[] = [conversation];
  const fields = ['title', 'text', 'content', 'messages', 'conversationHistory', 'history', 'turns', 'entries', 'items', 'message'];
  let length = 0, nodes = 0, omitted = false;
  while (stack.length && length < 262144 && nodes++ < 10000) {
    const item = stack.pop();
    if (typeof item === 'string') { const text = item.slice(0, 262144 - length); if (text.length < item.length) omitted = true; parts.push(text); length += text.length; }
    else if (Array.isArray(item)) { if (item.length > 1000) omitted = true; stack.push(...item.slice(0, 1000).reverse()); }
    else if (item && typeof item === 'object') for (const key of fields) if (key in item) stack.push((item as Record<string, unknown>)[key]);
  }
  return { text: parts.join('\n'), truncated: omitted || stack.length > 0 || length >= 262144 || nodes >= 10000 };
}
