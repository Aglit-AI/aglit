import type { ToolExecutionRecord } from '@aglit-ai/types';

import { normalizeToolIdentifier } from '../toolIdentifiers';

const EXECUTE_TOOLS_MATCH_IGNORED_ARG_KEYS = new Set([
  'x_aglit_ai_tool_reason',
  'x_aglit_ai_approval_request',
  'x_aglit_approval_request',
  'browserProfileId',
  'toolExecutionId',
  'tool_execution_id',
  '__executeToolsBatchApproved',
  '__userInitiated',
  '__customToolInvokeReadOnly',
]);

const normalizeExecuteToolsMatchValue = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(entry => normalizeExecuteToolsMatchValue(entry));
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(record)
      .filter(([key, entryValue]) => {
        if (EXECUTE_TOOLS_MATCH_IGNORED_ARG_KEYS.has(key)) {
          return false;
        }
        return entryValue !== undefined;
      })
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entryValue]) => [key, normalizeExecuteToolsMatchValue(entryValue)])
  );
};

const buildExecuteToolsFingerprint = (tool: ToolExecutionRecord): string => {
  const normalizedToolId = normalizeToolIdentifier(tool.toolId || tool.toolName || '');
  const normalizedArgs = normalizeExecuteToolsMatchValue(
    tool.arguments && typeof tool.arguments === 'object' ? tool.arguments : {}
  );
  return `${normalizedToolId}::${JSON.stringify(normalizedArgs)}`;
};

const toTimestampSeed = (value: Date | string | number | undefined): number => {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : Date.now();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
    const dateMs = new Date(value).getTime();
    if (Number.isFinite(dateMs)) {
      return dateMs;
    }
  }
  return Date.now();
};

export const resolveToolAction = (tool: ToolExecutionRecord): string => {
  const toolArgs =
    tool.arguments && typeof tool.arguments === 'object'
      ? (tool.arguments as Record<string, unknown>)
      : null;
  const metadata =
    tool.metadata && typeof tool.metadata === 'object'
      ? (tool.metadata as Record<string, unknown>)
      : null;
  return typeof toolArgs?.action === 'string'
    ? toolArgs.action.trim().toLowerCase()
    : typeof metadata?.action === 'string'
      ? metadata.action.trim().toLowerCase()
      : '';
};

export const shouldHideToolExecutionPill = (
  tool: ToolExecutionRecord | null | undefined
): boolean => {
  if (!tool) {
    return false;
  }

  const normalizedToolId = normalizeToolIdentifier(tool.toolId || tool.toolName || '');
  const action = resolveToolAction(tool);

  if (normalizedToolId === 'p1_avatar' && action === 'speak') {
    return true;
  }

  if (normalizedToolId === 'p1_custom' && action === 'describe') {
    return true;
  }

  if (normalizedToolId === 'p1_memory' && action === 'search') {
    return true;
  }

  if (normalizedToolId === 'p1_system' || normalizedToolId.startsWith('p1_system_')) {
    const suffixAction = normalizedToolId.startsWith('p1_system_')
      ? normalizedToolId.slice('p1_system_'.length)
      : '';
    const effectiveAction = action || suffixAction;
    return (
      effectiveAction === 'respond_to_user' ||
      effectiveAction === 'request_clarification' ||
      effectiveAction === 'speak' ||
      effectiveAction === 'wait' ||
      effectiveAction === 'wait_for_message' ||
      effectiveAction === 'view_tool_result' ||
      effectiveAction === 'view_action_input_schema' ||
      effectiveAction === 'set_chat_title'
    );
  }

  return false;
};

export const isSystemExecuteToolsTool = (tool: ToolExecutionRecord): boolean => {
  const normalizedToolId = normalizeToolIdentifier(tool.toolId || tool.toolName || '');
  if (!(normalizedToolId === 'p1_system' || normalizedToolId.startsWith('p1_system_'))) {
    return false;
  }
  const action = resolveToolAction(tool);
  const suffixAction = normalizedToolId.startsWith('p1_system_')
    ? normalizedToolId.slice('p1_system_'.length)
    : '';
  const effectiveAction = action || suffixAction;
  return effectiveAction === 'execute_tools';
};

export const resolveExecuteToolsParentId = (
  tool: ToolExecutionRecord,
  fallbackIndex: number
): string => {
  if (typeof tool.id === 'string' && tool.id.trim().length > 0) {
    return tool.id.trim();
  }
  if (typeof tool.toolUseId === 'string' && tool.toolUseId.trim().length > 0) {
    return tool.toolUseId.trim();
  }
  return `${String(tool.toolId || tool.toolName || 'unknown_tool')}-${fallbackIndex}`;
};

export const buildExecuteToolsChildren = (
  tool: ToolExecutionRecord,
  toolIdx: number,
  messageTimestamp: Date | string | number | undefined
): ToolExecutionRecord[] => {
  if (!isSystemExecuteToolsTool(tool)) {
    return [];
  }

  const toolArgs =
    tool.arguments && typeof tool.arguments === 'object'
      ? (tool.arguments as Record<string, unknown>)
      : null;
  const nestedTools = Array.isArray(toolArgs?.tools)
    ? (toolArgs.tools as Array<Record<string, unknown>>)
    : [];
  if (nestedTools.length === 0) {
    return [];
  }

  const timestampSeed = toTimestampSeed(messageTimestamp);
  const parentMetadata =
    tool.metadata && typeof tool.metadata === 'object'
      ? (tool.metadata as Record<string, unknown>)
      : null;
  const parentAgentId =
    typeof parentMetadata?.agentId === 'string' && parentMetadata.agentId.trim().length > 0
      ? parentMetadata.agentId.trim()
      : null;
  const parentSessionId =
    typeof parentMetadata?.sessionId === 'string' && parentMetadata.sessionId.trim().length > 0
      ? parentMetadata.sessionId.trim()
      : null;
  const synthetic: ToolExecutionRecord[] = [];

  for (let nestedIdx = 0; nestedIdx < nestedTools.length; nestedIdx += 1) {
    const nested = nestedTools[nestedIdx];
    const nestedToolName =
      typeof nested?.toolName === 'string' && nested.toolName.trim().length > 0
        ? nested.toolName.trim()
        : '';
    if (!nestedToolName) {
      continue;
    }

    const nestedTopLevelArgs = Object.fromEntries(
      Object.entries(nested ?? {}).filter(
        ([key]) =>
          key !== 'toolName' &&
          key !== 'parameters' &&
          key !== 'toolExecutionId' &&
          key !== 'tool_execution_id'
      )
    );
    const nestedArgs = {
      ...nestedTopLevelArgs,
      ...(nested?.parameters && typeof nested.parameters === 'object'
        ? (nested.parameters as Record<string, unknown>)
        : {}),
    };
    const nestedExecutionId =
      typeof nested?.toolExecutionId === 'string' && nested.toolExecutionId.trim().length > 0
        ? nested.toolExecutionId.trim()
        : typeof nested?.tool_execution_id === 'string' &&
            nested.tool_execution_id.trim().length > 0
          ? nested.tool_execution_id.trim()
          : null;
    const nestedDisplayName =
      typeof nested?.displayName === 'string' && nested.displayName.trim().length > 0
        ? nested.displayName.trim()
        : nestedToolName;
    const nestedResolvedToolId =
      typeof nested?.resolvedToolId === 'string' && nested.resolvedToolId.trim().length > 0
        ? nested.resolvedToolId.trim()
        : nestedToolName;
    const nestedActionLabel =
      typeof nested?.actionLabel === 'string' && nested.actionLabel.trim().length > 0
        ? nested.actionLabel.trim()
        : null;
    const nestedAppIcon =
      typeof nested?.appIcon === 'string' && nested.appIcon.trim().length > 0
        ? nested.appIcon.trim()
        : null;

    synthetic.push({
      id: `synthetic-execute-tools-${timestampSeed}-${toolIdx}-${nestedIdx}-${nestedToolName}`,
      toolName: nestedToolName,
      toolId: nestedResolvedToolId,
      displayName: nestedDisplayName,
      arguments: nestedArgs,
      metadata: {
        isExecuting: true,
        isSyntheticExecuteToolsChild: true,
        parentExecutionId: typeof tool.id === 'string' ? tool.id : null,
        nestedExecutionId,
        ...(parentAgentId ? { agentId: parentAgentId } : {}),
        ...(parentSessionId ? { sessionId: parentSessionId } : {}),
        displayName: nestedDisplayName,
        resolvedToolId: nestedResolvedToolId,
        ...(nestedActionLabel ? { actionLabel: nestedActionLabel } : {}),
        ...(nestedAppIcon ? { appIcon: nestedAppIcon } : {}),
      } as Record<string, unknown>,
      toolExecutionContext: {
        status: 'executing',
      } as any,
      approvalStatus: tool.approvalStatus,
    } as unknown as ToolExecutionRecord);
  }

  return synthetic;
};

export const findExecuteToolsChildMatch = (
  childTool: ToolExecutionRecord,
  allToolsForMatching: ToolExecutionRecord[]
): ToolExecutionRecord | null => {
  const metadata =
    childTool.metadata && typeof childTool.metadata === 'object'
      ? (childTool.metadata as Record<string, unknown>)
      : null;
  const nestedExecutionId =
    typeof metadata?.nestedExecutionId === 'string' && metadata.nestedExecutionId.trim().length > 0
      ? metadata.nestedExecutionId.trim()
      : null;

  return (
    allToolsForMatching.find(candidate => {
      if (!candidate || isSystemExecuteToolsTool(candidate)) {
        return false;
      }
      if (
        nestedExecutionId &&
        (candidate.id === nestedExecutionId || candidate.toolUseId === nestedExecutionId)
      ) {
        return true;
      }
      return buildExecuteToolsFingerprint(candidate) === buildExecuteToolsFingerprint(childTool);
    }) ?? null
  );
};

export const filterExecuteToolsChildExecutions = (
  tools: ToolExecutionRecord[],
  messageTimestamp?: Date | string | number
): ToolExecutionRecord[] => {
  if (tools.length <= 1) {
    return tools;
  }
  const fingerprintsCoveredByBatch = new Set<string>();
  tools.forEach((tool, toolIdx) => {
    if (!isSystemExecuteToolsTool(tool)) {
      return;
    }
    const syntheticChildren = buildExecuteToolsChildren(
      tool,
      toolIdx,
      messageTimestamp ?? tool.timestamp ?? Date.now()
    );
    syntheticChildren.forEach(child => {
      fingerprintsCoveredByBatch.add(buildExecuteToolsFingerprint(child));
    });
  });
  if (fingerprintsCoveredByBatch.size === 0) {
    return tools;
  }
  return tools.filter(tool => {
    if (isSystemExecuteToolsTool(tool)) {
      return true;
    }
    return !fingerprintsCoveredByBatch.has(buildExecuteToolsFingerprint(tool));
  });
};
