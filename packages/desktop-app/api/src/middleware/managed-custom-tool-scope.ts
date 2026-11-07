import Ajv from 'ajv';
import { container } from 'tsyringe';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import { ToolsProviderService } from '../services/tool/tools-provider-service';
import { assertCanonicalChatScope } from '@aglit-ai/runtime-api/node/conversations/canonical-chat-scope';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/** Registered code and the authenticated owning agent/session decide custom-tool
 * admission. Names, prefixes and caller-provided schemas never grant access. */
export async function assertManagedCustomToolScope(input: {
  storage: FileStorageManager;
  employeeId: string;
  deviceId: string;
  workspaceId: string;
  sessionId: string;
  toolId: string;
  args: Record<string, unknown>;
}): Promise<void> {
  assertCanonicalChatScope({userDataPath:input.storage.userDataPath,sessionId:input.sessionId,
    authorizedEmployeeId:input.employeeId,authorizedDeviceId:input.deviceId,requirePersistedScope:true});
  // Resolve current code-owned configuration, including its normal inheritance.
  // Catalog selection does not grant execution authority; current workspace identity does.
  const { EmployeeManagementService } = await import('../services/agent/employee-management-service');
  const agent = await container.resolve(EmployeeManagementService).getManagedAgentForWorkspace(
    input.workspaceId, input.employeeId, { skipProviderHydration: true });
  if (!agent || agent.id !== input.employeeId)
    throw Error('Current managed workspace agent required');
  const tool = await container.resolve(ToolsProviderService).getTool(input.toolId);
  if (!tool || tool.id !== input.toolId || tool.name !== input.toolId || tool.providerType !== 'local')
    throw Error('Exact registered custom tool required');
  const schema = tool.inputSchema;
  if (!isRecord(schema) || schema.type !== 'object' || !isRecord(schema.properties))
    throw Error('Declared custom tool object schema required');
  const args = { ...input.args };
  for (const key of ['x_aglit_ai_tool_reason', 'x_aglit_ai_approval_request',
    'x_aglit_ai_tool_approval_image', 'x_aglit_ai_set_chat_title', 'x_aglit_ai_risk_score']) {
    if (!Object.hasOwn(args, key)) continue;
    const value = args[key];
    if (key === 'x_aglit_ai_risk_score'
      ? typeof value !== 'number' || !Number.isFinite(value)
      : typeof value !== 'string' || !value.trim()) throw Error('Invalid custom tool execution envelope');
    if (!Object.hasOwn(schema.properties, key)) delete args[key];
  }
  // Registered nested objects retain their declared schemas. At the execution
  // envelope, undeclared routing/authority fields are always refused.
  const validate = new Ajv({ strict: false, ownProperties: true, validateFormats: false, logger: false })
    .compile({ ...schema, additionalProperties: false });
  if (!validate(args)) throw Error('Invalid registered custom tool input');
}
