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

/** Portable defaults emitted by runtimes when a target app/favicon is unavailable. */
export const COMPUTER_TOOL_ICONS = Object.fromEntries(Object.entries({
  browser: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a17 17 0 0 1 0 18 17 17 0 0 1 0-18Z"/>',
  desktop: '<rect x="3" y="3" width="18" height="13" rx="2"/><path d="M8 21h8m-4-5v5"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3m6 0h4"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/>',
}).map(([kind, paths]) => [kind, 'data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#171717" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + paths + '</svg>'
)])) as Record<'browser' | 'desktop' | 'terminal' | 'file', string>;
