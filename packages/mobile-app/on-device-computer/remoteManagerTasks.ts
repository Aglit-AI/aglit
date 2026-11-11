import type { MobileEmployeeExecutionMetadata, MobileEmployeeOrigin } from './employeeTool';
import schema from '@aglit-ai/types/schema/mobile-remote-manager-tasks.schema.json';
import { executePersonalTeamTask, isOwnedPersonalEmployee, type MobileEmployee } from './personalTeamTasks';
import { createRuntimeApiClient, RuntimeApiEndpoint, type ToolInput } from '@aglit-ai/types';
import { buildMobileMcpToolCall } from '../lib/mobileMcpToolCall';
import { performVerifiedMobileDeviceRequest, type NativeDeviceAssetContext } from '../utils/verifiedMobileDeviceRequest';
import { validateNativeInput } from './schemaValidation';

type Context = NativeDeviceAssetContext;
type ManagerInput = {
  action: 'list_roster' | 'list_tasks' | 'get_task' | 'get_run' | 'create_task' | 'continue_task' | 'run_task';
  source_device_id: string;
  source_employee_id: string;
  source_session_id: string;
  employee_id?: string;
  task_id?: string;
  run_id?: string;
  search?: string;
  status?: string;
  view?: string;
  limit?: number;
  cursor?: string;
  name?: string;
  description?: string;
  delegation_message?: string;
  complexity?: string;
  priority?: string;
  project_id?: string;
  objective?: string;
  employee_instructions?: string;
  user_summary?: string;
  session_id?: string;
};
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const present = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

export type MobileRemoteManagerTasks = {
  description: string;
  execute(input: unknown, signal?: AbortSignal, metadata?: MobileEmployeeExecutionMetadata, origin?: MobileEmployeeOrigin): Promise<Record<string, unknown>>;
};

/** Uses paired target task authority for Personal Team and the source signing key for managed teams. */
export function createMobileRemoteManagerTasks(
  getContext: () => Context,
  ensureSession: (deviceId: string, signal?: AbortSignal) => Promise<void>,
  roster: () => MobileEmployee[],
): MobileRemoteManagerTasks {
  return {
    description: 'Manage tasks through already paired computers. Owned personal registrations form Personal Team; each target uses its own normal task authority. Select employee_id from list_roster for Personal Team task operations. Managed computers retain their signed team delegation. Use list_roster to obtain the exact team employee_id, then list_tasks/get_task/get_run to inspect existing work. create_task starts or queues one durable implementation task; run_task starts an existing Personal Team task after an approval or interrupted creation; continue_task follows up by exact task_id in its original chat. approval_pending means work is not complete: approve the exact action in approval_chat_session_id and inspect its original receipt, never repeat creation. source_device_id, source_employee_id, and source_session_id must identify a saved chat on the selected source computer. A timeout has an unknown outcome: inspect tasks before retrying. A run acknowledgement is not task completion. Actions: list_roster(source_device_id,source_employee_id,source_session_id); list_tasks(the source fields, employee_id?,search?,status?,view?,limit?,cursor?); get_task(the source fields,employee_id,task_id); get_run(the source fields,employee_id,task_id,run_id); run_task(the source fields,employee_id,task_id); create_task(the source fields,employee_id,name,description,delegation_message,complexity?,priority?,project_id?); continue_task(the source fields,employee_id,task_id,objective,employee_instructions,user_summary?,session_id?,run_id?). Unknown fields are rejected.',
    async execute(rawInput, signal, metadata, origin) {
      if (signal?.aborted) throw new Error('Manager action stopped');
      const input = (origin ? { ...record(rawInput), source_device_id: origin.deviceId,
        source_employee_id: origin.employeeId, source_session_id: origin.sessionId } : rawInput) as ManagerInput;
      validateNativeInput(schema, input);
      const initial = getContext();
      const currentContext = () => ({ ...getContext(), ...(signal ? { signal } : {}) });
      if (origin) {
        origin.assertCurrent();
        return executePersonalTeamTask(input, { getContext: currentContext, initialContext: initial,
          ensureSession, roster, source: origin, localOrigin: origin, signal, callMetadata: metadata });
      }
      if (!initial.accountId || !initial.deviceIds.includes(input.source_device_id))
        throw new Error('Sign in and select an authorized source computer');
      await ensureSession(input.source_device_id, signal);
      const context = getContext();
      if (context.accountId !== initial.accountId || context.scopeId !== initial.scopeId ||
          !context.deviceIds.includes(input.source_device_id) || signal?.aborted)
        throw new Error('Manager account scope changed');
      const client = createRuntimeApiClient({ baseUrl: context.runtimeBaseUrl, context: 'remote' });
      const source = {
        deviceId: input.source_device_id,
        employeeId: input.source_employee_id,
        sessionId: input.source_session_id,
      };

      // A path selector is never authority. This read must resolve the original persisted chat.
      const chat = await performVerifiedMobileDeviceRequest(context.scopeId, source.deviceId, {
        method: 'GET',
        path: client.url(RuntimeApiEndpoint.GET_CHAT, { sessionId: source.sessionId }, {
          query: { deviceId: source.deviceId, employeeId: source.employeeId, includeMessages: false, includeToolExecutions: false },
        }),
      }, currentContext);
      const conversation = record(chat.conversation), chatMetadata = record(chat.chat);
      if (chat.success !== true || !chat.conversation ||
          (conversation.id ?? conversation.sessionId ?? chat.sessionId) !== source.sessionId ||
          (conversation.employeeId ?? chatMetadata.employeeId) !== source.employeeId)
        throw new Error('Original source computer chat is unavailable');

      // Personal registration comes from the signed-in account catalog, never a name or role.
      if (isOwnedPersonalEmployee(roster().find(employee => employee.id === source.deviceId))) {
        return executePersonalTeamTask(input, { getContext: currentContext, initialContext: context, ensureSession, roster, source, signal, callMetadata: metadata });
      }
      if (input.action === 'run_task') throw new Error('Use managed team continuation for this computer; run_task is available for Personal Team tasks');
      const call = async (argumentsValue: Record<string, unknown>, reason: string) => {
        const tool = buildMobileMcpToolCall({
          toolName: 'p1_employee',
          args: { ...argumentsValue, ...(metadata?.riskScore !== undefined ? { x_aglit_ai_risk_score: metadata.riskScore } : {}) } as ToolInput<'p1_employee'> & Record<string, unknown>,
          reason: metadata?.toolReason || reason,
          idPrefix: 'mobile-manager',
        });
        const request = {
          ...tool,
          context: { employeeId: source.employeeId, sessionId: source.sessionId },
          _meta: { sessionId: source.sessionId, conversationSessionId: source.sessionId, stream: false, source: 'user' },
        };
        let response: Record<string, unknown>;
        try {
          response = await performVerifiedMobileDeviceRequest(context.scopeId, source.deviceId, {
            method: 'POST',
            path: client.url(RuntimeApiEndpoint.EXECUTE_TOOL_PUBLIC, {}, {
              query: { deviceId: source.deviceId, employeeId: source.employeeId },
            }),
            body: request,
            timeoutMs: ['create', 'continue'].includes(String(argumentsValue.action)) ? 120000 :
              argumentsValue.action === 'get_run' ? 60000 : 15000,
          }, currentContext);
        } catch {
          // The source may have admitted a durable mutation before transport failed.
          if (argumentsValue.action === 'create' || argumentsValue.action === 'continue')
            throw new Error('Manager action outcome is unknown. Inspect the source task and chat before retrying.');
          throw new Error('Manager task read failed');
        }
        if (response.jsonrpc !== '2.0' || response.id !== tool.id)
          throw new Error('Manager tool response identity changed');
        const result = record(response.result), resultMetadata = record(result._meta), outcome = record(resultMetadata.result);
        if (response.error || result.isError === true || outcome.success !== true)
          throw new Error('Manager computer rejected the task action; inspect its approval and task state');
        return { outcome, metadata: resultMetadata };
      };
      const sourceRoster = async () => {
        const reply = await call({ action: 'list' }, 'Read the authenticated team roster for this source computer');
        const self = record(reply.outcome.self), capability = record(reply.outcome.delegationCapability);
        if (reply.outcome.action !== 'list' || self.device_id !== source.deviceId || self.employee_id !== source.employeeId ||
            !Array.isArray(reply.outcome.teammates))
          throw new Error('Manager source identity is not assigned to this team');
        const capabilitySource = record(capability.source);
        if (capabilitySource.deviceId && capabilitySource.deviceId !== source.deviceId ||
            capabilitySource.employeeId && capabilitySource.employeeId !== source.employeeId)
          throw new Error('Manager delegation capability changed source');
        return { self, teammates: reply.outcome.teammates as unknown[], capability };
      };
      const assertRecipient = async () => {
        const roster = await sourceRoster();
        if (!roster.teammates.some(entry => record(entry).employee_id === input.employee_id))
          throw new Error('Select an employee from this source computer roster');
      };
      const taskReference = (metadata: Record<string, unknown>) => {
        const reference = record(metadata.employeeTask), delegation = record(reference.delegation);
        if (delegation.sourceDeviceId !== source.deviceId || delegation.originSessionId !== source.sessionId ||
            delegation.employeeId !== input.employee_id || !present(delegation.employeeTaskId))
          throw new Error('Delegated task receipt does not match the source and employee');
        const manager = record(metadata.task);
        if (Object.keys(manager).length &&
            (manager.deviceId !== source.deviceId || manager.employeeId !== source.employeeId ||
             manager.sessionId !== source.sessionId || manager.taskId !== delegation.employeeTaskId))
          throw new Error('Canonical manager task receipt changed identity');
        // Peer coordination returns its original persisted receipt without manager UI decoration.
        const latest = record(reference.latestResult), latestTask = record(latest.task);
        const employee = Object.keys(record(reference.employee)).length ? record(reference.employee) : {
           deviceId: delegation.targetDeviceId, employeeId: delegation.employeeId,
          taskId: delegation.employeeTaskId,
          sessionId: latest.sessionId ?? latest.selectedChatSessionId ?? latestTask.chatSessionId,
          result: latest,
        };
        if (Object.keys(employee).length &&
            (employee.employeeId !== input.employee_id || employee.deviceId !== delegation.targetDeviceId ||
             employee.employeeId !== delegation.employeeId || employee.taskId !== delegation.employeeTaskId))
          throw new Error('Employee task receipt changed identity');
        return { delegation, employee };
      };
      if (input.action === 'list_roster') {
        const roster = await sourceRoster();
        return { success: true, source_device_id: source.deviceId, source_employee_id: source.employeeId,
          self: roster.self, teammates: roster.teammates, delegation_capability: roster.capability };
      }
      if (input.action === 'list_tasks') {
        const reply = await call({
          action: 'list_tasks',
          ...(input.employee_id ? { employee_id: input.employee_id } : {}),
          ...(input.search ? { search: input.search } : {}),
          ...(input.status ? { status: input.status } : {}),
          ...(input.view ? { view: input.view } : {}),
          ...(input.limit ? { limit: input.limit } : {}),
          ...(input.cursor ? { cursor: input.cursor } : {}),
        }, 'Read the authorized team task page');
        if (reply.outcome.action !== 'list_tasks' || !Array.isArray(reply.outcome.tasks) ||
            typeof reply.outcome.has_more !== 'boolean' || typeof reply.outcome.partial !== 'boolean')
          throw new Error('Manager task page is incomplete');
        return { success: true, source_device_id: source.deviceId, ...reply.outcome };
      }
      if (input.action === 'get_task' || input.action === 'get_run') {
        const action = input.action === 'get_task' ? 'get' : 'get_run';
        const reply = await call({ action, employee_id: input.employee_id, taskId: input.task_id,
          ...(input.run_id ? { runId: input.run_id } : {}) }, 'Read the original delegated task result');
        const reference = taskReference(reply.metadata);
        const task = record(reply.outcome.task);
        if (reply.outcome.action !== action ||
            (input.task_id !== reference.delegation.employeeTaskId && input.task_id !== task.ticketId))
          throw new Error('Delegated task read changed identity');
        return { success: true, source_device_id: source.deviceId, employee_id: input.employee_id,
          task_id: reference.delegation.employeeTaskId, employee_name: record(reply.metadata.employeeTask).employeeDisplayName, ticket_id: reference.delegation.canonicalTicketId, result: reply.outcome };
      }
      await assertRecipient();
      if (input.action === 'create_task') {
        const reply = await call({ action: 'create', employee_id: input.employee_id,
          name: input.name, description: input.description, delegation_message: input.delegation_message,
          ...(input.complexity ? { complexity: input.complexity } : {}),
          ...(input.priority ? { priority: input.priority } : {}),
          ...(input.project_id ? { project_id: input.project_id } : {}),
        }, 'Delegate and start the requested implementation task');
        const reference = taskReference(reply.metadata);
        const employeeResult = record(reference.employee.result);
        if (!['create', 'run', 'get'].includes(String(reply.outcome.action)) ||
            !present(reference.employee.sessionId) ||
            !['started', 'queued', 'waiting', 'paused'].includes(String(employeeResult.status)))
          throw new Error('Task admission needs review. Inspect team tasks and the original employee chat before retrying.');
        return { success: true, source_device_id: source.deviceId, employee_id: input.employee_id,
          task_id: reference.delegation.employeeTaskId, session_id: reference.employee.sessionId,
          run_id: employeeResult.runId ?? null, status: employeeResult.status, completion_pending: true, employee_name: record(reply.metadata.employeeTask).employeeDisplayName, _meta: reply.metadata };
      }
      const reply = await call({ action: 'continue', employee_id: input.employee_id,
        task_id: input.task_id, objective: input.objective,
        employee_instructions: input.employee_instructions,
        ...(input.user_summary ? { user_summary: input.user_summary } : {}),
        ...(input.session_id ? { session_id: input.session_id } : {}),
        ...(input.run_id ? { run_id: input.run_id } : {}),
      }, 'Continue the exact existing employee implementation task');
      const reference = taskReference(reply.metadata);
      const employeeResult = record(reference.employee.result);
      const selectedTaskId = employeeResult.selectedTaskId ?? reference.delegation.employeeTaskId;
      if (reply.outcome.action !== 'continue' || selectedTaskId !== reference.delegation.employeeTaskId ||
          employeeResult.decision !== 'continued' || employeeResult.followUpQueued !== true ||
          !present(reference.employee.sessionId) ||
          (input.task_id !== reference.delegation.employeeTaskId && input.task_id !== employeeResult.selectedTicketId))
        throw new Error('Follow-up outcome needs review in the original task chat before retrying');
      return { success: true, source_device_id: source.deviceId, employee_id: input.employee_id,
        task_id: reference.delegation.employeeTaskId, session_id: reference.employee.sessionId,
        run_id: employeeResult.runId ?? input.run_id ?? null, follow_up_queued: true, completion_pending: true, _meta: reply.metadata };
    },
  };
}
