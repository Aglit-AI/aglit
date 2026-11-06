const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const asNonEmptyString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const getSessionIdFromToolResult = (value: unknown): string | null => {
  const resultRecord = asRecord(value);
  if (!resultRecord) {
    return null;
  }
  const meta = asRecord(resultRecord._meta);
  if (!meta) {
    return null;
  }
  return asNonEmptyString(meta.sessionId) ?? asNonEmptyString(meta.session_id);
};

export function getTaskRunSessionId(run: unknown): string | null {
  const runRecord = asRecord(run);
  if (!runRecord) {
    return null;
  }

  const actionSnapshot = asRecord(runRecord.actionSnapshot);
  const workflowContext = asRecord(actionSnapshot?.workflowContext);
  if (!workflowContext) {
    return null;
  }

  const workflowSessionId = asNonEmptyString(workflowContext.sessionId);
  if (workflowSessionId) {
    return workflowSessionId;
  }

  const nodes = asRecord(workflowContext.nodes);
  if (nodes) {
    for (const nodeValue of Object.values(nodes)) {
      const metadata = asRecord(asRecord(nodeValue)?.metadata);
      const nodeSessionId =
        asNonEmptyString(metadata?.chatSessionId) ?? asNonEmptyString(metadata?.taskSessionId);
      if (nodeSessionId) {
        return nodeSessionId;
      }
    }
  }

  const results = asRecord(workflowContext.results);
  if (results) {
    for (const resultValue of Object.values(results)) {
      const sessionId = getSessionIdFromToolResult(resultValue);
      if (sessionId) {
        return sessionId;
      }
    }
  }

  return null;
}

export function getTaskRunSessionIdFromRunResponse(response: unknown): string | null {
  const responseRecord = asRecord(response);
  if (!responseRecord) {
    return null;
  }

  const explicitSessionId = asNonEmptyString(responseRecord.sessionId);
  if (explicitSessionId) {
    return explicitSessionId;
  }

  const run = responseRecord.run;
  if (run) {
    return getTaskRunSessionId(run);
  }

  return getTaskRunSessionId(response);
}

const getEmployeeIdFromToolResult = (value: unknown): string | null => {
  const resultRecord = asRecord(value);
  if (!resultRecord) {
    return null;
  }
  const meta = asRecord(resultRecord._meta);
  if (!meta) {
    return null;
  }
  return asNonEmptyString(meta.employeeId) ?? asNonEmptyString(meta.employee_id);
};

export function getTaskRunEmployeeId(run: unknown): string | null {
  const runRecord = asRecord(run);
  if (!runRecord) {
    return null;
  }

  const actionSnapshot = asRecord(runRecord.actionSnapshot);
  const workflowContext = asRecord(actionSnapshot?.workflowContext);
  if (!workflowContext) {
    return null;
  }

  const nodes = asRecord(workflowContext.nodes);
  if (nodes) {
    for (const nodeValue of Object.values(nodes)) {
      const metadata = asRecord(asRecord(nodeValue)?.metadata);
      const nodeEmployeeId =
        asNonEmptyString(metadata?.chatEmployeeId) ??
        asNonEmptyString(metadata?.employeeId) ??
        asNonEmptyString(metadata?.employee_id);
      if (nodeEmployeeId) {
        return nodeEmployeeId;
      }
    }
  }

  const results = asRecord(workflowContext.results);
  if (results) {
    for (const resultValue of Object.values(results)) {
      const employeeId = getEmployeeIdFromToolResult(resultValue);
      if (employeeId) {
        return employeeId;
      }
    }
  }

  return null;
}

export function getTaskRunEmployeeIdFromRunResponse(response: unknown): string | null {
  const responseRecord = asRecord(response);
  if (!responseRecord) {
    return null;
  }

  const explicitEmployeeId =
    asNonEmptyString(responseRecord.employeeId) ?? asNonEmptyString(responseRecord.employee_id);
  if (explicitEmployeeId) {
    return explicitEmployeeId;
  }

  const run = responseRecord.run;
  if (run) {
    return getTaskRunEmployeeId(run);
  }

  return getTaskRunEmployeeId(response);
}
