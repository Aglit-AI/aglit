import React from 'react';

import { Loader2, Sparkles } from 'lucide-react';

type WorkspaceTaskReviewSummaryProps = {
  text?: string | null;
  updatedLabel: string;
  refreshing?: boolean;
  onOpen?: () => void;
  onRefresh?: () => void;
};

export function WorkspaceTaskReviewSummary({
  text,
  updatedLabel,
  refreshing = false,
  onOpen,
  onRefresh,
}: WorkspaceTaskReviewSummaryProps) {
  const content = (
    <>
      <Sparkles className="h-4 w-4 shrink-0 text-neutral-950" aria-hidden="true" />
      <span className="min-w-0 overflow-hidden text-left">
        <span
          className="block truncate text-[12px] font-semibold leading-4 text-slate-900 sm:text-[13px]"
          data-workspace-task-review-text="true"
          aria-live="polite"
        >
          {text || 'Get a task progress update'}
        </span>
        <span className="mt-0.5 block truncate text-[10.5px] font-medium leading-3 text-slate-500">
          {refreshing ? 'Refreshing workspace audit…' : updatedLabel}
        </span>
      </span>
    </>
  );

  return (
    <div
      className="flex h-11 w-full min-w-0 max-w-[620px] items-center gap-2 overflow-hidden rounded-xl border border-neutral-200 bg-white px-3 shadow-sm shadow-neutral-950/5"
      data-workspace-task-review-summary="true"
    >
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-lg text-left transition hover:opacity-75"
          aria-label="Open task review summary"
        >
          {content}
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">{content}</div>
      )}
      {onRefresh ? (
        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-neutral-950 bg-neutral-950 px-2.5 text-xs font-semibold text-white shadow-sm transition hover:bg-neutral-800 disabled:cursor-not-allowed disabled:border-neutral-200 disabled:bg-neutral-100 disabled:text-neutral-400"
          aria-label="Get task status update"
          title="Get task status update"
        >
          {refreshing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Sparkles className="h-3.5 w-3.5" />
          )}
          <span className="hidden xl:inline">Get Update</span>
        </button>
      ) : null}
    </div>
  );
}
