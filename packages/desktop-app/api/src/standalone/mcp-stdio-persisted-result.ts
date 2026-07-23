import * as fs from 'fs';
import * as path from 'path';

export type McpToolExecutionResponse = {
  result?: Record<string, unknown>;
  error?: { message?: string; data?: unknown };
};

type PersistedToolExecutionRecord = {
  response?: unknown;
  metadata?: { isExecuting?: unknown };
};

type PersistedToolExecutionState = {
  response: Record<string, unknown> | null;
  isExecuting: boolean;
};

type ExecuteToolWithPersistedResultRecoveryOptions = {
  executeOnce: () => Promise<{ data: McpToolExecutionResponse }>;
  sessionPath: string;
  toolExecutionId: string;
  timeoutMs: number;
  pollIntervalMs?: number;
  transportFailureGraceMs?: number;
  log?: (message: string) => void;
};

const readPersistedToolExecutionState = async (
  sessionPath: string,
  toolExecutionId: string
): Promise<PersistedToolExecutionState | null> => {
  const toolUseDir = path.join(sessionPath, 'tool-use');
  let entries: string[];
  try {
    entries = await fs.promises.readdir(toolUseDir);
  } catch (error: any) {
    if (error?.code === 'ENOENT') {
      return null;
    }
    throw error;
  }

  const suffix = `_${toolExecutionId}.json`;
  const matchingEntries = entries.filter(entry => entry.endsWith(suffix));
  for (const entry of matchingEntries) {
    try {
      const raw = await fs.promises.readFile(path.join(toolUseDir, entry), 'utf8');
      const record = JSON.parse(raw) as PersistedToolExecutionRecord;
      if (
        record.metadata?.isExecuting === false &&
        record.response !== null &&
        typeof record.response === 'object'
      ) {
        return {
          response: record.response as Record<string, unknown>,
          isExecuting: false,
        };
      }
      return {
        response: null,
        isExecuting: record.metadata?.isExecuting === true,
      };
    } catch (error: any) {
      if (error?.code !== 'ENOENT' && !(error instanceof SyntaxError)) {
        throw error;
      }
    }
  }
  return null;
};

const readPersistedToolResult = async (
  sessionPath: string,
  toolExecutionId: string
): Promise<Record<string, unknown> | null> =>
  (await readPersistedToolExecutionState(sessionPath, toolExecutionId))?.response ?? null;

const waitForPersistedToolResult = async (
  sessionPath: string,
  toolExecutionId: string,
  pollIntervalMs: number,
  isCancelled: () => boolean
): Promise<Record<string, unknown>> => {
  while (!isCancelled()) {
    const result = await readPersistedToolResult(sessionPath, toolExecutionId);
    if (result) {
      return result;
    }
    await new Promise(resolve => setTimeout(resolve, pollIntervalMs));
  }
  return new Promise<Record<string, unknown>>(() => undefined);
};

export const executeToolWithPersistedResultRecovery = async ({
  executeOnce,
  sessionPath,
  toolExecutionId,
  timeoutMs,
  pollIntervalMs = 250,
  transportFailureGraceMs = 2_000,
  log = () => undefined,
}: ExecuteToolWithPersistedResultRecoveryOptions): Promise<McpToolExecutionResponse> => {
  let cancelled = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let transportFailureGraceTimeout: ReturnType<typeof setTimeout> | undefined;
  const transportResult = executeOnce().then(
    ({ data }) => ({
      source: 'transport' as const,
      response: data,
    }),
    error => ({
      source: 'transport-error' as const,
      error,
    })
  );
  const persistedResult = waitForPersistedToolResult(
    sessionPath,
    toolExecutionId,
    Math.max(10, pollIntervalMs),
    () => cancelled
  ).then(result => ({
    source: 'persistence' as const,
    response: { result } satisfies McpToolExecutionResponse,
  }));
  const timedOut = new Promise<never>((_, reject) => {
    timeout = setTimeout(
      () =>
        reject(
          new Error(
            `Tool transport and persisted result did not settle within ${timeoutMs}ms (toolExecutionId: ${toolExecutionId})`
          )
        ),
      Math.max(1, timeoutMs)
    );
  });

  try {
    let outcome = await Promise.race([transportResult, persistedResult, timedOut]);
    if (outcome.source === 'transport-error') {
      const transportFailure = outcome;
      outcome = await Promise.race([
        persistedResult,
        timedOut,
        new Promise<typeof transportFailure>(resolve => {
          transportFailureGraceTimeout = setTimeout(
            () => resolve(transportFailure),
            Math.max(0, transportFailureGraceMs)
          );
        }),
      ]);
      if (outcome.source === 'transport-error') {
        const persistedState = await readPersistedToolExecutionState(sessionPath, toolExecutionId);
        if (!persistedState?.isExecuting) {
          throw outcome.error;
        }
        log(
          `Transport disconnected from persisted in-progress tool; awaiting completion: ${toolExecutionId}`
        );
        outcome = await Promise.race([persistedResult, timedOut]);
      }
    }
    if (outcome.source === 'persistence') {
      log(`Recovered completed tool result from persistence: ${toolExecutionId}`);
    }
    return outcome.response;
  } finally {
    cancelled = true;
    if (timeout) {
      clearTimeout(timeout);
    }
    if (transportFailureGraceTimeout) {
      clearTimeout(transportFailureGraceTimeout);
    }
  }
};
