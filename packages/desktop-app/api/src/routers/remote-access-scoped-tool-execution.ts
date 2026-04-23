const ROOT_AGENT_SCOPED_TOOL_NAMES = new Set(['p1_task', 'p1_photos']);

const toRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : null;

const toTrimmedString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export const getRequestedScopedToolExecutionAgentId = (body: unknown): string | null => {
  const payload = toRecord(body);
  if (!payload) {
    return null;
  }

  const context = toRecord(payload.context);
  const params = toRecord(payload.params);
  const paramsContext = toRecord(params?.context);
  return (
    toTrimmedString(context?.agentId) ??
    toTrimmedString(paramsContext?.agentId) ??
    toTrimmedString(payload.agentId)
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

  // Workspace-scoped public UI flows for system-owned tools should always execute
  // through root-agent, even if the client omitted or nested the agent hint.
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
