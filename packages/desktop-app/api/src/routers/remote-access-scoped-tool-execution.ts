const ROOT_AGENT_SCOPED_TOOL_NAMES = new Set<string>();
const INVALID_EMPLOYEE_ID_PREFIXES = ['vm-device:'];

const toRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : null;

const toTrimmedString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const isInvalidEmployeeId = (employeeId: string): boolean => {
  const trimmed = employeeId.trim();
  return INVALID_EMPLOYEE_ID_PREFIXES.some(prefix => trimmed.startsWith(prefix));
};

const toSanitizedEmployeeId = (value: unknown): string | null => {
  const trimmed = toTrimmedString(value);
  if (!trimmed || isInvalidEmployeeId(trimmed)) {
    return null;
  }
  return trimmed;
};

export const getRequestedScopedToolExecutionEmployeeId = (body: unknown): string | null => {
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
    toSanitizedEmployeeId(context?.employeeId) ??
    toSanitizedEmployeeId(paramsContext?.employeeId) ??
    toSanitizedEmployeeId(paramsExecutionContext?.employeeId) ??
    toSanitizedEmployeeId(payload.employeeId)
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
  const requestedEmployeeId = getRequestedScopedToolExecutionEmployeeId(body);
  const toolName = getScopedToolExecutionToolName(body);
  if (!toolName || !ROOT_AGENT_SCOPED_TOOL_NAMES.has(toolName)) {
    return false;
  }

  // Workspace-scoped public UI flows for system-owned orchestration tools should
  // execute through root-agent, even if the client omitted or nested the agent hint.
  return requestedEmployeeId === null || requestedEmployeeId === 'root-agent';
};

export const getEffectiveScopedToolExecutionEmployeeId = (
  routeEmployeeId: unknown,
  body: unknown
): string | null => {
  const resolvedRouteEmployeeId = toTrimmedString(routeEmployeeId);
  if (shouldHonorRootAgentForScopedToolExecution(body)) {
    return 'root-agent';
  }
  return resolvedRouteEmployeeId;
};
