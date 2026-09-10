import { useEffect, useState } from 'react';

import type { ToolExecutionRecord } from '@aglit-ai/types';

import { isToolExecutionPendingOrExecuting } from '../shared/toolExecutionStatus';

export const isWaitPreviewExecution = (tool: ToolExecutionRecord | null | undefined): boolean =>
  Boolean(
    tool &&
    (tool.toolId === 'p1_system' || tool.toolName === 'p1_system') &&
    (tool.arguments as { action?: string } | undefined)?.action === 'wait'
  );

export function WaitPreviewBadge({ execution, overlay = true }: { execution: ToolExecutionRecord; overlay?: boolean }) {
  const [now, setNow] = useState(Date.now);
  const running = isToolExecutionPendingOrExecuting(execution);
  useEffect(() => {
    if (!running) return;
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [running]);
  const seconds = Number((execution.arguments as { seconds?: number } | undefined)?.seconds ?? 30);
  const rawStart = execution.startedAt ?? execution.timestamp;
  const start =
    rawStart instanceof Date
      ? rawStart.getTime()
      : typeof rawStart === 'number'
        ? rawStart
        : Date.parse(String(rawStart));
  const remaining = Math.max(
    0,
    Math.ceil(seconds - (Number.isFinite(start) ? (now - start) / 1000 : 0))
  );
  return (
    <span
      data-wait-preview-badge
      className={`pointer-events-none rounded-full border border-white/20 bg-black/75 px-2 py-1 text-[10px] font-medium tabular-nums text-white shadow-sm backdrop-blur-sm ${overlay ? 'absolute top-0 right-2 z-10 -translate-y-1/2' : 'inline-flex'}`}
    >
      {execution.isError
        ? 'Wait interrupted'
        : running
          ? remaining > 0
            ? `Waiting · ${remaining}s`
            : 'Continuing…'
          : 'Wait finished'}
    </span>
  );
}
