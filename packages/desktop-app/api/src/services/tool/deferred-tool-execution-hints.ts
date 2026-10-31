import { replaceJsonFileDurably } from '@aglit-ai/runtime-api/node/approvals/native-mcp-durable-json';
import * as fs from 'fs';
import * as path from 'path';
import { fenceToolUseWrite } from '@aglit-ai/runtime-api/node/approvals/native-mcp-approval-projection';

type DeferredToolStatus = 'executing' | 'completed' | 'failed';

export interface DeferredToolExecutionHint {
  toolExecutionId: string;
  toolName: string;
  displayName?: string;
  status: DeferredToolStatus;
  toolUseFilePath: string;
  softTimeoutSeconds?: number;
  completedAt?: string;
}

export interface DeferredToolExecutionHintSummary {
  executing: DeferredToolExecutionHint[];
  completed: DeferredToolExecutionHint[];
  failed: DeferredToolExecutionHint[];
}

const TOOL_EXECUTION_ID_PATTERN =
  /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

const toRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const toNonEmptyString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

const toPositiveNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;

const resolveToolExecutionId = (
  fileName: string,
  metadata: Record<string, unknown>,
  record: Record<string, unknown>
): string | null => {
  const candidates = [
    metadata.toolExecutionId,
    metadata.tool_execution_id,
    metadata.executionId,
    metadata.toolUseId,
    record.toolExecutionId,
    record.tool_execution_id,
  ];
  for (const candidate of candidates) {
    const resolved = toNonEmptyString(candidate);
    if (resolved) {
      return resolved;
    }
  }
  return fileName.match(TOOL_EXECUTION_ID_PATTERN)?.[1] ?? null;
};

const resolveStatus = (
  record: Record<string, unknown>,
  metadata: Record<string, unknown>
): DeferredToolStatus => {
  if (metadata.isExecuting === true) {
    return 'executing';
  }
  if (record.isError === true || metadata.status === 'error' || metadata.status === 'failed') {
    return 'failed';
  }
  return 'completed';
};

export async function stampDeferredToolSoftTimeout(params: {
  toolUseFilePath: string | null;
  toolExecutionId: string;
  timeoutMs: number;
  softTimeoutAt?: string;
}): Promise<void> {
  if (!params.toolUseFilePath) {
    return;
  }
  try {
    const toolUseFilePath = params.toolUseFilePath;
    await fenceToolUseWrite(toolUseFilePath, async () => {
    const raw = await fs.promises.readFile(toolUseFilePath, 'utf-8');
    const parsed = JSON.parse(raw) as unknown;
    const record = toRecord(parsed);
    if (!record) {
      return;
    }
    const currentMetadata = toRecord(record.metadata) ?? {};
    const response = toRecord(record.response) ?? {};
    // A delayed timeout must not revive a completed call or replace an approval decision.
    if (currentMetadata.isExecuting !== true ||
        currentMetadata.approvalStatus != null ||
        ['pending', 'pending_approval', 'approved', 'rejected', 'expired', 'cancelled',
         'completed', 'failed', 'error'].includes(String(currentMetadata.status)) ||
        ['pending', 'pending_approval', 'approved', 'rejected', 'expired', 'cancelled',
         'completed', 'failed', 'error'].includes(String(response.status))) return;
    const metadata = {
      ...currentMetadata,
      deferredSoftTimeout: true,
      toolExecutionId: params.toolExecutionId,
      softTimeoutAt: params.softTimeoutAt ?? new Date().toISOString(),
      softTimeoutMs: params.timeoutMs,
      status: 'executing',
      isExecuting: true,
    };
    await replaceJsonFileDurably(toolUseFilePath, JSON.stringify({ ...record, metadata }, null, 2));
    });
  } catch (error) {
    console.warn('⚠️ [DeferredToolExecutionHints] Failed to stamp soft-timeout tool-use record:', {
      toolExecutionId: params.toolExecutionId,
      toolUseFilePath: params.toolUseFilePath,
      error,
    });
  }
}

export async function stampDeferredToolResultViewed(toolUseFilePath: string): Promise<void> {
  try {
    await fenceToolUseWrite(toolUseFilePath, async () => {
    const record = toRecord(JSON.parse(await fs.promises.readFile(toolUseFilePath, 'utf-8')));
    if (!record) return;
    const metadata = toRecord(record.metadata) ?? {};
    // Pending reads are not delivery of a final result. Leave their recovery hint intact.
    if (metadata.deferredSoftTimeout !== true || metadata.isExecuting === true ||
        ['pending', 'pending_approval', 'PENDING_APPROVAL'].includes(String(metadata.status)) ||
        ['pending', 'pending_approval', 'PENDING_APPROVAL'].includes(String(metadata.approvalStatus)) ||
        ['pending', 'pending_approval', 'PENDING_APPROVAL'].includes(String(toRecord(record.response)?.status)) ||
        metadata.deferredResultViewedAt) return;
    await replaceJsonFileDurably(toolUseFilePath, JSON.stringify({
      ...record,
      metadata: { ...metadata, deferredResultViewedAt: new Date().toISOString() },
    }, null, 2));
    });
  } catch (error) {
    console.warn('[DeferredToolExecutionHints] Failed to record final result delivery:', error);
  }
}

export async function findDeferredToolExecutionHints(
  sessionPath: string,
  options: { limit?: number } = {}
): Promise<DeferredToolExecutionHintSummary> {
  const summary: DeferredToolExecutionHintSummary = {
    executing: [],
    completed: [],
    failed: [],
  };
  const toolUseDir = path.join(sessionPath, 'tool-use');
  const limit = Math.max(1, options.limit ?? 5);
  let entries: string[] = [];
  try {
    entries = await fs.promises.readdir(toolUseDir);
  } catch {
    return summary;
  }

  const candidates = entries
    .filter(entry => entry.endsWith('.json'))
    .map(entry => path.join(toolUseDir, entry))
    .sort((a, b) => b.localeCompare(a));

  for (const filePath of candidates) {
    if (
      summary.executing.length + summary.completed.length + summary.failed.length >=
      limit
    ) {
      break;
    }
    try {
      const raw = await fs.promises.readFile(filePath, 'utf-8');
      const record = toRecord(JSON.parse(raw));
      if (!record) {
        continue;
      }
      const metadata = toRecord(record.metadata) ?? {};
      if (metadata.deferredSoftTimeout !== true ||
          (metadata.isExecuting !== true && metadata.deferredResultViewedAt)) {
        continue;
      }
      const request = toRecord(record.request) ?? {};
      const toolExecutionId = resolveToolExecutionId(path.basename(filePath), metadata, record);
      if (!toolExecutionId) {
        continue;
      }
      const timeoutMs = toPositiveNumber(metadata.softTimeoutMs);
      const hint: DeferredToolExecutionHint = {
        toolExecutionId,
        toolName: toNonEmptyString(request.toolName) ?? 'unknown_tool',
        displayName: toNonEmptyString(metadata.displayName),
        status: resolveStatus(record, metadata),
        toolUseFilePath: filePath,
        ...(timeoutMs ? { softTimeoutSeconds: Math.max(1, Math.round(timeoutMs / 1000)) } : {}),
        ...(toNonEmptyString(metadata.completedAt)
          ? { completedAt: toNonEmptyString(metadata.completedAt) }
          : {}),
      };
      summary[hint.status === 'executing' ? 'executing' : hint.status].push(hint);
    } catch {
      continue;
    }
  }

  return summary;
}

const formatHintList = (items: DeferredToolExecutionHint[]): string =>
  items
    .map(item => {
      const label = item.displayName ? `${item.displayName} (${item.toolName})` : item.toolName;
      return `${label}: ${item.toolExecutionId}`;
    })
    .join(', ');

export function buildDeferredToolExecutionRecoveryHint(
  summary: DeferredToolExecutionHintSummary
): string | null {
  const lines: string[] = [];
  if (summary.completed.length > 0) {
    lines.push(
      `DEFERRED TOOL RESULT READY: A previously soft-timed tool has completed: ${formatHintList(
        summary.completed
      )}. Before retrying, cancelling, or finalizing related todos, call p1_system action="view_tool_result" with that toolExecutionId and use the returned output/proof.`
    );
  }
  if (summary.executing.length > 0) {
    lines.push(
      `DEFERRED TOOL STILL RUNNING: ${formatHintList(
        summary.executing
      )}. Do not duplicate this work yet. First call p1_system action="wait" with the same toolExecutionId, then p1_system action="view_tool_result".`
    );
  }
  if (summary.failed.length > 0) {
    lines.push(
      `DEFERRED TOOL FAILED: ${formatHintList(
        summary.failed
      )}. Inspect it with p1_system action="view_tool_result" before choosing a fallback, so recovery uses the actual error and any proof/fallback context.`
    );
  }
  return lines.length > 0 ? lines.join('\n') : null;
}
