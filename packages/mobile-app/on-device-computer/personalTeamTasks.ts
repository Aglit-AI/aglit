import type { MobileEmployeeExecutionMetadata } from './employeeTool';
import { createRuntimeApiClient, RuntimeApiEndpoint, type ToolInput } from '@aglit-ai/types';
import { buildMobileMcpToolCall } from '../lib/mobileMcpToolCall';
import { performVerifiedMobileDeviceRequest, type NativeDeviceAssetContext } from '../utils/verifiedMobileDeviceRequest';

export type MobileEmployee = {
  id: string; name: string; team?: string; teamId?: string; teamKind?: 'personal' | 'managed';
  registrationType?: 'personal' | 'shared' | 'managed'; shared?: boolean;
};
export const isOwnedPersonalEmployee = (employee: MobileEmployee | undefined): employee is MobileEmployee =>
  employee?.registrationType === 'personal' && employee.shared !== true && employee.teamKind === 'personal';
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const present = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

/** Personal Team uses each paired computer's own task authority, without managed-team credentials. */
export async function executePersonalTeamTask(input: Record<string, unknown>, dependencies: {
  getContext(): NativeDeviceAssetContext;
  initialContext: NativeDeviceAssetContext;
  ensureSession(deviceId: string, signal?: AbortSignal): Promise<void>;
  roster(): MobileEmployee[];
  source: { deviceId: string; employeeId: string; sessionId: string };
  signal?: AbortSignal;
  callMetadata?: MobileEmployeeExecutionMetadata;
}): Promise<Record<string, unknown>> {
  const { getContext, ensureSession, roster, source, signal } = dependencies;
  const initial = dependencies.initialContext;
  const sourceSession = initial.sessions[source.deviceId] ? { ...initial.sessions[source.deviceId] } : undefined;
  const sameSession = (left: NativeDeviceAssetContext['sessions'][string] | undefined,
    right: NativeDeviceAssetContext['sessions'][string] | undefined) => Boolean(left && right &&
      left.sessionId === right.sessionId && left.sessionToken === right.sessionToken &&
      left.serverPublicKey === right.serverPublicKey &&
      left.verifiedAccountId === right.verifiedAccountId &&
      left.verifiedIdentityFingerprint === right.verifiedIdentityFingerprint);
  const members = () => roster().filter(isOwnedPersonalEmployee).filter(entry => getContext().deviceIds.includes(entry.id));
  const assertCurrent = () => {
    const current = getContext();
    if (signal?.aborted || !initial.accountId || current.accountId !== initial.accountId ||
        current.scopeId !== initial.scopeId || current.signing !== initial.signing || current.encryption !== initial.encryption ||
        !sameSession(current.sessions[source.deviceId], sourceSession) ||
        !members().some(entry => entry.id === source.deviceId)) throw new Error('Personal Team account scope changed');
  };
  assertCurrent();
  if (input.action === 'list_roster') {
    const self = members().find(entry => entry.id === source.deviceId)!;
    const teammates = members().filter(entry => entry.id !== source.deviceId).map(entry => ({
      employee_id: entry.id, device_id: entry.id, name: entry.name, team: 'Personal Team',
    }));
    return { success: true, source_device_id: source.deviceId, source_employee_id: source.employeeId,
      self: {  device_id: self.id, employee_id: source.employeeId, name: self.name }, teammates,
      delegation_capability: { kind: 'aglit-personal-team-delegation-v1',
        state: teammates.length ? 'available' : 'no-peer', source, roster_count: teammates.length + 1 } };
  }
  if (!present(input.employee_id)) throw new Error('Select a Personal Team employee_id from list_roster');
  const targetId = input.employee_id;
  let targetSession: NativeDeviceAssetContext['sessions'][string] | undefined;
  const assertTarget = () => {
    assertCurrent();
    if (!members().some(entry => entry.id === targetId) || targetSession && !sameSession(getContext().sessions[targetId], targetSession))
      throw new Error('Personal Team computer is no longer authorized');
  };
  assertTarget();
  await ensureSession(targetId, signal);
  const pairedTarget = getContext().sessions[targetId];
  targetSession = pairedTarget ? { ...pairedTarget } : undefined;
  assertTarget();
  const client = createRuntimeApiClient({ baseUrl: initial.runtimeBaseUrl, context: 'remote' });
  const context = () => ({ ...getContext(), ...(signal ? { signal } : {}) });
  const read = async (path: string) => {
    assertTarget();
    const result = await performVerifiedMobileDeviceRequest(initial.scopeId, targetId, { method: 'GET', path }, context);
    assertTarget(); return result;
  };
  const agents = await read(client.url(RuntimeApiEndpoint.LIST_AGENTS, {}, { query: { deviceId: targetId } }));
  const profiles = Array.isArray(agents.agents) ? agents.agents.map(record).filter(entry => entry.hidden !== true && present(entry.id)) : [];
  const defaults = profiles.filter(entry => entry.isDefault === true);
  const agent = defaults.length === 1 ? defaults[0] : profiles.length === 1 ? profiles[0] : null;
  if (agents.success !== true || !agent || !present(agent.id)) throw new Error('The Personal Team computer needs one configured default employee');
  const employeeId = agent.id;
  const verifyChat = async (sessionId: string) => {
    const reply = await read(client.url(RuntimeApiEndpoint.GET_CHAT, { sessionId }, {
      query: { deviceId: targetId, employeeId, includeMessages: false, includeToolExecutions: false },
    }));
    const conversation = record(reply.conversation), chat = record(reply.chat);
    if (reply.success !== true || (conversation.id ?? conversation.sessionId ?? reply.sessionId) !== sessionId ||
        (conversation.employeeId ?? chat.employeeId) !== employeeId) throw new Error('Personal Team chat identity changed');
  };
  // Match the normal remote Tasks UI: task management has no unrelated caller chat.
  // The run's original persisted target chat is verified before returning its binding.
  let sessionId: string | undefined;
  const auditMutation = async (argumentsValue: Record<string, unknown>, startedAt: number) => {
    if (!sessionId) return null;
    const reply = await read(client.url(RuntimeApiEndpoint.GET_CHAT, { sessionId }, {
      query: { deviceId: targetId, employeeId, includeMessages: false, includeToolExecutions: true,
        includeFullToolData: true, toolExecutionLimit: 20 },
    }));
    const conversation = record(reply.conversation);
    if (reply.success !== true || (conversation.id ?? conversation.sessionId) !== sessionId ||
        conversation.employeeId !== employeeId || !Array.isArray(conversation.toolExecutions)) return null;
    const matching = conversation.toolExecutions.map(record).filter(row => {
      const args = record(row.arguments), at = Date.parse(String(row.timestamp));
      return row.toolName === 'p1_task' && Number.isFinite(at) && at >= startedAt - 5000 &&
        Object.entries(argumentsValue).every(([key, value]) => JSON.stringify(args[key]) === JSON.stringify(value));
    }).sort((left, right) => Date.parse(String(right.timestamp)) - Date.parse(String(left.timestamp)));
    const row = matching[0];
    if (!row) return null;
    if (row.approvalStatus === 'pending' || record(row.metadata).approvalStatus === 'pending')
      return { approvalId: typeof row.id === 'string' ? row.id : null };
    const response = record(record(row.fullToolData).response), outcome = record(record(response._meta).result);
    if (response.isError !== true && outcome.success === true && outcome.action === argumentsValue.action)
      return { outcome };
    return null;
  };
  const call = async (argumentsValue: Record<string, unknown>, mutation = false) => {
    assertTarget();
    const tool = buildMobileMcpToolCall({ toolName: 'p1_task', args: { ...argumentsValue, ...(dependencies.callMetadata?.riskScore !== undefined ? { x_aglit_ai_risk_score: dependencies.callMetadata.riskScore } : {}) } as ToolInput<'p1_task'> & Record<string, unknown>,
      reason: dependencies.callMetadata?.toolReason || 'Manage the requested task on this paired Personal Team computer', idPrefix: 'mobile-personal-task' });
    let reply: Record<string, unknown>;
    const startedAt = Date.now();
    try {
      reply = await performVerifiedMobileDeviceRequest(initial.scopeId, targetId, {
        method: 'POST', path: client.url(RuntimeApiEndpoint.EXECUTE_TOOL_PUBLIC, {}, { query: { deviceId: targetId, employeeId } }),
        body: { ...tool, context: { employeeId, ...(sessionId ? { sessionId } : {}) },
          _meta: { ...(sessionId ? { sessionId, conversationSessionId: sessionId } : {}), stream: false, source: 'user' } }, timeoutMs: mutation ? 8000 : 15000,
      }, context);
    } catch (error) {
      if (mutation && sessionId) {
        let audit: Awaited<ReturnType<typeof auditMutation>> = null;
        try { audit = await auditMutation(argumentsValue, startedAt); } catch { /* Keep an unknown outcome closed. */ }
        if (audit && 'outcome' in audit && audit.outcome) return audit.outcome;
        if (audit && 'approvalId' in audit)
          throw Object.assign(new Error('Approve the pending action in the original target chat'), {
            approvalPending: true, approvalId: audit.approvalId, action: argumentsValue.action,
          });
      }
      const failure = error as { status?: unknown; diagnostic?: unknown };
      const status = typeof failure.status === 'number' && Number.isInteger(failure.status) ? 'HTTP ' + failure.status : 'transport error';
      const diagnostic = typeof failure.diagnostic === 'string' && /^[A-Za-z0-9_$.[\]:,= -]{1,240}$/.test(failure.diagnostic) ? ', ' + failure.diagnostic : '';
      if (mutation) throw new Error('Personal Team task outcome is unknown (' + argumentsValue.action + ': ' + status + diagnostic + '). Inspect the target task and chat before retrying.');
      throw new Error('Personal Team task read failed (' + status + diagnostic + ')');
    }
    assertTarget();
    const result = record(reply.result), outcome = record(record(result._meta).result);
    if (reply.jsonrpc !== '2.0' || reply.id !== tool.id || reply.error || result.isError === true || outcome.success !== true)
      throw new Error('Personal Team computer rejected the task action; inspect its original approval and task state');
    return outcome;
  };
  const readTask = async (requestedId: string) => {
    const result = await call({ action: 'get', taskId: requestedId }), task = record(result.task);
    const taskId = task.id ?? result.taskId;
    if (result.action !== 'get' || !present(taskId) || requestedId !== taskId && requestedId !== task.ticketId)
      throw new Error('Personal Team task identity changed');
    const configuredAgent = record(record(record(task.sequence).tool).config).employeeId;
    if (configuredAgent !== undefined && configuredAgent !== employeeId) throw new Error('Personal Team task belongs to another employee');
    return { taskId, task, result };
  };
  const base = { employee_name: members().find(entry => entry.id === targetId)?.name, success: true, source_device_id: source.deviceId,  target_device_id: targetId, employee_id: employeeId };
  if (input.action === 'list_tasks') {
    const result = await call({ action: 'list', summary_only: true, limit: input.limit ?? 20,
      ...(input.cursor ? { cursor: input.cursor } : {}), ...(input.search ? { search: input.search } : {}),
      ...(input.status ? { status: input.status } : {}), ...(input.view === 'current_work' ? { prioritize_actionable: true } : {}) });
    if (!Array.isArray(result.tasks) || typeof result.hasMore !== 'boolean' || result.hasMore && !present(result.nextCursor))
      throw new Error('Personal Team task pagination is unavailable');
    const tasks = input.view === 'current_work' ? result.tasks.filter(task => record(task).status !== 'completed') : result.tasks;
    return { ...base, tasks, has_more: result.hasMore, next_cursor: result.hasMore ? result.nextCursor : null, total_count: input.view === 'current_work' ? null : result.total, partial: false };
  }
  if (input.action === 'create_task') {
    // Give approvals their own known chat, with this request's authenticated
    // audience, instead of inheriting an arbitrary existing Project/chat.
    const initialized = await performVerifiedMobileDeviceRequest(initial.scopeId, targetId, {
      method: 'POST', path: client.url(RuntimeApiEndpoint.INIT_SESSION, {}, { query: { deviceId: targetId } }),
      body: { employeeId, remotelyInitiated: true, userInitiated: false, focus: false },
    }, context);
    assertTarget();
    if (initialized.success !== true || !present(initialized.sessionId))
      throw new Error('Task approval chat initialization has an unknown outcome. Inspect target history before retrying.');
    sessionId = initialized.sessionId;
    await verifyChat(sessionId);
    let createdTaskId: string | null = null, createdTaskSessionId: string | null = null;
    try {
    // Agent-originated mutations need a durable chat for normal tool approval.
    // A fresh target chat avoids inheriting an unrelated Project or audience.
    assertTarget();
    const initialized = await performVerifiedMobileDeviceRequest(initial.scopeId, targetId, {
      method: 'POST', path: client.url(RuntimeApiEndpoint.INIT_SESSION, {}, { query: { deviceId: targetId } }),
      body: { employeeId, remotelyInitiated: true, userInitiated: false, focus: false },
    }, context);
    assertTarget();
    if (initialized.success !== true || !present(initialized.sessionId))
      throw new Error('Target task chat initialization is unconfirmed. Inspect target chats before retrying.');
    sessionId = initialized.sessionId;
    await verifyChat(sessionId);
    const created = await call({ action: 'create', name: input.name,
      description: `${input.description}\n\n${input.delegation_message}`,
      ...(input.complexity ? { complexity: input.complexity } : {}), ...(input.priority ? { priority: input.priority } : {}),
      ...(input.project_id ? { project_id: input.project_id } : {}) }, true);
    const task = record(created.task), taskId = task.id ?? created.taskId;
    if (created.action !== 'create' || !present(taskId)) throw new Error('Task creation needs review on the target before retrying');
    createdTaskId = taskId;
    const initialTask = await readTask(taskId);
    createdTaskSessionId = present(initialTask.task.chatSessionId) ? initialTask.task.chatSessionId : null;
    const run = await call({ action: 'run', taskId }, true);
    if (run.action !== 'run' || run.taskId !== taskId || run.employeeId !== undefined && run.employeeId !== employeeId)
      throw new Error('Task admission needs review on the target before retrying');
    if (!present(run.runId) && ['queued', 'waiting', 'paused'].includes(String(run.status))) {
      const persisted = await readTask(taskId), savedSessionId = persisted.task.chatSessionId;
      if (present(savedSessionId)) await verifyChat(savedSessionId);
      return { ...base, task_id: taskId, ticket_id: persisted.task.ticketId, session_id: present(savedSessionId) ? savedSessionId : null,
        run_id: null, status: run.status, waiting: run.waiting, completion_pending: true };
    }
    if (!present(run.runId)) throw new Error('Task admission needs review on the target before retrying');
    let runSessionId = run.sessionId;
    for (let attempt = 0; !present(runSessionId) && attempt < 10; attempt++) {
      if (attempt) await new Promise(resolve => setTimeout(resolve, 500));
      const observed = await call({ action: 'get_run', taskId, runId: run.runId }), observedRun = record(observed.run);
      if (observed.taskId !== taskId || observedRun.id !== run.runId || observedRun.taskId !== taskId)
        throw new Error('Task run identity changed; inspect the target task');
      runSessionId = observedRun.chatSessionId;
    }
    if (!present(runSessionId)) throw new Error('Task was admitted but its chat binding is pending. Inspect the original task before retrying.');
    await verifyChat(runSessionId);
    const persisted = await readTask(taskId);
    if (persisted.task.chatSessionId !== runSessionId) throw new Error('Task run chat binding changed; inspect the target task');
    return { ...base, task_id: taskId, ticket_id: persisted.task.ticketId, employee_name: members().find(entry => entry.id === targetId)?.name, session_id: runSessionId, run_id: run.runId, status: run.status, completion_pending: true };
    } catch (error) {
      const pending = error as { approvalPending?: boolean; approvalId?: unknown; action?: unknown };
      if (!pending.approvalPending) throw new Error(String(error instanceof Error ? error.message : error) +
        ' Original target approval chat: ' + sessionId + (createdTaskId ? '; task: ' + createdTaskId : ''));
      return { ...base, task_id: createdTaskId, session_id: createdTaskSessionId ?? sessionId,
        approval_chat_session_id: sessionId, approval_id: pending.approvalId ?? null,
        state: 'approval_required', approval_pending: true, pending_action: pending.action,
        completion_pending: true, work_started: false,
        next_action: 'Approve this exact action in approval_chat_session_id, then inspect that chat and get_task/get_run. Use get_task and run_task on the original task after creation approval, or get_run after run approval. Do not repeat create_task.' };
    }
  }
  const existing = await readTask(String(input.task_id));
  if (input.action === 'run_task') {
    const originalSession = existing.task.chatSessionId;
    if (!present(originalSession)) throw new Error('The existing task has no persisted chat; inspect it before starting');
    await verifyChat(originalSession);
    sessionId = originalSession;
    let run: Record<string, unknown>;
    try { run = await call({ action: 'run', taskId: existing.taskId }, true); }
    catch (error) {
      const pending = error as { approvalPending?: boolean; approvalId?: unknown };
      if (!pending.approvalPending) throw error;
      return { ...base, task_id: existing.taskId, session_id: originalSession,
        approval_chat_session_id: originalSession, approval_id: pending.approvalId ?? null,
        state: 'approval_required', approval_pending: true, completion_pending: true, work_started: false,
        next_action: 'Approve this exact run in the original task chat, then inspect the run receipt and get_run. Do not repeat run_task.' };
    }
    if (run.action !== 'run' || run.taskId !== existing.taskId ||
        run.employeeId !== undefined && run.employeeId !== employeeId)
      throw new Error('Task run admission needs review before retrying');
    if (!present(run.runId) && !['queued', 'waiting', 'paused'].includes(String(run.status)))
      throw new Error('Task run outcome needs review in its original chat before retrying');
    if (present(run.sessionId)) {
      await verifyChat(run.sessionId);
      const saved = await readTask(existing.taskId);
      if (saved.task.chatSessionId !== run.sessionId) throw new Error('Task run chat identity changed');
    }
    return { ...base, task_id: existing.taskId, ticket_id: existing.task.ticketId, session_id: present(run.sessionId) ? run.sessionId : originalSession,
      run_id: present(run.runId) ? run.runId : null, status: run.status, completion_pending: true };
  }
  if (input.action === 'get_task') {
    if (present(existing.task.chatSessionId)) await verifyChat(existing.task.chatSessionId);
    return { ...base, task_id: existing.taskId, ticket_id: existing.task.ticketId, result: existing.result };
  }
  if (input.action === 'get_run') {
    const result = await call({ action: 'get_run', taskId: existing.taskId, runId: input.run_id }), run = record(result.run);
    if (result.action !== 'get_run' || result.taskId !== existing.taskId || run.taskId !== existing.taskId || run.id !== input.run_id || result.employeeId !== undefined && result.employeeId !== employeeId)
      throw new Error('Personal Team task run identity changed');
    if (present(run.chatSessionId)) await verifyChat(run.chatSessionId);
    return { ...base, ticket_id: existing.task.ticketId, task_id: existing.taskId, result };
  }
  const originalSessionId = existing.task.chatSessionId;
  if (!present(originalSessionId) || input.session_id !== undefined && input.session_id !== originalSessionId)
    throw new Error('Select the original Personal Team task chat');
  await verifyChat(originalSessionId);
  sessionId = originalSessionId;
  let result: Record<string, unknown>;
  try {
    result = await call({ action: 'continue', task_id: existing.taskId, session_id: originalSessionId,
    objective: input.objective, employee_instructions: input.employee_instructions,
    ...(input.user_summary ? { user_summary: input.user_summary } : {}), ...(input.run_id ? { run_id: input.run_id } : {}) }, true);
  } catch (error) {
    const pending = error as { approvalPending?: boolean; approvalId?: unknown };
    if (!pending.approvalPending) throw error;
    return { ...base, task_id: existing.taskId, session_id: originalSessionId,
      approval_chat_session_id: originalSessionId, approval_id: pending.approvalId ?? null,
      state: 'approval_required', approval_pending: true, follow_up_queued: false, completion_pending: true,
      next_action: 'Approve this exact action in the original task chat, then inspect that chat and get_task/get_run. Do not repeat the continuation.' };
  }
  const execution = record(result.execution);
  if (result.action !== 'continue' || result.decision !== 'continued' || result.selectedTaskId !== existing.taskId ||
      result.selectedChatSessionId !== originalSessionId || result.followUpQueued !== true ||
      Object.keys(execution).length > 0 && (execution.taskId !== existing.taskId || execution.sessionId !== originalSessionId || execution.employeeId !== employeeId))
    throw new Error('Follow-up outcome needs review in the original Personal Team task before retrying');
  return { ...base, task_id: existing.taskId, ticket_id: existing.task.ticketId, session_id: originalSessionId, follow_up_queued: true, completion_pending: true };
}
