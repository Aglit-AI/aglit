import { useState } from 'react';

import { useUpdateTask } from '../../hooks/useTasks';
import { usePersistedTaskMetadata } from '../../hooks/usePersistedTaskTitle';
import type { SessionModelUsage, UpdateTaskRequest } from '@aglit-ai/types';
import { TASK_HEADER_ICONS } from './shared/TaskHeaderIcon';
import { UsageSummary } from './shared/UsageSummary';

type Props = {
  taskId: string;
  sessionId: string;
  employeeId: string;
  deviceId?: string | null;
  /** Chat usage already shown; task usage is only listed when it differs. */
  chatUsage?: SessionModelUsage | null;
};

const accentColors = [
  ['#6366f1', 'Indigo'], ['#0284c7', 'Blue'], ['#059669', 'Green'],
  ['#d97706', 'Amber'], ['#dc2626', 'Red'], ['#9333ea', 'Purple'],
] as const;

const selectClassName =
  'min-h-9 w-full rounded-lg border border-neutral-300 bg-white px-3 text-xs text-neutral-950 disabled:opacity-60 sm:w-40';

/** Task-only rows for the chat Settings list: appearance and task-wide usage. */
export function TaskSettingsCard({ taskId, sessionId, employeeId, deviceId, chatUsage }: Props) {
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
      <div className="p-3 text-xs text-neutral-600" role="alert">
        Task unavailable.{' '}
        <button
          type="button"
          className="ml-1 font-semibold text-neutral-950 underline"
          onClick={() => void taskQuery.refetch()}
        >
          Retry
        </button>
      </div>
    );
  }
  if (!task) return null;
  const accentColor = /^#[0-9a-f]{6}$/i.test(task.accentColor) ? task.accentColor.toLowerCase() : '#6366f1';
  const readOnly = task.delegated || task.managed || saving;
  const taskUsage = taskQuery.data?.usage;
  const showTaskUsage = taskUsage && !(
    chatUsage &&
    chatUsage.inputTokens === taskUsage.inputTokens &&
    chatUsage.outputTokens === taskUsage.outputTokens
  );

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
    <>
      <div className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
        <label htmlFor={`task-header-icon-${taskId}`} className="text-xs font-semibold text-neutral-950">
          Header icon
        </label>
        <select
          id={`task-header-icon-${taskId}`}
          aria-label="Header icon"
          value={taskQuery.data?.icon ?? ''}
          disabled={readOnly}
          onChange={event => void saveAppearance({
            icon: TASK_HEADER_ICONS.find(choice => choice.value === event.target.value)?.value ?? null,
          })}
          className={selectClassName}
        >
          <option value="">Default</option>
          {TASK_HEADER_ICONS.map(icon => (
            <option key={icon.value} value={icon.value}>
              {icon.label}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
        <label htmlFor={`task-accent-color-${taskId}`} className="text-xs font-semibold text-neutral-950">Accent color</label>
        <select
          id={`task-accent-color-${taskId}`}
          value={accentColor}
          disabled={readOnly}
          onChange={event => void saveAppearance({ projectColor: event.target.value })}
          className={selectClassName}
        >
          {!accentColors.some(([value]) => value === accentColor) ? (
            <option value={accentColor}>Custom ({accentColor})</option>
          ) : null}
          {accentColors.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        {error ? (
          <p role="alert" className="text-xs text-red-700 sm:basis-full">
            {error}
          </p>
        ) : null}
      </div>
      {showTaskUsage ? <UsageSummary title="Task usage" usage={taskUsage} /> : null}
    </>
  );
}
