import { useEffect, useState } from 'react';
import { Check, ListChecks } from 'lucide-react';
import { readTaskCompletionStatus, type TaskCompletionStatus } from '../../utils/persistedTaskTitle';

const completionEvent = 'aglit:task-completion';
type TaskCompletionChange = { taskId: string; status: string; resolution?: string };
type CompletionReceipt = { taskId: string; status?: TaskCompletionStatus; animate: boolean };

/** Keep a task update visible locally while the saved task state refreshes. */
export function announceTaskCompletion(change: TaskCompletionChange) {
  document.dispatchEvent(new CustomEvent<TaskCompletionChange>(completionEvent, { detail: change }));
}

export function subscribeTaskCompletion(listener: (change: TaskCompletionChange) => void) {
  const onChange = (event: Event) => listener((event as CustomEvent<TaskCompletionChange>).detail);
  document.addEventListener(completionEvent, onChange);
  return () => document.removeEventListener(completionEvent, onChange);
}

export function TaskCompletionIndicator({ taskId, taskCompletionStatus, completionPending, progress, sizeClass, iconSize, showChecklist = false }: {
  taskId?: string;
  taskCompletionStatus?: TaskCompletionStatus;
  completionPending?: boolean;
  progress: number;
  sizeClass: string;
  iconSize: number;
  showChecklist?: boolean;
}) {
  const [receipt, setReceipt] = useState<CompletionReceipt>();
  useEffect(() => {
    if (!taskId) return;
    return subscribeTaskCompletion(change => {
      if (change.taskId !== taskId) return;
      const status = readTaskCompletionStatus(change);
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      setReceipt(previous => {
        if (previous?.taskId === taskId && previous.status === status) return previous;
        const priorStatus = previous?.taskId === taskId ? previous.status : taskCompletionStatus;
        return { taskId, status, animate: status === 'completed' && priorStatus !== 'completed' && !reducedMotion };
      });
    });
  }, [taskId, taskCompletionStatus]);
  const currentReceipt = receipt?.taskId === taskId ? receipt : undefined;
  const animate = currentReceipt?.animate === true;
  const status = currentReceipt ? currentReceipt.status : taskCompletionStatus;
  const checked = status === 'completed';
  const taskCancelled = status === 'cancelled';
  // Keep the confirmed change visible until the persisted task metadata catches up.
  useEffect(() => {
    if (currentReceipt && !animate && currentReceipt.status === taskCompletionStatus) {
      setReceipt(previous => previous === currentReceipt ? undefined : previous);
    }
  }, [animate, currentReceipt, taskCompletionStatus]);
  // Wait for the initial task read before showing checklist progress.
  if (completionPending && !currentReceipt && !status) {
    return <span aria-hidden="true" className={`inline-flex shrink-0 ${sizeClass}`} />;
  }
  const todosComplete = progress === 1;
  const label = taskCancelled ? 'Task canceled' : checked ? 'Task marked complete' : todosComplete ? 'All todos resolved' : `${Math.floor(progress * 100)}% of todos resolved`;

  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-task-completion-indicator={taskCancelled ? 'cancelled' : checked ? 'completed' : todosComplete ? 'todos-complete' : 'in-progress'}
      className={`aglit-task-completion-indicator relative inline-flex shrink-0 ${sizeClass} items-center justify-center rounded-full`}
    >
      {!taskCancelled && !checked && (
        <svg viewBox="0 0 32 32" className="pointer-events-none absolute inset-0 h-full w-full -rotate-90" fill="none" aria-hidden="true">
          <circle cx="16" cy="16" r="14.5" stroke="currentColor" strokeWidth="2.5" className="aglit-todo-track" />
          {progress > 0 && (
            <circle cx="16" cy="16" r="14.5" pathLength="1" stroke="currentColor" strokeWidth="2.5"
              strokeLinecap="round" strokeDasharray={todosComplete ? undefined : `${progress} 1`} className="aglit-todo-progress" />
          )}
        </svg>
      )}
      {checked && <Check size={iconSize} aria-hidden="true" />}
      {!checked && (showChecklist || todosComplete) && <ListChecks size={iconSize} aria-hidden="true" />}
      {animate && !taskCancelled && (
        <svg viewBox="0 0 32 32"
          className="aglit-task-completion-splash aglit-todo-progress pointer-events-none absolute inset-0 h-full w-full overflow-visible"
          fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"
          onAnimationEnd={() => setReceipt(previous =>
            previous && previous === currentReceipt ? { ...previous, animate: false } : previous)}
        >
          <path d="M16 -2v-4m0 40v4M-2 16h-4m40 0h4M3 3 0 0m29 3 3-3M3 29l-3 3m29-3 3 3" />
          <path d="M9 -1h.01M33 9h.01M23 33h.01M-1 23h.01" strokeWidth="2.5" />
        </svg>
      )}
    </span>
  );
}
