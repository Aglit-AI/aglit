import { createRuntimeApiClient, RuntimeApiEndpoint, type ToolInput } from '@aglit-ai/types';
import { buildMobileMcpToolCall } from '../lib/mobileMcpToolCall';
import { performVerifiedMobileDeviceRequest, type NativeDeviceAssetContext } from '../utils/verifiedMobileDeviceRequest';

export type MobileEmployee = {
  id: string; name: string; team?: string; teamId?: string;
  registrationType?: 'personal' | 'shared' | 'managed'; shared?: boolean;
};
export const isOwnedPersonalEmployee = (employee: MobileEmployee | undefined): employee is MobileEmployee =>
  employee?.registrationType === 'personal' && employee.shared !== true && !employee.teamId;
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const present = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

/** Personal Team uses each paired computer's own task authority, without managed-team credentials. */
export async function executePersonalTeamTask(input: Record<string, unknown>, dependencies: {
  getContext(): NativeDeviceAssetContext;
  initialContext: NativeDeviceAssetContext;
  ensureSession(deviceId: string, signal?: AbortSignal): Promise<void>;
  roster(): MobileEmployee[];
  source: { deviceId: string; agentId: string; sessionId: string };
  signal?: AbortSignal;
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
    return { success: true, source_device_id: source.deviceId, source_agent_id: source.agentId,
      self: { employee_id: self.id, device_id: self.id, agent_id: source.agentId, name: self.name }, teammates,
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
  const agentId = agent.id;
  const verifyChat = async (sessionId: string) => {
    const reply = await read(client.url(RuntimeApiEndpoint.GET_CHAT, { sessionId }, {
      query: { deviceId: targetId, agentId, includeMessages: false, includeToolExecutions: false },
    }));
    const conversation = record(reply.conversation), chat = record(reply.chat);
    if (reply.success !== true || (conversation.id ?? conversation.sessionId ?? reply.sessionId) !== sessionId ||
        (conversation.agentId ?? chat.agentId) !== agentId) throw new Error('Personal Team chat identity changed');
  };
  // Match the normal remote Tasks UI: task management has no unrelated caller chat.
  // The run's original persisted target chat is verified before returning its binding.
  let sessionId: string | undefined;
  const call = async (argumentsValue: Record<string, unknown>, mutation = false) => {
    assertTarget();
    const tool = buildMobileMcpToolCall({ toolName: 'p1_task', args: argumentsValue as ToolInput<'p1_task'> & Record<string, unknown>,
      reason: 'Manage the requested task on this paired Personal Team computer', idPrefix: 'mobile-personal-task' });
    let reply: Record<string, unknown>;
    try {
      reply = await performVerifiedMobileDeviceRequest(initial.scopeId, targetId, {
        method: 'POST', path: client.url(RuntimeApiEndpoint.EXECUTE_TOOL_PUBLIC, {}, { query: { deviceId: targetId, agentId } }),
        body: { ...tool, context: { agentId, ...(sessionId ? { sessionId } : {}) },
          _meta: { ...(sessionId ? { sessionId, conversationSessionId: sessionId } : {}), stream: false, source: 'user' } }, timeoutMs: mutation ? 120000 : 15000,
      }, context);
    } catch (error) {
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
    const configuredAgent = record(record(record(task.sequence).tool).config).agentId;
    if (configuredAgent !== undefined && configuredAgent !== agentId) throw new Error('Personal Team task belongs to another employee');
    return { taskId, task, result };
  };
  const base = { success: true, source_device_id: source.deviceId, employee_id: targetId, target_device_id: targetId, agent_id: agentId };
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
    // Agent-originated mutations need a durable chat for normal tool approval.
    // A fresh target chat avoids inheriting an unrelated Project or audience.
    assertTarget();
    const initialized = await performVerifiedMobileDeviceRequest(initial.scopeId, targetId, {
      method: 'POST', path: client.url(RuntimeApiEndpoint.INIT_SESSION, {}, { query: { deviceId: targetId } }),
      body: { agentId, remotelyInitiated: true, userInitiated: false, focus: false },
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
    await readTask(taskId);
    const run = await call({ action: 'run', taskId }, true);
    if (run.action !== 'run' || run.taskId !== taskId || run.agentId !== undefined && run.agentId !== agentId)
      throw new Error('Task admission needs review on the target before retrying');
    if (!present(run.runId) && ['queued', 'waiting', 'paused'].includes(String(run.status))) {
      const persisted = await readTask(taskId), savedSessionId = persisted.task.chatSessionId;
      if (present(savedSessionId)) await verifyChat(savedSessionId);
      return { ...base, task_id: taskId, session_id: present(savedSessionId) ? savedSessionId : null,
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
    return { ...base, task_id: taskId, session_id: runSessionId, run_id: run.runId, status: run.status, completion_pending: true };
  }
  const existing = await readTask(String(input.task_id));
  if (input.action === 'get_task') {
    if (present(existing.task.chatSessionId)) await verifyChat(existing.task.chatSessionId);
    return { ...base, task_id: existing.taskId, result: existing.result };
  }
  if (input.action === 'get_run') {
    const result = await call({ action: 'get_run', taskId: existing.taskId, runId: input.run_id }), run = record(result.run);
    if (result.action !== 'get_run' || result.taskId !== existing.taskId || run.taskId !== existing.taskId || run.id !== input.run_id || result.agentId !== undefined && result.agentId !== agentId)
      throw new Error('Personal Team task run identity changed');
    if (present(run.chatSessionId)) await verifyChat(run.chatSessionId);
    return { ...base, task_id: existing.taskId, result };
  }
  const originalSessionId = existing.task.chatSessionId;
  if (!present(originalSessionId) || input.session_id !== undefined && input.session_id !== originalSessionId)
    throw new Error('Select the original Personal Team task chat');
  await verifyChat(originalSessionId);
  sessionId = originalSessionId;
  const result = await call({ action: 'continue', task_id: existing.taskId, session_id: originalSessionId,
    objective: input.objective, employee_instructions: input.employee_instructions,
    ...(input.user_summary ? { user_summary: input.user_summary } : {}), ...(input.run_id ? { run_id: input.run_id } : {}) }, true);
  const execution = record(result.execution);
  if (result.action !== 'continue' || result.decision !== 'continued' || result.selectedTaskId !== existing.taskId ||
      result.selectedChatSessionId !== originalSessionId || result.followUpQueued !== true ||
      Object.keys(execution).length > 0 && (execution.taskId !== existing.taskId || execution.sessionId !== originalSessionId || execution.agentId !== agentId))
    throw new Error('Follow-up outcome needs review in the original Personal Team task before retrying');
  return { ...base, task_id: existing.taskId, session_id: originalSessionId, follow_up_queued: true, completion_pending: true };
}
