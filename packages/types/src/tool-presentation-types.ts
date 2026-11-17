import type { ToolPresentation } from './session-chat-types';

const normalizeOptionalString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

// Identifiers remain available in resolvedToolId; visible names are prose.
const readableToolDisplayName = (value: string): string => {
  const known: Record<string, string> = {
    p1_computer_use: 'Desktop', p1_codex_computer: 'Desktop',
    p1_browser_use: 'Browser', p1_codex_browser: 'Browser',
    get_app_state: 'Inspect app state', getUserTabs: 'List browser tabs',
    executeCdp: 'Run browser command', createTab: 'Open browser tab',
    get_goal: 'Looking for existing goal',
  };
  if (known[value]) return known[value];
  if (!value.includes('_') && !/^[a-z][a-zA-Z0-9]*[A-Z]/.test(value))
    return /^[a-z]+$/.test(value) ? value.charAt(0).toUpperCase() + value.slice(1) : value;
  const words = value.replace(/^p\d+_/, '').replace(/^mcp__/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/_+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/\b(api|mcp|ssh|url|id|vm|js|pdf|cdp|dom)\b/gi, word => word.toUpperCase());
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Tool';
};

export const createToolPresentation = (params: {
  toolName?: unknown;
  resolvedToolId?: unknown;
  displayName?: unknown;
  actionLabel?: unknown;
  appIcon?: unknown;
  appId?: unknown;
  previewKind?: unknown;
  nativeToolName?: unknown;
}): ToolPresentation => {
  const resolvedToolId =
    normalizeOptionalString(params.resolvedToolId) ??
    normalizeOptionalString(params.toolName) ??
    'tool';
  const displayName = readableToolDisplayName(normalizeOptionalString(params.displayName) ?? resolvedToolId);
  return {
    resolvedToolId,
    displayName,
    ...(params.previewKind === 'live_stream' ? { previewKind: params.previewKind } : {}),
    actionLabel: normalizeOptionalString(params.actionLabel),
    appIcon: resolveToolPresentationAppIcon({ ...params, resolvedToolId }),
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

/** App icons shared by tool approvals, activity pills and streams. */
export const COMPUTER_APP_ICONS = {
  terminal: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz48cGF0aCBkPSJNMTYgMjJsMTIgMTAtMTIgMTAiIHN0cm9rZT0iI0E1QjRGQyIgc3Ryb2tlLXdpZHRoPSI0IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiLz48cGF0aCBkPSJNMzIgNDRoMTYiIHN0cm9rZT0iI0E1QjRGQyIgc3Ryb2tlLXdpZHRoPSI0IiBzdHJva2UtbGluZWNhcD0icm91bmQiLz48L3N2Zz4K',
  chrome: 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#ea4335" d="M12 12 3.34 7A10 10 0 0 1 22 12Z"/><path fill="#fbbc05" d="M12 12h10A10 10 0 0 1 7 20.66Z"/><path fill="#34a853" d="m12 12-5 8.66A10 10 0 0 1 3.34 7Z"/><circle cx="12" cy="12" r="5" fill="white"/><circle cx="12" cy="12" r="4" fill="#4285f4"/></svg>'),
  safari: 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#e5e7eb"/><circle cx="12" cy="12" r="9.5" fill="#0aa6ed"/><path stroke="white" stroke-width=".7" d="M12 3v2m0 14v2M3 12h2m14 0h2M5.64 5.64l1.42 1.42m9.88 9.88 1.42 1.42M5.64 18.36l1.42-1.42m9.88-9.88 1.42-1.42"/><path fill="#ff3b30" d="m17.5 6.5-3.8 7.2-3.4-3.4Z"/><path fill="white" d="m6.5 17.5 3.8-7.2 3.4 3.4Z"/></svg>'),
  apple: 'https://cdn.simpleicons.org/apple',
  windows: 'https://api.iconify.design/logos/microsoft-windows-icon.svg',
} as const;

/** Portable defaults emitted by runtimes when a target app/favicon is unavailable. */
export const COMPUTER_TOOL_ICONS = Object.fromEntries(Object.entries({
  browser: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a17 17 0 0 1 0 18 17 17 0 0 1 0-18Z"/>',
  desktop: '<rect x="3" y="3" width="18" height="13" rx="2"/><path d="M8 21h8m-4-5v5"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3m6 0h4"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/>',
}).map(([kind, paths]) => [kind, 'data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#171717" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + paths + '</svg>'
)])) as Record<'browser' | 'desktop' | 'terminal' | 'file', string>;

/** Portable compatibility for audited runtime identities, never display labels or page text. */
export const resolveToolPresentationAppIcon = (params: {
  appIcon?: unknown;
  appId?: unknown;
  resolvedToolId?: unknown;
  nativeToolName?: unknown;
}): string | null => {
  const appId = normalizeOptionalString(params.appId)?.toLowerCase();
  const tool = normalizeOptionalString(params.nativeToolName) ?? normalizeOptionalString(params.resolvedToolId);
  // A known Chrome browser identity cannot be replaced by the visited page's favicon.
  if (['chrome', 'com.google.chrome', 'chrome.exe'].includes(appId ?? '') || ['p1_browser_use', 'p1_codex_browser'].includes(tool ?? '')) return COMPUTER_APP_ICONS.chrome;
  const supplied = normalizeOptionalString(params.appIcon);
  if (supplied) return supplied;
  if (['safari', 'com.apple.safari'].includes(appId ?? '')) return COMPUTER_APP_ICONS.safari;
  if (['terminal', 'com.apple.terminal', 'com.microsoft.windowsterminal'].includes(appId ?? '')) return COMPUTER_APP_ICONS.terminal;
  if (['exec_command', 'write_stdin', 'Bash', 'bash', 'shell_command', 'shell', 'p1_terminal'].includes(tool ?? '')) return COMPUTER_APP_ICONS.terminal;
  return null;
};
