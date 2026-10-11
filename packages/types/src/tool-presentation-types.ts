import type { ToolPresentation } from './session-chat-types';

const normalizeOptionalString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export const createToolPresentation = (params: {
  toolName?: unknown;
  resolvedToolId?: unknown;
  displayName?: unknown;
  actionLabel?: unknown;
  appIcon?: unknown;
  appId?: unknown;
  previewKind?: unknown;
}): ToolPresentation => {
  const resolvedToolId =
    normalizeOptionalString(params.resolvedToolId) ??
    normalizeOptionalString(params.toolName) ??
    'tool';
  const displayName = normalizeOptionalString(params.displayName) ?? resolvedToolId;
  return {
    resolvedToolId,
    displayName,
    ...(params.previewKind === 'live_stream' ? { previewKind: params.previewKind } : {}),
    actionLabel: normalizeOptionalString(params.actionLabel),
    appIcon: normalizeOptionalString(params.appIcon),
    appId: normalizeOptionalString(params.appId),
  };
};

export const mergeToolPresentation = (
  current: ToolPresentation | null | undefined,
  updates: Partial<ToolPresentation>
): ToolPresentation => {
  const base = current ?? createToolPresentation({});
  return createToolPresentation({
    toolName: updates.resolvedToolId ?? base.resolvedToolId,
    resolvedToolId: updates.resolvedToolId ?? base.resolvedToolId,
    displayName: updates.displayName ?? base.displayName,
    actionLabel: updates.actionLabel ?? base.actionLabel,
    appIcon: updates.appIcon ?? base.appIcon,
    appId: updates.appId ?? base.appId,
    previewKind: updates.previewKind ?? base.previewKind,
  });
};
