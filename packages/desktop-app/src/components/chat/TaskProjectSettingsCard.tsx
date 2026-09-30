import { useState } from 'react';

import type { ToolInput } from '@aglit-ai/types';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FolderKanban } from 'lucide-react';

import { executeTool } from '../../hooks/useToolsAPI';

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

export function TaskProjectSettingsCard({
  taskId,
  sessionId,
  agentId,
  deviceId,
  workspaceId,
}: Props) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const queryClient = useQueryClient();
  const scope = {
    agentId,
    sessionId,
    ...(deviceId ? { deviceId } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    persistExecution: false,
  };
  const contextKey = [workspaceId || 'local-workspace', deviceId || 'local-device', agentId, sessionId];
  const taskKey = ['chat-task-project', ...contextKey, taskId];
  const projectKey = ['chat-project-options', ...contextKey];
  const taskQuery = useQuery({
    queryKey: taskKey,
    queryFn: async (): Promise<TaskDetails> => {
      const result = await executeTool({
        toolName: 'p1_task',
        args: { action: 'get', taskId },
        ...scope,
        x_aglit_ai_tool_reason: 'UI: Read task project',
        x_aglit_ai_risk_score: 10,
      });
      if (!result.success) throw new Error(result.error || 'Unable to read task Project');
      const task = record(record(result.data).task);
      return {
        id: string(task.id),
        name: string(task.name),
        kind: string(task.kind) || 'task',
        parentTaskId: string(task.parentTaskId) || null,
        projectColor: color(task.projectColor),
        delegated: Boolean(task.delegatedExecution),
      };
    },
  });
  const projectsQuery = useQuery({
    queryKey: projectKey,
    enabled: Boolean(taskQuery.data && taskQuery.data.kind !== 'project'),
    queryFn: async (): Promise<Project[]> => {
      const tasks: unknown[] = [];
      let cursor: string | undefined;
      const seen = new Set<string>();
      let pages = 0;
      do {
        if (++pages > 100) throw new Error('Project list is too large to load safely');
        const result = await executeTool({
          toolName: 'p1_task',
          args: {
            action: 'list', kind: 'project', strict_workspace_scope: true, limit: 100,
            ...(cursor ? { cursor } : {}),
          },
          ...scope,
          x_aglit_ai_tool_reason: 'UI: List workspace Projects',
          x_aglit_ai_risk_score: 10,
        });
        if (!result.success) throw new Error(result.error || 'Unable to list Projects');
        const data = record(result.data);
        if (Array.isArray(data.tasks)) tasks.push(...data.tasks);
        cursor = string(data.nextCursor) || undefined;
        if (cursor && seen.has(cursor)) throw new Error('Project list pagination did not advance');
        if (cursor) seen.add(cursor);
      } while (cursor);
      return tasks
        .map(record)
        .filter(task => string(task.id) && string(task.kind) === 'project')
        .map(task => ({
          id: string(task.id),
          name: string(task.name) || 'Untitled Project',
          projectColor: color(task.projectColor),
        }));
    },
  });

  const task = taskQuery.data;
  if (taskQuery.isLoading) return null;
  if (taskQuery.isError) {
    return (
      <div className="rounded-lg border border-slate-800/70 bg-slate-900/70 px-3 py-2 text-[11px] text-rose-400" role="alert">
        Project unavailable. <button type="button" className="underline" onClick={() => void taskQuery.refetch()}>Retry</button>
      </div>
    );
  }
  if (!task) return null;

  const projects = projectsQuery.data ?? [];
  const currentProject = projects.find(project => project.id === task.parentTaskId);
  const unresolvedParent = Boolean(task.parentTaskId && !currentProject);
  const canEdit =
    task.kind !== 'project' && !task.delegated && !unresolvedParent && !projectsQuery.isError;

  const handleChange = async (nextId: string) => {
    if (!canEdit || saving) return;
    setError('');
    setSaving(true);
    try {
      // The runtime's published update schema accepts null to clear a Project.
      // This checkout's generated ToolInput predates that nullable contract.
      const updateArgs = {
        action: 'update' as const,
        taskId,
        parentTaskId: nextId || null,
      } as unknown as ToolInput<'p1_task'>;
      const result = await executeTool({
        toolName: 'p1_task',
        args: updateArgs,
        ...scope,
        userInitiated: true,
        persistExecution: true,
        x_aglit_ai_tool_reason: 'UI: Update task Project',
        x_aglit_ai_risk_score: 40,
      });
      if (!result.success) throw new Error(result.error || 'Unable to update task Project');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: taskKey }),
        queryClient.invalidateQueries({ queryKey: ['tasks'] }),
        queryClient.invalidateQueries({ queryKey: projectKey }),
      ]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to update task Project');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-lg border border-slate-800/70 bg-slate-900/70 px-3 py-2">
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
        <span className="text-[11px] font-semibold text-slate-200">Project</span>
        {task.kind === 'project' ? (
          <span className="ml-auto truncate text-[11px] text-slate-300">{task.name}</span>
        ) : canEdit ? (
          <select
            aria-label="Task Project"
            value={task.parentTaskId || ''}
            disabled={saving || projectsQuery.isLoading}
            onChange={event => void handleChange(event.target.value)}
            className="ml-auto min-w-0 max-w-[65%] rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-100 disabled:opacity-60"
          >
            <option value="">No Project</option>
            {projects.map(project => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        ) : (
          <span className="ml-auto truncate text-[11px] text-slate-300">
            {currentProject?.name ||
              (unresolvedParent
                ? 'Parent task unavailable here'
                : projectsQuery.isError
                  ? 'Projects unavailable'
                  : 'No Project')}
          </span>
        )}
      </div>
      {task.delegated && task.kind !== 'project' ? (
        <p className="mt-1 text-[10px] text-slate-500">
          Change delegated task Projects from the manager’s Tasks board.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-1 text-[11px] text-rose-400">
          {error}
        </p>
      ) : null}
    </div>
  );
}
