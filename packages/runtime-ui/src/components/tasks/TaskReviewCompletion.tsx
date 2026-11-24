import { useRef } from 'react';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { useUpdateTask } from '../../hooks/useTasks';
import { humanReviewCompletion } from './taskStatus';

const verdictButton = 'inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-[var(--aglit-color-border)] text-[var(--aglit-color-secondary)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50';

/** One line: "Is this task done?" with thumbs up (complete it) and thumbs down (say what to fix). */
export function ReviewVerdict({ busy = false, onDone, onNotDone, className = '' }: {
  busy?: boolean;
  onDone(): void;
  onNotDone(): void;
  className?: string;
}) {
  return <div className={`flex items-center gap-2 ${className}`}>
    <span className="min-w-0 flex-1 text-sm text-[var(--aglit-color-text)]">Is this task done?</span>
    <button type="button" disabled={busy} onClick={onDone} aria-label="Yes, it is done" title="Yes, it is done"
      className={`${verdictButton} hover:enabled:border-emerald-500/60 hover:enabled:bg-emerald-500/10 hover:enabled:text-emerald-600`}>
      <ThumbsUp size={15} aria-hidden="true" />
    </button>
    <button type="button" disabled={busy} onClick={onNotDone} aria-label="No, it needs changes" title="No, it needs changes"
      className={`${verdictButton} hover:enabled:border-red-500/60 hover:enabled:bg-red-500/10 hover:enabled:text-[var(--aglit-color-danger)]`}>
      <ThumbsDown size={15} aria-hidden="true" />
    </button>
  </div>;
}

/** Puts the cursor in the chat input next to a verdict, so "not done" goes straight to saying why. */
export function focusNearbyComposer(from: Element | null) {
  const scope = from?.closest('footer, [data-review-scope]');
  // Wait a frame so a prefilled draft has rendered, then put the caret at its end.
  window.requestAnimationFrame(() => {
    const field = scope?.querySelector<HTMLElement>('[contenteditable="true"], textarea');
    if (!field) return;
    field.focus();
    if (field instanceof HTMLTextAreaElement) field.setSelectionRange(field.value.length, field.value.length);
    else window.getSelection()?.selectAllChildren(field), window.getSelection()?.collapseToEnd();
  });
}

/** Ready for review in a chat: thumbs up completes the task; thumbs down moves to the chat input. */
export function TaskReviewCompletion({ taskId, employeeId, deviceId, onCompleted, onError, onRequestChanges, className = '' }: {
  taskId: string;
  employeeId: string;
  deviceId?: string | null;
  onCompleted?: () => void;
  onError?: (message: string) => void;
  onRequestChanges?: () => void;
  className?: string;
}) {
  const reviewMutation = useUpdateTask(deviceId ? { deviceId } : undefined);
  const root = useRef<HTMLDivElement>(null);
  return <div ref={root} className={className}>
    <ReviewVerdict busy={reviewMutation.isPending}
      onDone={() => reviewMutation.mutate({ taskId, employeeId, deviceId: deviceId || undefined, updates: humanReviewCompletion },
        { onSuccess: () => onCompleted?.(), onError: error => onError?.(error.message) })}
      onNotDone={() => { onRequestChanges?.(); focusNearbyComposer(root.current); }} />
  </div>;
}
