import { createToolPresentation, type ToolExecutionRecord } from '@aglit-ai/types';

import { normalizeToolIdentifier } from '../toolIdentifiers';
import { groupNativeActionExecutions } from './nativeActionExecutions';
import { ENABLE_TOOL_APPROVAL_DEBUG_LOGS } from '../../../utils/debugFlags';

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

const toRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

const toObjectValue = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

const toBooleanFlag = (value: unknown): boolean => {
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    return value === 1;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized === 'true' || normalized === '1' || normalized === 'yes';
  }
  return false;
};

const getWrapperResultChildrenByIndex = (
  tool: ToolExecutionRecord
): Map<number, Record<string, unknown>> => {
  const resultRecord = toRecord(tool.result);
  if (!resultRecord) {
    return new Map();
  }
  const resultMeta = toRecord(resultRecord._meta);
  const resultMetaResult = toRecord(resultMeta?.result);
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

  const childResults = Array.isArray(resultRecord.results)
    ? resultRecord.results
    : Array.isArray(resultMetaResult?.results)
      ? resultMetaResult.results
      : [];
  childResults.forEach((entry, fallbackIndex) => {
    const record = toRecord(entry);
    if (!record) {
      return;
    }
    const index =
      typeof record.index === 'number' && Number.isInteger(record.index) && record.index >= 0
        ? record.index
        : fallbackIndex;
    const existing = byIndex.get(index) ?? {};
    const childResult = toRecord(record.result);
    const childResultMeta = toRecord(childResult?._meta);
    const childResultMetadata = toRecord(childResult?.metadata);
    const childResultMetaResult = toRecord(childResultMeta?.result);
    const merged = {
      ...record,
      ...existing,
      toolExecutionId:
        getNormalizedString(existing.toolExecutionId) ??
        getNormalizedString(record.toolExecutionId) ??
        getNormalizedString(record.callId),
      toolName:
        getNormalizedString(existing.toolName) ??
        getNormalizedString(record.toolName) ??
        getNormalizedString(record.requestedToolName) ??
        getNormalizedString(childResultMetadata?.resolvedToolId) ??
        getNormalizedString(childResultMeta?.resolvedToolId) ??
        getNormalizedString(childResultMetaResult?.resolvedToolId),
      displayName:
        getNormalizedString(existing.displayName) ??
        getNormalizedString(record.displayName) ??
        getNormalizedString(childResultMetadata?.displayName) ??
        getNormalizedString(childResultMeta?.displayName) ??
        getNormalizedString(childResultMetaResult?.displayName),
      resolvedToolId:
        getNormalizedString(existing.resolvedToolId) ??
        getNormalizedString(record.resolvedToolId) ??
        getNormalizedString(childResultMetadata?.resolvedToolId) ??
        getNormalizedString(childResultMeta?.resolvedToolId) ??
        getNormalizedString(childResultMetaResult?.resolvedToolId),
      actionLabel:
        getNormalizedString(existing.actionLabel) ??
        getNormalizedString(record.actionLabel) ??
        getNormalizedString(childResultMetadata?.actionLabel) ??
        getNormalizedString(childResultMeta?.actionLabel) ??
        getNormalizedString(childResultMetaResult?.actionLabel),
      appIcon:
        getNormalizedString(existing.appIcon) ??
        getNormalizedString(record.appIcon) ??
        getNormalizedString(childResultMetadata?.appIcon) ??
        getNormalizedString(childResultMeta?.appIcon) ??
        getNormalizedString(childResultMetaResult?.appIcon),
      appId:
        getNormalizedString(existing.appId) ??
        getNormalizedString(record.appId) ??
        getNormalizedString(childResultMetadata?.appId) ??
        getNormalizedString(childResultMeta?.appId) ??
        getNormalizedString(childResultMetaResult?.appId),
    };
    byIndex.set(index, merged);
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

const hasExecuteToolsResultChildren = (tool: ToolExecutionRecord): boolean => {
  const resultRecord =
    tool.result && typeof tool.result === 'object' && !Array.isArray(tool.result)
      ? (tool.result as Record<string, unknown>)
      : null;
  if (!resultRecord) {
    return false;
  }
  const resultMeta =
    resultRecord._meta && typeof resultRecord._meta === 'object'
      ? (resultRecord._meta as Record<string, unknown>)
      : null;
  const resultMetaResult =
    resultMeta?.result && typeof resultMeta.result === 'object'
      ? (resultMeta.result as Record<string, unknown>)
      : null;
  if (Array.isArray(resultMetaResult?.childTools) && resultMetaResult.childTools.length > 0) {
    return true;
  }
  if (Array.isArray(resultRecord.childTools) && resultRecord.childTools.length > 0) {
    return true;
  }
  if (Array.isArray(resultMetaResult?.results) && resultMetaResult.results.length > 0) {
    return true;
  }
  return Array.isArray(resultRecord.results) && resultRecord.results.length > 0;
};

export const isSystemExecuteToolsTool = (tool: ToolExecutionRecord): boolean => {
  const normalizedToolId = normalizeToolIdentifier(tool.toolId || tool.toolName || '');
  const action = resolveToolAction(tool);
  const argsRecord =
    tool.arguments && typeof tool.arguments === 'object'
      ? (tool.arguments as Record<string, unknown>)
      : null;
  const hasNestedTools = Array.isArray(argsRecord?.calls) || Array.isArray(argsRecord?.tools);
  const hasResultChildren = hasExecuteToolsResultChildren(tool);

  if (
    normalizedToolId === 'system_execute_tools_internal' ||
    normalizedToolId === 'p1_system_execute_tools'
  ) {
    return action === 'execute_tools' || hasNestedTools || hasResultChildren;
  }

  if (!(normalizedToolId === 'p1_system' || normalizedToolId.startsWith('p1_system_'))) {
    return false;
  }
  const suffixAction = normalizedToolId.startsWith('p1_system_')
    ? normalizedToolId.slice('p1_system_'.length)
    : '';
  const effectiveAction = action || suffixAction;
  return (
    effectiveAction === 'execute_tools' ||
    (effectiveAction.length === 0 && (hasNestedTools || hasResultChildren))
  );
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
  const parentEmployeeId =
    typeof parentMetadata?.employeeId === 'string' && parentMetadata.employeeId.trim().length > 0
      ? parentMetadata.employeeId.trim()
      : null;
  const parentSessionId =
    typeof parentMetadata?.sessionId === 'string' && parentMetadata.sessionId.trim().length > 0
      ? parentMetadata.sessionId.trim()
      : null;
  const parentExecutionId = getExecutionIdentifier(tool);
  const effectiveParentExecutionId = parentExecutionId ?? parentSeed;
  const synthetic: ToolExecutionRecord[] = [];

  for (let nestedIdx = 0; nestedIdx < nestedTools.length; nestedIdx += 1) {
    const nested = nestedTools[nestedIdx];
    const resultChild = resultChildByIndex.get(nestedIdx) ?? null;
    const resultChildRecord = toRecord(resultChild);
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
    const nestedArgs: Record<string, unknown> = {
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
            : typeof nestedArguments?.callId === 'string' &&
                nestedArguments.callId.trim().length > 0
              ? nestedArguments.callId.trim()
              : typeof nestedParameters?.callId === 'string' &&
                  nestedParameters.callId.trim().length > 0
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
          : (getNormalizedString(resultChild?.displayName) ?? nestedToolName);
    const nestedResolvedToolId =
      typeof nested?.resolvedToolId === 'string' && nested.resolvedToolId.trim().length > 0
        ? nested.resolvedToolId.trim()
        : typeof nestedParameters?.resolvedToolId === 'string' &&
            nestedParameters.resolvedToolId.trim().length > 0
          ? nestedParameters.resolvedToolId.trim()
          : (getNormalizedString(resultChild?.resolvedToolId) ?? nestedToolName);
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
        : typeof nestedParameters?.appIcon === 'string' &&
            nestedParameters.appIcon.trim().length > 0
          ? nestedParameters.appIcon.trim()
          : getNormalizedString(resultChild?.appIcon);
    const nestedAppId =
      typeof nested?.appId === 'string' && nested.appId.trim().length > 0
        ? nested.appId.trim()
        : typeof nestedParameters?.appId === 'string' && nestedParameters.appId.trim().length > 0
          ? nestedParameters.appId.trim()
          : getNormalizedString(resultChild?.appId);
    const nestedResult =
      resultChildRecord && 'result' in resultChildRecord ? resultChildRecord.result : null;
    const nestedResultRecord = toRecord(nestedResult);
    const nestedResultMeta = toRecord(nestedResultRecord?._meta);
    const nestedResultMetadata = toRecord(nestedResultRecord?.metadata);
    const nestedPreviewPayload =
      toObjectValue(nested?.previewPayload) ??
      toObjectValue(nested?.preview) ??
      toObjectValue(nestedArguments?.previewPayload) ??
      toObjectValue(nestedArguments?.preview) ??
      toObjectValue(nestedParameters?.previewPayload) ??
      toObjectValue(nestedParameters?.preview) ??
      toObjectValue(resultChildRecord?.previewPayload) ??
      toObjectValue(resultChildRecord?.preview) ??
      toObjectValue(nestedResultRecord?.previewPayload) ??
      toObjectValue(nestedResultRecord?.preview) ??
      toObjectValue(nestedResultMeta?.previewPayload) ??
      toObjectValue(nestedResultMeta?.preview) ??
      toObjectValue(nestedResultMetadata?.previewPayload) ??
      toObjectValue(nestedResultMetadata?.preview) ??
      null;
    if (nestedPreviewPayload && !toObjectValue(nestedArgs.previewPayload)) {
      nestedArgs.previewPayload = nestedPreviewPayload;
    }
    const normalizedChildTool = normalizeToolIdentifier(nestedResolvedToolId || nestedToolName);
    if (
      ENABLE_TOOL_APPROVAL_DEBUG_LOGS &&
      (normalizedChildTool.includes('chatgpt') ||
        normalizedChildTool.includes('gemini') ||
        normalizedChildTool.includes('grok'))
    ) {
      // eslint-disable-next-line no-console
      console.warn(
        `[ToolApprovalDebug][ExecuteToolsModel] ${JSON.stringify({
          nestedToolName,
          nestedResolvedToolId,
          normalizedChildTool,
          hasNestedPreview: Boolean(nestedPreviewPayload),
          hasArgsPreview: Boolean(
            toObjectValue(nestedArgs.previewPayload) ?? toObjectValue(nestedArgs.preview)
          ),
          nestedArgKeys: Object.keys(nestedArgs).slice(0, 20),
        })}`
      );
    }
    const nestedRequiresApproval =
      toBooleanFlag(nested?.requiresApproval) ||
      toBooleanFlag(nested?.requires_approval) ||
      toBooleanFlag(nestedArguments?.requiresApproval) ||
      toBooleanFlag(nestedArguments?.requires_approval) ||
      toBooleanFlag(nestedParameters?.requiresApproval) ||
      toBooleanFlag(nestedParameters?.requires_approval) ||
      toBooleanFlag(resultChildRecord?.requiresApproval) ||
      toBooleanFlag(resultChildRecord?.requires_approval) ||
      toBooleanFlag(nestedResultRecord?.requiresApproval) ||
      toBooleanFlag(nestedResultRecord?.requires_approval) ||
      toBooleanFlag(nestedResultMeta?.requiresApproval) ||
      toBooleanFlag(nestedResultMeta?.requires_approval) ||
      toBooleanFlag(nestedResultMetadata?.requiresApproval) ||
      toBooleanFlag(nestedResultMetadata?.requires_approval);
    const nestedStatus = getNormalizedString(resultChildRecord?.status)?.toLowerCase() ?? null;
    const nestedIsError =
      typeof resultChildRecord?.isError === 'boolean'
        ? resultChildRecord.isError
        : Boolean(
            nestedStatus === 'failed' ||
            nestedStatus === 'error' ||
            (toRecord(nestedResult)?.isError as boolean | undefined) === true
          );
    const nestedExecutionStatus: 'pending' | 'executing' | 'completed' | 'error' =
      nestedStatus === 'completed' || nestedStatus === 'succeeded' || nestedStatus === 'success'
        ? 'completed'
        : nestedStatus === 'failed' || nestedStatus === 'error'
          ? 'error'
          : nestedStatus === 'pending' || nestedStatus === 'queued'
            ? 'pending'
            : nestedStatus === 'running' ||
                nestedStatus === 'executing' ||
                nestedStatus === 'in_progress'
              ? 'executing'
              : nestedResult
                ? nestedIsError
                  ? 'error'
                  : 'completed'
                : 'executing';
    const nestedIsExecuting =
      nestedExecutionStatus === 'pending' || nestedExecutionStatus === 'executing';

    synthetic.push({
      id: `synthetic-execute-tools-${parentSeed}-${nestedIdx}-${nestedToolName}`,
      toolName: nestedToolName,
      toolId: nestedResolvedToolId,
      displayName: nestedDisplayName,
      presentation: createToolPresentation({
        toolName: nestedToolName,
        resolvedToolId: nestedResolvedToolId,
        displayName: nestedDisplayName,
        actionLabel: nestedActionLabel ?? undefined,
        appIcon: nestedAppIcon ?? undefined,
        appId: nestedAppId ?? undefined,
      }),
      arguments: nestedArgs,
      requiresApproval: nestedRequiresApproval,
      result: nestedResult,
      isError: nestedIsError,
      metadata: {
        isExecuting: nestedIsExecuting,
        isSyntheticExecuteToolsChild: true,
        parentExecutionId: effectiveParentExecutionId,
        executeToolsParentExecutionId: effectiveParentExecutionId,
        nestedExecutionId,
        ...(parentEmployeeId ? { employeeId: parentEmployeeId } : {}),
        ...(parentSessionId ? { sessionId: parentSessionId } : {}),
        displayName: nestedDisplayName,
        resolvedToolId: nestedResolvedToolId,
        ...(nestedActionLabel ? { actionLabel: nestedActionLabel } : {}),
        ...(nestedAppIcon ? { appIcon: nestedAppIcon } : {}),
        ...(nestedAppId ? { appId: nestedAppId } : {}),
        ...(nestedPreviewPayload ? { previewPayload: nestedPreviewPayload } : {}),
        requiresApproval: nestedRequiresApproval,
      } as Record<string, unknown>,
      toolExecutionContext: {
        status: nestedExecutionStatus,
      } as any,
      approvalStatus: tool.approvalStatus,
    } as unknown as ToolExecutionRecord);
  }

  return synthetic;
};

export const executeToolsChildRequiresApproval = (
  childTool: ToolExecutionRecord | null | undefined
): boolean => {
  if (!childTool || typeof childTool !== 'object') {
    return false;
  }
  const childArgs =
    childTool.arguments && typeof childTool.arguments === 'object'
      ? (childTool.arguments as Record<string, unknown>)
      : null;
  const childMetadata =
    childTool.metadata && typeof childTool.metadata === 'object'
      ? (childTool.metadata as Record<string, unknown>)
      : null;
  const childResult =
    childTool.result && typeof childTool.result === 'object'
      ? (childTool.result as Record<string, unknown>)
      : null;
  const childResultMeta =
    childResult?._meta && typeof childResult._meta === 'object'
      ? (childResult._meta as Record<string, unknown>)
      : null;
  const childResultMetadata =
    childResult?.metadata && typeof childResult.metadata === 'object'
      ? (childResult.metadata as Record<string, unknown>)
      : null;

  return (
    toBooleanFlag((childTool as Record<string, unknown>).requiresApproval) ||
    toBooleanFlag((childTool as Record<string, unknown>).requires_approval) ||
    toBooleanFlag(childArgs?.requiresApproval) ||
    toBooleanFlag(childArgs?.requires_approval) ||
    toBooleanFlag(childMetadata?.requiresApproval) ||
    toBooleanFlag(childMetadata?.requires_approval) ||
    toBooleanFlag(childResult?.requiresApproval) ||
    toBooleanFlag(childResult?.requires_approval) ||
    toBooleanFlag(childResultMeta?.requiresApproval) ||
    toBooleanFlag(childResultMeta?.requires_approval) ||
    toBooleanFlag(childResultMetadata?.requiresApproval) ||
    toBooleanFlag(childResultMetadata?.requires_approval)
  );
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

const executeToolsChildFilterCache = new WeakMap<
  ToolExecutionRecord[],
  Map<string, ToolExecutionRecord[]>
>();

export const filterExecuteToolsChildExecutions = (
  tools: ToolExecutionRecord[],
  messageTimestamp?: Date | string | number
): ToolExecutionRecord[] => {
  if (tools.length <= 1) {
    return tools;
  }
  const stampKey =
    messageTimestamp === undefined
      ? ''
      : String(messageTimestamp instanceof Date ? messageTimestamp.getTime() : messageTimestamp);
  const cachedForTools = executeToolsChildFilterCache.get(tools);
  const cached = cachedForTools?.get(stampKey);
  if (cached) {
    return cached;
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
    wrapperExecutionIds.add(resolveExecuteToolsParentId(tool, toolIdx));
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
  const remember = (result: ToolExecutionRecord[]): ToolExecutionRecord[] => {
    const nextMap = cachedForTools ?? new Map<string, ToolExecutionRecord[]>();
    nextMap.set(stampKey, result);
    executeToolsChildFilterCache.set(tools, nextMap);
    return result;
  };
  if (wrappedChildExecutionIds.size === 0 && wrapperExecutionIds.size === 0) {
    return remember(tools);
  }
  return remember(
    tools.filter(tool => {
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
      if (metadata?.isSyntheticExecuteToolsChild === true && wrapperExecutionIds.size > 0) {
        return false;
      }
      const parentExecutionId =
        getNormalizedString(metadata?.executeToolsParentExecutionId) ??
        getNormalizedString(metadata?.parentExecutionId);
      if (parentExecutionId && wrapperExecutionIds.has(parentExecutionId)) {
        return false;
      }
      return true;
    })
  );
};

export type ToolPillExecutionEntry = {
  pillTool: ToolExecutionRecord;
  sourceTool: ToolExecutionRecord;
  sourceToolIndex: number;
  executeToolsChildren?: ToolExecutionRecord[];
};

type BuildToolPillExecutionsOptions = {
  hideFromPill?: (tool: ToolExecutionRecord) => boolean;
};

export const buildToolPillExecutions = (
  tools: ToolExecutionRecord[],
  messageTimestamp: Date | string | number,
  options?: BuildToolPillExecutionsOptions
): ToolPillExecutionEntry[] => {
  const filteredTools = groupNativeActionExecutions(
    filterExecuteToolsChildExecutions(tools, messageTimestamp)
  );
  const entries: ToolPillExecutionEntry[] = [];

  filteredTools.forEach((tool, toolIdx) => {
    if (!tool) {
      return;
    }

    if (isSystemExecuteToolsTool(tool)) {
      const visibleChildren = buildExecuteToolsChildren(tool, toolIdx, messageTimestamp).filter(
        child => !options?.hideFromPill?.(child)
      );
      if (visibleChildren.length === 0) {
        return;
      }
      entries.push({
        pillTool: tool,
        sourceTool: tool,
        sourceToolIndex: toolIdx,
        executeToolsChildren: visibleChildren,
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
