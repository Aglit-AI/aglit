import { useEffect, useState } from 'react';

import type { ToolExecutionRecord } from '@aglit-ai/types';

import { isToolExecutionPendingOrExecuting } from '../shared/toolExecutionStatus';
import { normalizeToolIdentifier } from '../toolIdentifiers';
import { resolveToolReason } from '../utils/toolReason';

const getRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

export const isWaitPreviewExecution = (
  execution: ToolExecutionRecord | null | undefined
): boolean => {
  if (!execution) return false;
  const metadata = getRecord(execution.metadata);
  const normalizedToolId = normalizeToolIdentifier(
    execution.toolId ||
      execution.toolName ||
      (typeof metadata?.resolvedToolId === 'string' ? metadata.resolvedToolId : '')
  );
  const args = getRecord(execution.arguments);
  const action =
    typeof args?.action === 'string'
      ? args.action.trim().toLowerCase()
      : typeof metadata?.action === 'string'
        ? metadata.action.trim().toLowerCase()
        : normalizedToolId.startsWith('p1_system_')
          ? normalizedToolId.slice('p1_system_'.length)
          : '';
  return (
    (normalizedToolId === 'p1_system' || normalizedToolId.startsWith('p1_system_')) &&
    action === 'wait'
  );
};

const resolveWaitSeconds = (execution: ToolExecutionRecord): number | null => {
  const args = getRecord(execution.arguments);
  const result = getRecord(execution.result);
  const structuredContent = getRecord(result?.structuredContent);
  const value =
    args?.seconds ?? structuredContent?.requestedSeconds ?? structuredContent?.effectiveSeconds;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
};

export function WaitPillLabel({ execution }: { execution: ToolExecutionRecord }) {
  const [now, setNow] = useState(Date.now);
  const running = isToolExecutionPendingOrExecuting(execution);
  useEffect(() => {
    if (!running) return;
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [running]);
  return (
    <span data-wait-pill-label className="tabular-nums">
      {formatWaitPillLabel(execution, now)}
    </span>
  );
}

export const formatWaitPillLabel = (
  execution: ToolExecutionRecord,
  now = Date.now()
): string => {
  const running = isToolExecutionPendingOrExecuting(execution);
  const seconds = resolveWaitSeconds(execution);
  const rawStart = execution.startedAt ?? execution.timestamp;
  const start =
    rawStart instanceof Date
      ? rawStart.getTime()
      : typeof rawStart === 'number'
        ? rawStart
        : Date.parse(String(rawStart));
  const remaining =
    seconds === null
      ? null
      : Math.max(0, Math.ceil(seconds - (Number.isFinite(start) ? (now - start) / 1000 : 0)));
  const reason = resolveToolReason(execution);
  const timingLabel = execution.isError
    ? 'Wait interrupted'
    : running
      ? remaining === null
        ? 'Wait'
        : remaining > 0
          ? `Wait (${remaining}s)`
          : 'Wait (continuing…)'
      : 'Wait finished';
  return reason && reason.trim().toLowerCase() !== 'wait'
    ? `${reason} · ${timingLabel}`
    : timingLabel;
};
