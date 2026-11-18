import { createHash } from 'node:crypto';
import { currentModelOwner } from './user-model-connections';
import { codexMemoryAccountOrigin } from './codex-global-memory-sharing';
import { resolveCodexMemoryHarness } from './codex-memory-harness';
import { ensureCodexNativeMemoryBackend } from './codex-memory-backend-server';
import { dispatchToolCall } from '@aglit-ai/runtime-api/provider/tools';
import { container } from 'tsyringe';
import { getToolSchema, type CallToolResult } from '@aglit-ai/types';
import { projectModelFacingToolSchema } from '@aglit-ai/runtime-api/provider/tool-schema';
import { objectToolParameters } from '@aglit-ai/runtime-api/provider/response-tools';
import { listSchemaActionNames } from '../../utils/tool-action-allowlist';
import { EmployeeManagementService } from '../agent/employee-management-service';
import { ToolsProviderService } from '../tool/tools-provider-service';
import { BaseRouter } from '../../utils/base-router';
import { FileStorageManager } from '../core/file-storage-manager';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';

/** Platform tools stay in the owning runtime. Codex calls never leave this process. */
export async function createCodexRuntimeTools(employeeId: string, sessionId: string) {
  const sessionPath = resolveSessionPath(container.resolve<FileStorageManager>('StorageManager'), { employeeId, sessionId });
  const agent = await container.resolve(EmployeeManagementService).getAgent(employeeId);
  if (!agent) throw new Error('Configured runtime agent required');
  const visible = new Set<string>(agent.toolIds);
  const tools = (await container.resolve(ToolsProviderService).getAllProviderTools())
    .filter(tool => visible.has(tool.id) && tool.inputSchema);
  // Codex persists dynamic catalogues on thread creation; existing threads retain
  // their original catalogue and history. Fresh threads receive this projection.
  const definitions = [{ type: 'namespace', name: 'aglit', description: 'Tools on this computer',
    tools: tools.flatMap(tool => {
      const exactSchemas = getToolSchema(tool.id)?.actionInputSchemas;
      const actions = exactSchemas
        ? listSchemaActionNames(tool.inputSchema).filter(action => !!exactSchemas[action])
        : undefined;
      if (exactSchemas && !actions?.length) return [];
      return [{ type: 'function', name: tool.id,
        description: tool.description || tool.shortDescription || tool.id,
        // Codex's native serializer can erase composite root schemas before the
        // gateway sees them. Adapt the shared projection before registration;
        // the owning executor still validates the exact selected action.
        inputSchema: objectToolParameters(projectModelFacingToolSchema({
          inputSchema: tool.inputSchema, actions, actionInputSchemas: exactSchemas,
          frameworkParams: { requiredParams: ['x_aglit_ai_tool_reason'] },
        })) }];
    }) }];
  const nativeMemoryBackend = await ensureCodexNativeMemoryBackend(
    container.resolve<FileStorageManager>('StorageManager')).catch(() => undefined);
  const nativeMemoryHarness = resolveCodexMemoryHarness(container.resolve<FileStorageManager>('StorageManager').userDataPath);
  let nativeMemoryOwnerBinding: string | undefined;
  if (nativeMemoryBackend) {
    const owner = await currentModelOwner(container.resolve<FileStorageManager>('StorageManager'));
    nativeMemoryOwnerBinding = createHash('sha256').update(JSON.stringify([
      codexMemoryAccountOrigin(), owner.ownerId, owner.sessionId ?? null])).digest('hex');
  }

  return { definitions, nativeMemoryOwnerBinding, ...(nativeMemoryBackend ? { nativeMemoryBackend } : {}), ...(nativeMemoryHarness ? { nativeMemoryHarness } : {}),
    async execute(name: string, args: Record<string, unknown>, callId: string, signal?: AbortSignal): Promise<CallToolResult> {
      return dispatchToolCall(definitions, 'aglit', name, args, signal ?? new AbortController().signal, async (args, signal) => {
        // This is the same in-process controller as Desktop IPC. It retains generated
        // input validation, approvals, timeline projection and native execution.
        const response = await BaseRouter.handleApiRequest({
          method: 'POST', path: `/agents/${encodeURIComponent(employeeId)}/tools/execute`,
          body: { jsonrpc: '2.0', id: callId, method: 'tools/call', params: { name, arguments: args },
            _meta: { sessionId, conversationSessionId: sessionId, sessionPath,
              requestedToolExecutionId: callId, stream: false } },
        }, { isIpc: true, signal });
        if (response?.error) {
          if (response.error.code === -32602) {
            // Keep the executor's schema recovery contract in the model observation.
            // These generated validation fields contain schema metadata, not caller values.
            const recoveryFields = new Set(['action', 'issues', 'unknownFields', 'requiredFields', 'allowedFields', 'schemaLookup', 'instructions']);
            const data = Object.fromEntries(Object.entries(response.error.data ?? {})
              .filter(([key]) => recoveryFields.has(key)));
            return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: {
              code: response.error.code, message: response.error.message,
              ...(Object.keys(data).length ? { data } : {}),
            } }) }] };
          }
          throw new Error(response.error.message || 'Tool execution failed');
        }
        if (!response?.result) throw new Error('Runtime did not return a tool result');
        return response.result;
      });
    },
  };
}
export type CodexRuntimeTools = Awaited<ReturnType<typeof createCodexRuntimeTools>>;
