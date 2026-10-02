import { useState } from 'react';

import { FolderKanban } from 'lucide-react';

import { useTasks, useUpdateTask } from '../../hooks/useTasks';
import { TASK_HEADER_ICONS } from './shared/TaskHeaderIcon';

type Props = {
  taskId: string;
  sessionId: string;
  agentId: string;
  deviceId?: string | null;
  workspaceId?: string | null;
};

type TaskDetails = {
  id: string;
  name: string;
  kind: string;
  parentTaskId: string | null;
  projectColor: string | null;
  delegated: boolean;
  cycleStartDate: string | null;
  icon: string;
  managed: boolean;
};

type Project = {
  id: string;
  name: string;
  projectColor: string | null;
};

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const string = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const color = (value: unknown): string | null => {
  const candidate = string(value);
  return /^#[0-9a-fA-F]{6}$/.test(candidate) ? candidate : null;
};

export function TaskProjectSettingsCard({ taskId, agentId, deviceId, workspaceId }: Props) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const mutationScopeReady = (!workspaceId && !deviceId) || Boolean(workspaceId && deviceId);
  const tasksQuery = useTasks({ workspaceId, deviceId, agentId, enabled: Boolean(taskId) });
  const projectsQuery = useTasks({
    kind: 'project',
    workspaceId,
    deviceId,
    agentId,
    enabled: Boolean(taskId),
  });
  const updateTask = useUpdateTask(
    workspaceId && deviceId ? { workspaceId, deviceId, agentId } : undefined
  );
  const taskRecord = (tasksQuery.data ?? []).map(record).find(task => string(task.id) === taskId);
  const task: TaskDetails | undefined = taskRecord
    ? {
        id: string(taskRecord.id),
        name: string(taskRecord.name),
        kind: string(taskRecord.kind) || 'task',
        parentTaskId: string(taskRecord.parentTaskId) || null,
        projectColor: color(taskRecord.projectColor),
        delegated: Boolean(taskRecord.delegatedExecution),
        cycleStartDate: string(taskRecord.cycleStartDate) || null,
        icon: string(taskRecord.icon),
        managed: Boolean(
          taskRecord.managedSource || taskRecord.importSource || taskRecord.reportHandoffPolicy
        ),
      }
    : undefined;
  const projects: Project[] = (projectsQuery.data ?? [])
    .map(record)
    .filter(candidate => string(candidate.id) && string(candidate.kind) === 'project')
    .map(candidate => ({
      id: string(candidate.id),
      name: string(candidate.name) || 'Untitled Project',
      projectColor: color(candidate.projectColor),
    }));
  if (tasksQuery.isLoading) return null;
  if (tasksQuery.error) {
    return (
      <div
        className="chat-message-agent-bubble chat-message-font rounded-3xl border px-4 py-3 text-xs !border-black !bg-black !text-white"
        role="alert"
      >
        Project unavailable.{' '}
        <button
          type="button"
          className="ml-2 font-semibold underline"
          onClick={() => void tasksQuery.refetch()}
        >
          Retry
        </button>
      </div>
    );
  }
  if (!task) return null;

  const currentProject = projects.find(project => project.id === task.parentTaskId);
  const projectListReady = !projectsQuery.isLoading && !projectsQuery.error;
  const ordinaryParent = (projectListReady ? (tasksQuery.data ?? []) : [])
    .map(record)
    .find(
      candidate =>
        string(candidate.id) === task.parentTaskId && string(candidate.kind) !== 'project'
    );
  const unresolvedParent = Boolean(task.parentTaskId && !currentProject);
  const canEdit =
    mutationScopeReady &&
    projectListReady &&
    task.kind !== 'project' &&
    !task.delegated &&
    !unresolvedParent;

  const handleChange = async (nextId: string) => {
    if (!canEdit || saving) return;
    setError('');
    setSaving(true);
    try {
      await updateTask.mutateAsync({ taskId, updates: { parentTaskId: nextId || null } });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to update task Project');
    } finally {
      setSaving(false);
    }
  };

  const handleIconChange = async (icon: string) => {
    if (!mutationScopeReady || task.delegated || task.managed || saving) return;
    const selectedIcon = TASK_HEADER_ICONS.find(choice => choice.value === icon)?.value ?? null;
    if (icon && !selectedIcon) return;
    setError('');
    setSaving(true);
    try {
      await updateTask.mutateAsync({ taskId, updates: { icon: selectedIcon } });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to update header icon');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="chat-message-agent-bubble chat-message-font rounded-3xl border px-4 py-3 !border-black !bg-black !text-white">
      {projectsQuery.error ? (
        <p role="alert" className="mb-2 text-xs text-rose-200">
          Projects unavailable.{' '}
          <button
            type="button"
            className="font-semibold underline"
            onClick={() => void projectsQuery.refetch()}
          >
            Retry
          </button>
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        <FolderKanban
          className="h-4 w-4 shrink-0"
          style={{
            color:
              task.kind === 'project'
                ? task.projectColor || '#94a3b8'
                : currentProject?.projectColor || '#94a3b8',
          }}
          aria-hidden
        />
        <span className="text-sm font-semibold text-white">
          {unresolvedParent && projectListReady ? 'Parent task' : 'Project'}
        </span>
        {task.kind === 'project' ? (
          <span className="ml-auto truncate text-xs text-neutral-300">{task.name}</span>
        ) : canEdit ? (
          <select
            aria-label="Task Project"
            value={task.parentTaskId || ''}
            disabled={saving || tasksQuery.isLoading}
            onChange={event => void handleChange(event.target.value)}
            className="chat-dialog-action-theme ml-auto min-w-0 max-w-[65%] rounded-lg px-3 py-1.5 text-xs font-semibold !border-white !bg-white !text-black disabled:opacity-60"
          >
            <option value="">No Project</option>
            {projects.map(project => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        ) : (
          <span className="ml-auto truncate text-xs text-neutral-300">
            {currentProject?.name ||
              (unresolvedParent
                ? !projectListReady
                  ? projectsQuery.isLoading
                    ? 'Loading Projects'
                    : 'Project unavailable'
                  : ordinaryParent
                    ? string(ordinaryParent.name) || 'Untitled parent task'
                    : 'Parent task unavailable here'
                : 'No Project')}
          </span>
        )}
      </div>
      <div className="mt-3 flex items-center justify-between border-t border-white/20 pt-3 text-xs">
        <label htmlFor={`task-header-icon-${taskId}`} className="font-semibold">
          Header icon
        </label>
        <select
          id={`task-header-icon-${taskId}`}
          aria-label="Header icon"
          value={task.icon}
          disabled={!mutationScopeReady || task.delegated || task.managed || saving}
          onChange={event => void handleIconChange(event.target.value)}
          className="chat-dialog-action-theme rounded-lg px-3 py-1.5 text-xs !border-white !bg-white !text-black disabled:opacity-60"
        >
          <option value="">Default</option>
          {TASK_HEADER_ICONS.map(icon => (
            <option key={icon.value} value={icon.value}>
              {icon.label}
            </option>
          ))}
        </select>
      </div>
      <div className="mt-3 flex items-center justify-between border-t border-white/20 pt-3 text-xs">
        <span className="font-semibold">Planning cycle</span>
        <span className="text-neutral-300">{task.cycleStartDate || 'Backlog'}</span>
      </div>
      {task.delegated && task.kind !== 'project' ? (
        <p className="mt-1 text-xs text-neutral-300">
          Change delegated task Projects from the manager’s Tasks board.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-1 text-xs text-rose-200">
          {error}
        </p>
      ) : null}
    </div>
  );
}
