import { Sparkles } from 'lucide-react';

type WorkspaceTaskReviewSummaryProps = {
  text?: string | null;
  updatedLabel: string;
  onOpen?: () => void;
};

export function WorkspaceTaskReviewSummary({
  text,
  updatedLabel,
  onOpen,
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
          {text || 'Open task summaries'}
        </span>
        <span className="mt-0.5 block truncate text-[10.5px] font-medium leading-3 text-slate-500">
          {updatedLabel}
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
    </div>
  );
}
