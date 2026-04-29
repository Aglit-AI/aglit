const ROOT_AGENT_SCOPED_TOOL_NAMES = new Set(['p1_task', 'p1_photos']);
const INVALID_AGENT_ID_PREFIXES = ['vm-device:'];

const toRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : null;

const toTrimmedString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const isInvalidAgentId = (agentId: string): boolean => {
  const trimmed = agentId.trim();
  return INVALID_AGENT_ID_PREFIXES.some(prefix => trimmed.startsWith(prefix));
};

const toSanitizedAgentId = (value: unknown): string | null => {
  const trimmed = toTrimmedString(value);
  if (!trimmed || isInvalidAgentId(trimmed)) {
    return null;
  }
  return trimmed;
};

export const getRequestedScopedToolExecutionAgentId = (body: unknown): string | null => {
  const payload = toRecord(body);
  if (!payload) {
    return null;
  }

  const context = toRecord(payload.context);
  const params = toRecord(payload.params);
  const paramsContext = toRecord(params?.context);
  const paramsArguments = toRecord(params?.arguments);
  const paramsExecutionContext = toRecord(paramsArguments?.executionContext);
  return (
    toSanitizedAgentId(context?.agentId) ??
    toSanitizedAgentId(paramsContext?.agentId) ??
    toSanitizedAgentId(paramsExecutionContext?.agentId) ??
    toSanitizedAgentId(payload.agentId)
  );
};

export const getScopedToolExecutionToolName = (body: unknown): string | null => {
  const payload = toRecord(body);
  if (!payload) {
    return null;
  }

  const params = toRecord(payload.params);
  return toTrimmedString(params?.name) ?? toTrimmedString(payload.toolName);
};

export const shouldHonorRootAgentForScopedToolExecution = (body: unknown): boolean => {
  const requestedAgentId = getRequestedScopedToolExecutionAgentId(body);
  const toolName = getScopedToolExecutionToolName(body);
  if (!toolName || !ROOT_AGENT_SCOPED_TOOL_NAMES.has(toolName)) {
    return false;
  }

  // Workspace-scoped public UI flows for system-owned orchestration tools should
  // execute through root-agent, even if the client omitted or nested the agent hint.
  return requestedAgentId === null || requestedAgentId === 'root-agent';
};

export const getEffectiveScopedToolExecutionAgentId = (
  routeAgentId: unknown,
  body: unknown
): string | null => {
  const resolvedRouteAgentId = toTrimmedString(routeAgentId);
  if (shouldHonorRootAgentForScopedToolExecution(body)) {
    return 'root-agent';
  }
  return resolvedRouteAgentId;
};
