import type { ToolExecutionRecord } from '@aglit-ai/types';

import { normalizeToolIdentifier } from '../toolIdentifiers';

const getNormalizedString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const getExecutionIdentifier = (
  execution: ToolExecutionRecord | null | undefined
): string | null => {
  const id = getNormalizedString(execution?.id);
  if (id) {
    return id;
  }
  return getNormalizedString(execution?.toolUseId);
};

const getToolExecutionIdFromRecord = (record: Record<string, unknown> | null): string | null => {
  if (!record) {
    return null;
  }
  const callId = getNormalizedString(record.callId);
  if (callId) {
    return callId;
  }
  const camel = getNormalizedString(record.toolExecutionId);
  if (camel) {
    return camel;
  }
  return getNormalizedString(record.tool_execution_id);
};

const getWrapperResultChildrenByIndex = (
  tool: ToolExecutionRecord
): Map<number, Record<string, unknown>> => {
  const resultRecord =
    tool.result && typeof tool.result === 'object'
      ? (tool.result as Record<string, unknown>)
      : null;
  if (!resultRecord) {
    return new Map();
  }
  const resultMeta =
    resultRecord._meta && typeof resultRecord._meta === 'object'
      ? (resultRecord._meta as Record<string, unknown>)
      : null;
  const resultMetaResult =
    resultMeta?.result && typeof resultMeta.result === 'object'
      ? (resultMeta.result as Record<string, unknown>)
      : null;
  const childToolsSource = Array.isArray(resultMetaResult?.childTools)
    ? resultMetaResult.childTools
    : Array.isArray(resultRecord.childTools)
      ? resultRecord.childTools
      : [];
  const byIndex = new Map<number, Record<string, unknown>>();
  childToolsSource.forEach((entry, fallbackIndex) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return;
    }
    const record = entry as Record<string, unknown>;
    const index =
      typeof record.index === 'number' && Number.isInteger(record.index) && record.index >= 0
        ? record.index
        : fallbackIndex;
    byIndex.set(index, record);
  });
  return byIndex;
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

export const isSystemExecuteToolsTool = (tool: ToolExecutionRecord): boolean => {
  const normalizedToolId = normalizeToolIdentifier(tool.toolId || tool.toolName || '');
  const action = resolveToolAction(tool);
  const argsRecord =
    tool.arguments && typeof tool.arguments === 'object'
      ? (tool.arguments as Record<string, unknown>)
      : null;
  const hasNestedTools = Array.isArray(argsRecord?.calls) || Array.isArray(argsRecord?.tools);

  if (
    normalizedToolId === 'system_execute_tools_internal' ||
    normalizedToolId === 'p1_system_execute_tools'
  ) {
    return action === 'execute_tools' || hasNestedTools;
  }

  if (!(normalizedToolId === 'p1_system' || normalizedToolId.startsWith('p1_system_'))) {
    return false;
  }
  const suffixAction = normalizedToolId.startsWith('p1_system_')
    ? normalizedToolId.slice('p1_system_'.length)
    : '';
  const effectiveAction = action || suffixAction;
  return effectiveAction === 'execute_tools' || (effectiveAction.length === 0 && hasNestedTools);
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
  const resultChildByIndex = getWrapperResultChildrenByIndex(tool);
  const nestedToolsFromArgs = Array.isArray(toolArgs?.calls)
    ? (toolArgs.calls as Array<Record<string, unknown>>)
    : Array.isArray(toolArgs?.tools)
      ? (toolArgs.tools as Array<Record<string, unknown>>)
    : [];
  const nestedTools: Array<Record<string, unknown>> =
    nestedToolsFromArgs.length > 0
      ? nestedToolsFromArgs
      : Array.from(resultChildByIndex.values()).map(entry => ({
          ...(entry as Record<string, unknown>),
          arguments:
            entry.arguments && typeof entry.arguments === 'object'
              ? (entry.arguments as Record<string, unknown>)
              : entry.parameters && typeof entry.parameters === 'object'
                ? (entry.parameters as Record<string, unknown>)
                : {},
          parameters:
            entry.parameters && typeof entry.parameters === 'object'
              ? (entry.parameters as Record<string, unknown>)
              : {},
        }));
  if (nestedTools.length === 0) {
    return [];
  }

  void messageTimestamp;
  const parentSeed = resolveExecuteToolsParentId(tool, toolIdx);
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
  const parentExecutionId = getExecutionIdentifier(tool);
  const synthetic: ToolExecutionRecord[] = [];

  for (let nestedIdx = 0; nestedIdx < nestedTools.length; nestedIdx += 1) {
    const nested = nestedTools[nestedIdx];
    const resultChild = resultChildByIndex.get(nestedIdx) ?? null;
    const nestedParameters =
      nested?.parameters && typeof nested.parameters === 'object'
        ? (nested.parameters as Record<string, unknown>)
        : null;
    const nestedArguments =
      nested?.arguments && typeof nested.arguments === 'object'
        ? (nested.arguments as Record<string, unknown>)
        : null;
    const nestedToolName =
      getNormalizedString(nested?.name) ??
      getNormalizedString(nested?.toolName) ??
      getNormalizedString(nestedParameters?.toolName) ??
      getNormalizedString(nestedArguments?.name) ??
      getNormalizedString(nestedArguments?.toolName) ??
      getNormalizedString(resultChild?.toolName) ??
      getNormalizedString(resultChild?.name) ??
      '';
    if (!nestedToolName) {
      continue;
    }

    const nestedTopLevelArgs = Object.fromEntries(
      Object.entries(nested ?? {}).filter(
        ([key]) =>
          key !== 'toolName' &&
          key !== 'name' &&
          key !== 'parameters' &&
          key !== 'arguments' &&
          key !== 'toolExecutionId' &&
          key !== 'tool_execution_id' &&
          key !== 'callId'
      )
    );
    const nestedArgs = {
      ...nestedTopLevelArgs,
      ...(nestedArguments ?? {}),
      ...(nestedParameters ?? {}),
    };
    const nestedExecutionId =
      typeof nested?.callId === 'string' && nested.callId.trim().length > 0
        ? nested.callId.trim()
        : typeof nested?.toolExecutionId === 'string' && nested.toolExecutionId.trim().length > 0
          ? nested.toolExecutionId.trim()
        : typeof nested?.tool_execution_id === 'string' &&
            nested.tool_execution_id.trim().length > 0
          ? nested.tool_execution_id.trim()
          : typeof nestedArguments?.callId === 'string' && nestedArguments.callId.trim().length > 0
            ? nestedArguments.callId.trim()
            : typeof nestedParameters?.callId === 'string' && nestedParameters.callId.trim().length > 0
              ? nestedParameters.callId.trim()
          : typeof nestedParameters?.toolExecutionId === 'string' &&
              nestedParameters.toolExecutionId.trim().length > 0
            ? nestedParameters.toolExecutionId.trim()
            : typeof nestedArguments?.toolExecutionId === 'string' &&
                nestedArguments.toolExecutionId.trim().length > 0
              ? nestedArguments.toolExecutionId.trim()
              : getToolExecutionIdFromRecord(resultChild);
    const nestedDisplayName =
      typeof nested?.displayName === 'string' && nested.displayName.trim().length > 0
        ? nested.displayName.trim()
        : typeof nestedParameters?.displayName === 'string' &&
            nestedParameters.displayName.trim().length > 0
          ? nestedParameters.displayName.trim()
          : getNormalizedString(resultChild?.displayName) ?? nestedToolName;
    const nestedResolvedToolId =
      typeof nested?.resolvedToolId === 'string' && nested.resolvedToolId.trim().length > 0
        ? nested.resolvedToolId.trim()
        : typeof nestedParameters?.resolvedToolId === 'string' &&
            nestedParameters.resolvedToolId.trim().length > 0
          ? nestedParameters.resolvedToolId.trim()
          : getNormalizedString(resultChild?.resolvedToolId) ?? nestedToolName;
    const nestedActionLabel =
      typeof nested?.actionLabel === 'string' && nested.actionLabel.trim().length > 0
        ? nested.actionLabel.trim()
        : typeof nestedParameters?.actionLabel === 'string' &&
            nestedParameters.actionLabel.trim().length > 0
          ? nestedParameters.actionLabel.trim()
          : getNormalizedString(resultChild?.actionLabel);
    const nestedAppIcon =
      typeof nested?.appIcon === 'string' && nested.appIcon.trim().length > 0
        ? nested.appIcon.trim()
        : typeof nestedParameters?.appIcon === 'string' && nestedParameters.appIcon.trim().length > 0
          ? nestedParameters.appIcon.trim()
          : getNormalizedString(resultChild?.appIcon);
    const nestedAppId =
      typeof nested?.appId === 'string' && nested.appId.trim().length > 0
        ? nested.appId.trim()
        : typeof nestedParameters?.appId === 'string' && nestedParameters.appId.trim().length > 0
          ? nestedParameters.appId.trim()
          : getNormalizedString(resultChild?.appId);

    synthetic.push({
      id: `synthetic-execute-tools-${parentSeed}-${nestedIdx}-${nestedToolName}`,
      toolName: nestedToolName,
      toolId: nestedResolvedToolId,
      displayName: nestedDisplayName,
      arguments: nestedArgs,
      metadata: {
        isExecuting: true,
        isSyntheticExecuteToolsChild: true,
        parentExecutionId,
        executeToolsParentExecutionId: parentExecutionId,
        nestedExecutionId,
        ...(parentAgentId ? { agentId: parentAgentId } : {}),
        ...(parentSessionId ? { sessionId: parentSessionId } : {}),
        displayName: nestedDisplayName,
        resolvedToolId: nestedResolvedToolId,
        ...(nestedActionLabel ? { actionLabel: nestedActionLabel } : {}),
        ...(nestedAppIcon ? { appIcon: nestedAppIcon } : {}),
        ...(nestedAppId ? { appId: nestedAppId } : {}),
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
  if (!nestedExecutionId) {
    return null;
  }

  return (
    allToolsForMatching.find(candidate => {
      if (!candidate || isSystemExecuteToolsTool(candidate)) {
        return false;
      }
      return candidate.id === nestedExecutionId || candidate.toolUseId === nestedExecutionId;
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
  const wrappedChildExecutionIds = new Set<string>();
  const wrapperExecutionIds = new Set<string>();
  tools.forEach((tool, toolIdx) => {
    if (!isSystemExecuteToolsTool(tool)) {
      return;
    }
    const wrapperExecutionId = getExecutionIdentifier(tool);
    if (wrapperExecutionId) {
      wrapperExecutionIds.add(wrapperExecutionId);
    }
    const syntheticChildren = buildExecuteToolsChildren(
      tool,
      toolIdx,
      messageTimestamp ?? tool.timestamp ?? Date.now()
    );
    syntheticChildren.forEach(child => {
      const childMetadata =
        child.metadata && typeof child.metadata === 'object'
          ? (child.metadata as Record<string, unknown>)
          : null;
      const nestedExecutionId = getNormalizedString(childMetadata?.nestedExecutionId);
      if (nestedExecutionId) {
        wrappedChildExecutionIds.add(nestedExecutionId);
      }
    });
  });
  if (wrappedChildExecutionIds.size === 0 && wrapperExecutionIds.size === 0) {
    return tools;
  }
  return tools.filter(tool => {
    if (isSystemExecuteToolsTool(tool)) {
      return true;
    }
    const executionId = getExecutionIdentifier(tool);
    if (executionId && wrappedChildExecutionIds.has(executionId)) {
      return false;
    }
    const metadata =
      tool.metadata && typeof tool.metadata === 'object'
        ? (tool.metadata as Record<string, unknown>)
        : null;
    const parentExecutionId =
      getNormalizedString(metadata?.executeToolsParentExecutionId) ??
      getNormalizedString(metadata?.parentExecutionId);
    if (parentExecutionId && wrapperExecutionIds.has(parentExecutionId)) {
      return false;
    }
    return true;
  });
};

export type ToolPillExecutionEntry = {
  pillTool: ToolExecutionRecord;
  sourceTool: ToolExecutionRecord;
  sourceToolIndex: number;
};

type BuildToolPillExecutionsOptions = {
  hideFromPill?: (tool: ToolExecutionRecord) => boolean;
};

export const buildToolPillExecutions = (
  tools: ToolExecutionRecord[],
  messageTimestamp: Date | string | number,
  options?: BuildToolPillExecutionsOptions
): ToolPillExecutionEntry[] => {
  const entries: ToolPillExecutionEntry[] = [];

  tools.forEach((tool, toolIdx) => {
    if (!tool) {
      return;
    }

    if (isSystemExecuteToolsTool(tool)) {
      const visibleChildren = buildExecuteToolsChildren(tool, toolIdx, messageTimestamp).filter(
        child => !options?.hideFromPill?.(child)
      );
      visibleChildren.forEach(child => {
        entries.push({
          pillTool: child,
          sourceTool: tool,
          sourceToolIndex: toolIdx,
        });
      });
      return;
    }

    if (options?.hideFromPill?.(tool)) {
      return;
    }

    entries.push({
      pillTool: tool,
      sourceTool: tool,
      sourceToolIndex: toolIdx,
    });
  });

  return entries;
};
