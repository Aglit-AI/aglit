import { useTasks } from '../../hooks/useTasks';
import { usePageStore } from '../../stores/pageStore';
import { TaskBoardPanel } from '../tasks/TaskBoardPanel';
import { projectSettingsTasks } from '../tasks/projectSettingsTasks';

export function ProjectSettingsTasksTab({
  projectId,
  agentId,
  deviceId,
  workspaceId,
  onClose,
}: {
  projectId: string;
  agentId: string;
  deviceId?: string | null;
  workspaceId?: string | null;
  onClose: () => void;
}) {
  const tasks = useTasks({ agentId, deviceId, workspaceId, live: true });
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const requestTaskNavigation = usePageStore(state => state.requestTaskNavigation);
  if (tasks.error)
    return (
      <div role="alert">
        Unable to load project tasks.{' '}
        <button type="button" onClick={() => void tasks.refetch()}>
          Retry
        </button>
      </div>
    );
  const summaries = projectSettingsTasks(tasks.data || [], projectId, agentId);
  return (
    <div className="min-w-0" aria-label="Project tasks">
      {!tasks.isLoading && summaries.length === 0 ? (
        <p className="mb-3 text-xs text-neutral-500">No tasks in this project yet.</p>
      ) : null}
      <TaskBoardPanel
        summaries={summaries}
        dependencySummaries={summaries}
        loading={tasks.isLoading}
        compactCards
        includeRecurringColumn
        showHeader={false}
        showActions={false}
        hydrateConversations={false}
        onTaskClick={summary => {
          onClose();
          requestTaskNavigation(summary.id);
          setCurrentView('tasks');
        }}
      />
    </div>
  );
}
