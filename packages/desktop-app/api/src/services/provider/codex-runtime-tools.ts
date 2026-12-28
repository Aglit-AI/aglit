import { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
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
import { compactCodexToolCatalogue } from './codex-tool-schema-compaction';
import { EmployeeManagementService } from '../agent/employee-management-service';
import { ToolsProviderService } from '../tool/tools-provider-service';
import { ComputerMetricsService } from '../core/computer-metrics-service';
import { readSessionHints, dueSessionHints } from '../tool/session-hints';
import { attachResourcePressureHint } from '../tool/resource-pressure-hint';
import { readOverloadDelegation } from '../devices/teammate-capacity-hint';
import { appendMcpControlMessages } from '../../standalone/mcp-tool-business-output';
import { DurableTaskRuntimeStore } from '../../runtime/desktop-task-runtime';
import { BaseRouter } from '../../utils/base-router';
import { FileStorageManager } from '../core/file-storage-manager';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';

type NativeTaskRunContext = Readonly<{
  employeeId:string;sessionId:string;taskId:string;taskRunId:string;taskRunOwnerId:string;
}>;
type NativeToolCaller = Readonly<Pick<NativeTaskRunContext, 'employeeId' | 'sessionId'>>;
// Private, in-process execution provenance. Request metadata cannot install it.
const nativeToolExecutions = new AsyncLocalStorage<Readonly<{
  caller: NativeToolCaller;
  taskRun?: NativeTaskRunContext;
}>>();
export const getNativeToolCaller = () => nativeToolExecutions.getStore()?.caller;
export const getNativeTaskRunContext = () => nativeToolExecutions.getStore()?.taskRun;

/** Platform tools stay in the owning runtime. Codex calls never leave this process. */
// Native read mode serves these with Codex's own read-only shell and view_image.
const NATIVE_READ_REPLACED_ACTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  p1_file: new Set(['search', 'search_paths', 'search_content']),
};
const NATIVE_READ_NOTE = 'Read text files with the native shell (one direct rg, cat, head, tail, sed -n, wc, ls, nl or du command; ' +
  'no pipes, redirects or chaining; set workdir instead of cd) and images with view_image. ' +
  'Use p1_file view for PDFs and other documents, and Aglit tools for every write or other command.';
// Specialized tools are discoverable on demand. Codex keeps them
// callable and in ALL_TOOLS but leaves their declarations out of every request.
const DEFERRED_TOOL_IDS: ReadonlySet<string> = new Set([
  'p1_avatar', 'p1_camera', 'p1_pdf', 'p1_vm', 'p1_remote', 'p1_memory', 'p1_passwords',
]);
// Keep task coordination and pipeline schemas inline for admitted workflows.
const CHAT_DEFERRED_TOOL_IDS = new Set([
  'p1_livestream', 'p1_pipeline', 'p1_employee', 'p1_chat',
]);

export async function createCodexRuntimeTools(employeeId: string, sessionId: string, taskRunIdentity?: Readonly<{taskId:string;runId:string;ownerId:string}>,
  options: Readonly<{ nativeRead?: boolean; managedImageModel?: string; managedImageConnection?: string }> = {}) {
  const sessionPath = resolveSessionPath(container.resolve<FileStorageManager>('StorageManager'), { employeeId, sessionId });
  // This identity comes only from the provider route's validated durable launch,
  // never the mutable session projection or a model-supplied tool argument.
  const runtime = new DurableTaskRuntimeStore(container.resolve<FileStorageManager>('StorageManager'));
  const recorded = taskRunIdentity ? await runtime.get(taskRunIdentity.runId) : null;
  if (taskRunIdentity && recorded && (recorded.taskId !== taskRunIdentity.taskId ||
      recorded.ownerId !== taskRunIdentity.ownerId || recorded.sessionId !== sessionId || !recorded.ownerId))
    throw Error('Current native task invocation required');
  // A run that ended (a restart, pause or completion) no longer lends its task scope.
  // The chat still opens as an ordinary chat in its session: refusing the whole launch
  // left task chats unable to use any tool after a Desktop restart (Milly EFTO-1207,
  // Miki, 2026-12-08). Task-run-only actions, such as Pipeline reports, stay refused.
  const admitted = recorded && ['starting','running'].includes(recorded.state) ? recorded : null;
  if (taskRunIdentity && !admitted)
    console.warn('[CodexRuntimeTools] Task run ' + taskRunIdentity.runId + ' is ' + (recorded?.state ?? 'missing') +
      '; session ' + sessionId + ' opens without its task scope');
  const taskBinding = admitted?.ownerId ? Object.freeze({taskId:admitted.taskId,
    taskRunId:admitted.id,taskRunOwnerId:admitted.ownerId}) : undefined;
  const nativeTaskContext = taskBinding ? Object.freeze({employeeId,sessionId,...taskBinding}) : undefined;
  const callerContext = Object.freeze({ caller: Object.freeze({ employeeId, sessionId }), taskRun: undefined });
  const nativeToolContext = Object.freeze({ ...callerContext, taskRun: nativeTaskContext });

  const agent = await container.resolve(EmployeeManagementService).getAgent(employeeId);
  if (!agent) throw new Error('Configured runtime agent required');
  const visible = new Set<string>(agent.toolIds);
  const tools = (await container.resolve(ToolsProviderService).getAllProviderTools())
    .filter(tool => visible.has(tool.id) && tool.inputSchema);
  // Deferred tools need p1_system to look up their arguments.
  const deferred = visible.has('p1_system')
    ? tools.filter(tool => DEFERRED_TOOL_IDS.has(tool.id) ||
        (!taskBinding && CHAT_DEFERRED_TOOL_IDS.has(tool.id))).map(tool => tool.id)
    : [];
  const deferredNote = deferred.length
    ? ` Also callable but not declared: ${deferred.join(', ')}; get arguments first with p1_system action="view_action_input_schema" tool_name and tool_action.`
    : '';
  // Codex persists dynamic catalogues on thread creation; existing threads retain
  // their original catalogue and history. Fresh threads receive this projection.
  // Codex resends this catalogue on every request; send the model a compacted copy.
  const definitions = [compactCodexToolCatalogue({ type: 'namespace', name: 'aglit',
    description: (options.nativeRead ? `Tools on this computer. ${NATIVE_READ_NOTE}` : 'Tools on this computer.') + deferredNote,
    tools: tools.flatMap(tool => {
      const exactSchemas = getToolSchema(tool.id)?.actionInputSchemas;
      const replaced = options.nativeRead ? NATIVE_READ_REPLACED_ACTIONS[tool.id] : undefined;
      const actions = exactSchemas
        ? listSchemaActionNames(tool.inputSchema).filter(action => !!exactSchemas[action] && !replaced?.has(action))
        : undefined;
      if (exactSchemas && !actions?.length) return [];
      return [{ type: 'function', name: tool.id,
        description: tool.description || tool.shortDescription || tool.id,
        ...(deferred.includes(tool.id) ? { deferLoading: true } : {}),
        // Codex's native serializer can erase composite root schemas before the
        // gateway sees them. Adapt the shared projection before registration;
        // the owning executor still validates the exact selected action.
        inputSchema: objectToolParameters(projectModelFacingToolSchema({
          inputSchema: tool.inputSchema, actions, actionInputSchemas: exactSchemas,
          frameworkParams: { requiredParams: ['x_aglit_ai_tool_reason'] },
        })) }];
    }) })];
  // Brokered Codex has no ChatGPT session on the requesting device. Register
  // an Aglit tool only after the orchestrator admits native image/file access.
  const managedImageModel = visible.has('p1_file') ? options.managedImageModel : undefined;
  const imageModule = managedImageModel ? await import('./managed-pool-image') : undefined;
  const generate = imageModule && managedImageModel && options.managedImageConnection ? await imageModule.createManagedImageTool(
    container.resolve<FileStorageManager>('StorageManager'), employeeId, sessionId, managedImageModel, options.managedImageConnection) : undefined;
  if (imageModule && generate) definitions[0].tools.push(imageModule.managedImageTool);
  const nativeMemoryBackend = await ensureCodexNativeMemoryBackend(
    container.resolve<FileStorageManager>('StorageManager')).catch(() => undefined);
  const nativeMemoryHarness = resolveCodexMemoryHarness(container.resolve<FileStorageManager>('StorageManager').userDataPath);
  let nativeMemoryOwnerBinding: string | undefined;
  if (nativeMemoryBackend) {
    const owner = await currentModelOwner(container.resolve<FileStorageManager>('StorageManager'));
    nativeMemoryOwnerBinding = createHash('sha256').update(JSON.stringify([
      codexMemoryAccountOrigin(), owner.ownerId, owner.sessionId ?? null])).digest('hex');
  }

  return { definitions, managedImageModel, nativeTaskBinding:taskBinding, nativeMemoryOwnerBinding, ...(nativeMemoryBackend ? { nativeMemoryBackend } : {}), ...(nativeMemoryHarness ? { nativeMemoryHarness } : {}),
    async execute(name: string, args: Record<string, unknown>, callId: string, signal?: AbortSignal): Promise<CallToolResult> {
      return dispatchToolCall(definitions, 'aglit', name, args, signal ?? new AbortController().signal, async (args, signal) => {
        // This is the same in-process controller as Desktop IPC. It retains generated
        // input validation, approvals, timeline projection and native execution.
        let context: typeof nativeToolContext = nativeToolContext;
        if (taskBinding) {
          const current = await runtime.get(taskBinding.taskRunId);
          if (current && (current.taskId !== taskBinding.taskId || current.sessionId !== sessionId ||
              current.ownerId !== taskBinding.taskRunOwnerId))
            throw Error('Current native task invocation required');
          // The run ended while this process was alive: keep the chat working without its task scope.
          if (!current || !['starting','running'].includes(current.state)) context = callerContext;
        }
        if (generate && name === 'imagegen') return generate(args, callId, signal);
        const response = await nativeToolExecutions.run(context, () => BaseRouter.handleApiRequest({
          method: 'POST', path: `/agents/${encodeURIComponent(employeeId)}/tools/execute`,
          body: { jsonrpc: '2.0', id: callId, method: 'tools/call', params: { name, arguments: args },
            _meta: { sessionId, conversationSessionId: sessionId, sessionPath,
              requestedToolExecutionId: callId, stream: false } },
        }, { isIpc: true, signal }));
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
        const result: CallToolResult = response.result;
        if (name === 'p1_chat' && args.action === 'queue_message') return result;
        const withHint = attachResourcePressureHint(result, `${employeeId}:${sessionId}`, () =>
          container.resolve(ComputerMetricsService).getMetrics(), undefined,
          metrics => readOverloadDelegation(employeeId, sessionId, metrics)
        );
        // Native Codex calls bypass the MCP provider result handler.
        const due = dueSessionHints(sessionPath, await readSessionHints(sessionPath));
        if (withHint === result && !due.length) return result;
        const notice = [withHint !== result ? withHint._meta?.x_aglit_ai_hint : undefined,
          ...due.map(h => h.text)].filter(Boolean).join('\n\n');
        return appendMcpControlMessages({ ...withHint }, { x_aglit_ai_hint: notice });
      });
    },
  };
}
export type CodexRuntimeTools = Awaited<ReturnType<typeof createCodexRuntimeTools>>;
