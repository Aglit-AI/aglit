import type { SessionPausedAction, ToolExecutionRecord } from '@aglit-ai/types';
import { deriveToolIcon, getToolSchema } from '@aglit-ai/types';

import { normalizeToolIdentifier } from '../toolIdentifiers';

export const isTodoToolName = (toolName?: string | null): boolean => {
  const normalized = normalizeToolIdentifier(toolName);
  if (!normalized) {
    return false;
  }
  return (
    normalized === 'p1_todo' ||
    normalized.startsWith('p1_todo_') ||
    normalized === 'p1_system_add_todos' ||
    normalized === 'p1_system_view_todos' ||
    normalized === 'p1_system_mark_todo_done'
  );
};

export const isTaskToolName = (toolName?: string | null): boolean => {
  const normalized = normalizeToolIdentifier(toolName);
  if (!normalized) {
    return false;
  }
  return normalized === 'p1_task' || normalized.startsWith('p1_task_');
};

const resolveLegacyTodoActionLabel = (toolName?: string | null): string | null => {
  const normalized = normalizeToolIdentifier(toolName);
  if (!normalized) {
    return null;
  }
  if (normalized === 'p1_system_add_todos') {
    return 'Add Todos';
  }
  if (normalized === 'p1_system_view_todos') {
    return 'View Todos';
  }
  if (normalized === 'p1_system_mark_todo_done') {
    return 'Mark Todo Done';
  }
  return null;
};

/**
 * Convert snake_case or camelCase action names to Title Case labels
 * e.g., "execute_command" -> "Execute Command", "image_analyze" -> "Image Analyze"
 */
const formatOperationLabel = (operation: string): string => {
  const normalizedOperation = operation.trim().toLowerCase();
  if (normalizedOperation === 'get_recent_photos') {
    return 'View Recent Photos';
  }
  if (
    normalizedOperation === 'get_random_photos_thumbnails' ||
    normalizedOperation === 'get_random_photos'
  ) {
    return 'View Random Photos';
  }
  if (normalizedOperation === 'get_home_background_history') {
    return 'Get Home Backgrounds';
  }

  return operation
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(' ')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
};

const formatCustomToolName = (toolName: string): string => {
  const withoutPrefix = toolName.replace(/^custom_/, '');
  const rawWords = withoutPrefix.split('_').filter(Boolean);
  const words = rawWords.filter(
    (word, index) =>
      !(index === 0 && (word.toLowerCase() === 'web' || word.toLowerCase() === 'app'))
  );
  const normalizedWords = words.length > 0 ? words : rawWords;

  return normalizedWords
    .map(word => {
      if (word.length <= 3) {
        return word.toUpperCase();
      }
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');
};

const normalizeDisplayName = (
  value: string | null,
  customToolName: string | null
): string | null => {
  if (!value) {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (customToolName && trimmed.toLowerCase() === 'custom tool') {
    return customToolName;
  }
  return trimmed;
};

const resolveCustomToolDisplayName = (
  execution: ToolExecutionRecord | null | undefined,
  pendingApproval?: SessionPausedAction | null
): string | null => {
  const executionArgs = execution?.arguments as Record<string, unknown> | undefined;
  if (
    execution?.toolName === 'p1_custom' &&
    executionArgs &&
    typeof executionArgs.x_aglit_tool_name === 'string' &&
    executionArgs.x_aglit_tool_name.trim().length > 0
  ) {
    return formatCustomToolName(executionArgs.x_aglit_tool_name.trim());
  }
  const pendingArgs = pendingApproval?.tool?.arguments as Record<string, unknown> | undefined;
  if (
    pendingApproval?.tool?.name === 'p1_custom' &&
    pendingArgs &&
    typeof pendingArgs.x_aglit_tool_name === 'string' &&
    pendingArgs.x_aglit_tool_name.trim().length > 0
  ) {
    return formatCustomToolName(pendingArgs.x_aglit_tool_name.trim());
  }
  return null;
};

/**
 * Extract the operation/action label from tool execution args.
 * Common parameter names: action, operation, mode, command
 *
 * Special handling for p1_custom gateway tool:
 * - When action is "invoke", look at payload.action for the actual custom tool action
 */
export const resolveToolOperationLabel = (execution: ToolExecutionRecord): string | null => {
  const metadata = execution.metadata as Record<string, unknown> | undefined;
  const metadataActionLabel =
    typeof metadata?.actionLabel === 'string' ? metadata.actionLabel.trim() : '';
  if (metadataActionLabel.length > 0) {
    return metadataActionLabel;
  }

  const executionMeta = (execution as ToolExecutionRecord & { _meta?: Record<string, unknown> })
    ._meta;
  const executionMetaActionLabel =
    executionMeta && typeof executionMeta.actionLabel === 'string'
      ? executionMeta.actionLabel.trim()
      : '';
  if (executionMetaActionLabel.length > 0) {
    return executionMetaActionLabel;
  }

  const resultMeta =
    execution.result &&
    typeof execution.result === 'object' &&
    (execution.result as Record<string, unknown>)?._meta;
  const resultMetaActionLabel =
    resultMeta && typeof (resultMeta as Record<string, unknown>).actionLabel === 'string'
      ? String((resultMeta as Record<string, unknown>).actionLabel).trim()
      : '';
  if (resultMetaActionLabel.length > 0) {
    return resultMetaActionLabel;
  }

  const args = execution.arguments as Record<string, unknown> | undefined;
  const legacyTodoLabel = resolveLegacyTodoActionLabel(execution.toolName);
  if (legacyTodoLabel) {
    return legacyTodoLabel;
  }
  if (!args || typeof args !== 'object') {
    return null;
  }

  // Special handling for p1_custom tool with invoke action
  // The actual operation is in payload.action, not the top-level action
  if (
    execution.toolName === 'p1_custom' &&
    args.action === 'invoke' &&
    args.payload &&
    typeof args.payload === 'object'
  ) {
    const payload = args.payload as Record<string, unknown>;
    const payloadAction = payload.action ?? payload.operation ?? payload.mode ?? payload.command;
    if (typeof payloadAction === 'string' && payloadAction.trim().length > 0) {
      return formatOperationLabel(payloadAction.trim());
    }
    // If no action in payload, don't show "Invoke" as that's not meaningful
    return null;
  }

  // Check common operation parameter names
  const operationValue = args.action ?? args.operation ?? args.mode ?? args.command ?? null;

  if (typeof operationValue === 'string' && operationValue.trim().length > 0) {
    return formatOperationLabel(operationValue.trim());
  }

  return null;
};

const shouldPreferCoreToolGlyph = (toolName?: string | null): boolean =>
  isTodoToolName(toolName) || isTaskToolName(toolName);

const extractAppIcon = (record?: Record<string, unknown> | null): string | null => {
  if (!record) {
    return null;
  }
  const rawIcon = record.appIcon;
  if (typeof rawIcon === 'string') {
    const trimmed = rawIcon.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return null;
};

const extractString = (
  record: Record<string, unknown> | null | undefined,
  key: string
): string | null => {
  if (!record) {
    return null;
  }
  const rawValue = record[key];
  if (typeof rawValue !== 'string') {
    return null;
  }
  const trimmed = rawValue.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const WEBSITE_VALUE_KEYS = ['url', 'website', 'domain', 'currentUrl', 'href'] as const;
const WEBSITE_NAME_OVERRIDES: Array<{ suffix: string; label: string }> = [
  { suffix: 'chatgpt.com', label: 'ChatGPT' },
  { suffix: 'openai.com', label: 'OpenAI' },
  { suffix: 'gemini.google.com', label: 'Gemini' },
  { suffix: 'google.com', label: 'Google' },
  { suffix: 'github.com', label: 'GitHub' },
  { suffix: 'youtube.com', label: 'YouTube' },
  { suffix: 'linkedin.com', label: 'LinkedIn' },
  { suffix: 'doordash.com', label: 'DoorDash' },
  { suffix: 'x.com', label: 'X' },
  { suffix: 'twitter.com', label: 'X' },
];
const WEBSITE_LABEL_HINTS: Array<{ match: string; label: string; domain: string }> = [
  { match: 'chatgpt', label: 'ChatGPT', domain: 'chatgpt.com' },
  { match: 'openai', label: 'OpenAI', domain: 'openai.com' },
  { match: 'gemini', label: 'Gemini', domain: 'gemini.google.com' },
  { match: 'grok', label: 'Grok', domain: 'grok.com' },
  { match: 'suno', label: 'Suno', domain: 'suno.com' },
  { match: 'github', label: 'GitHub', domain: 'github.com' },
  { match: 'youtube', label: 'YouTube', domain: 'youtube.com' },
  { match: 'linkedin', label: 'LinkedIn', domain: 'linkedin.com' },
  { match: 'doordash', label: 'DoorDash', domain: 'doordash.com' },
  { match: 'reddit', label: 'Reddit', domain: 'reddit.com' },
  { match: 'twitter', label: 'X', domain: 'x.com' },
  { match: 'x.com', label: 'X', domain: 'x.com' },
  { match: 'yahoo', label: 'Yahoo', domain: 'yahoo.com' },
];
const WEBSITE_HINT_KEYS = [
  'windowName',
  'tabName',
  'streamLabel',
  'title',
  'websiteName',
  'siteName',
  'appName',
  'approvalRequest',
  'x_aglit_ai_approval_request',
  'x_aglit_ai_tool_reason',
  'message',
  'website',
  'url',
  'currentUrl',
  'href',
  'domain',
] as const;

type WebsiteHint = {
  label: string;
  domain: string | null;
};

const isWebsiteBackedToolId = (value?: string | null): boolean => {
  if (!value || typeof value !== 'string') {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return (
    normalized === 'browser' ||
    normalized.startsWith('browser_') ||
    normalized === 'p1_browser' ||
    normalized.startsWith('p1_browser_') ||
    normalized.startsWith('custom_web_')
  );
};

const isBrowserGatewayToolId = (value?: string | null): boolean => {
  if (!value || typeof value !== 'string') {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return (
    normalized === 'browser' ||
    normalized.startsWith('browser_') ||
    normalized === 'p1_browser' ||
    normalized.startsWith('p1_browser_')
  );
};

const isCanonicalBrowserGatewayToolId = (value?: string | null): boolean => {
  if (!value || typeof value !== 'string') {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return normalized === 'p1_browser' || normalized.startsWith('p1_browser_');
};

const extractHostFromWebsiteValue = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const hasScheme = /^[a-z]+:\/\//i.test(trimmed);
  const looksLikeBareDomain =
    /^localhost(?::\d+)?(?:\/.*)?$/i.test(trimmed) ||
    /^([a-z0-9-]+\.)+[a-z0-9-]+(?::\d+)?(?:\/.*)?$/i.test(trimmed);
  const looksLikeWebsite = hasScheme || looksLikeBareDomain;
  if (!looksLikeWebsite) {
    return null;
  }
  if (/^(about|chrome|edge|safari|moz-extension|extension|file|data|blob):/i.test(trimmed)) {
    return null;
  }
  const withScheme = /^[a-z]+:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(withScheme);
    const host = url.hostname.trim().toLowerCase();
    if (!host) {
      return null;
    }
    const isIpv4 = /^(\d{1,3}\.){3}\d{1,3}$/.test(host);
    const isIpv6 = host.includes(':');
    const isLocalhost = host === 'localhost';
    const hasDomainDot = host.includes('.');
    if (!hasDomainDot && !isLocalhost && !isIpv4 && !isIpv6) {
      return null;
    }
    if (hasDomainDot && !isIpv4 && !isIpv6 && !isLocalhost) {
      const hasAlphabeticChar = /[a-z]/i.test(host);
      if (!hasAlphabeticChar) {
        return null;
      }
    }
    return host;
  } catch {
    return null;
  }
};

const extractWebsiteHostFromRecord = (
  record: Record<string, unknown> | null | undefined
): string | null => {
  if (!record) {
    return null;
  }
  for (const key of WEBSITE_VALUE_KEYS) {
    const host = extractHostFromWebsiteValue(record[key]);
    if (host) {
      return host;
    }
  }
  return null;
};

const extractWebsiteHostFromUnknown = (
  value: unknown,
  visited: Set<object>,
  depth: number
): string | null => {
  if (depth > 5 || value == null) {
    return null;
  }
  if (typeof value === 'string') {
    return extractHostFromWebsiteValue(value);
  }
  if (typeof value !== 'object') {
    return null;
  }
  if (visited.has(value)) {
    return null;
  }
  visited.add(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      const host = extractWebsiteHostFromUnknown(item, visited, depth + 1);
      if (host) {
        return host;
      }
    }
    return null;
  }

  const record = value as Record<string, unknown>;
  const keyedHost = extractWebsiteHostFromRecord(record);
  if (keyedHost) {
    return keyedHost;
  }
  for (const nestedValue of Object.values(record)) {
    const host = extractWebsiteHostFromUnknown(nestedValue, visited, depth + 1);
    if (host) {
      return host;
    }
  }
  return null;
};

const collectWebsiteHosts = (
  execution: ToolExecutionRecord,
  pendingApproval?: SessionPausedAction | null
): string[] => {
  const hosts: string[] = [];
  const seen = new Set<string>();
  const pushHost = (host: string | null) => {
    if (!host || seen.has(host)) {
      return;
    }
    seen.add(host);
    hosts.push(host);
  };

  const args = execution.arguments as Record<string, unknown> | undefined;
  const metadata = execution.metadata as Record<string, unknown> | undefined;
  const executionContext = execution.toolExecutionContext as Record<string, unknown> | undefined;
  const payload =
    args?.payload && typeof args.payload === 'object'
      ? (args.payload as Record<string, unknown>)
      : undefined;
  const executionMeta =
    (execution as ToolExecutionRecord & { _meta?: Record<string, unknown> })._meta &&
    typeof (execution as ToolExecutionRecord & { _meta?: Record<string, unknown> })._meta ===
      'object'
      ? ((execution as ToolExecutionRecord & { _meta?: Record<string, unknown> })._meta as Record<
          string,
          unknown
        >)
      : null;
  const resultMeta =
    execution.result &&
    typeof execution.result === 'object' &&
    (execution.result as any)?._meta &&
    typeof (execution.result as any)._meta === 'object'
      ? ((execution.result as any)._meta as Record<string, unknown>)
      : null;
  const pendingArgs = pendingApproval?.tool?.arguments as Record<string, unknown> | undefined;
  const pendingPayload =
    pendingArgs?.payload && typeof pendingArgs.payload === 'object'
      ? (pendingArgs.payload as Record<string, unknown>)
      : undefined;
  const pendingToolRecord =
    pendingApproval?.tool && typeof pendingApproval.tool === 'object'
      ? (pendingApproval.tool as Record<string, unknown>)
      : undefined;
  const pendingToolMetadata =
    pendingToolRecord?.metadata && typeof pendingToolRecord.metadata === 'object'
      ? (pendingToolRecord.metadata as Record<string, unknown>)
      : undefined;
  const pendingToolMeta =
    pendingToolRecord?._meta && typeof pendingToolRecord._meta === 'object'
      ? (pendingToolRecord._meta as Record<string, unknown>)
      : undefined;
  const pendingApprovalMetadata =
    pendingApproval && typeof pendingApproval === 'object'
      ? ((pendingApproval as unknown as Record<string, unknown>).metadata as
          | Record<string, unknown>
          | undefined)
      : undefined;
  const pendingApprovalMeta =
    pendingApproval &&
    typeof pendingApproval === 'object' &&
    (pendingApproval as unknown as Record<string, unknown>)._meta &&
    typeof (pendingApproval as unknown as Record<string, unknown>)._meta === 'object'
      ? (((pendingApproval as unknown as Record<string, unknown>)._meta as Record<
          string,
          unknown
        >) ?? undefined)
      : undefined;

  for (const source of [
    args,
    payload,
    metadata,
    executionContext,
    executionMeta,
    resultMeta,
    pendingArgs,
    pendingPayload,
    pendingToolRecord,
    pendingToolMetadata,
    pendingToolMeta,
    pendingApprovalMetadata,
    pendingApprovalMeta,
  ]) {
    pushHost(extractWebsiteHostFromUnknown(source, new Set<object>(), 0));
  }

  return hosts;
};

const formatWebsiteToken = (token: string): string => {
  return token
    .split('-')
    .filter(Boolean)
    .map(part => {
      if (part.length <= 3) {
        return part.toUpperCase();
      }
      return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
    })
    .join(' ');
};

const resolveDefaultWebsiteLabel = (host: string): string => {
  const noPrefix = host.replace(/^(www|m)\./, '');
  const parts = noPrefix.split('.').filter(Boolean);
  if (parts.length === 0) {
    return 'Browser';
  }
  if (parts.length === 1) {
    return formatWebsiteToken(parts[0]);
  }
  const secondLevel = parts[parts.length - 2];
  const tokenIndex =
    parts.length >= 3 && secondLevel.length <= 3 ? parts.length - 3 : parts.length - 2;
  const token = parts[tokenIndex] ?? parts[0];
  return formatWebsiteToken(token);
};

const resolveWebsiteDisplayNameFromHost = (host: string): string => {
  for (const entry of WEBSITE_NAME_OVERRIDES) {
    if (host === entry.suffix || host.endsWith(`.${entry.suffix}`)) {
      return entry.label;
    }
  }
  return resolveDefaultWebsiteLabel(host);
};

const resolveWebsiteHintFromValue = (value: unknown): WebsiteHint | null => {
  const host = extractHostFromWebsiteValue(value);
  if (host) {
    return { label: resolveWebsiteDisplayNameFromHost(host), domain: host };
  }
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const candidates = [trimmed, ...trimmed.split(/[:|>\u2013\u2014-]/).map(part => part.trim())];
  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }
    const normalized = candidate.toLowerCase();
    for (const entry of WEBSITE_LABEL_HINTS) {
      if (!normalized.includes(entry.match)) {
        continue;
      }
      if (
        entry.match === 'openai' &&
        (normalized.includes('chatgpt') || normalized.includes('open ai'))
      ) {
        continue;
      }
      if (
        entry.match === 'x.com' &&
        normalized.includes('example.com') &&
        normalized.includes('x.com')
      ) {
        continue;
      }
      return { label: entry.label, domain: entry.domain };
    }
    if (normalized.includes('google') && !normalized.includes('chrome')) {
      return { label: 'Google', domain: 'google.com' };
    }
  }
  return null;
};

const collectWebsiteHints = (
  execution: ToolExecutionRecord,
  pendingApproval?: SessionPausedAction | null
): WebsiteHint[] => {
  const hints: WebsiteHint[] = [];
  const seen = new Set<string>();
  const pushHint = (hint: WebsiteHint | null) => {
    if (!hint) {
      return;
    }
    const key = `${hint.label.toLowerCase()}|${hint.domain ?? ''}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    hints.push(hint);
  };
  const args = execution.arguments as Record<string, unknown> | undefined;
  const metadata = execution.metadata as Record<string, unknown> | undefined;
  const executionContext = execution.toolExecutionContext as Record<string, unknown> | undefined;
  const payload =
    args?.payload && typeof args.payload === 'object'
      ? (args.payload as Record<string, unknown>)
      : undefined;
  const executionMeta =
    (execution as ToolExecutionRecord & { _meta?: Record<string, unknown> })._meta &&
    typeof (execution as ToolExecutionRecord & { _meta?: Record<string, unknown> })._meta ===
      'object'
      ? ((execution as ToolExecutionRecord & { _meta?: Record<string, unknown> })._meta as Record<
          string,
          unknown
        >)
      : null;
  const resultMeta =
    execution.result &&
    typeof execution.result === 'object' &&
    (execution.result as any)?._meta &&
    typeof (execution.result as any)._meta === 'object'
      ? ((execution.result as any)._meta as Record<string, unknown>)
      : null;
  const pendingArgs = pendingApproval?.tool?.arguments as Record<string, unknown> | undefined;
  const pendingPayload =
    pendingArgs?.payload && typeof pendingArgs.payload === 'object'
      ? (pendingArgs.payload as Record<string, unknown>)
      : undefined;
  const pendingToolRecord =
    pendingApproval?.tool && typeof pendingApproval.tool === 'object'
      ? (pendingApproval.tool as Record<string, unknown>)
      : undefined;
  const pendingToolMetadata =
    pendingToolRecord?.metadata && typeof pendingToolRecord.metadata === 'object'
      ? (pendingToolRecord.metadata as Record<string, unknown>)
      : undefined;
  const pendingToolMeta =
    pendingToolRecord?._meta && typeof pendingToolRecord._meta === 'object'
      ? (pendingToolRecord._meta as Record<string, unknown>)
      : undefined;
  const pendingApprovalMetadata =
    pendingApproval && typeof pendingApproval === 'object'
      ? ((pendingApproval as unknown as Record<string, unknown>).metadata as
          | Record<string, unknown>
          | undefined)
      : undefined;
  const pendingApprovalMeta =
    pendingApproval &&
    typeof pendingApproval === 'object' &&
    (pendingApproval as unknown as Record<string, unknown>)._meta &&
    typeof (pendingApproval as unknown as Record<string, unknown>)._meta === 'object'
      ? (((pendingApproval as unknown as Record<string, unknown>)._meta as Record<
          string,
          unknown
        >) ?? undefined)
      : undefined;
  for (const source of [
    args,
    payload,
    metadata,
    executionContext,
    executionMeta,
    resultMeta,
    pendingArgs,
    pendingPayload,
    pendingToolRecord,
    pendingToolMetadata,
    pendingToolMeta,
    pendingApprovalMetadata,
    pendingApprovalMeta,
    pendingApproval ? (pendingApproval as unknown as Record<string, unknown>) : undefined,
  ]) {
    if (!source) {
      continue;
    }
    for (const key of WEBSITE_HINT_KEYS) {
      pushHint(resolveWebsiteHintFromValue(source[key]));
    }
  }
  return hints;
};

const resolveExecutionWebsiteHost = (
  execution: ToolExecutionRecord,
  pendingApproval?: SessionPausedAction | null
): string | null => {
  const resolvedToolId = resolveExecutionToolId(execution, pendingApproval);
  const toolIdentifiers = [
    resolvedToolId,
    execution.toolName,
    pendingApproval?.tool?.resolvedId,
    pendingApproval?.tool?.name,
  ];
  if (!toolIdentifiers.some(value => isWebsiteBackedToolId(value ?? null))) {
    return null;
  }
  const hosts = collectWebsiteHosts(execution, pendingApproval);
  return hosts[0] ?? null;
};

const isBrowserGatewayExecution = (
  execution: ToolExecutionRecord,
  pendingApproval?: SessionPausedAction | null
): boolean => {
  const resolvedToolId = resolveExecutionToolId(execution, pendingApproval);
  const toolIdentifiers = [
    resolvedToolId,
    execution.toolName,
    pendingApproval?.tool?.resolvedId,
    pendingApproval?.tool?.name,
  ];
  return toolIdentifiers.some(value => isBrowserGatewayToolId(value ?? null));
};

const BROWSER_WEBSITE_CONTEXT_ACTION_ALLOWLIST = new Set([
  'invoke',
  'navigate',
  'navigate_with_network_logs',
  'open_tab',
  'switch_tab',
  'close_tab',
  'click',
  'type',
  'type_text',
  'scroll',
  'query_dom',
  'execute_javascript',
  'view_logs',
  'select_file',
  'download_file',
  'check_download_progress',
]);

const resolveBrowserGatewayAction = (
  execution: ToolExecutionRecord,
  pendingApproval?: SessionPausedAction | null
): string | null => {
  const args = execution.arguments as Record<string, unknown> | undefined;
  const pendingArgs = pendingApproval?.tool?.arguments as Record<string, unknown> | undefined;
  const candidates = [args?.action, args?.operation, pendingArgs?.action, pendingArgs?.operation];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') {
      continue;
    }
    const normalized = candidate.trim().toLowerCase();
    if (normalized.length > 0) {
      return normalized;
    }
  }
  return null;
};

const isCanonicalBrowserGatewayExecution = (
  execution: ToolExecutionRecord,
  pendingApproval?: SessionPausedAction | null
): boolean => {
  const resolvedToolId = resolveExecutionToolId(execution, pendingApproval);
  const toolIdentifiers = [
    resolvedToolId,
    execution.toolName,
    pendingApproval?.tool?.resolvedId,
    pendingApproval?.tool?.name,
  ];
  return toolIdentifiers.some(value => isCanonicalBrowserGatewayToolId(value ?? null));
};

const shouldUseWebsiteContextForExecution = (
  execution: ToolExecutionRecord,
  pendingApproval?: SessionPausedAction | null
): boolean => {
  if (!isWebsiteBackedExecution(execution, pendingApproval)) {
    return false;
  }
  if (!isBrowserGatewayExecution(execution, pendingApproval)) {
    return true;
  }
  if (!isCanonicalBrowserGatewayExecution(execution, pendingApproval)) {
    return true;
  }
  const browserAction = resolveBrowserGatewayAction(execution, pendingApproval);
  if (!browserAction) {
    return true;
  }
  return BROWSER_WEBSITE_CONTEXT_ACTION_ALLOWLIST.has(browserAction);
};

const isWebsiteBackedExecution = (
  execution: ToolExecutionRecord,
  pendingApproval?: SessionPausedAction | null
): boolean => {
  const resolvedToolId = resolveExecutionToolId(execution, pendingApproval);
  const toolIdentifiers = [
    resolvedToolId,
    execution.toolName,
    pendingApproval?.tool?.resolvedId,
    pendingApproval?.tool?.name,
  ];
  return toolIdentifiers.some(value => isWebsiteBackedToolId(value ?? null));
};

const resolveExecutionWebsiteDisplayName = (
  execution: ToolExecutionRecord,
  pendingApproval?: SessionPausedAction | null
): string | null => {
  if (!shouldUseWebsiteContextForExecution(execution, pendingApproval)) {
    return null;
  }
  const host = resolveExecutionWebsiteHost(execution, pendingApproval);
  if (host) {
    return resolveWebsiteDisplayNameFromHost(host);
  }
  const hint = collectWebsiteHints(execution, pendingApproval)[0];
  return hint?.label ?? null;
};

const resolveWebsiteFaviconUrl = (website?: string | null): string | null => {
  if (!website) {
    return null;
  }
  const withScheme = /^[a-z]+:\/\//i.test(website) ? website : `https://${website}`;
  try {
    const url = new URL(withScheme);
    const domain = url.hostname.trim().toLowerCase();
    if (!domain) {
      return null;
    }
    return `https://www.google.com/s2/favicons?sz=64&domain_url=${encodeURIComponent(`https://${domain}`)}`;
  } catch {
    return null;
  }
};

const resolveWebsiteDisplayNameFromIcon = (iconSrc?: string | null): string | null => {
  if (!iconSrc || typeof iconSrc !== 'string') {
    return null;
  }
  const trimmed = iconSrc.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const iconUrl = new URL(trimmed);
    const domainParam = iconUrl.searchParams.get('domain_url');
    if (domainParam) {
      const host = extractHostFromWebsiteValue(domainParam);
      if (host) {
        return resolveWebsiteDisplayNameFromHost(host);
      }
    }
    const host = extractHostFromWebsiteValue(trimmed);
    if (host) {
      return resolveWebsiteDisplayNameFromHost(host);
    }
  } catch {
    return null;
  }
  return null;
};

export type WebsiteDisplayContext = {
  displayName: string;
  domain: string | null;
  faviconUrl: string | null;
};

const resolveWebsiteDisplayContextFromUnknown = (
  value: unknown,
  visited: Set<object>,
  depth: number
): WebsiteDisplayContext | null => {
  if (depth > 4 || value == null) {
    return null;
  }

  if (typeof value === 'string') {
    const host = extractHostFromWebsiteValue(value);
    if (host) {
      return {
        displayName: resolveWebsiteDisplayNameFromHost(host),
        domain: host,
        faviconUrl: resolveWebsiteFaviconUrl(host),
      };
    }
    const hint = resolveWebsiteHintFromValue(value);
    if (hint) {
      return {
        displayName: hint.label,
        domain: hint.domain,
        faviconUrl: resolveWebsiteFaviconUrl(hint.domain),
      };
    }
    return null;
  }

  if (typeof value !== 'object') {
    return null;
  }

  if (visited.has(value)) {
    return null;
  }
  visited.add(value);

  if (Array.isArray(value)) {
    for (const item of value) {
      const resolved = resolveWebsiteDisplayContextFromUnknown(item, visited, depth + 1);
      if (resolved) {
        return resolved;
      }
    }
    return null;
  }

  const record = value as Record<string, unknown>;
  for (const key of WEBSITE_HINT_KEYS) {
    const resolved = resolveWebsiteDisplayContextFromUnknown(record[key], visited, depth + 1);
    if (resolved) {
      return resolved;
    }
  }

  for (const nestedValue of Object.values(record)) {
    const resolved = resolveWebsiteDisplayContextFromUnknown(nestedValue, visited, depth + 1);
    if (resolved) {
      return resolved;
    }
  }

  return null;
};

export const resolveWebsiteDisplayContext = (...values: unknown[]): WebsiteDisplayContext | null => {
  for (const value of values) {
    const resolved = resolveWebsiteDisplayContextFromUnknown(value, new Set<object>(), 0);
    if (resolved) {
      return resolved;
    }
  }
  return null;
};

const resolveKnownProviderIcon = (value?: string | null): string | null => {
  if (!value || typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  if (normalized.includes('chatgpt')) {
    return resolveWebsiteFaviconUrl('chatgpt.com');
  }
  if (normalized.includes('gemini')) {
    return resolveWebsiteFaviconUrl('gemini.google.com');
  }
  if (normalized.includes('grok')) {
    return resolveWebsiteFaviconUrl('grok.com');
  }
  if (normalized.includes('suno')) {
    return resolveWebsiteFaviconUrl('suno.com');
  }
  return null;
};

const resolveExecutionToolId = (
  execution: ToolExecutionRecord,
  pendingApproval?: SessionPausedAction | null
): string | null => {
  const executionMeta = (execution as ToolExecutionRecord & { _meta?: Record<string, unknown> })
    ._meta;
  const metadata = execution.metadata as Record<string, unknown> | undefined;
  const args = execution.arguments as Record<string, unknown> | undefined;
  const payload =
    args?.payload && typeof args.payload === 'object'
      ? (args.payload as Record<string, unknown>)
      : undefined;
  const executionContext = execution.toolExecutionContext as Record<string, unknown> | undefined;
  const pendingArgs = pendingApproval?.tool?.arguments as Record<string, unknown> | undefined;
  const pendingPayload =
    pendingArgs?.payload && typeof pendingArgs.payload === 'object'
      ? (pendingArgs.payload as Record<string, unknown>)
      : undefined;
  const candidates = [
    metadata?.resolvedToolId,
    executionMeta?.resolvedToolId,
    executionContext?.resolvedToolId,
    metadata?.toolId,
    executionMeta?.toolId,
    executionContext?.toolId,
    metadata?.toolName,
    executionMeta?.toolName,
    executionContext?.toolName,
    args?.x_aglit_tool_name,
    args?.toolName,
    args?.tool_name,
    args?.toolId,
    args?.tool_id,
    payload?.x_aglit_tool_name,
    payload?.toolName,
    payload?.tool_name,
    payload?.toolId,
    payload?.tool_id,
    pendingApproval?.tool?.resolvedId,
    pendingArgs?.x_aglit_tool_name,
    pendingArgs?.toolName,
    pendingArgs?.tool_name,
    pendingArgs?.toolId,
    pendingArgs?.tool_id,
    pendingPayload?.x_aglit_tool_name,
    pendingPayload?.toolName,
    pendingPayload?.tool_name,
    pendingPayload?.toolId,
    pendingPayload?.tool_id,
    pendingApproval?.tool?.name,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      const normalized = normalizeToolIdentifier(candidate);
      return normalized || candidate.trim();
    }
  }
  return null;
};

const resolveRuntimePlatform = (): 'win32' | 'darwin' | 'linux' => {
  if (typeof navigator !== 'undefined') {
    const runtimeNavigator = navigator as Navigator & {
      userAgentData?: {
        platform?: string;
      };
    };
    const browserPlatform = (
      runtimeNavigator.userAgentData?.platform || runtimeNavigator.platform || ''
    ).toLowerCase();
    if (browserPlatform.includes('win')) {
      return 'win32';
    }
    if (browserPlatform.includes('mac')) {
      return 'darwin';
    }
  }
  if (typeof process !== 'undefined' && process.platform === 'win32') {
    return 'win32';
  }
  if (typeof process !== 'undefined' && process.platform === 'darwin') {
    return 'darwin';
  }
  return 'linux';
};

const FINDER_APP_ICON = '/icons/finder-app-macos.png';
const FILE_EXPLORER_WINDOWS_ICON = '/icons/file-explorer-windows.svg';
const TEXTEDIT_APP_ICON = '/icons/textedit-app-macos.png';
const ITERM_APP_ICON = '/icons/iterm-app-macos.png';
const COMMAND_PROMPT_WINDOWS_ICON = '/icons/command-prompt-windows.svg';

const resolvePhotosPlatformIcon = (): string => {
  return resolveRuntimePlatform() === 'win32'
    ? '/icons/photos-app-windows.png'
    : '/icons/photos-app-macos.png';
};

const resolveSearchPathsPlatformIcon = (): string => {
  return resolveRuntimePlatform() === 'win32' ? FILE_EXPLORER_WINDOWS_ICON : FINDER_APP_ICON;
};

const resolveTerminalPlatformIcon = (): string => {
  return resolveRuntimePlatform() === 'win32' ? COMMAND_PROMPT_WINDOWS_ICON : ITERM_APP_ICON;
};

const isTerminalLikeTool = (value: unknown): boolean => {
  if (typeof value !== 'string') {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return (
    normalized === 'p1_terminal' ||
    normalized.startsWith('p1_terminal_') ||
    normalized.includes('terminal_profile') ||
    normalized.includes('container_profile')
  );
};

const resolveFileActionIcon = (
  normalizedResolvedToolId: string | null,
  execution: ToolExecutionRecord,
  pendingApproval?: SessionPausedAction | null
): string | null => {
  if (normalizedResolvedToolId !== 'p1_file') {
    return null;
  }

  const executionArgs = execution.arguments as Record<string, unknown> | undefined;
  const pendingArgs = pendingApproval?.tool?.arguments as Record<string, unknown> | undefined;
  const actionCandidates = [executionArgs?.action, pendingArgs?.action];

  for (const candidate of actionCandidates) {
    if (typeof candidate !== 'string') {
      continue;
    }
    const normalizedAction = candidate.trim().toLowerCase();
    if (normalizedAction === 'search_paths') {
      return resolveSearchPathsPlatformIcon();
    }
    if (normalizedAction === 'patch') {
      return TEXTEDIT_APP_ICON;
    }
  }

  return null;
};

export const resolveToolAppIcon = (
  execution: ToolExecutionRecord,
  pendingApproval?: SessionPausedAction | null
): string | null => {
  const resolvedToolId = resolveExecutionToolId(execution, pendingApproval);
  const normalizedResolvedToolId = normalizeToolIdentifier(
    resolvedToolId || execution.toolName || ''
  );
  const photosFallbackIcon =
    normalizedResolvedToolId === 'p1_photos' ? resolvePhotosPlatformIcon() : null;
  const genericPhotosIcon = photosFallbackIcon ? deriveToolIcon('p1_photos') : null;
  const preferCoreGlyph =
    shouldPreferCoreToolGlyph(resolvedToolId) || shouldPreferCoreToolGlyph(execution.toolName);
  if (preferCoreGlyph) {
    return null;
  }
  const fileActionIcon = resolveFileActionIcon(
    normalizedResolvedToolId,
    execution,
    pendingApproval
  );
  if (fileActionIcon) {
    return fileActionIcon;
  }
  if (photosFallbackIcon) {
    return photosFallbackIcon;
  }
  if (
    isTerminalLikeTool(normalizedResolvedToolId) ||
    isTerminalLikeTool(execution.toolName) ||
    isTerminalLikeTool(execution.toolId) ||
    isTerminalLikeTool(pendingApproval?.tool?.resolvedId) ||
    isTerminalLikeTool(pendingApproval?.tool?.name)
  ) {
    return resolveTerminalPlatformIcon();
  }

  const websiteContextEnabled = shouldUseWebsiteContextForExecution(execution, pendingApproval);
  const suppressWebsiteFavicons =
    isBrowserGatewayExecution(execution, pendingApproval) && !websiteContextEnabled;
  const sanitizeCandidateIcon = (icon: string | null): string | null => {
    if (!icon) {
      return null;
    }
    if (photosFallbackIcon && genericPhotosIcon && icon === genericPhotosIcon) {
      return photosFallbackIcon;
    }
    if (!suppressWebsiteFavicons) {
      return icon;
    }
    return resolveWebsiteDisplayNameFromIcon(icon) ? null : icon;
  };
  if (websiteContextEnabled) {
    const websiteHost = resolveExecutionWebsiteHost(execution, pendingApproval);
    if (websiteHost) {
      const websiteIcon = resolveWebsiteFaviconUrl(websiteHost);
      if (websiteIcon) {
        return websiteIcon;
      }
    }
    const websiteHint = collectWebsiteHints(execution, pendingApproval)[0];
    if (websiteHint?.domain) {
      const hintedIcon = resolveWebsiteFaviconUrl(websiteHint.domain);
      if (hintedIcon) {
        return hintedIcon;
      }
    }
  }

  const pendingActionIcon = extractAppIcon(
    pendingApproval ? (pendingApproval as unknown as Record<string, unknown>) : null
  );
  const sanitizedPendingActionIcon = sanitizeCandidateIcon(pendingActionIcon);
  if (sanitizedPendingActionIcon) {
    return sanitizedPendingActionIcon;
  }

  const metadataIcon = extractAppIcon(execution.metadata as Record<string, unknown> | undefined);
  const sanitizedMetadataIcon = sanitizeCandidateIcon(metadataIcon);
  if (sanitizedMetadataIcon) {
    return sanitizedMetadataIcon;
  }
  if (websiteContextEnabled) {
    const metadataWebsite = extractString(
      execution.metadata as Record<string, unknown> | undefined,
      'website'
    );
    if (metadataWebsite) {
      const websiteIcon = resolveWebsiteFaviconUrl(metadataWebsite);
      if (websiteIcon) {
        return websiteIcon;
      }
    }
  }

  const executionMeta =
    (execution as ToolExecutionRecord & { _meta?: Record<string, unknown> })._meta &&
    typeof (execution as ToolExecutionRecord & { _meta?: Record<string, unknown> })._meta ===
      'object'
      ? ((execution as ToolExecutionRecord & { _meta?: Record<string, unknown> })._meta as Record<
          string,
          unknown
        >)
      : null;
  const executionMetaIcon = extractAppIcon(executionMeta);
  const sanitizedExecutionMetaIcon = sanitizeCandidateIcon(executionMetaIcon);
  if (sanitizedExecutionMetaIcon) {
    return sanitizedExecutionMetaIcon;
  }

  const resultMeta =
    execution.result &&
    typeof execution.result === 'object' &&
    (execution.result as any)?._meta &&
    typeof (execution.result as any)._meta === 'object'
      ? ((execution.result as any)._meta as Record<string, unknown>)
      : null;
  const resultIcon = extractAppIcon(resultMeta);
  const sanitizedResultIcon = sanitizeCandidateIcon(resultIcon);
  if (sanitizedResultIcon) {
    return sanitizedResultIcon;
  }
  if (websiteContextEnabled) {
    const resultWebsite = extractString(resultMeta, 'website');
    if (resultWebsite) {
      const websiteIcon = resolveWebsiteFaviconUrl(resultWebsite);
      if (websiteIcon) {
        return websiteIcon;
      }
    }
  }

  const pendingToolIcon =
    pendingApproval &&
    pendingApproval.tool &&
    typeof pendingApproval.tool === 'object' &&
    'appIcon' in pendingApproval.tool
      ? extractAppIcon(pendingApproval.tool as Record<string, unknown>)
      : null;
  const sanitizedPendingToolIcon = sanitizeCandidateIcon(pendingToolIcon);
  if (sanitizedPendingToolIcon) {
    return sanitizedPendingToolIcon;
  }

  if (resolvedToolId) {
    const resolvedSchema = getToolSchema(resolvedToolId);
    const resolvedSchemaIcon = extractAppIcon(
      resolvedSchema as Record<string, unknown> | undefined
    );
    if (resolvedSchemaIcon) {
      return resolvedSchemaIcon;
    }
    const resolvedDerivedIcon = preferCoreGlyph ? null : deriveToolIcon(resolvedToolId);
    if (resolvedDerivedIcon) {
      return resolvedDerivedIcon;
    }
  }

  const knownProviderIcon =
    resolveKnownProviderIcon(resolvedToolId) ||
    resolveKnownProviderIcon(execution.toolName) ||
    resolveKnownProviderIcon(execution.displayName) ||
    resolveKnownProviderIcon(
      extractString(execution.metadata as Record<string, unknown>, 'displayName')
    ) ||
    resolveKnownProviderIcon(pendingApproval?.tool?.displayName) ||
    resolveKnownProviderIcon(pendingApproval?.tool?.name);
  if (knownProviderIcon) {
    return knownProviderIcon;
  }

  const toolNameSchema =
    typeof execution.toolName === 'string' ? getToolSchema(execution.toolName.trim()) : null;
  const toolNameSchemaIcon = extractAppIcon(toolNameSchema as Record<string, unknown> | undefined);
  if (toolNameSchemaIcon) {
    return toolNameSchemaIcon;
  }
  if (preferCoreGlyph) {
    return null;
  }

  return deriveToolIcon(execution.toolName);
};

export const resolveToolDisplayName = (
  execution: ToolExecutionRecord,
  pendingApproval?: SessionPausedAction | null
): string | null => {
  const customToolName = resolveCustomToolDisplayName(execution, pendingApproval);
  const websiteDisplayName = resolveExecutionWebsiteDisplayName(execution, pendingApproval);
  if (isBrowserGatewayExecution(execution, pendingApproval)) {
    const websiteNameFromIcon = shouldUseWebsiteContextForExecution(execution, pendingApproval)
      ? resolveWebsiteDisplayNameFromIcon(resolveToolAppIcon(execution, pendingApproval))
      : null;
    return websiteDisplayName || websiteNameFromIcon || 'Browser';
  }
  if (websiteDisplayName) {
    return websiteDisplayName;
  }
  // Check execution.metadata.displayName first
  const metadata = execution.metadata as Record<string, unknown> | undefined;
  const metadataDisplayName =
    typeof metadata?.displayName === 'string'
      ? normalizeDisplayName(metadata.displayName, customToolName)
      : null;
  if (metadataDisplayName) {
    return metadataDisplayName;
  }

  // Check execution._meta.displayName (used by p1_custom to pass the actual tool name)
  // The _meta is attached directly to the execution record, not nested in result
  const executionMeta = (execution as ToolExecutionRecord & { _meta?: Record<string, unknown> })
    ._meta;
  if (executionMeta && typeof executionMeta === 'object') {
    if (typeof executionMeta.displayName === 'string') {
      const resolved = normalizeDisplayName(executionMeta.displayName, customToolName);
      if (resolved) {
        return resolved;
      }
    }
  }

  // Also check result._meta.displayName as fallback (for cases where it's nested in result)
  const resultMeta =
    execution.result &&
    typeof execution.result === 'object' &&
    (execution.result as Record<string, unknown>)?._meta;
  if (resultMeta && typeof resultMeta === 'object') {
    const resultMetaObj = resultMeta as Record<string, unknown>;
    if (typeof resultMetaObj.displayName === 'string') {
      const resolved = normalizeDisplayName(resultMetaObj.displayName, customToolName);
      if (resolved) {
        return resolved;
      }
    }
  }

  const executionDisplayName =
    typeof execution.displayName === 'string'
      ? normalizeDisplayName(execution.displayName as string, customToolName)
      : null;
  if (executionDisplayName) {
    return executionDisplayName;
  }
  const pendingDisplayName =
    typeof pendingApproval?.tool?.displayName === 'string'
      ? normalizeDisplayName(pendingApproval.tool.displayName, customToolName)
      : typeof pendingApproval?.tool?.name === 'string'
        ? normalizeDisplayName(pendingApproval.tool.name, customToolName)
        : null;
  if (pendingDisplayName) {
    return pendingDisplayName;
  }
  if (customToolName) {
    return customToolName;
  }

  // Fall back to schema displayName if available
  const toolName = execution.toolName;
  if (typeof toolName === 'string' && toolName.trim().length > 0) {
    const normalizedToolName = normalizeToolIdentifier(toolName);
    const schema = getToolSchema(normalizedToolName || toolName.trim());
    if (schema?.displayName && typeof schema.displayName === 'string') {
      return schema.displayName.trim();
    }
  }

  return null;
};

const resolveToolIdForApproval = (execution: ToolExecutionRecord): string => {
  const resolvedId = resolveExecutionToolId(execution);
  return typeof resolvedId === 'string' ? normalizeToolIdentifier(resolvedId) : '';
};

const resolvePendingToolIdForApproval = (pending: SessionPausedAction): string => {
  const args = pending.tool?.arguments as Record<string, unknown> | undefined;
  const payload =
    args?.payload && typeof args.payload === 'object'
      ? (args.payload as Record<string, unknown>)
      : undefined;
  const candidates = [
    pending.tool?.resolvedId,
    pending.tool?.name,
    args?.x_aglit_tool_name,
    args?.toolName,
    args?.tool_name,
    args?.toolId,
    args?.tool_id,
    payload?.x_aglit_tool_name,
    payload?.toolName,
    payload?.tool_name,
    payload?.toolId,
    payload?.tool_id,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return normalizeToolIdentifier(candidate);
    }
  }
  return '';
};

export const doesExecutionMatchPendingApproval = (
  execution: ToolExecutionRecord,
  pending: SessionPausedAction | null | undefined
): boolean => {
  if (!pending || pending.status !== 'pending') {
    return false;
  }

  const executionId = typeof execution.id === 'string' ? execution.id.trim() : '';
  const pendingId = typeof pending.id === 'string' ? pending.id.trim() : '';
  if (executionId && pendingId) {
    if (
      executionId === pendingId ||
      executionId.endsWith(pendingId) ||
      pendingId.endsWith(executionId)
    ) {
      return true;
    }
  }

  const executionResolvedId = resolveToolIdForApproval(execution);
  const pendingResolvedId = resolvePendingToolIdForApproval(pending);
  if (pendingResolvedId && executionResolvedId === pendingResolvedId) {
    return true;
  }
  if (pendingResolvedId && executionResolvedId && executionResolvedId !== pendingResolvedId) {
    return false;
  }

  const pendingToolName =
    typeof pending.tool?.name === 'string' ? pending.tool.name.trim().toLowerCase() : '';
  const executionToolName =
    typeof execution.toolName === 'string' ? execution.toolName.trim().toLowerCase() : '';

  const genericGatewayToolNames = new Set([
    'p1_custom',
    'p1_browser',
    'p1_system',
    'p1_terminal',
    'p1_desktop',
    'p1_profile',
    'p1_task',
    'p1_todo',
  ]);
  if (
    pendingToolName &&
    executionToolName &&
    (genericGatewayToolNames.has(pendingToolName) || genericGatewayToolNames.has(executionToolName))
  ) {
    return false;
  }

  if (pendingToolName && executionToolName && executionToolName.includes(pendingToolName)) {
    return true;
  }

  return false;
};
