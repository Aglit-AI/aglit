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

const getAgentIdFromToolResult = (value: unknown): string | null => {
  const resultRecord = asRecord(value);
  if (!resultRecord) {
    return null;
  }
  const meta = asRecord(resultRecord._meta);
  if (!meta) {
    return null;
  }
  return asNonEmptyString(meta.agentId) ?? asNonEmptyString(meta.agent_id);
};

export function getTaskRunAgentId(run: unknown): string | null {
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
      const nodeAgentId =
        asNonEmptyString(metadata?.chatAgentId) ??
        asNonEmptyString(metadata?.agentId) ??
        asNonEmptyString(metadata?.agent_id);
      if (nodeAgentId) {
        return nodeAgentId;
      }
    }
  }

  const results = asRecord(workflowContext.results);
  if (results) {
    for (const resultValue of Object.values(results)) {
      const agentId = getAgentIdFromToolResult(resultValue);
      if (agentId) {
        return agentId;
      }
    }
  }

  return null;
}

export function getTaskRunAgentIdFromRunResponse(response: unknown): string | null {
  const responseRecord = asRecord(response);
  if (!responseRecord) {
    return null;
  }

  const explicitAgentId =
    asNonEmptyString(responseRecord.agentId) ?? asNonEmptyString(responseRecord.agent_id);
  if (explicitAgentId) {
    return explicitAgentId;
  }

  const run = responseRecord.run;
  if (run) {
    return getTaskRunAgentId(run);
  }

  return getTaskRunAgentId(response);
}
