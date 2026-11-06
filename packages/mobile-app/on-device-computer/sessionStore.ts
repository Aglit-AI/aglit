import { projectMobileDelegation } from './delegatedTaskDelivery';
import { previewsMobileBrowser } from './browserActions';
import { NativeSessionStore as SharedNativeSessionStore } from '@aglit-ai/runtime-api/provider/session-store';
import type { NativeProviderEvent } from '@aglit-ai/runtime-api/provider/session-store';
export type { NativeSessionSnapshot, NativeSessionPersistence, NativeSessionEvent, NativeProviderEvent, NativeSessionRunner, NativeSessionRunnerFactory } from '@aglit-ai/runtime-api/provider/session-store';
export type NativeSessionStore = SharedNativeSessionStore;
export const NativeSessionStore = { open: (options: Parameters<typeof SharedNativeSessionStore.open>[0]) => SharedNativeSessionStore.open({ ...options,
  persistence:{...options.persistence,load:async()=>{
    const snapshot = await options.persistence.load();
    if (snapshot && typeof snapshot === 'object' && 'sessions' in snapshot && Array.isArray(snapshot.sessions)) {
      for (const entry of snapshot.sessions) {
        const conversation = entry?.conversation;
        // The field rename must retain this installation's original saved UUID.
        // Never import a different employee or device into the current store.
        if (conversation && !('employeeId' in conversation) &&
            conversation.agentId === options.employeeId &&
            conversation.sessionContext?.deviceId === options.deviceId) {
          const { agentId, ...saved } = conversation;
          entry.conversation = { ...saved, employeeId: agentId };
        }
        if (Array.isArray(entry?.conversation?.toolExecutions))
          entry.conversation.toolExecutions = entry.conversation.toolExecutions.map((tool:ToolExecutionRecord)=>projectMobileDelegation(tool,options.state().assistant_name));
      }
    }
    return snapshot;
  }}, timing: startMobileTurnTiming, approvalTimeoutMs: MOBILE_TOOL_APPROVAL_TIMEOUT_MS }) };
import { COMPUTER_APP_ICONS, COMPUTER_TOOL_ICONS } from '@aglit-ai/types';
import { startMobileTurnTiming } from './mobileTurnTiming';
import { nativeActivityIdentity } from './nativeActivityStreams';
import { MOBILE_TOOL_APPROVAL_TIMEOUT_MS } from './toolTrust';
import type { ToolExecutionRecord } from '@aglit-ai/types';

export type NativeHarnessEvent =
  | { type: 'text_delta'; delta: string; id?: string }
  | { type: 'message'; id: string; text: string }
  | { type: 'reasoning'; id: string; text: string }
  | { type: 'tool_start'; id: string; input: Record<string, unknown>; toolName?: string; toolReason?: string; riskScore?: number }
  | { type: 'tool_complete'; id: string; input: Record<string, unknown>; result: unknown; toolName?: string; toolReason?: string; riskScore?: number }
  | { type: 'tool_error'; id: string; input?: Record<string, unknown>; error: string; toolName?: string; toolReason?: string; riskScore?: number }
  | { type: 'thread'; threadId: string }
  | { type: 'user_message'; id: string; text: string; threadId: string; turnId: string };

/** Converts actual harness receipts to the existing Aglit timeline DTOs. */
export function normalizeNativeHarnessEvents(publish: (event: NativeProviderEvent) => Promise<void>) {
  const tools = new Map<string, ToolExecutionRecord>();
  return async (event: NativeHarnessEvent): Promise<void> => {
    if (event.type === 'user_message') {
      await publish({ type: 'message_added', message: { id: event.id, role: 'user', content: event.text,
        timestamp: new Date(), messageType: 'message', finalized: true,
        metadata: { nativeThreadId: event.threadId, nativeTurnId: event.turnId, nativeItemId: event.id } } });
      return;
    }
    if (event.type === 'text_delta' || event.type === 'thread') { await publish(event); return; }
    if (event.type === 'message' || event.type === 'reasoning') {
      await publish({ type: 'message_added', message: {
        id: event.id, role: 'assistant', content: event.text, timestamp: new Date(), messageType: event.type === 'reasoning' ? 'thought' : 'message', finalized: true, ...(event.type === 'reasoning' ? { isReasoning: true } : {}),
      } });
      return;
    }
    const previous = tools.get(event.id), input = event.input ?? previous?.arguments ?? {};
    const action = typeof input.action === 'string' ? input.action : 'local_tool';
    const toolReason = event.toolReason?.trim() || previous?.metadata?.toolReason;
    const previewsDesktop = previewsMobileBrowser(action);
    const activity = nativeActivityIdentity(action, typeof input.path === 'string' ? input.path : undefined);
    const toolName = event.toolName === 'p1_task' || event.toolName === 'p1_system' || event.toolName === 'p1_todo' || event.toolName === 'p1_employee' ? event.toolName : 'mini_computer.local_tool';
    const displayName = toolName === 'p1_todo' ? 'Todos' : toolName === 'p1_system' ? 'System' : toolName === 'p1_employee' ? 'Employees' : toolName === 'p1_task' ? 'Tasks' : action.startsWith('files_') || action.startsWith('photos_') ? 'Files' : action.startsWith('browser_') ? 'Browser' : action === 'terminal_execute' ? 'Terminal' : 'Computer';
    const completed = event.type !== 'tool_start', failed = event.type === 'tool_error';
    let result = event.type === 'tool_complete' ? event.result : null;
    if (result && typeof result === 'object' && 'text' in result && typeof result.text === 'string') {
      try { const decoded = JSON.parse(result.text); if (decoded && typeof decoded === 'object' && decoded._meta) result = decoded; } catch { /* Plain tool text remains text. */ }
    }
    const meta = result && typeof result === 'object' && '_meta' in result && result._meta && typeof result._meta === 'object' ? result._meta : {};
    const record: ToolExecutionRecord = {
      id: event.id, toolName, arguments: input,
      result: event.type === 'tool_complete' ? (toolName === 'p1_todo' && event.result && typeof event.result === 'object' && 'text' in event.result && typeof event.result.text === 'string' ? JSON.parse(event.result.text) : result) : failed ? { error: event.error } : null,
      isError: failed, timestamp: previous?.timestamp ?? new Date(), filePath: '',
      ...(completed && previous ? { duration: Date.now() - previous.timestamp.getTime() } : {}),
      presentation: { resolvedToolId: toolName, displayName, ...(['p1_task', 'p1_todo', 'p1_employee'].includes(toolName) ? {} : { appIcon: action.startsWith('browser_') ? COMPUTER_APP_ICONS.safari : action.startsWith('files_') || action.startsWith('photos_') ? COMPUTER_TOOL_ICONS.file : action === 'terminal_execute' ? COMPUTER_TOOL_ICONS.terminal : COMPUTER_APP_ICONS.apple }), actionLabel: action.replace(/_/g, ' '), ...(previewsDesktop || activity ? { previewKind: 'live_stream' as const } : {}) },
      toolExecutionContext: { resolvedToolId: toolName, status: completed ? failed ? 'error' : 'completed' : 'executing', source: 'mcp' },
      // Browser frames are captured from the actual owned browser window after completion.
      metadata: { ...meta, isExecuting: !completed, action, ...(toolReason ? { toolReason } : {}), ...(event.riskScore !== undefined ? { riskScore: event.riskScore } : {}), ...(activity ?? {}), ...(previewsDesktop ? {
        streamId: 'mobile-browser', appId: 'app.aglit.mobile-browser', appName: 'Browser', windowId: 'mobile-browser', windowName: 'Browser',
      } : {}) }, provider: 'codex', source: 'automation',
    };
    tools.set(event.id, record);
    try { await publish({ type: event.type, tool: record }); }
    finally { if (completed) tools.delete(event.id); }
  };
}
