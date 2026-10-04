export interface EmployeeTaskReferenceShape {
  delegation: {
    employeeId: string;
    employeeTaskId: string;
    workspaceId: string;
    originSessionId: string;
    requestId?: string;
    canonicalTicketId?: string;
  };
  creationIntent?: { arguments: Record<string, unknown> };
  handoff?: { task_name?: string };
  latestResult?: Record<string, unknown>;
  lastKnownStatus?: { status: string };
  updatedAt: string;
}

const continuationWords = (value: unknown): string[] =>
  typeof value === 'string' ? [...new Set(value.toLowerCase().match(/[a-z0-9]+/g) ?? [])] : [];

export const continuationLabel = (reference: EmployeeTaskReferenceShape): string => {
  const latestTask = reference.latestResult?.task;
  return String(
    reference.handoff?.task_name ??
      reference.creationIntent?.arguments.name ??
      (latestTask && typeof latestTask === 'object'
        ? (latestTask as Record<string, unknown>).name
        : '') ??
      ''
  ).trim();
};

export interface EmployeeTaskReferenceMatch<T extends EmployeeTaskReferenceShape> {
  reference: T;
  taskId: string;
  ticketId?: string;
  name: string;
  status: string;
  score: number;
  reasons: string[];
}

export const referenceStatus = (reference: EmployeeTaskReferenceShape): string => {
  const latestTask = reference.latestResult?.task;
  const latestTaskStatus =
    latestTask && typeof latestTask === 'object'
      ? (latestTask as Record<string, unknown>).status
      : undefined;
  return String(reference.lastKnownStatus?.status ?? latestTaskStatus ?? 'draft');
};

const referenceSimilarity = (objective: string, reference: EmployeeTaskReferenceShape): number => {
  const label = continuationLabel(reference);
  const normalizedObjective = continuationWords(objective).join(' ');
  const normalizedLabel = continuationWords(label).join(' ');
  if (!normalizedObjective || !normalizedLabel) return 0;
  if (normalizedObjective === normalizedLabel) return 1;
  const ticketId = reference.delegation.canonicalTicketId?.toLowerCase();
  if (ticketId && objective.toLowerCase().includes(ticketId)) return 1;
  const objectiveWords = new Set(continuationWords(objective));
  const labelWords = new Set(continuationWords(label));
  const intersection = [...objectiveWords].filter(word => labelWords.has(word)).length;
  return intersection === 0 ? 0 : (2 * intersection) / (objectiveWords.size + labelWords.size);
};

/** Resolve an ID-less direct-report continuation without guessing across unrelated work. */
export function rankEmployeeTaskReferences<T extends EmployeeTaskReferenceShape>(
  references: readonly T[],
  objective: string,
  employeeId: string,
  lookupScope: { sessionId?: string; runId?: string } = {}
): EmployeeTaskReferenceMatch<T>[] {
  // This path has no task identifier and only ranks objectives. Session/run hints must not
  // be silently discarded in favor of a similarly named task (including read-only lookup).
  if (lookupScope.sessionId?.trim() || lookupScope.runId?.trim()) {
    throw new Error(
      'An exact delegated task identifier is required when a session or run is supplied. ' +
        'No task or session was selected; use the original task identifier or the owning employee\'s authenticated local task path.'
    );
  }
  return references
    .filter(
      reference =>
        reference.delegation.employeeId === employeeId &&
        !['completed', 'cancelled', 'failed'].includes(referenceStatus(reference))
    )
    .map(reference => {
      const score = referenceSimilarity(objective, reference);
      return {
        reference,
        taskId: reference.delegation.employeeTaskId,
        ...(reference.delegation.canonicalTicketId
          ? { ticketId: reference.delegation.canonicalTicketId }
          : {}),
        name: continuationLabel(reference) || 'Delegated task',
        status: referenceStatus(reference),
        score,
        reasons: score === 1 ? ['exact task objective match'] : ['similar task objective'],
      };
    })
    .filter(candidate => candidate.score >= 0.65)
    .sort(
      (left, right) =>
        right.score - left.score ||
        String(right.reference.updatedAt).localeCompare(String(left.reference.updatedAt))
    );
}

export function hasUnambiguousEmployeeTaskMatch<T extends EmployeeTaskReferenceShape>(
  candidates: readonly EmployeeTaskReferenceMatch<T>[]
): boolean {
  const top = candidates[0];
  if (!top) return false;
  // A unique exact normalized objective or ticket match is definitive. Similar older drafts must not
  // force a manager to recover an internal task id just because their names share most words.
  if (top.score === 1 && top.reasons.includes('exact task objective match')) {
    return candidates[1]?.score !== 1;
  }
  return !candidates[1] || top.score - candidates[1].score >= 0.15;
}

export function findRecentDuplicateCreation<T extends EmployeeTaskReferenceShape>(
  references: readonly T[],
  input: {
    employeeId: string;
    workspaceId: string;
    originSessionId: string;
    requestId: string;
    name: string;
    now: number;
  }
): T | null {
  const candidates = rankEmployeeTaskReferences(references, input.name, input.employeeId).filter(
    candidate => {
      const reference = candidate.reference;
      const updatedAt = Date.parse(reference.updatedAt);
      return (
        reference.delegation.workspaceId === input.workspaceId &&
        reference.delegation.originSessionId === input.originSessionId &&
        reference.delegation.requestId === input.requestId &&
        Number.isFinite(updatedAt) &&
        input.now - updatedAt >= 0 &&
        input.now - updatedAt <= 10 * 60_000
      );
    }
  );
  return candidates[0]?.reference ?? null;
}
