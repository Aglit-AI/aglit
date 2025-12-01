import { SessionConversation, ToolExecutionRecord } from '@aglit-ai/types';

const isMcpToolExecution = (execution: ToolExecutionRecord): boolean => {
  const name = typeof execution.toolName === 'string' ? execution.toolName : '';
  return name.startsWith('mcp__');
};

const isPlaceholderResult = (value: any): boolean => {
  if (typeof value !== 'string') {
    return false;
  }
  return value.trim().toUpperCase().includes('PENDING_APPROVAL');
};

const hasMeaningfulResult = (execution: ToolExecutionRecord | undefined): boolean => {
  if (!execution) {
    return false;
  }
  const result = execution.result;
  if (result === null || typeof result === 'undefined') {
    return false;
  }
  if (isPlaceholderResult(result)) {
    return false;
  }
  return true;
};

const sanitizeExecutionResult = (execution: ToolExecutionRecord): ToolExecutionRecord => {
  // Check if requiresApproval is explicitly set in metadata or on the execution itself
  const metadataRequiresApproval = execution.metadata?.requiresApproval === true;
  const topLevelRequiresApproval = execution.requiresApproval === true;
  const actuallyRequiresApproval = metadataRequiresApproval || topLevelRequiresApproval;

  if (isPlaceholderResult(execution.result)) {
    return {
      ...execution,
      result: undefined,
      approvalStatus: execution.approvalStatus === 'pending' ? 'pending' : execution.approvalStatus,
      // Preserve requiresApproval if it's already set
      requiresApproval: actuallyRequiresApproval
        ? actuallyRequiresApproval
        : execution.requiresApproval,
    };
  }

  // If the tool has been approved or rejected, clear the requiresApproval flag
  if (
    execution.approvalStatus &&
    execution.approvalStatus !== 'pending' &&
    execution.requiresApproval
  ) {
    return {
      ...execution,
      requiresApproval: false,
    };
  }

  return execution;
};

const extractCanonicalToolName = (execution: ToolExecutionRecord): string => {
  const resolvedId =
    typeof execution.metadata?.resolvedToolId === 'string'
      ? execution.metadata.resolvedToolId.trim()
      : '';
  const rawName = typeof execution.toolName === 'string' ? execution.toolName.trim() : '';
  const source = resolvedId || rawName;
  if (!source) {
    return '';
  }
  const parts = source.split('__');
  const candidate = parts[parts.length - 1] || source;
  return candidate.toLowerCase();
};

const getTimestampBucketSeconds = (execution: ToolExecutionRecord): number => {
  const date =
    execution.timestamp instanceof Date
      ? execution.timestamp
      : new Date(execution.timestamp ?? Date.now());
  const time = date.getTime();
  if (Number.isNaN(time)) {
    return Math.floor(Date.now() / 1000);
  }
  return Math.floor(time / 1000);
};

const getCanonicalToolKey = (
  execution: ToolExecutionRecord
): { key: string; canonical: string; timestampSeconds: number } => {
  const canonicalName = extractCanonicalToolName(execution);
  const timestampSeconds = getTimestampBucketSeconds(execution);

  if (canonicalName) {
    return {
      key: `${canonicalName}|${timestampSeconds}`,
      canonical: canonicalName,
      timestampSeconds,
    };
  }

  const idCandidate = typeof execution.id === 'string' ? execution.id.trim().toLowerCase() : '';
  const fallback = idCandidate || 'unknown';
  return {
    key: `${fallback}|${timestampSeconds}`,
    canonical: fallback,
    timestampSeconds,
  };
};

const pickPreferredExecution = (
  existing: ToolExecutionRecord,
  candidate: ToolExecutionRecord
): ToolExecutionRecord => {
  const existingIsMcp = isMcpToolExecution(existing);
  const candidateIsMcp = isMcpToolExecution(candidate);
  if (existingIsMcp !== candidateIsMcp) {
    return candidateIsMcp ? existing : candidate;
  }

  const existingHasResult = hasMeaningfulResult(existing);
  const candidateHasResult = hasMeaningfulResult(candidate);
  if (existingHasResult !== candidateHasResult) {
    return candidateHasResult ? candidate : existing;
  }

  const existingCompleted = existing.approvalStatus && existing.approvalStatus !== 'pending';
  const candidateCompleted = candidate.approvalStatus && candidate.approvalStatus !== 'pending';
  if (existingCompleted !== candidateCompleted) {
    return candidateCompleted ? candidate : existing;
  }

  const candidateIsPlaceholder = isPlaceholderResult(candidate.result);
  const existingIsPlaceholder = isPlaceholderResult(existing.result);
  if (existingIsPlaceholder !== candidateIsPlaceholder) {
    return candidateIsPlaceholder ? existing : candidate;
  }

  const existingIsPending = existing.approvalStatus === 'pending';
  const candidateIsPending = candidate.approvalStatus === 'pending';
  if (existingIsPending !== candidateIsPending) {
    return candidateIsPending ? existing : candidate;
  }

  return candidate;
};

export const dedupeToolExecutions = (
  executions: ToolExecutionRecord[] | undefined,
  _provider?: string
): ToolExecutionRecord[] => {
  if (!executions || executions.length === 0) {
    return [];
  }

  const keyIndexMap = new Map<string, number>();
  const canonicalMap = new Map<
    string,
    { index: number; timestampSeconds: number; isMcp: boolean }
  >();
  const keepIndices = new Set<number>();

  executions.forEach((execution, index) => {
    const { key, canonical, timestampSeconds } = getCanonicalToolKey(execution);
    const isMcp = isMcpToolExecution(execution);

    if (isMcp) {
      const existingCanonical = canonicalMap.get(canonical);
      if (existingCanonical && !existingCanonical.isMcp) {
        const diff = Math.abs(timestampSeconds - existingCanonical.timestampSeconds);
        if (diff <= 3) {
          return;
        }
      }
    }

    const existingIndex = keyIndexMap.get(key);
    if (existingIndex === undefined) {
      keyIndexMap.set(key, index);
      keepIndices.add(index);
      canonicalMap.set(canonical, { index, timestampSeconds, isMcp });
      return;
    }

    const preferred = pickPreferredExecution(executions[existingIndex], execution);
    if (preferred === execution) {
      keepIndices.delete(existingIndex);
      keepIndices.add(index);
      keyIndexMap.set(key, index);
      canonicalMap.set(canonical, {
        index,
        timestampSeconds,
        isMcp: isMcpToolExecution(preferred),
      });
    }
  });

  return executions
    .filter((_, index) => keepIndices.has(index))
    .map(execution => sanitizeExecutionResult(execution));
};

export const dedupeSessionToolExecutions = (session: SessionConversation): SessionConversation => {
  const originalExecutions = session.toolExecutions ?? [];
  const deduped = dedupeToolExecutions(originalExecutions, session.metadata?.provider);
  if (
    deduped.length === originalExecutions.length &&
    deduped.every((execution, index) => execution === originalExecutions[index])
  ) {
    return session;
  }

  return {
    ...session,
    toolExecutions: deduped,
  };
};
