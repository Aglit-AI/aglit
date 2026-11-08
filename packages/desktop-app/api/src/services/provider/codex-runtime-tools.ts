import { createHash } from 'node:crypto';
import { currentModelOwner } from './user-model-connections';
import { codexMemoryAccountOrigin } from './codex-global-memory-sharing';
import { resolveCodexMemoryHarness } from './codex-memory-harness';
import { ensureCodexNativeMemoryBackend } from './codex-memory-backend-server';
import { dispatchToolCall } from '@aglit-ai/runtime-api/provider/tools';
import { container } from 'tsyringe';
import type { CallToolResult } from '@aglit-ai/types';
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
  const definitions = [{ type: 'namespace', name: 'aglit', description: 'Tools on this computer',
    tools: tools.map(tool => ({ type: 'function', name: tool.id,
        description: tool.description || tool.shortDescription || tool.id, inputSchema: tool.inputSchema })) }];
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
        if (response?.error) throw new Error(response.error.message || 'Tool execution failed');
        if (!response?.result) throw new Error('Runtime did not return a tool result');
        return response.result;
      });
    },
  };
}
export type CodexRuntimeTools = Awaited<ReturnType<typeof createCodexRuntimeTools>>;
