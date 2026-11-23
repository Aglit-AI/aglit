import { useUpdateTask } from '../../hooks/useTasks';
import { humanReviewCompletion } from './taskStatus';

/** "Ready for review" with the Looks Good! action that completes the task after human review. */
export function TaskReviewCompletion({ taskId, employeeId, deviceId, onCompleted, onError, className = '' }: {
  taskId: string;
  employeeId: string;
  deviceId?: string | null;
  onCompleted?: () => void;
  onError?: (message: string) => void;
  className?: string;
}) {
  const reviewMutation = useUpdateTask(deviceId ? { deviceId } : undefined);
  return (
    <div className={`flex items-center justify-between gap-3 rounded-xl bg-[var(--aglit-color-success-surface)] px-3 py-2 text-[var(--aglit-color-success)] ${className}`}>
      <div className="min-w-0">
        <span className="text-sm font-semibold">Ready for review</span>
        <p className="mt-1 text-xs text-[var(--aglit-color-secondary)]">Review the employee’s work and todo proof.</p>
      </div>
      <button type="button" disabled={reviewMutation.isPending} className="min-h-11 shrink-0 rounded-lg bg-[var(--aglit-color-success)] px-4 py-2 text-sm font-semibold text-[var(--aglit-color-on-success)] disabled:opacity-60"
        onClick={() => reviewMutation.mutate({ taskId, employeeId, deviceId: deviceId || undefined, updates: humanReviewCompletion },
          { onSuccess: () => onCompleted?.(), onError: error => onError?.(error.message) })}>
        Looks Good!
      </button>
    </div>
  );
}
