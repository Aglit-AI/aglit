import type { ChatLandingAglitOption, ConversationSummary, ManagedScopeSource } from '../types/mobileApp';

export const toTrimmedString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

export const firstNonEmptyString = (...values: Array<unknown>): string | undefined => {
  for (const value of values) {
    const trimmed = toTrimmedString(value);
    if (trimmed) {
      return trimmed;
    }
  }
  return undefined;
};

export const parseCompositeEmployeeId = (
  compositeId: string
): { employeeId: string; deviceId: string | undefined } => {
  const trimmed = compositeId.trim();
  const atIndex = trimmed.lastIndexOf('@');
  if (atIndex <= 0 || atIndex === trimmed.length - 1) {
    return { employeeId: trimmed, deviceId: undefined };
  }
  return {
    employeeId: trimmed.slice(0, atIndex),
    deviceId: trimmed.slice(atIndex + 1),
  };
};

export const resolveAgentTarget = (employeeId: string, fallbackDeviceId: string | null) => {
  const parsed = parseCompositeEmployeeId(employeeId);
  const resolvedDeviceId = toTrimmedString(parsed.deviceId) ?? toTrimmedString(fallbackDeviceId) ?? null;
  return {
    employeeId: parsed.employeeId,
    baseEmployeeId: parsed.employeeId,
    deviceId: resolvedDeviceId,
  };
};

export const buildHomeScopeValueForChatLandingAglit = (option: ChatLandingAglitOption): string => {
  if (option.kind === 'default') {
    return 'all';
  }
  if (option.scopeType === 'team' && option.teamId) {
    return `team:${option.teamId}`;
  }
  if (option.scopeType === 'organization' && option.organizationId) {
    return `organization:${option.organizationId}`;
  }
  if (option.companyId) {
    return `company:${option.companyId}`;
  }
  return 'all';
};

export const normalizeScopeToken = (value: unknown): string | null => {
  const trimmed = toTrimmedString(value);
  return trimmed ? trimmed.toLowerCase() : null;
};

const parseManagedSourceUrl = (value: unknown): ManagedScopeSource | null => {
  if (typeof value !== 'string') {
    return null;
  }
  try {
    const url = new URL(value);
    const read = (key: string): string | undefined => {
      const raw = url.searchParams.get(key);
      return toTrimmedString(raw ?? undefined);
    };
    return {
      slug: read('slug'),
      companyId: read('companyId'),
      organizationId: read('organizationId'),
      teamId: read('teamId'),
    };
  } catch {
    return null;
  }
};

export const toManagedScopeSource = (value: unknown): ManagedScopeSource | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const record = value as Record<string, unknown>;
  const parsedSourceUrl = parseManagedSourceUrl(record.managedSourceUrl ?? record.sourceUrl);
  const scopeType = toTrimmedString(record.scopeType);
  const scopeId = toTrimmedString(record.scopeId);
  const companyId =
    toTrimmedString(record.companyId) ||
    parsedSourceUrl?.companyId ||
    (scopeType === 'company' ? scopeId : undefined);
  const organizationId =
    toTrimmedString(record.organizationId) ||
    parsedSourceUrl?.organizationId ||
    (scopeType === 'organization' ? scopeId : undefined);
  const teamId =
    toTrimmedString(record.teamId) ||
    parsedSourceUrl?.teamId ||
    (scopeType === 'team' ? scopeId : undefined);
  const companyName = toTrimmedString(record.companyName);
  const organizationName = toTrimmedString(record.organizationName);
  const teamName = toTrimmedString(record.teamName);
  const slug = toTrimmedString(record.slug) || parsedSourceUrl?.slug;
  if (
    !slug &&
    !companyId &&
    !organizationId &&
    !teamId &&
    !companyName &&
    !organizationName &&
    !teamName
  ) {
    return null;
  }
  return {
    ...(slug ? { slug } : {}),
    ...(companyId ? { companyId } : {}),
    ...(organizationId ? { organizationId } : {}),
    ...(teamId ? { teamId } : {}),
    ...(companyName ? { companyName } : {}),
    ...(organizationName ? { organizationName } : {}),
    ...(teamName ? { teamName } : {}),
  };
};

export const hasManagedScopeIdentity = (source: ManagedScopeSource | null | undefined): boolean =>
  Boolean(source?.slug || source?.companyId || source?.organizationId || source?.teamId);

export const matchesChatLandingAglitScope = (
  source: ManagedScopeSource | null | undefined,
  option: ChatLandingAglitOption | null | undefined
): boolean => {
  if (!source || !option) {
    return false;
  }
  if (option.kind === 'default') {
    return true;
  }
  if (option.scopeType === 'team') {
    return normalizeScopeToken(source.teamId) === normalizeScopeToken(option.teamId);
  }
  if (option.scopeType === 'organization') {
    return (
      normalizeScopeToken(source.organizationId) === normalizeScopeToken(option.organizationId)
    );
  }
  return normalizeScopeToken(source.companyId) === normalizeScopeToken(option.companyId);
};

export const formatMetricBytes = (value: unknown): string => {
  const bytes = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  if (bytes <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = bytes;
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }
  return `${size >= 10 || unitIndex === 0 ? size.toFixed(0) : size.toFixed(1)} ${units[unitIndex]}`;
};

export const formatMetricPercent = (value: unknown): string => {
  const percent = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  return `${Math.round(percent)}%`;
};

export const formatRelativeTime = (value: unknown): string => {
  const raw = toTrimmedString(value);
  const timestamp = raw ? new Date(raw).getTime() : NaN;
  if (!Number.isFinite(timestamp)) {
    return 'just now';
  }
  const deltaMs = Date.now() - timestamp;
  const deltaSeconds = Math.max(1, Math.round(deltaMs / 1000));
  if (deltaSeconds < 60) {
    return `${deltaSeconds}s ago`;
  }
  const deltaMinutes = Math.round(deltaSeconds / 60);
  if (deltaMinutes < 60) {
    return `${deltaMinutes}m ago`;
  }
  const deltaHours = Math.round(deltaMinutes / 60);
  if (deltaHours < 24) {
    return `${deltaHours}h ago`;
  }
  const deltaDays = Math.round(deltaHours / 24);
  return `${deltaDays}d ago`;
};

export const resolveConversationToolExecutionCount = (
  conversation: ConversationSummary | Record<string, unknown>
): number => {
  const toolExecutionCount = (conversation as ConversationSummary).toolExecutionCount;
  const directCount = typeof toolExecutionCount === 'number' ? toolExecutionCount : null;
  if (directCount !== null && Number.isFinite(directCount)) {
    return directCount;
  }
  const sessionContext = (conversation as ConversationSummary).sessionContext as
    | Record<string, unknown>
    | undefined;
  const fallbackCount = sessionContext?.toolExecutionCount;
  return typeof fallbackCount === 'number' && Number.isFinite(fallbackCount) ? fallbackCount : 0;
};

export const formatToolExecutionCount = (count: number): string => {
  if (!Number.isFinite(count) || count <= 0) {
    return '0 tools';
  }
  return `${count} ${count === 1 ? 'tool' : 'tools'}`;
};

export const stripPastedTags = (value: string): string =>
  value
    .replace(/\[pasted-content[^\]]*]/gi, '')
    .replace(/\[\/pasted-content]/gi, '')
    .replace(/<pasted_content>/gi, '')
    .replace(/<\/pasted_content>/gi, '')
    .trim();
