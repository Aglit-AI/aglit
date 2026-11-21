import { useTasks } from '../../hooks/useTasks';
import { usePageStore } from '../../stores/pageStore';
import { TaskListPanel } from '../tasks/TaskListPanel';
import { sessionSubtasks } from '../tasks/sessionSubtasks';

export function SessionSubtasksTab({
  taskId,
  sessionId,
  employeeId,
  deviceId,
  onClose,
}: {
  taskId?: string;
  sessionId?: string;
  employeeId: string;
  deviceId?: string | null;
  onClose: () => void;
}) {
  const tasks = useTasks({ employeeId, deviceId, live: true, paginate: true, subtasksOf: { taskId, sessionId } });
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const requestTaskNavigation = usePageStore(state => state.requestTaskNavigation);
  if (tasks.error)
    return (
      <div role="alert">
        Unable to load subtasks.{' '}
        <button type="button" onClick={() => void tasks.refetch()}>
          Retry
        </button>
      </div>
    );
  const summaries = sessionSubtasks(tasks.data ?? [], { taskId, sessionId, employeeId, deviceId });
  return (
    <div className="min-w-0" aria-label="Subtasks">
      {!tasks.isLoading && summaries.length === 0 ? (
        <p className="py-3 text-sm text-neutral-500">No subtasks yet.</p>
      ) : (
        <TaskListPanel
          summaries={summaries}
          loading={tasks.isLoading}
          compactRows
          onTaskClick={summary => {
            onClose();
            requestTaskNavigation(summary.id);
            setCurrentView('tasks');
          }}
        />
      )}
      {tasks.hasNextPage ? (
        <button type="button" disabled={tasks.isFetchingNextPage} onClick={() => void tasks.fetchNextPage()}
          className="mt-2 rounded-lg border border-neutral-200 px-3 py-1.5 text-xs font-medium">
          {tasks.isFetchingNextPage ? 'Loading subtasks…' : 'Load more subtasks'}
        </button>
      ) : null}
    </div>
  );
}
