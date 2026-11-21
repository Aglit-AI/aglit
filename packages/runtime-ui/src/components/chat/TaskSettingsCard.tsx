import { useState } from 'react';

import { useUpdateTask } from '../../hooks/useTasks';
import { usePersistedTaskMetadata } from '../../hooks/usePersistedTaskTitle';
import type { UpdateTaskRequest } from '@aglit-ai/types';
import { TASK_HEADER_ICONS } from './shared/TaskHeaderIcon';

type Props = {
  taskId: string;
  sessionId: string;
  employeeId: string;
  deviceId?: string | null;
};

const accentColors = [
  ['#6366f1', 'Indigo'], ['#0284c7', 'Blue'], ['#059669', 'Green'],
  ['#d97706', 'Amber'], ['#dc2626', 'Red'], ['#9333ea', 'Purple'],
] as const;

export function TaskSettingsCard({ taskId, sessionId, employeeId, deviceId }: Props) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const taskQuery = usePersistedTaskMetadata({ taskId, sessionId, deviceId, employeeId });
  const updateTask = useUpdateTask(
    deviceId ? { deviceId, employeeId } : undefined
  );
  const task = taskQuery.data?.settings;
  if (taskQuery.isLoading) return null;
  if (taskQuery.error) {
    return (
      <div
        className="chat-message-agent-bubble chat-message-font rounded-3xl border px-4 py-3 text-xs !border-black !bg-black !text-white"
        role="alert"
      >
        Task unavailable.{' '}
        <button
          type="button"
          className="ml-2 font-semibold underline"
          onClick={() => void taskQuery.refetch()}
        >
          Retry
        </button>
      </div>
    );
  }
  if (!task) return null;
  const accentColor = /^#[0-9a-f]{6}$/i.test(task.accentColor) ? task.accentColor.toLowerCase() : '#6366f1';

  const saveAppearance = async (updates: UpdateTaskRequest) => {
    if (task.delegated || task.managed || saving) return;
    setError('');
    setSaving(true);
    try {
      await updateTask.mutateAsync({ taskId, updates });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to update task appearance');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="chat-message-agent-bubble chat-message-font rounded-3xl border px-4 py-3 !border-black !bg-black !text-white">
      <div className="flex items-center justify-between text-xs">
        <label htmlFor={`task-header-icon-${taskId}`} className="font-semibold">
          Header icon
        </label>
        <select
          id={`task-header-icon-${taskId}`}
          aria-label="Header icon"
          value={taskQuery.data?.icon ?? ''}
          disabled={task.delegated || task.managed || saving}
          onChange={event => void saveAppearance({
            icon: TASK_HEADER_ICONS.find(choice => choice.value === event.target.value)?.value ?? null,
          })}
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
        <label htmlFor={`task-accent-color-${taskId}`} className="font-semibold">Accent color</label>
        <select
          id={`task-accent-color-${taskId}`}
          value={accentColor}
          disabled={task.delegated || task.managed || saving}
          onChange={event => void saveAppearance({ projectColor: event.target.value })}
          className="chat-dialog-action-theme rounded-lg px-3 py-1.5 text-xs !border-white !bg-white !text-black disabled:opacity-60"
        >
          {!accentColors.some(([value]) => value === accentColor) ? (
            <option value={accentColor}>Custom ({accentColor})</option>
          ) : null}
          {accentColors.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </div>
      <div className="mt-3 flex items-center justify-between border-t border-white/20 pt-3 text-xs">
        <span className="font-semibold">Planning cycle</span>
        <span className="text-neutral-300">{task.cycleStartDate || 'Backlog'}</span>
      </div>
      {error ? (
        <p role="alert" className="mt-1 text-xs text-rose-200">
          {error}
        </p>
      ) : null}
    </div>
  );
}
