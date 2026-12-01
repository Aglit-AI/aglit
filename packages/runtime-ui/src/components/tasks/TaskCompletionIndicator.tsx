import { useEffect, useState } from 'react';
import { Check, ListChecks } from 'lucide-react';

const completionEvent = 'aglit:explicit-task-completion';
type TaskCompletionChange = { taskId: string; completedAt?: string; animate: boolean };

/** A save receipt lives only in the document where the person updated the task. */
export function announceTaskCompletion(change: TaskCompletionChange) {
  document.dispatchEvent(new CustomEvent<TaskCompletionChange>(completionEvent, { detail: change }));
}

export function subscribeTaskCompletion(listener: (change: TaskCompletionChange) => void) {
  const onChange = (event: Event) => listener((event as CustomEvent<TaskCompletionChange>).detail);
  document.addEventListener(completionEvent, onChange);
  return () => document.removeEventListener(completionEvent, onChange);
}

export function TaskCompletionIndicator({ taskId, humanCompletedAt, progress, sizeClass, iconSize, showChecklist = false }: {
  taskId?: string;
  humanCompletedAt?: string;
  progress: number;
  sizeClass: string;
  iconSize: number;
  showChecklist?: boolean;
}) {
  const [receipt, setReceipt] = useState<TaskCompletionChange>();
  useEffect(() => {
    if (!taskId) return;
    return subscribeTaskCompletion(change => {
      if (change.taskId === taskId) setReceipt(change.animate ? change : undefined);
    });
  }, [taskId]);
  const animate = receipt?.taskId === taskId && Boolean(receipt?.completedAt);
  const checked = Boolean(humanCompletedAt) || animate;
  const filled = checked || progress === 1;
  const label = checked ? 'Task marked complete' : progress === 1 ? 'All todos resolved' : `${Math.floor(progress * 100)}% of todos resolved`;

  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-task-completion-indicator={checked ? 'human-completed' : filled ? 'todos-complete' : 'in-progress'}
      className={`aglit-task-completion-indicator relative inline-flex shrink-0 ${sizeClass} items-center justify-center rounded-full`}
    >
      {!filled && (
        <svg viewBox="0 0 32 32" className="pointer-events-none absolute inset-0 h-full w-full -rotate-90" fill="none" aria-hidden="true">
          <circle cx="16" cy="16" r="14.5" stroke="currentColor" strokeWidth="2.5" className="aglit-todo-track" />
          {progress > 0 && (
            <circle cx="16" cy="16" r="14.5" pathLength="1" stroke="currentColor" strokeWidth="2.5"
              strokeLinecap="round" strokeDasharray={`${progress} 1`} className="aglit-todo-progress" />
          )}
        </svg>
      )}
      {checked && <Check size={iconSize} aria-hidden="true" />}
      {!filled && showChecklist && <ListChecks size={iconSize} aria-hidden="true" />}
      {animate && (
        <svg viewBox="0 0 32 32"
          className="aglit-task-completion-splash aglit-todo-progress pointer-events-none absolute inset-0 h-full w-full overflow-visible"
          fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"
          onAnimationEnd={() => setReceipt(undefined)}
        >
          <path d="M16 -2v-4m0 40v4M-2 16h-4m40 0h4M3 3 0 0m29 3 3-3M3 29l-3 3m29-3 3 3" />
          <path d="M9 -1h.01M33 9h.01M23 33h.01M-1 23h.01" strokeWidth="2.5" />
        </svg>
      )}
    </span>
  );
}
