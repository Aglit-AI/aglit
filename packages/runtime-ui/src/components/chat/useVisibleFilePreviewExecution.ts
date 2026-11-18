import { useEffect, useRef, useState } from 'react';

import type { SessionConversation, ToolExecutionRecord } from '@aglit-ai/types';

import { useSessionConversationStore } from '../../stores/sessionConversationStore';
import { resolveToolDetailExecution } from './shared/toolDetailExecution';
import { resolveViewedToolPreviewExecution } from './shared/viewedToolPreviewExecution';
import { isToolExecutionPendingOrExecuting } from './shared/toolExecutionStatus';
import { normalizeToolIdentifier } from './toolIdentifiers';
import { isStandardVisualAction } from './tool-previews/StandardVisualActionPreview';

/** Compact history omits audited arguments and response bodies. */
export function needsTerminalOrWaitAudit(execution: ToolExecutionRecord): boolean {
  if (execution.fullToolData) return false;
  const toolName = normalizeToolIdentifier(execution.toolName ?? execution.toolId);
  const action = execution.arguments?.action;
  const isTerminal = toolName === 'p1_terminal' || toolName.startsWith('p1_terminal_');
  const isSystem = toolName === 'p1_system' || toolName === 'p1_system_wait';
  return (
    (isTerminal && (execution.result == null || typeof execution.result === 'string')) ||
    (isSystem && (!action || (action === 'wait' && execution.result == null)))
  );
}

/** Native PostToolUse history keeps the receipt, not its full terminal body. */
export function needsNativeLifecycleAudit(execution: ToolExecutionRecord): boolean {
  return !execution.fullToolData &&
    execution.metadata?.source === 'codex-lifecycle-hook' &&
    execution.result != null &&
    !isToolExecutionPendingOrExecuting(execution);
}

/** Fetch omitted audit data only for a relevant preview entering the viewport. */
export function useVisibleFilePreviewExecution(
  execution: ToolExecutionRecord,
  sessionId: string | undefined,
  enabled: boolean
) {
  const previewRef = useRef<HTMLDivElement>(null);
  const [hydrated, setHydrated] = useState<{ key: string; execution: ToolExecutionRecord } | null>(
    null
  );
  const employeeId = typeof execution.metadata?.employeeId === 'string' ? execution.metadata.employeeId : '';
  const id = execution.id;
  const key = JSON.stringify([employeeId, sessionId, id]);
  const action = execution.arguments?.action;
  const toolName = execution.toolName ?? execution.toolId;
  const needsFileRequest = enabled && !execution.fullToolData &&
    normalizeToolIdentifier(toolName).startsWith('p1_file') &&
    (!action || ![execution.arguments?.file_path, execution.arguments?.filePath, execution.arguments?.path]
      .some(value => typeof value === 'string' && value.trim().length > 0)) &&
    !['search', 'search_paths', 'search_content'].includes(String(action ?? ''));
  const needsFileResult =
    enabled &&
    (toolName === 'p1_file' || toolName === 'p1_file_view' || toolName === 'p1_file_read') &&
    (action === 'view' ||
      action === 'read' ||
      action === 'update' ||
      action === 'patch' ||
      action === 'revert' ||
      toolName === 'p1_file_view' ||
      toolName === 'p1_file_read') &&
    execution.result == null;
  const resultRecord = execution.result && typeof execution.result === 'object'
    ? execution.result as Record<string, unknown> : null;
  const hasSavedVisualProof = [resultRecord, resultRecord?.structuredContent, resultRecord?._meta]
    .some(value => value && typeof value === 'object' &&
      ['screenshotPath', 'imageAssetUri', 'latestFrame', 'afterFrame', 'latestFramePath']
        .some(field => Boolean((value as Record<string, unknown>)[field])));
  const needsVisualResult =
    enabled &&
    !execution.fullToolData &&
    execution.metadata?.isExecuting !== true &&
    !hasSavedVisualProof &&
    ((['p1_computer_use', 'p1_codex_computer'].includes(toolName ?? '') &&
      (action === 'inspect_system_prompt' || action === 'respond_system_prompt')) || isStandardVisualAction(
      normalizeToolIdentifier(toolName),
      action,
      execution.presentation ? { ...execution.presentation } : execution.metadata
    ));
  const needsViewedResult =
    enabled &&
    !execution.fullToolData &&
    execution.metadata?.projectionTruncated === true &&
    action === 'view_tool_result' &&
    !resolveViewedToolPreviewExecution(execution);
  // Restore the audited invocation before dispatching a compact history preview.
  // The projection deliberately omits both action arguments and structured output.
  const needsCompactResult = enabled && !execution.fullToolData &&
    execution.metadata?.projectionTruncated === true;
  const needsResult = needsCompactResult || needsFileRequest || needsFileResult || needsVisualResult || needsViewedResult ||
    needsTerminalOrWaitAudit(execution) ||
    (enabled && needsNativeLifecycleAudit(execution));

  useEffect(() => {
    if (!needsResult || !employeeId || !sessionId || !id || !previewRef.current) {
      setHydrated(null);
      return;
    }
    let disposed = false;
    let visible = typeof IntersectionObserver === 'undefined';
    let started = false;
    let inFlight = false;
    const hydrate = async () => {
      if (disposed || started || !visible) return;
      started = true;
      const tools = useSessionConversationStore.getState().getConversation(sessionId, {
        employeeId,
        deviceId: typeof execution.metadata?.deviceId === 'string' ? execution.metadata.deviceId : undefined,
      })?.toolExecutions;
      const index = tools?.findIndex(tool => tool.id === id) ?? -1;
      // Use the existing history window contract; never scan unrelated executions.
      if (!tools || index < 0) return;
      inFlight = true;
      try {
        const { getRuntimeAPI } = await import('../../api/runtime-api');
        if (disposed || !visible) return;
        const response = await getRuntimeAPI().getChat(sessionId, employeeId, {
          includeMessages: false,
          includeToolExecutions: true,
          includeFullToolData: true,
          toolExecutionLimit: 1,
          toolExecutionOffset: tools.length - 1 - index,
        }, typeof execution.metadata?.deviceId === 'string' ? execution.metadata.deviceId : undefined);
        const conversation = (response.conversation ?? response.chat) as SessionConversation | undefined;
        const full = conversation?.toolExecutions?.find(tool => tool.id === id);
        if (!disposed && visible && response.success && full && (full.result != null || full.fullToolData)) {
          setHydrated({ key, execution: resolveToolDetailExecution(full) ?? full });
        }
      } catch (error) {
        console.warn('[ToolPreview] Failed to hydrate visible result:', error);
      } finally {
        inFlight = false;
        if (!visible) started = false;
      }
    };
    if (typeof IntersectionObserver === 'undefined') {
      void hydrate();
      return () => {
        disposed = true;
      };
    }
    const observer = new IntersectionObserver(entries => {
      if (disposed) return;
      visible = entries.some(entry => entry.isIntersecting);
      if (visible) {
        void hydrate();
      } else {
        // Full audit responses can be large. Retain them only while painted;
        // the compact history and saved audit remain available for re-entry.
        setHydrated(null);
        if (!inFlight) started = false;
      }
    });
    observer.observe(previewRef.current);
    return () => {
      disposed = true;
      observer.disconnect();
    };
  }, [employeeId, execution.timestamp, id, key, needsResult, sessionId]);

  return {
    previewRef,
    execution: needsResult && hydrated?.key === key ? hydrated.execution : execution,
  };
}
