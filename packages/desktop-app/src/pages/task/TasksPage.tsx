import React, { useCallback, useEffect, useMemo, useState } from 'react';

import {
  AskLLMActionNode,
  Task,
  TaskRun,
  TaskRunDetail,
  TaskStatus,
  TimeBasedTaskFrequency,
  TimeBasedTrigger,
} from '@aglit-ai/types';
import {
  AlertCircle,
  CalendarClock,
  Clock,
  ListChecks,
  PlayCircle,
  RefreshCcw,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  Workflow,
} from 'lucide-react';

import { ConfirmDialog, Dialog } from '../../components/Dialog';
import { EnhancementSummaryCard } from '../../components/EnhancementSummaryCard';
import {
  type ActionConfig,
  type BaseListItem,
  DetailPanel,
  type FilterPill,
  type FooterAction,
  ListSidebar,
  PageFooter,
  type TabConfig,
  TwoPaneLayout,
} from '../../components/layouts';
import { useAgents } from '../../hooks/useAgents';
import {
  useCreateTask,
  useDeleteTask,
  useRecordTaskRun,
  useTaskRuns,
  useTasks,
  useUpdateTask,
} from '../../hooks/useTasks';
import { useToast } from '../../hooks/useToast';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';

interface TaskListItem extends BaseListItem {
  status: TaskStatus;
  nextRunAt?: string;
  categories: string[];
}

interface DetailsFormState {
  name: string;
  description: string;
  status: TaskStatus;
  categories: string[];
}

interface TriggerFormState extends TimeBasedTrigger {}

interface ActionFormState {
  nodeId: string;
  label: string;
  description: string;
  agentId: string;
  promptTemplate: string;
  handoffStrategy: 'create-chat' | 'append-to-chat';
  inputVariablesText: string;
}

interface TaskDetailsTabProps {
  item: Task;
  form: DetailsFormState;
  onChange: (updates: Partial<DetailsFormState>) => void;
}

interface TaskTriggerTabProps {
  item: Task;
  form: TriggerFormState;
  onChange: (updates: Partial<TriggerFormState>) => void;
  onToggleDay: (dayIndex: number) => void;
}

interface TaskActionTabProps {
  item: Task;
  form: ActionFormState;
  onChange: (updates: Partial<ActionFormState>) => void;
  agents: Array<{ id: string; name: string }>;
}

interface TaskRunsTabProps {
  item: Task;
  runs: TaskRun[];
  isLoading: boolean;
  onRefresh: () => void;
  onRequestRun: () => void;
  selectedRunId: string | null;
  onSelectRun: (runId: string) => void;
}

const DEFAULT_TIME = '09:00';

const WEEKDAY_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 0, label: 'Sun' },
  { value: 1, label: 'Mon' },
  { value: 2, label: 'Tue' },
  { value: 3, label: 'Wed' },
  { value: 4, label: 'Thu' },
  { value: 5, label: 'Fri' },
  { value: 6, label: 'Sat' },
];

function formatStatus(status: TaskStatus): string {
  switch (status) {
    case 'active':
      return 'Active';
    case 'paused':
      return 'Paused';
    default:
      return 'Draft';
  }
}

function getDefaultTrigger(): TriggerFormState {
  const today = new Date().toISOString().slice(0, 10);
  return {
    type: 'time',
    frequency: 'once',
    startDate: today,
    timeOfDay: DEFAULT_TIME,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  };
}

function extractActionNode(task: Task | null): AskLLMActionNode | null {
  if (!task) {
    return null;
  }

  const node = task.sequence.nodes.find(n => n.type === 'ask-llm');
  return node ? (node as AskLLMActionNode) : null;
}

const TaskDetailsTab: React.FC<TaskDetailsTabProps> = ({ item: _item, form, onChange }) => {
  return (
    <div className="space-y-6 py-8">
      <section className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-slate-900/5 dark:bg-neutral-900 dark:ring-neutral-700">
        <h3 className="text-sm font-semibold text-neutral-800 dark:text-neutral-200">
          Task Details
        </h3>
        <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">
          Provide a descriptive name and summary so people understand what this task automates.
        </p>

        <div className="mt-6 space-y-4">
          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Name
            </label>
            <input
              value={form.name}
              onChange={e => onChange({ name: e.target.value })}
              placeholder="Weekly status digest"
              className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Description
            </label>
            <textarea
              value={form.description}
              onChange={e => onChange({ description: e.target.value })}
              placeholder="Summarize the latest engineering updates and share them with the leadership team."
              rows={4}
              className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Categories
            </label>
            <input
              value={form.categories.join(', ')}
              onChange={e =>
                onChange({
                  categories: Array.from(
                    new Set(
                      e.target.value
                        .split(',')
                        .map(token => token.trim())
                        .filter(Boolean)
                    )
                  ),
                })
              }
              placeholder="Automation, Reporting"
              className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Status
            </label>
            <select
              value={form.status}
              onChange={e => onChange({ status: e.target.value as TaskStatus })}
              className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm focus:border-sky-400 focus:outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
            >
              <option value="draft">Draft</option>
              <option value="active">Active</option>
              <option value="paused">Paused</option>
            </select>
          </div>
        </div>
      </section>
    </div>
  );
};

const TaskTriggerTab: React.FC<TaskTriggerTabProps> = ({
  item: _item,
  form,
  onChange,
  onToggleDay,
}) => {
  const timezoneOptions = useMemo(() => {
    const supportedValuesOf = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] })
      .supportedValuesOf;
    if (typeof supportedValuesOf === 'function') {
      return supportedValuesOf.call(Intl, 'timeZone') as string[];
    }
    return [form.timezone];
  }, [form.timezone]);

  const showWeeklyControls = form.frequency === 'weekly';
  const showCronField = form.frequency === 'custom';

  return (
    <div className="space-y-6 py-8">
      <section className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-slate-900/5 dark:bg-neutral-900 dark:ring-neutral-700">
        <h3 className="text-sm font-semibold text-neutral-800 dark:text-neutral-200">
          When should this task run?
        </h3>
        <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">
          Configure a recurring schedule. Time-based triggers will automatically wake this task up.
        </p>

        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Frequency
            </label>
            <select
              value={form.frequency}
              onChange={e => onChange({ frequency: e.target.value as TimeBasedTaskFrequency })}
              className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm focus:border-sky-400 focus:outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
            >
              <option value="once">One time</option>
              <option value="daily">Every day</option>
              <option value="weekly">Every week</option>
              <option value="monthly">Every month</option>
              <option value="custom">Cron expression</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Start Date
            </label>
            <input
              type="date"
              value={form.startDate}
              onChange={e => onChange({ startDate: e.target.value })}
              className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm focus:border-sky-400 focus:outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
            />
          </div>

          {form.frequency !== 'custom' && (
            <>
              <div>
                <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                  Time (24 hour)
                </label>
                <input
                  type="time"
                  value={form.timeOfDay}
                  onChange={e => onChange({ timeOfDay: e.target.value })}
                  className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm focus:border-sky-400 focus:outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                />
              </div>

              <div>
                <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                  Timezone
                </label>
                <select
                  value={form.timezone}
                  onChange={e => onChange({ timezone: e.target.value })}
                  className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm focus:border-sky-400 focus:outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                >
                  {timezoneOptions.map((tz: string) => (
                    <option key={tz} value={tz}>
                      {tz}
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}
        </div>

        {showWeeklyControls && (
          <div className="mt-6">
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Days of week
            </label>
            <div className="mt-2 flex flex-wrap gap-2">
              {WEEKDAY_OPTIONS.map(day => {
                const isSelected = form.daysOfWeek?.includes(day.value);
                return (
                  <button
                    key={day.value}
                    type="button"
                    onClick={() => onToggleDay(day.value)}
                    className={`rounded-xl px-3 py-1 text-xs font-medium transition-colors ${
                      isSelected
                        ? 'bg-sky-500 text-white shadow-sm'
                        : 'bg-neutral-200 text-neutral-600 hover:bg-neutral-300 dark:bg-neutral-800 dark:text-neutral-300 dark:hover:bg-neutral-700'
                    }`}
                  >
                    {day.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {showCronField && (
          <div className="mt-6">
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Cron Expression
            </label>
            <input
              value={form.cronExpression || ''}
              onChange={e => onChange({ cronExpression: e.target.value })}
              placeholder="0 9 * * 1-5"
              className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm focus:border-sky-400 focus:outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
            />
            <p className="mt-2 text-xs text-neutral-400 dark:text-neutral-500">
              Provide a standard cron expression in UTC.
            </p>
          </div>
        )}
      </section>
    </div>
  );
};

const TaskActionTab: React.FC<TaskActionTabProps> = ({ item: _item, form, onChange, agents }) => {
  return (
    <div className="space-y-6 py-8">
      <section className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-slate-900/5 dark:bg-neutral-900 dark:ring-neutral-700">
        <h3 className="text-sm font-semibold text-neutral-800 dark:text-neutral-200">
          Ask an agent
        </h3>
        <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">
          Configure the agent and prompt this task should send when it runs.
        </p>

        <div className="mt-6 space-y-4">
          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Label
            </label>
            <input
              value={form.label}
              onChange={e => onChange({ label: e.target.value })}
              placeholder="Generate weekly summary"
              className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm focus:border-sky-400 focus:outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Agent
            </label>
            <select
              value={form.agentId}
              onChange={e => onChange({ agentId: e.target.value })}
              className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm focus:border-sky-400 focus:outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
            >
              <option value="">Select an agent</option>
              {agents.map(agent => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Prompt template
            </label>
            <textarea
              value={form.promptTemplate}
              onChange={e => onChange({ promptTemplate: e.target.value })}
              rows={6}
              placeholder="Summarize the Jira issues updated this week and highlight any blockers."
              className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm focus:border-sky-400 focus:outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Input variables (comma separated)
            </label>
            <input
              value={form.inputVariablesText}
              onChange={e => onChange({ inputVariablesText: e.target.value })}
              placeholder="team_name, timeframe"
              className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm focus:border-sky-400 focus:outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
            />
            <p className="mt-2 text-xs text-neutral-400 dark:text-neutral-500">
              These dynamic values will be substituted before the prompt is sent.
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Handoff strategy
            </label>
            <select
              value={form.handoffStrategy}
              onChange={e =>
                onChange({ handoffStrategy: e.target.value as ActionFormState['handoffStrategy'] })
              }
              className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm focus:border-sky-400 focus:outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
            >
              <option value="append-to-chat">Append to existing chat</option>
              <option value="create-chat">Start a new chat</option>
            </select>
          </div>
        </div>
      </section>
    </div>
  );
};

const TaskRunsTab: React.FC<TaskRunsTabProps> = ({
  item: _item,
  runs,
  isLoading,
  onRefresh,
  onRequestRun,
  selectedRunId,
  onSelectRun,
}) => {
  const selectedRun = useMemo(
    () => runs.find(run => run.id === selectedRunId) ?? null,
    [runs, selectedRunId]
  );
  const selectedRunDetail = selectedRun as TaskRunDetail | null;

  const renderActionSnapshot = (run: TaskRun | null) => {
    if (!run?.actionSnapshot) {
      return (
        <p className="text-sm text-neutral-500 dark:text-neutral-400">
          No action details captured.
        </p>
      );
    }

    const snapshot = run.actionSnapshot as Record<string, unknown>;

    return (
      <dl className="space-y-3 text-sm">
        {Object.entries(snapshot).map(([key, value]) => (
          <div key={key}>
            <dt className="text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              {key}
            </dt>
            <dd className="mt-1 rounded-lg bg-neutral-100 px-3 py-2 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-100">
              <pre className="whitespace-pre-wrap break-all text-[13px] leading-snug">
                {typeof value === 'string' ? value : JSON.stringify(value, null, 2)}
              </pre>
            </dd>
          </div>
        ))}
      </dl>
    );
  };

  const renderTriggerSnapshot = (run: TaskRun | null) => {
    if (!run?.triggerSnapshot) {
      return null;
    }

    const snapshot = run.triggerSnapshot as Record<string, unknown>;

    return (
      <div className="mt-4">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
          Trigger context
        </h4>
        <dl className="mt-2 space-y-1 text-xs text-neutral-500 dark:text-neutral-400">
          {Object.entries(snapshot).map(([key, value]) => (
            <div key={key} className="flex justify-between gap-4">
              <dt className="font-medium text-neutral-600 dark:text-neutral-300">{key}</dt>
              <dd className="text-neutral-700 dark:text-neutral-200">
                {typeof value === 'string' ? value : JSON.stringify(value)}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    );
  };

  return (
    <div className="space-y-6 py-8">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold text-neutral-800 dark:text-neutral-200">
            Run history
          </h3>
          <p className="text-sm text-neutral-500 dark:text-neutral-400">
            Monitor when this task executed and the outcome.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={onRefresh}
            className="inline-flex items-center gap-1 rounded-xl border border-neutral-200 bg-white px-3 py-2 text-xs font-medium text-neutral-600 hover:bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300 dark:hover:bg-neutral-800"
          >
            <RefreshCcw size={14} />
            Refresh
          </button>
          <button
            onClick={onRequestRun}
            className="inline-flex items-center gap-1 rounded-xl bg-sky-500 px-3 py-2 text-xs font-medium text-white hover:bg-sky-600"
          >
            <PlayCircle size={14} />
            Record test run
          </button>
        </div>
      </div>

      <section className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-slate-900/5 dark:bg-neutral-900 dark:ring-neutral-700">
        {isLoading ? (
          <div className="flex items-center gap-3 text-sm text-neutral-500 dark:text-neutral-400">
            <div className="h-4 w-4 animate-spin rounded-full border-2 border-sky-400 border-t-transparent" />
            Loading runs…
          </div>
        ) : runs.length === 0 ? (
          <div className="flex items-center gap-3 text-sm text-neutral-500 dark:text-neutral-400">
            <AlertCircle size={16} />
            This task has not run yet.
          </div>
        ) : (
          <div className="space-y-4">
            {runs.map(run => (
              <div
                key={run.id}
                role="button"
                tabIndex={0}
                onClick={() => onSelectRun(run.id)}
                onKeyDown={event => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onSelectRun(run.id);
                  }
                }}
                className={`flex items-start justify-between rounded-xl border p-4 text-sm transition-colors cursor-pointer focus:outline-none focus:ring-2 focus:ring-sky-400 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-neutral-900 ${
                  selectedRunId === run.id
                    ? 'border-sky-400 bg-sky-50/80 dark:border-sky-500 dark:bg-sky-900/20'
                    : 'border-neutral-200/70 bg-neutral-50 hover:border-sky-300 hover:bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-950 dark:hover:border-sky-500/60'
                }`}
              >
                <div>
                  <div className="font-medium text-neutral-800 dark:text-neutral-100">
                    {new Date(run.startedAt).toLocaleString()}
                  </div>
                  <div className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                    {run.summary || 'No summary provided'}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-medium ${
                      run.status === 'succeeded'
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                        : run.status === 'failed'
                          ? 'bg-rose-100 text-rose-600 dark:bg-rose-900/40 dark:text-rose-300'
                          : 'bg-neutral-200 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300'
                    }`}
                  >
                    {run.status.charAt(0).toUpperCase() + run.status.slice(1)}
                  </span>
                  {run.finishedAt && (
                    <span className="text-xs text-neutral-400 dark:text-neutral-500">
                      Completed {new Date(run.finishedAt).toLocaleTimeString()}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-slate-900/5 dark:bg-neutral-900 dark:ring-neutral-700">
        {selectedRun ? (
          <div className="space-y-6">
            <div>
              <h3 className="text-sm font-semibold text-neutral-800 dark:text-neutral-200">
                Run details
              </h3>
              <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                {selectedRun.summary || 'No summary provided.'}
              </p>
              <div className="mt-4 grid gap-4 text-xs text-neutral-500 dark:text-neutral-400 sm:grid-cols-2">
                <div>
                  <span className="block font-semibold text-neutral-600 dark:text-neutral-300">
                    Status
                  </span>
                  <span className="mt-1 inline-flex items-center rounded-full bg-neutral-200 px-2 py-1 text-[11px] font-medium text-neutral-700 dark:bg-neutral-800 dark:text-neutral-200">
                    {selectedRun.status.charAt(0).toUpperCase() + selectedRun.status.slice(1)}
                  </span>
                </div>
                <div>
                  <span className="block font-semibold text-neutral-600 dark:text-neutral-300">
                    Duration
                  </span>
                  <span className="mt-1 block text-neutral-700 dark:text-neutral-200">
                    {selectedRun.finishedAt
                      ? `${Math.max(0, (new Date(selectedRun.finishedAt).getTime() - new Date(selectedRun.startedAt).getTime()) / 1000).toFixed(1)}s`
                      : 'In progress'}
                  </span>
                </div>
                <div>
                  <span className="block font-semibold text-neutral-600 dark:text-neutral-300">
                    Started
                  </span>
                  <span className="mt-1 block text-neutral-700 dark:text-neutral-200">
                    {new Date(selectedRun.startedAt).toLocaleString()}
                  </span>
                </div>
                {selectedRun.finishedAt && (
                  <div>
                    <span className="block font-semibold text-neutral-600 dark:text-neutral-300">
                      Finished
                    </span>
                    <span className="mt-1 block text-neutral-700 dark:text-neutral-200">
                      {new Date(selectedRun.finishedAt).toLocaleString()}
                    </span>
                  </div>
                )}
              </div>
            </div>

            <div>
              <h4 className="text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                Action snapshot
              </h4>
              <div className="mt-2 rounded-xl border border-neutral-200/60 bg-neutral-50 p-4 dark:border-neutral-700/60 dark:bg-neutral-950">
                {renderActionSnapshot(selectedRun)}
              </div>
            </div>

            {renderTriggerSnapshot(selectedRun)}

            {selectedRunDetail?.logs && selectedRunDetail.logs.length > 0 && (
              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                  Logs
                </h4>
                <div className="mt-2 space-y-2">
                  {selectedRunDetail.logs.map((log, index) => (
                    <div
                      key={`${log.timestamp}-${index}`}
                      className="rounded-lg border border-neutral-200/60 bg-neutral-50 px-3 py-2 text-xs text-neutral-600 dark:border-neutral-700/60 dark:bg-neutral-950 dark:text-neutral-300"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span className="font-medium uppercase tracking-wide text-[10px] text-neutral-500 dark:text-neutral-400">
                          {log.level}
                        </span>
                        <span className="text-[10px] text-neutral-400 dark:text-neutral-500">
                          {log.timestamp ? new Date(log.timestamp).toLocaleTimeString() : ''}
                        </span>
                      </div>
                      <p className="mt-1 text-neutral-700 dark:text-neutral-200">{log.message}</p>
                      {log.metadata && (
                        <pre className="mt-2 whitespace-pre-wrap break-all text-[11px] leading-snug text-neutral-500 dark:text-neutral-400">
                          {JSON.stringify(log.metadata, null, 2)}
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="text-sm text-neutral-500 dark:text-neutral-400">
            Select a run from the list to view details.
          </div>
        )}
      </section>
    </div>
  );
};

function normalizeDays(days?: number[]): number[] | undefined {
  if (!days) return undefined;
  const unique = Array.from(new Set(days)).filter(day => day >= 0 && day <= 6);
  return unique.length > 0 ? unique.sort((a, b) => a - b) : undefined;
}

function normalizeActionForm(node: AskLLMActionNode | null): ActionFormState {
  const inputVars = node?.config.inputVariables || [];
  return {
    nodeId:
      node?.id ||
      (typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `node-${Date.now()}`),
    label: node?.label || 'Ask the agent',
    description: node?.description || 'Send context to the agent',
    agentId: node?.config.agentId || '',
    promptTemplate: node?.config.promptTemplate || '',
    handoffStrategy: node?.config.handoffStrategy || 'append-to-chat',
    inputVariablesText: inputVars.join(', '),
  };
}

function parseInputVariables(text: string): string[] {
  return text
    .split(',')
    .map(token => token.trim())
    .filter(Boolean);
}

export function TasksPage() {
  const { data: tasks = [], isLoading, error } = useTasks();
  const { data: agentsData } = useAgents();
  const createTaskMutation = useCreateTask();
  const updateTaskMutation = useUpdateTask();
  const deleteTaskMutation = useDeleteTask();
  const recordRunMutation = useRecordTaskRun();
  const toast = useToast();

  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState<'all' | TaskStatus>('all');

  const [detailsForm, setDetailsForm] = useState<DetailsFormState>({
    name: '',
    description: '',
    categories: [],
    status: 'draft',
  });
  const [triggerForm, setTriggerForm] = useState<TriggerFormState>(getDefaultTrigger);
  const [actionForm, setActionForm] = useState<ActionFormState>(() => normalizeActionForm(null));

  const [isSavingAll, setIsSavingAll] = useState(false);
  const [isTestDialogOpen, setIsTestDialogOpen] = useState(false);
  const [isEnhanceDialogOpen, setIsEnhanceDialogOpen] = useState(false);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedTaskId && tasks.length > 0) {
      setSelectedTaskId(tasks[0].id);
    }

    if (tasks.length === 0) {
      setSelectedTaskId(null);
    }
  }, [tasks, selectedTaskId]);

  const currentTask = useMemo(
    () => tasks.find(task => task.id === selectedTaskId) || null,
    [tasks, selectedTaskId]
  );

  useEffect(() => {
    if (!currentTask) {
      setDetailsForm({ name: '', description: '', categories: [], status: 'draft' });
      setTriggerForm(getDefaultTrigger());
      setActionForm(normalizeActionForm(null));
      return;
    }

    const normalizedCategories = Array.from(
      new Set((currentTask.categories ?? []).map(category => category.trim()).filter(Boolean))
    );

    setDetailsForm({
      name: currentTask.name,
      description: currentTask.description || '',
      categories: normalizedCategories,
      status: currentTask.status,
    });

    const trigger = currentTask.trigger as TriggerFormState;
    setTriggerForm({
      ...trigger,
      daysOfWeek: normalizeDays(trigger.daysOfWeek),
    });

    const actionNode = extractActionNode(currentTask);
    setActionForm(normalizeActionForm(actionNode));
  }, [currentTask]);

  const {
    data: runsData,
    isLoading: runsLoading,
    refetch: refetchRuns,
  } = useTaskRuns(currentTask?.id ?? null);
  const runs: TaskRun[] = runsData?.runs || [];

  const isRecordingRun = recordRunMutation.isPending;

  useEffect(() => {
    if (!currentTask) {
      setSelectedRunId(null);
      return;
    }

    if (runs.length === 0) {
      setSelectedRunId(null);
      return;
    }

    if (!selectedRunId) {
      setSelectedRunId(runs[0].id);
      return;
    }

    if (!runs.some(run => run.id === selectedRunId) && !isRecordingRun) {
      setSelectedRunId(runs[0].id);
    }
  }, [currentTask, runs, selectedRunId, isRecordingRun]);

  const taskItems: TaskListItem[] = useMemo(() => {
    return tasks.map(task => {
      const categories = Array.from(
        new Set((task.categories ?? []).map(category => category.trim()).filter(Boolean))
      );

      return {
        id: task.id,
        name: task.name || 'Untitled task',
        description: task.description || 'No description provided',
        createdAt: task.createdAt,
        lastUsed: task.lastRunAt,
        isActive: task.status === 'active',
        status: task.status,
        nextRunAt: task.nextRunAt,
        categories,
        tags: categories.map(category => ({
          id: `category-${category.toLowerCase().replace(/\s+/g, '-')}`,
          name: category,
        })),
      };
    });
  }, [tasks]);

  const filteredTaskItems = useMemo(() => {
    return taskItems.filter(item => {
      const matchesFilter = activeFilter === 'all' || item.status === activeFilter;
      if (!matchesFilter) return false;

      if (!searchQuery.trim()) return true;
      const query = searchQuery.toLowerCase();
      return (
        item.name.toLowerCase().includes(query) ||
        (item.description ? item.description.toLowerCase().includes(query) : false) ||
        item.categories.some(category => category.toLowerCase().includes(query))
      );
    });
  }, [taskItems, activeFilter, searchQuery]);

  const filterCounts = useMemo(() => {
    const base = { all: tasks.length, active: 0, paused: 0, draft: 0 };
    tasks.forEach(task => {
      if (task.status === 'active') base.active += 1;
      if (task.status === 'paused') base.paused += 1;
      if (task.status === 'draft') base.draft += 1;
    });
    return base;
  }, [tasks]);

  const filters: FilterPill[] = useMemo(
    () => [
      { id: 'all', label: 'All', count: filterCounts.all },
      { id: 'active', label: 'Active', count: filterCounts.active },
      { id: 'paused', label: 'Paused', count: filterCounts.paused },
      { id: 'draft', label: 'Draft', count: filterCounts.draft },
    ],
    [filterCounts]
  );

  const agentOptions = useMemo(() => {
    return (agentsData || []).map(agent => ({
      id: agent.id,
      name: agent.name || 'Untitled agent',
    }));
  }, [agentsData]);

  const updateDetailsForm = useCallback((updates: Partial<DetailsFormState>) => {
    setDetailsForm(prev => ({ ...prev, ...updates }));
  }, []);

  const updateTriggerForm = useCallback((updates: Partial<TriggerFormState>) => {
    setTriggerForm(prev => ({
      ...prev,
      ...updates,
      daysOfWeek: updates.daysOfWeek ? normalizeDays(updates.daysOfWeek) : prev.daysOfWeek,
    }));
  }, []);

  const updateActionForm = useCallback((updates: Partial<ActionFormState>) => {
    setActionForm(prev => ({ ...prev, ...updates }));
  }, []);

  const toggleDayOfWeek = useCallback((dayIndex: number) => {
    setTriggerForm(prev => {
      const days = new Set(prev.daysOfWeek || []);
      if (days.has(dayIndex)) {
        days.delete(dayIndex);
      } else {
        days.add(dayIndex);
      }
      return {
        ...prev,
        daysOfWeek: Array.from(days).sort((a, b) => a - b),
      };
    });
  }, []);

  const hasDetailsChanges = useMemo(() => {
    if (!currentTask) return false;

    const normalizeCategories = (categories: string[]) =>
      Array.from(new Set(categories.map(category => category.trim()).filter(Boolean)));

    const currentSnapshot = JSON.stringify({
      name: detailsForm.name || '',
      description: detailsForm.description || '',
      categories: normalizeCategories(detailsForm.categories),
      status: detailsForm.status,
    });

    const savedSnapshot = JSON.stringify({
      name: currentTask.name || '',
      description: currentTask.description || '',
      categories: normalizeCategories(currentTask.categories ?? []),
      status: currentTask.status,
    });

    return currentSnapshot !== savedSnapshot;
  }, [currentTask, detailsForm]);

  const hasTriggerChanges = useMemo(() => {
    if (!currentTask) return false;
    return (
      JSON.stringify(triggerForm) !==
      JSON.stringify({
        ...(currentTask.trigger as TriggerFormState),
        daysOfWeek: normalizeDays((currentTask.trigger as TriggerFormState).daysOfWeek),
      })
    );
  }, [currentTask, triggerForm]);

  const hasActionChanges = useMemo(() => {
    if (!currentTask) return false;
    const node = extractActionNode(currentTask);
    const normalized = normalizeActionForm(node);

    const currentSnapshot = JSON.stringify({
      label: actionForm.label || '',
      description: actionForm.description || '',
      agentId: actionForm.agentId || '',
      promptTemplate: actionForm.promptTemplate || '',
      handoffStrategy: actionForm.handoffStrategy || '',
      inputVariablesText: actionForm.inputVariablesText || '',
    });

    const savedSnapshot = JSON.stringify({
      label: normalized.label || '',
      description: normalized.description || '',
      agentId: normalized.agentId || '',
      promptTemplate: normalized.promptTemplate || '',
      handoffStrategy: normalized.handoffStrategy || '',
      inputVariablesText: normalized.inputVariablesText || '',
    });

    return currentSnapshot !== savedSnapshot;
  }, [currentTask, actionForm]);

  const hasFormChanges = hasDetailsChanges || hasTriggerChanges || hasActionChanges;
  const hasAnyUnsaved = hasFormChanges;

  useUnsavedChangesGuard(
    'tasks-page',
    hasAnyUnsaved,
    'You have unsaved changes on the Tasks page. Navigating away will discard them. Continue?'
  );

  const handleCreateTask = useCallback(async () => {
    try {
      const newTask = await createTaskMutation.mutateAsync({});
      toast.success('Task created');
      setSelectedTaskId(newTask.id);
    } catch (err) {
      toast.error('Failed to create task');
      console.error('Failed to create task:', err);
    }
  }, [createTaskMutation, toast]);

  const handleDeleteTask = useCallback(async () => {
    if (!currentTask) return;
    if (!window.confirm(`Delete task "${currentTask.name}"? This cannot be undone.`)) {
      return;
    }

    try {
      await deleteTaskMutation.mutateAsync(currentTask.id);
      toast.success('Task deleted');
      setSelectedTaskId(prev => {
        if (prev === currentTask.id) {
          const remaining = tasks.filter(task => task.id !== currentTask.id);
          return remaining[0]?.id || null;
        }
        return prev;
      });
    } catch (err) {
      toast.error('Failed to delete task');
      console.error('Failed to delete task:', err);
    }
  }, [currentTask, deleteTaskMutation, tasks, toast]);

  const handleSaveAll = useCallback(async () => {
    if (!currentTask) return;
    try {
      setIsSavingAll(true);

      if (hasDetailsChanges) {
        const categories = Array.from(
          new Set(detailsForm.categories.map(category => category.trim()).filter(Boolean))
        );
        await updateTaskMutation.mutateAsync({
          taskId: currentTask.id,
          updates: {
            name: detailsForm.name,
            description: detailsForm.description,
            status: detailsForm.status,
            categories,
          },
        });
      }

      if (hasTriggerChanges) {
        const payload: TriggerFormState = { ...triggerForm };
        if (payload.frequency !== 'weekly') {
          delete payload.daysOfWeek;
        }
        if (payload.frequency !== 'custom') {
          delete payload.cronExpression;
        }

        await updateTaskMutation.mutateAsync({
          taskId: currentTask.id,
          updates: { trigger: payload },
        });
      }

      if (hasActionChanges) {
        const existingNode = extractActionNode(currentTask);
        const nodeId = existingNode?.id || actionForm.nodeId;
        const updatedNode: AskLLMActionNode = {
          id: nodeId,
          type: 'ask-llm',
          label: actionForm.label,
          description: actionForm.description,
          config: {
            agentId: actionForm.agentId,
            promptTemplate: actionForm.promptTemplate,
            inputVariables: parseInputVariables(actionForm.inputVariablesText),
            handoffStrategy: actionForm.handoffStrategy,
          },
        };

        const existingNodes = currentTask.sequence.nodes || [];
        const nodes = existingNodes.length
          ? existingNodes.map(node => (node.id === nodeId ? updatedNode : node))
          : [updatedNode];

        const edges = currentTask.sequence.edges || [];

        await updateTaskMutation.mutateAsync({
          taskId: currentTask.id,
          updates: {
            sequence: {
              nodes,
              edges,
            },
          },
        });
      }

      if (hasDetailsChanges || hasTriggerChanges || hasActionChanges) {
        toast.success('Task updated');
      }
    } catch (err) {
      toast.error('Failed to save task');
      console.error('Failed to save task:', err);
    } finally {
      setIsSavingAll(false);
    }
  }, [
    currentTask,
    hasDetailsChanges,
    hasTriggerChanges,
    hasActionChanges,
    detailsForm,
    triggerForm,
    actionForm,
    updateTaskMutation,
    toast,
  ]);

  const handleReset = useCallback(() => {
    if (!currentTask) return;
    const normalizedCategories = Array.from(
      new Set((currentTask.categories ?? []).map(category => category.trim()).filter(Boolean))
    );

    setDetailsForm({
      name: currentTask.name,
      description: currentTask.description || '',
      categories: normalizedCategories,
      status: currentTask.status,
    });

    const trigger = currentTask.trigger as TriggerFormState;
    setTriggerForm({
      ...trigger,
      daysOfWeek: normalizeDays(trigger.daysOfWeek),
    });

    const actionNode = extractActionNode(currentTask);
    setActionForm(normalizeActionForm(actionNode));
  }, [currentTask]);

  const handleSimulateRun = useCallback(async () => {
    if (!currentTask) return;

    if (!actionForm.agentId) {
      toast.error('Select an agent before running the task');
      return;
    }

    if (!actionForm.promptTemplate.trim()) {
      toast.error('Provide a prompt template before running the task');
      return;
    }

    const now = new Date().toISOString();
    const inputVariables = parseInputVariables(actionForm.inputVariablesText);

    try {
      const run = await recordRunMutation.mutateAsync({
        taskId: currentTask.id,
        run: {
          status: 'succeeded',
          startedAt: now,
          finishedAt: now,
          summary: 'Manual test run recorded from Tasks UI',
          triggerSnapshot: {
            type: currentTask.trigger.type,
            frequency: (currentTask.trigger as TimeBasedTrigger).frequency,
            nextRunAt: currentTask.nextRunAt ?? null,
          },
          actionSnapshot: {
            type: 'ask-llm',
            agentId: actionForm.agentId,
            promptTemplate: actionForm.promptTemplate,
            handoffStrategy: actionForm.handoffStrategy,
            inputVariables,
          },
          logs: [
            {
              timestamp: now,
              level: 'info',
              message: 'Manual task execution triggered from Tasks UI',
              metadata: {
                agentId: actionForm.agentId,
                inputVariablesCount: inputVariables.length,
              },
            },
          ],
        },
      });

      toast.success('Run recorded');
      setSelectedRunId(run.id);
      await refetchRuns();
    } catch (err) {
      toast.error('Failed to record run');
      console.error('Failed to record run:', err);
    }
  }, [currentTask, actionForm, recordRunMutation, toast, refetchRuns]);

  const tabs: TabConfig[] = useMemo(
    () => [
      {
        id: 'details',
        label: 'Details',
        icon: <ListChecks size={14} />,
        component: TaskDetailsTab as React.ComponentType<{ item: any; [key: string]: any }>,
        additionalProps: {
          form: detailsForm,
          onChange: updateDetailsForm,
        },
      },
      {
        id: 'trigger',
        label: 'Trigger',
        icon: <CalendarClock size={14} />,
        component: TaskTriggerTab as React.ComponentType<{ item: any; [key: string]: any }>,
        additionalProps: {
          form: triggerForm,
          onChange: updateTriggerForm,
          onToggleDay: toggleDayOfWeek,
        },
      },
      {
        id: 'actions',
        label: 'Action',
        icon: <Workflow size={14} />,
        component: TaskActionTab as React.ComponentType<{ item: any; [key: string]: any }>,
        additionalProps: {
          form: actionForm,
          onChange: updateActionForm,
          agents: agentOptions,
        },
      },
      {
        id: 'runs',
        label: 'Runs',
        icon: <Clock size={14} />,
        component: TaskRunsTab as React.ComponentType<{ item: any; [key: string]: any }>,
        additionalProps: {
          runs,
          isLoading: runsLoading,
          onRefresh: () => refetchRuns(),
          onRequestRun: () => setIsTestDialogOpen(true),
          selectedRunId,
          onSelectRun: setSelectedRunId,
        },
      },
    ],
    [
      detailsForm,
      updateDetailsForm,
      triggerForm,
      updateTriggerForm,
      toggleDayOfWeek,
      actionForm,
      updateActionForm,
      agentOptions,
      runs,
      runsLoading,
      refetchRuns,
      selectedRunId,
      setSelectedRunId,
      setIsTestDialogOpen,
    ]
  );

  const detailActions: ActionConfig[] = currentTask
    ? [
        {
          id: 'enhance-task',
          label: 'Enhance',
          variant: 'secondary',
          icon: <Sparkles size={14} />,
          onClick: () => setIsEnhanceDialogOpen(true),
        },
        {
          id: 'test-task',
          label: 'Test',
          variant: 'primary',
          icon: <PlayCircle size={14} />,
          onClick: () => setIsTestDialogOpen(true),
          disabled: !actionForm.agentId || !actionForm.promptTemplate.trim(),
        },
      ]
    : [];

  const footerLeftActions: FooterAction[] = currentTask
    ? [
        {
          id: 'delete-task',
          label: 'Delete task',
          icon: <Trash2 size={14} />,
          variant: 'danger',
          onClick: handleDeleteTask,
        },
      ]
    : [];

  const footerRightActions: FooterAction[] = currentTask
    ? [
        {
          id: 'reset-task',
          label: 'Reset',
          icon: <RotateCcw size={14} />,
          variant: 'secondary',
          onClick: handleReset,
          disabled: !hasFormChanges || isSavingAll,
        },
        {
          id: 'save-task',
          label: 'Save changes',
          icon: <Save size={14} />,
          variant: 'primary',
          onClick: handleSaveAll,
          disabled: !hasFormChanges,
          loading: isSavingAll,
        },
      ]
    : [];

  return (
    <div className="h-full">
      <TwoPaneLayout>
        <ListSidebar
          title="Tasks"
          description="Automate recurring work by triggering agents on a schedule"
          items={filteredTaskItems}
          selectedId={selectedTaskId}
          onSelect={setSelectedTaskId}
          loading={isLoading}
          error={error instanceof Error ? error.message : null}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder="Search tasks..."
          filters={filters}
          activeFilter={activeFilter}
          onFilterChange={filterId => setActiveFilter(filterId as 'all' | TaskStatus)}
          onCreateAction={handleCreateTask}
          createButtonText="New task"
          emptyStateTitle="No tasks yet"
          emptyStateDescription="Create your first task to trigger an agent automatically"
          noResultsTitle="No tasks match your filters"
          noResultsDescription="Try adjusting search text or switch filters"
        />

        <div className="flex-1 flex flex-col min-h-0">
          <DetailPanel
            item={currentTask}
            tabs={tabs}
            actions={detailActions}
            title={currentTask?.name || 'Select a task'}
            subtitle={
              currentTask ? formatStatus(currentTask.status) : 'Choose a task from the list'
            }
            emptyStateTitle="Select a task to configure"
            emptyStateDescription="Choose a task or create a new one to begin"
            headerPaddingClassName="px-8"
            tabPaddingClassName="px-8"
            contentPaddingClassName="px-8"
          />

          <PageFooter
            leftActions={footerLeftActions}
            rightActions={footerRightActions}
            paddingClassName="px-8"
            className="h-[70px] border-t border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900"
          />
        </div>
      </TwoPaneLayout>

      <ConfirmDialog
        isOpen={isTestDialogOpen}
        onClose={() => setIsTestDialogOpen(false)}
        onConfirm={handleSimulateRun}
        title="Run task now"
        message="Run this task immediately using the latest configuration? This ignores scheduling triggers and will execute the action right away."
        confirmText="Run now"
      />

      <Dialog
        isOpen={isEnhanceDialogOpen}
        onClose={() => setIsEnhanceDialogOpen(false)}
        title="Enhance Task"
        maxWidth="lg"
      >
        <EnhancementSummaryCard
          title="Enhancing Task"
          name={detailsForm.name || 'Untitled Task'}
          description={detailsForm.description}
          updatedAt={currentTask?.updatedAt ?? null}
          className="mb-6"
        />
        <p className="text-sm text-blue-100/80 leading-relaxed">
          Task enhancement suggestions will analyze the schedule and prompt design, then recommend
          improvements for automation quality. Feature coming soon.
        </p>
      </Dialog>
    </div>
  );
}
