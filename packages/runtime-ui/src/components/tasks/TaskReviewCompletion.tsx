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
    <div className={`flex items-center justify-between gap-3 rounded-xl bg-emerald-50 px-3 py-2 text-emerald-950 ${className}`}>
      <span className="text-sm font-semibold">Ready for review</span>
      <button type="button" disabled={reviewMutation.isPending} className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
        onClick={() => reviewMutation.mutate({ taskId, employeeId, deviceId: deviceId || undefined, updates: humanReviewCompletion },
          { onSuccess: () => onCompleted?.(), onError: error => onError?.(error.message) })}>
        Looks Good!
      </button>
    </div>
  );
}
