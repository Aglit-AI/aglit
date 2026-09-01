import type { ToolExecutionRecord } from '@aglit-ai/types';

import { normalizeToolIdentifier } from '../toolIdentifiers';

export type CompletedTodoProofItem = {
  id: string;
  content: string;
  proofLabel?: string;
  /** Original scoped proof asset reference. Do not rewrite it while storing message metadata. */
  proofImagePath?: string;
};

const readTrimmedString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const resolveToolAction = (tool: ToolExecutionRecord): string => {
  const rawArgs =
    tool.arguments && typeof tool.arguments === 'object'
      ? (tool.arguments as Record<string, unknown>)
      : null;
  const argsAction = typeof rawArgs?.action === 'string' ? rawArgs.action : '';
  const metaAction =
    typeof (tool.metadata as Record<string, unknown> | undefined)?.action === 'string'
      ? ((tool.metadata as Record<string, unknown>)?.action as string)
      : '';
  return argsAction || metaAction || '';
};

const isTodoMarkDoneTool = (tool: ToolExecutionRecord): boolean => {
  const normalizedToolId = normalizeToolIdentifier(tool.toolId || tool.toolName || '');
  if (normalizedToolId !== 'p1_todo') {
    return false;
  }
  return resolveToolAction(tool).toLowerCase() === 'mark_done';
};

export const resolveCompletedTodoProofItem = (
  tool: ToolExecutionRecord
): CompletedTodoProofItem | null => {
  if (tool.isError || !isTodoMarkDoneTool(tool)) {
    return null;
  }
  const resultEnvelope = asRecord(tool.result);
  // Persisted BaseTool results wrap the tool's canonical payload in `_meta.result`.
  // Prefer that payload while retaining support for older unwrapped executions.
  const rawResult = asRecord(asRecord(resultEnvelope?._meta)?.result) ?? resultEnvelope;
  const rawArgs =
    tool.arguments && typeof tool.arguments === 'object'
      ? (tool.arguments as Record<string, unknown>)
      : null;
  const status = typeof rawResult?.status === 'string' ? rawResult.status : '';
  const cancelledType =
    typeof rawResult?.cancelledType === 'string'
      ? rawResult.cancelledType
      : typeof rawArgs?.cancelledType === 'string'
        ? rawArgs.cancelledType
        : '';
  if (status === 'cancelled' || cancelledType) {
    return null;
  }
  const id =
    typeof rawResult?.todoId === 'string'
      ? rawResult.todoId
      : typeof rawArgs?.todoId === 'string'
        ? rawArgs.todoId
        : '';
  const content = typeof rawResult?.content === 'string' ? rawResult.content.trim() : '';
  if (!id || !content) {
    return null;
  }
  const proof =
    rawResult?.proof && typeof rawResult.proof === 'object'
      ? (rawResult.proof as Record<string, unknown>)
      : null;
  const proofLabel =
    typeof proof?.displayName === 'string' && proof.displayName.trim().length > 0
      ? proof.displayName.trim()
      : typeof proof?.toolName === 'string' && proof.toolName.trim().length > 0
        ? proof.toolName.trim()
        : undefined;
  const proofImagePath =
    readTrimmedString(proof?.framePath) ??
    readTrimmedString(proof?.sourceFramePath) ??
    readTrimmedString(proof?.imageAssetUri) ??
    readTrimmedString(proof?.sessionAssetUri) ??
    readTrimmedString(proof?.screenshotPath);
  return {
    id,
    content,
    ...(proofLabel ? { proofLabel } : {}),
    ...(proofImagePath ? { proofImagePath } : {}),
  };
};

export const collectCompletedTodoProofItems = (
  tools: ToolExecutionRecord[],
  resolveTimestamp: (tool: ToolExecutionRecord) => number,
  startMs: number,
  endMs: number
): CompletedTodoProofItem[] => {
  const seen = new Set<string>();
  return tools
    .filter(tool => {
      const timestamp = resolveTimestamp(tool);
      return timestamp >= startMs && timestamp <= endMs;
    })
    .map(resolveCompletedTodoProofItem)
    .filter((item): item is CompletedTodoProofItem => item !== null)
    .filter(item => {
      if (seen.has(item.id)) {
        return false;
      }
      seen.add(item.id);
      return true;
    });
};

export const resolveCompletedTodoProofItemsFromMetadata = (
  metadata: Record<string, unknown> | undefined
): CompletedTodoProofItem[] => {
  const rawItems = metadata?.completedTodoProofItems;
  if (!Array.isArray(rawItems)) {
    return [];
  }
  return rawItems
    .map(item => {
      if (!item || typeof item !== 'object') {
        return null;
      }
      const record = item as Record<string, unknown>;
      const id = typeof record.id === 'string' ? record.id.trim() : '';
      const content = typeof record.content === 'string' ? record.content.trim() : '';
      const proofLabel =
        typeof record.proofLabel === 'string' && record.proofLabel.trim().length > 0
          ? record.proofLabel.trim()
          : undefined;
      const proofImagePath = readTrimmedString(record.proofImagePath);
      if (!id || !content) {
        return null;
      }
      return {
        id,
        content,
        ...(proofLabel ? { proofLabel } : {}),
        ...(proofImagePath ? { proofImagePath } : {}),
      };
    })
    .filter((item): item is CompletedTodoProofItem => item !== null);
};
