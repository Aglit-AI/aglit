import type {
  SessionBugReport,
  SessionConversation,
  SessionPausedAction,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import {
  createToolPresentation,
  isNativeApprovalPausedAction,
  sanitizeBugReports,
} from '@aglit-ai/types';
import { normalizeToolIdentifier } from '../toolIdentifiers';
import { normalizeApprovalStatus } from './chatDialogStateCore';

const ensureDate = (value: Date | string | number): Date => {
  if (value instanceof Date) {
    return value;
  }
  if (typeof value === 'number') {
    return new Date(value);
  }
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  return new Date();
};
const isMcpToolExecution = (execution: ToolExecutionRecord): boolean => {
  const name = typeof execution.toolName === 'string' ? execution.toolName : '';
  return name.startsWith('mcp__');
};

const isPlaceholderResult = (value: any): boolean => {
  if (typeof value !== 'string') {
    return false;
  }
  return ['PENDING_APPROVAL', 'PENDING_EXECUTION'].includes(value.trim().toUpperCase());
};

const hasMeaningfulResult = (execution: ToolExecutionRecord | undefined): boolean => {
  if (!execution) {
    return false;
  }
  const result = execution.result;
  if (result === null || typeof result === 'undefined') {
    return false;
  }
  if (isPlaceholderResult(result)) {
    return false;
  }
  return true;
};

const sanitizeExecutionResult = (execution: ToolExecutionRecord): ToolExecutionRecord => {
  const metadataRequiresApproval = execution.metadata?.requiresApproval === true;
  const topLevelRequiresApproval = execution.requiresApproval === true;
  const actuallyRequiresApproval = metadataRequiresApproval || topLevelRequiresApproval;
  const topLevelApprovalStatus = normalizeApprovalStatus(execution.approvalStatus);
  const metadataApprovalStatus = normalizeApprovalStatus(
    typeof execution.metadata?.approvalStatus === 'string'
      ? execution.metadata.approvalStatus
      : undefined
  );
  // Persisted tool-use metadata is updated atomically when an approval resolves,
  // while an older timeline entry can still say `pending`. A terminal status from
  // either source must win so hydration cannot resurrect active controls.
  const terminalApprovalStatus =
    topLevelApprovalStatus && topLevelApprovalStatus !== 'pending'
      ? topLevelApprovalStatus
      : metadataApprovalStatus && metadataApprovalStatus !== 'pending'
        ? metadataApprovalStatus
        : undefined;

  if (terminalApprovalStatus) {
    return {
      ...execution,
      result: isPlaceholderResult(execution.result) ? undefined : execution.result,
      approvalStatus: terminalApprovalStatus,
      requiresApproval: false,
    };
  }

  if (isPlaceholderResult(execution.result)) {
    return {
      ...execution,
      result: undefined,
      approvalStatus: execution.approvalStatus === 'pending' ? 'pending' : execution.approvalStatus,
      requiresApproval: actuallyRequiresApproval
        ? actuallyRequiresApproval
        : execution.requiresApproval,
    };
  }

  if (
    execution.approvalStatus &&
    execution.approvalStatus !== 'pending' &&
    execution.requiresApproval
  ) {
    return {
      ...execution,
      requiresApproval: false,
    };
  }

  return execution;
};

export const isPendingApprovalExecution = (execution: ToolExecutionRecord): boolean => {
  const normalizedToolName = normalizeToolIdentifier(execution.toolName ?? '');
  const executionArguments =
    execution.arguments && typeof execution.arguments === 'object'
      ? (execution.arguments as Record<string, unknown>)
      : null;
  const action =
    typeof executionArguments?.action === 'string'
      ? executionArguments.action.trim().toLowerCase()
      : '';
  if (
    (normalizedToolName === 'p1_system' || normalizedToolName.startsWith('p1_system_')) &&
    (action === 'request_clarification' || action === 'respond_to_user')
  ) {
    return false;
  }
  const normalizedExecutionStatus = normalizeApprovalStatus(execution.approvalStatus);
  const metadataStatus =
    typeof execution.metadata?.approvalStatus === 'string' ? execution.metadata.approvalStatus : '';
  const normalizedMetadataStatus = normalizeApprovalStatus(metadataStatus);
  if (
    (normalizedExecutionStatus && normalizedExecutionStatus !== 'pending') ||
    (normalizedMetadataStatus && normalizedMetadataStatus !== 'pending')
  ) {
    return false;
  }
  if (normalizedExecutionStatus === 'pending') {
    return true;
  }
  if (normalizedMetadataStatus && normalizedMetadataStatus !== 'pending') {
    return false;
  }
  if (normalizedMetadataStatus === 'pending') {
    return true;
  }
  // PENDING_EXECUTION is a running/deferred tool receipt, not a user
  // decision. Only the approval-specific receipt can restore an approval.
  if (
    typeof execution.result === 'string' &&
    execution.result.trim().toUpperCase() === 'PENDING_APPROVAL'
  ) {
    return true;
  }
  const resultRecord =
    execution.result && typeof execution.result === 'object'
      ? (execution.result as Record<string, unknown>)
      : null;
  const resultMeta =
    resultRecord && resultRecord._meta && typeof resultRecord._meta === 'object'
      ? (resultRecord._meta as Record<string, unknown>)
      : null;
  const resultMetaApprovalStatus =
    typeof resultMeta?.approvalStatus === 'string' ? resultMeta.approvalStatus : null;
  const normalizedResultMetaApprovalStatus = normalizeApprovalStatus(resultMetaApprovalStatus);
  if (normalizedResultMetaApprovalStatus && normalizedResultMetaApprovalStatus !== 'pending') {
    return false;
  }
  if (normalizedResultMetaApprovalStatus === 'pending') {
    return true;
  }
  const resultMetaStatus =
    resultMeta && resultMeta.result && typeof resultMeta.result === 'object'
      ? (resultMeta.result as Record<string, unknown>).status
      : null;
  if (
    typeof resultMetaStatus === 'string' &&
    resultMetaStatus.toLowerCase() === 'pending_approval'
  ) {
    return true;
  }
  const resultStatus =
    typeof resultRecord?.status === 'string' ? resultRecord.status.toLowerCase() : '';
  return resultStatus === 'pending_approval' || resultMeta?.approvalRequired === true;
};

export const hasPersistedPendingApproval = ({
  authoritativeConversation,
  authoritativeHydratedAt,
  fallbackConversations,
}: {
  authoritativeConversation?: SessionConversation | null;
  authoritativeHydratedAt?: number | null;
  fallbackConversations: Array<SessionConversation | null | undefined>;
}): boolean => {
  // Once the exact session has completed an authoritative hydration, pausedAction is the
  // canonical approval snapshot. Historical tool records and pre-hydration component props are
  // timeline data, not current approval state, and must not resurrect a resolved approval.
  if (
    authoritativeConversation &&
    typeof authoritativeHydratedAt === 'number' &&
    Number.isFinite(authoritativeHydratedAt) &&
    authoritativeHydratedAt > 0
  ) {
    return (
      isNativeApprovalPausedAction(authoritativeConversation.pausedAction) &&
      authoritativeConversation.pausedAction.status === 'pending'
    );
  }

  return fallbackConversations.some(conversation => {
    if (!conversation) {
      return false;
    }
    return (
      (isNativeApprovalPausedAction(conversation.pausedAction) &&
        conversation.pausedAction.status === 'pending') ||
      conversation.sessionContext?.hasPendingApproval === true ||
      (conversation.toolExecutions ?? []).some(isPendingApprovalExecution)
    );
  });
};

export const isResolvedApprovalExecution = (execution: ToolExecutionRecord): boolean => {
  const executionStatus = normalizeApprovalStatus(execution.approvalStatus);
  const metadataStatus = normalizeApprovalStatus(
    typeof execution.metadata?.approvalStatus === 'string'
      ? execution.metadata.approvalStatus
      : undefined
  );
  return Boolean(
    (executionStatus && executionStatus !== 'pending') ||
    (metadataStatus && metadataStatus !== 'pending')
  );
};

const isExecuteToolsWrapper = (
  toolNameOrId: string | null | undefined,
  args: Record<string, unknown> | null | undefined,
  result?: unknown
): boolean => {
  const normalizedTool = normalizeToolIdentifier(toolNameOrId ?? '');
  const action = typeof args?.action === 'string' ? args.action.trim().toLowerCase() : '';
  const hasNestedTools = Array.isArray(args?.calls) || Array.isArray(args?.tools);
  const resultRecord =
    result && typeof result === 'object' ? (result as Record<string, unknown>) : null;
  const resultMeta =
    resultRecord?._meta && typeof resultRecord._meta === 'object'
      ? (resultRecord._meta as Record<string, unknown>)
      : null;
  const resultMetaResult =
    resultMeta?.result && typeof resultMeta.result === 'object'
      ? (resultMeta.result as Record<string, unknown>)
      : null;
  const hasResultChildren =
    (Array.isArray(resultMetaResult?.childTools) && resultMetaResult.childTools.length > 0) ||
    (Array.isArray(resultRecord?.childTools) && resultRecord.childTools.length > 0) ||
    (Array.isArray(resultRecord?.results) && resultRecord.results.length > 0);
  if (
    normalizedTool === 'system_execute_tools_internal' ||
    normalizedTool === 'p1_system_execute_tools'
  ) {
    return action === 'execute_tools' || hasNestedTools || hasResultChildren;
  }
  if (normalizedTool === 'p1_system' || normalizedTool.startsWith('p1_system_')) {
    const suffixAction = normalizedTool.startsWith('p1_system_')
      ? normalizedTool.slice('p1_system_'.length)
      : '';
    const effectiveAction = action || suffixAction;
    return (
      effectiveAction === 'execute_tools' ||
      (effectiveAction.length === 0 && (hasNestedTools || hasResultChildren))
    );
  }
  return false;
};

export const isExecuteToolsPendingApproval = (
  pendingApproval: SessionPausedAction | null | undefined
): boolean => {
  if (!pendingApproval?.tool) {
    return false;
  }
  const presentationResolvedToolId =
    typeof pendingApproval.tool.presentation?.resolvedToolId === 'string' &&
    pendingApproval.tool.presentation.resolvedToolId.trim().length > 0
      ? pendingApproval.tool.presentation.resolvedToolId.trim()
      : null;
  const args =
    pendingApproval.tool.arguments && typeof pendingApproval.tool.arguments === 'object'
      ? (pendingApproval.tool.arguments as Record<string, unknown>)
      : null;
  return isExecuteToolsWrapper(presentationResolvedToolId ?? pendingApproval.tool.name, args);
};

export const isExecuteToolsPendingExecution = (execution: ToolExecutionRecord): boolean => {
  const args =
    execution.arguments && typeof execution.arguments === 'object'
      ? (execution.arguments as Record<string, unknown>)
      : null;
  const toolNameOrId =
    typeof execution.toolId === 'string'
      ? execution.toolId
      : typeof execution.toolName === 'string'
        ? execution.toolName
        : null;
  return isExecuteToolsWrapper(toolNameOrId, args, execution.result);
};

export const resolveExecuteToolsParentExecutionId = (
  metadata: Record<string, unknown> | null | undefined
): string | null => {
  if (!metadata || typeof metadata !== 'object') {
    return null;
  }
  const directParentId =
    typeof metadata.executeToolsParentExecutionId === 'string'
      ? metadata.executeToolsParentExecutionId.trim()
      : '';
  if (directParentId.length > 0) {
    return directParentId;
  }
  const fallbackParentId =
    typeof metadata.parentExecutionId === 'string' ? metadata.parentExecutionId.trim() : '';
  return fallbackParentId.length > 0 ? fallbackParentId : null;
};

const buildExecuteToolsPendingArguments = (
  execution: ToolExecutionRecord,
  toolName: string | null | undefined
): Record<string, any> => {
  const baseArgs =
    execution.arguments && typeof execution.arguments === 'object'
      ? ({ ...(execution.arguments as Record<string, any>) } as Record<string, any>)
      : {};
  if (!isExecuteToolsWrapper(toolName, baseArgs, execution.result)) {
    return baseArgs;
  }

  const resultRecord =
    execution.result && typeof execution.result === 'object'
      ? (execution.result as Record<string, unknown>)
      : null;
  const resultMeta =
    resultRecord?._meta && typeof resultRecord._meta === 'object'
      ? (resultRecord._meta as Record<string, unknown>)
      : null;
  const resultMetaResult =
    resultMeta?.result && typeof resultMeta.result === 'object'
      ? (resultMeta.result as Record<string, unknown>)
      : null;
  const childToolsSource = Array.isArray(resultMetaResult?.childTools)
    ? resultMetaResult.childTools
    : Array.isArray(resultRecord?.childTools)
      ? resultRecord.childTools
      : [];
  if (childToolsSource.length === 0) {
    return baseArgs;
  }

  const resultChildren = childToolsSource
    .map(entry => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return null;
      }
      const record = entry as Record<string, unknown>;
      const childToolName =
        typeof record.toolName === 'string' && record.toolName.trim().length > 0
          ? record.toolName.trim()
          : typeof record.name === 'string' && record.name.trim().length > 0
            ? record.name.trim()
            : null;
      if (!childToolName) {
        return null;
      }
      const childToolExecutionId =
        typeof record.toolExecutionId === 'string' && record.toolExecutionId.trim().length > 0
          ? record.toolExecutionId.trim()
          : typeof record.callId === 'string' && record.callId.trim().length > 0
            ? record.callId.trim()
            : null;
      return {
        toolName: childToolName,
        toolExecutionId: childToolExecutionId,
        displayName:
          typeof record.displayName === 'string' && record.displayName.trim().length > 0
            ? record.displayName.trim()
            : null,
        resolvedToolId:
          typeof record.resolvedToolId === 'string' && record.resolvedToolId.trim().length > 0
            ? record.resolvedToolId.trim()
            : null,
        actionLabel:
          typeof record.actionLabel === 'string' && record.actionLabel.trim().length > 0
            ? record.actionLabel.trim()
            : null,
        appIcon:
          typeof record.appIcon === 'string' && record.appIcon.trim().length > 0
            ? record.appIcon.trim()
            : null,
        appId:
          typeof record.appId === 'string' && record.appId.trim().length > 0
            ? record.appId.trim()
            : null,
        approvalRequest:
          typeof record.x_aglit_ai_approval_request === 'string' &&
          record.x_aglit_ai_approval_request.trim().length > 0
            ? record.x_aglit_ai_approval_request.trim()
            : null,
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  if (resultChildren.length === 0) {
    return baseArgs;
  }

  const existingCalls = Array.isArray(baseArgs.calls)
    ? [...(baseArgs.calls as Array<Record<string, unknown>>)]
    : Array.isArray(baseArgs.tools)
      ? [...(baseArgs.tools as Array<Record<string, unknown>>)]
      : [];
  const mergedCount = Math.max(existingCalls.length, resultChildren.length);
  const mergedCalls = Array.from({ length: mergedCount }, (_, index) => {
    const child = resultChildren[index] ?? null;
    const existing =
      existingCalls[index] && typeof existingCalls[index] === 'object'
        ? { ...(existingCalls[index] as Record<string, unknown>) }
        : {};
    const existingArgs =
      existing.arguments && typeof existing.arguments === 'object'
        ? { ...(existing.arguments as Record<string, unknown>) }
        : existing.parameters && typeof existing.parameters === 'object'
          ? { ...(existing.parameters as Record<string, unknown>) }
          : {};

    const hasTopLevelApproval =
      typeof existing.x_aglit_ai_approval_request === 'string' &&
      existing.x_aglit_ai_approval_request.trim().length > 0;
    const hasArgumentsApproval =
      typeof existingArgs.x_aglit_ai_approval_request === 'string' &&
      existingArgs.x_aglit_ai_approval_request.trim().length > 0;

    if (!child) {
      return {
        ...existing,
        arguments: existingArgs,
      };
    }

    return {
      ...existing,
      name:
        (typeof existing.name === 'string' && existing.name.trim().length > 0
          ? existing.name.trim()
          : typeof existing.toolName === 'string' && existing.toolName.trim().length > 0
            ? existing.toolName.trim()
            : child.toolName) ?? child.toolName,
      ...(child.toolExecutionId &&
      !(typeof existing.callId === 'string' && existing.callId.trim().length > 0)
        ? { callId: child.toolExecutionId }
        : {}),
      ...(child.displayName &&
      !(typeof existing.displayName === 'string' && existing.displayName.trim().length > 0)
        ? { displayName: child.displayName }
        : {}),
      ...(child.resolvedToolId &&
      !(typeof existing.resolvedToolId === 'string' && existing.resolvedToolId.trim().length > 0)
        ? { resolvedToolId: child.resolvedToolId }
        : {}),
      ...(child.actionLabel &&
      !(typeof existing.actionLabel === 'string' && existing.actionLabel.trim().length > 0)
        ? { actionLabel: child.actionLabel }
        : {}),
      ...(child.appIcon &&
      !(typeof existing.appIcon === 'string' && existing.appIcon.trim().length > 0)
        ? { appIcon: child.appIcon }
        : {}),
      ...(child.appId && !(typeof existing.appId === 'string' && existing.appId.trim().length > 0)
        ? { appId: child.appId }
        : {}),
      ...(child.approvalRequest && !hasTopLevelApproval && !hasArgumentsApproval
        ? { x_aglit_ai_approval_request: child.approvalRequest }
        : {}),
      arguments: existingArgs,
    };
  });

  const nextArgs: Record<string, any> = {
    ...baseArgs,
    action:
      typeof baseArgs.action === 'string' && baseArgs.action.trim().length > 0
        ? baseArgs.action
        : 'execute_tools',
    calls: mergedCalls,
  };
  delete nextArgs.tools;
  return nextArgs;
};

export const buildPausedActionFromPendingExecution = ({
  execution,
  employeeId,
  sessionId,
}: {
  execution: ToolExecutionRecord;
  employeeId: string;
  sessionId: string;
}): SessionPausedAction | null => {
  if (!execution.id || !isPendingApprovalExecution(execution)) {
    return null;
  }

  const metadata = (execution.metadata ?? {}) as Record<string, unknown>;
  const rawPresentation = execution.presentation;
  const resolvedToolId =
    (typeof rawPresentation?.resolvedToolId === 'string' &&
    rawPresentation.resolvedToolId.trim().length > 0
      ? rawPresentation.resolvedToolId.trim()
      : null) ??
    (typeof metadata.resolvedToolId === 'string' && metadata.resolvedToolId.trim().length > 0
      ? metadata.resolvedToolId.trim()
      : null) ??
    (typeof execution.toolId === 'string' && execution.toolId.trim().length > 0
      ? execution.toolId.trim()
      : null) ??
    (typeof execution.toolName === 'string' && execution.toolName.trim().length > 0
      ? execution.toolName.trim()
      : null) ??
    'tool';
  const displayName =
    (typeof rawPresentation?.displayName === 'string' &&
    rawPresentation.displayName.trim().length > 0
      ? rawPresentation.displayName.trim()
      : null) ??
    (typeof metadata.displayName === 'string' && metadata.displayName.trim().length > 0
      ? metadata.displayName.trim()
      : null) ??
    (typeof execution.displayName === 'string' && execution.displayName.trim().length > 0
      ? execution.displayName.trim()
      : null) ??
    resolvedToolId;
  const executionPresentation = createToolPresentation({
    toolName: execution.toolName,
    resolvedToolId,
    displayName,
    actionLabel:
      typeof rawPresentation?.actionLabel === 'string'
        ? rawPresentation.actionLabel
        : typeof metadata.actionLabel === 'string'
          ? metadata.actionLabel
          : undefined,
    appIcon:
      typeof rawPresentation?.appIcon === 'string'
        ? rawPresentation.appIcon
        : typeof metadata.appIcon === 'string'
          ? metadata.appIcon
          : undefined,
    appId:
      typeof rawPresentation?.appId === 'string'
        ? rawPresentation.appId
        : typeof metadata.appId === 'string'
          ? metadata.appId
          : undefined,
  });
  const message =
    typeof execution.result === 'string' && execution.result.trim().length > 0
      ? execution.result.trim()
      : undefined;
  const toolName =
    typeof execution.toolName === 'string' && execution.toolName.trim().length > 0
      ? execution.toolName.trim()
      : resolvedToolId || 'tool';
  const pendingArguments = buildExecuteToolsPendingArguments(execution, toolName);
  const approvalRequest =
    typeof pendingArguments?.x_aglit_ai_approval_request === 'string'
      ? pendingArguments.x_aglit_ai_approval_request
      : undefined;

  return {
    id: execution.id,
    type: 'tool',
    status: 'pending',
    createdAt: ensureDate(execution.timestamp),
    employeeId,
    sessionId,
    tool: {
      name: toolName,
      presentation: executionPresentation,
      arguments: pendingArguments,
      metadata: {
        ...metadata,
        resolvedToolId,
      },
    },
    streamId:
      typeof metadata.streamId === 'string' && metadata.streamId.trim().length > 0
        ? metadata.streamId.trim()
        : undefined,
    appId:
      executionPresentation.appId ??
      (typeof metadata.appId === 'string' ? metadata.appId : undefined),
    appName: typeof metadata.appName === 'string' ? metadata.appName : undefined,
    windowId: typeof metadata.windowId === 'string' ? metadata.windowId : undefined,
    tabId:
      typeof metadata.tabId === 'string'
        ? metadata.tabId
        : typeof metadata.tabId === 'number' && Number.isFinite(metadata.tabId)
          ? String(Math.trunc(metadata.tabId))
          : undefined,
    tabName: typeof metadata.tabName === 'string' ? metadata.tabName : undefined,
    windowName: typeof metadata.windowName === 'string' ? metadata.windowName : undefined,
    appIcon:
      executionPresentation.appIcon ??
      (typeof metadata.appIcon === 'string' ? metadata.appIcon : undefined),
    message,
    approvalRequest,
  };
};

export const sanitizeBugReportPayload = (value: unknown): SessionBugReport[] | undefined => {
  const result = sanitizeBugReports(value, { required: false });
  if (result.error) {
    console.warn('[ChatDialogController] Ignoring malformed bug payload:', result.error);
    return undefined;
  }
  return result.bugs;
};

const extractCanonicalToolName = (execution: ToolExecutionRecord): string => {
  const resolvedId =
    typeof execution.presentation?.resolvedToolId === 'string'
      ? execution.presentation.resolvedToolId.trim()
      : '';
  const rawName = typeof execution.toolName === 'string' ? execution.toolName.trim() : '';
  const source = resolvedId || rawName;
  if (!source) {
    return '';
  }
  const parts = source.split('__');
  const candidate = parts[parts.length - 1] || source;
  return candidate.toLowerCase();
};

const getTimestampBucketSeconds = (execution: ToolExecutionRecord): number => {
  const date =
    execution.timestamp instanceof Date
      ? execution.timestamp
      : new Date(execution.timestamp ?? Date.now());
  const time = date.getTime();
  if (Number.isNaN(time)) {
    return Math.floor(Date.now() / 1000);
  }
  return Math.floor(time / 1000);
};

const getCanonicalToolKey = (
  execution: ToolExecutionRecord
): { key: string; canonical: string; timestampSeconds: number } => {
  const canonicalName = extractCanonicalToolName(execution);
  const timestampSeconds = getTimestampBucketSeconds(execution);
  const executionId = typeof execution.id === 'string' ? execution.id.trim() : '';
  if (executionId) {
    return { key: `id:${executionId}`, canonical: canonicalName, timestampSeconds };
  }

  if (canonicalName) {
    return {
      key: `${canonicalName}|${timestampSeconds}`,
      canonical: canonicalName,
      timestampSeconds,
    };
  }

  const idCandidate = typeof execution.id === 'string' ? execution.id.trim().toLowerCase() : '';
  const fallback = idCandidate || 'unknown';
  return {
    key: `${fallback}|${timestampSeconds}`,
    canonical: fallback,
    timestampSeconds,
  };
};

const pickPreferredExecution = (
  existing: ToolExecutionRecord,
  candidate: ToolExecutionRecord
): ToolExecutionRecord => {
  const existingHasResult = hasMeaningfulResult(existing);
  const candidateHasResult = hasMeaningfulResult(candidate);
  if (existingHasResult !== candidateHasResult) {
    return candidateHasResult ? candidate : existing;
  }

  // Lightweight history can enrich the same completed execution from its audit
  // artifact. A replayed text-only receipt must not discard that presentation.
  if (existingHasResult && candidateHasResult && !existing.isError && !candidate.isError) {
    const existingAssignment = Boolean(existing.metadata?.employeeTask || existing.metadata?.taskMessage);
    const candidateAssignment = Boolean(candidate.metadata?.employeeTask || candidate.metadata?.taskMessage);
    if (existingAssignment !== candidateAssignment)
      return candidateAssignment ? candidate : existing;
  }

  const existingIsMcp = isMcpToolExecution(existing);
  const candidateIsMcp = isMcpToolExecution(candidate);
  if (existingIsMcp !== candidateIsMcp) {
    return candidateIsMcp ? existing : candidate;
  }

  const existingCompleted = existing.approvalStatus && existing.approvalStatus !== 'pending';
  const candidateCompleted = candidate.approvalStatus && candidate.approvalStatus !== 'pending';
  if (existingCompleted !== candidateCompleted) {
    return candidateCompleted ? candidate : existing;
  }

  const candidateIsPlaceholder = isPlaceholderResult(candidate.result);
  const existingIsPlaceholder = isPlaceholderResult(existing.result);
  if (existingIsPlaceholder !== candidateIsPlaceholder) {
    return candidateIsPlaceholder ? existing : candidate;
  }

  const existingIsPending = existing.approvalStatus === 'pending';
  const candidateIsPending = candidate.approvalStatus === 'pending';
  if (existingIsPending !== candidateIsPending) {
    return candidateIsPending ? existing : candidate;
  }

  return candidate;
};

export const dedupeToolExecutions = (
  executions: ToolExecutionRecord[] | undefined,
  _provider?: string
): ToolExecutionRecord[] => {
  if (!executions || executions.length === 0) {
    return [];
  }

  const keyIndexMap = new Map<string, number>();
  const canonicalMap = new Map<
    string,
    { index: number; timestampSeconds: number; isMcp: boolean }
  >();
  const keepIndices = new Set<number>();

  executions.forEach((execution, index) => {
    const { key, canonical, timestampSeconds } = getCanonicalToolKey(execution);
    const isMcp = isMcpToolExecution(execution);

    if (isMcp && !execution.id?.trim()) {
      const existingCanonical = canonicalMap.get(canonical);
      if (existingCanonical && !existingCanonical.isMcp) {
        const diff = Math.abs(timestampSeconds - existingCanonical.timestampSeconds);
        if (diff <= 3) {
          return;
        }
      }
    }

    const existingIndex = keyIndexMap.get(key);
    if (existingIndex === undefined) {
      keyIndexMap.set(key, index);
      keepIndices.add(index);
      canonicalMap.set(canonical, { index, timestampSeconds, isMcp });
      return;
    }

    const preferred = pickPreferredExecution(executions[existingIndex], execution);
    if (preferred === execution) {
      keepIndices.delete(existingIndex);
      keepIndices.add(index);
      keyIndexMap.set(key, index);
      canonicalMap.set(canonical, {
        index,
        timestampSeconds,
        isMcp: isMcpToolExecution(preferred),
      });
    }
  });

  return executions
    .filter((_, index) => keepIndices.has(index))
    .map(execution => sanitizeExecutionResult(execution));
};

export const dedupeSessionToolExecutions = (session: SessionConversation): SessionConversation => {
  const originalExecutions = session.toolExecutions ?? [];
  const deduped = dedupeToolExecutions(
    originalExecutions,
    session.sessionContext?.providerSettings?.chatProvider ?? 'unknown'
  );
  if (
    deduped.length === originalExecutions.length &&
    deduped.every((execution, index) => execution === originalExecutions[index])
  ) {
    return session;
  }

  return {
    ...session,
    toolExecutions: deduped,
  };
};
