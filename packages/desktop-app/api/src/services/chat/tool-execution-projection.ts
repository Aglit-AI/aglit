import type { ToolExecutionRecord } from '@aglit-ai/types';

const MAX_PROJECTION_DEPTH = 6;
const MAX_PROJECTION_OBJECT_KEYS = 40;
const MAX_PROJECTION_ARRAY_ITEMS = 24;
const MAX_PROJECTION_STRING_LENGTH = 8_000;

type ProjectionState = { truncated: boolean };

const projectValue = (value: unknown, state: ProjectionState, depth = 0): unknown => {
  if (typeof value === 'string') {
    if (value.length <= MAX_PROJECTION_STRING_LENGTH) {
      return value;
    }
    state.truncated = true;
    return value.slice(0, MAX_PROJECTION_STRING_LENGTH);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (depth >= MAX_PROJECTION_DEPTH) {
    state.truncated = true;
    return null;
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_PROJECTION_ARRAY_ITEMS) {
      state.truncated = true;
    }
    return value
      .slice(0, MAX_PROJECTION_ARRAY_ITEMS)
      .map(item => projectValue(item, state, depth + 1));
  }

  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > MAX_PROJECTION_OBJECT_KEYS) {
    state.truncated = true;
  }
  return Object.fromEntries(
    entries
      .slice(0, MAX_PROJECTION_OBJECT_KEYS)
      .map(([key, entry]) => [key, projectValue(entry, state, depth + 1)])
  );
};

export const projectToolExecutionsForChat = (
  executions: ToolExecutionRecord[],
  includeFullToolData: boolean
): ToolExecutionRecord[] => {
  if (includeFullToolData) {
    return executions;
  }

  return executions.map(execution => {
    const { fullToolData: _fullToolData, ...summary } = execution as ToolExecutionRecord & {
      fullToolData?: unknown;
    };
    const state: ProjectionState = { truncated: false };
    const argumentsProjection = projectValue(summary.arguments, state);
    const resultProjection = projectValue(summary.result, state);
    const metadataProjection = projectValue(summary.metadata, state);
    return {
      ...summary,
      arguments: argumentsProjection as ToolExecutionRecord['arguments'],
      result: resultProjection as ToolExecutionRecord['result'],
      metadata: {
        ...((metadataProjection && typeof metadataProjection === 'object'
          ? metadataProjection
          : {}) as ToolExecutionRecord['metadata']),
        ...(state.truncated ? { projectionTruncated: true } : {}),
      },
    };
  });
};
