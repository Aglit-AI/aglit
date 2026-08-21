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
      <span className="hidden min-w-0 overflow-hidden text-left min-[721px]:block">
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
      className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-sm shadow-neutral-950/5 min-[721px]:h-11 min-[721px]:w-full min-[721px]:min-w-0 min-[721px]:justify-start min-[721px]:px-3"
      data-workspace-task-review-summary="true"
    >
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          className="flex h-full w-full min-w-0 items-center justify-center gap-2 overflow-hidden rounded-lg text-left transition hover:opacity-75 min-[721px]:justify-start"
          aria-label="Open Agent Review"
          title="Open Agent Review"
        >
          {content}
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 items-center justify-center gap-2 overflow-hidden min-[721px]:justify-start">
          {content}
        </div>
      )}
    </div>
  );
}
