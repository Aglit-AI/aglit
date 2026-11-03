import schema from '@aglit-ai/types/schema/mobile-native-employee-tool.schema.json';
import { createRuntimeApiClient, RuntimeApiEndpoint } from '@aglit-ai/types';
import { performVerifiedMobileDeviceRequest, type NativeDeviceAssetContext } from '../utils/verifiedMobileDeviceRequest';
import { validateNativeInput } from './schemaValidation';

type Employee = { id: string; name: string; team?: string };
export type MobileEmployeeTool = { description: string; execute(input: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> };

/** Uses the signed-in account's existing employee grants and pinned device sessions. */
export function createMobileEmployeeTool(
  getContext: () => NativeDeviceAssetContext,
  roster: () => Employee[],
  ensureSession: (deviceId: string, signal?: AbortSignal) => Promise<void>
): MobileEmployeeTool {
  return {
    description: 'Communicate with employees authorized by the signed-in account. request_json actions: list; list_chats with employee_id and optional limit; get_chat with employee_id, agentId, sessionId; continue with those selectors and message. Only send follow-ups authorized by the current user task. A successful send is an acknowledgement, not proof the employee completed the work. After a send timeout, inspect the target chat before retrying. No employee creation, account changes or role overrides.',
    async execute(input, signal) {
      if (signal?.aborted) throw new Error('Employee action stopped');
      validateNativeInput(schema, input);
      const value = input as { action: string; employee_id?: string; agentId?: string; sessionId?: string; limit?: number; message?: string };
      const context = getContext();
      if (!context.accountId) throw new Error('Sign in to communicate with other employees');
      const employees = roster();
      if (value.action === 'list') return { success: true, employees };
      const employee = employees.find(entry => entry.id === value.employee_id);
      if (!employee || !context.deviceIds.includes(employee.id)) throw new Error('Employee unavailable');
      const client = createRuntimeApiClient({ baseUrl: context.runtimeBaseUrl, context: 'remote' });
      let request: { method: 'GET' | 'POST'; path: string; body?: unknown };
      if (value.action === 'list_chats') {
        request = { method: 'GET', path: client.url(RuntimeApiEndpoint.LIST_CHATS, {}, { query: { deviceId: employee.id, limit: value.limit ?? 20 } }) };
      } else if (value.action === 'get_chat') {
        request = { method: 'GET', path: client.url(RuntimeApiEndpoint.GET_CHAT, { sessionId: value.sessionId! }, { query: { deviceId: employee.id, agentId: value.agentId! } }) };
      } else {
        request = { method: 'POST', path: client.url(RuntimeApiEndpoint.PROVIDER_STREAM_PUBLIC, {}, { query: { deviceId: employee.id } }), body: { agentId: value.agentId, sessionId: value.sessionId, query: value.message, message: value.message } };
      }
      await ensureSession(employee.id, signal);
      const currentContext = () => ({ ...getContext(), ...(signal ? { signal } : {}) });
      if (value.action === 'continue') {
        const existing = await performVerifiedMobileDeviceRequest(context.scopeId, employee.id, {
          method: 'GET', path: client.url(RuntimeApiEndpoint.GET_CHAT, { sessionId: value.sessionId! }, { query: { deviceId: employee.id, agentId: value.agentId! } }),
        }, currentContext);
        const conversation = existing.conversation as { id?: string; agentId?: string } | undefined;
        if (existing.success !== true || conversation?.id !== value.sessionId || conversation.agentId !== value.agentId) throw new Error('Existing employee chat required');
      }
      return performVerifiedMobileDeviceRequest(context.scopeId, employee.id, request, currentContext);
    },
  };
}
