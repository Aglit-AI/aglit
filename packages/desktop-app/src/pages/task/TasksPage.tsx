import React, { useCallback, useEffect, useMemo, useState } from 'react';

import {
  AskLLMActionConfig,
  AskLLMActionNode,
  Task,
  TaskActionNode,
  TaskRun,
  TaskRunDetail,
  TaskSequenceEdge,
  TaskStatus,
  TimeBasedTaskFrequency,
  TimeBasedTrigger,
} from '@aglit-ai/types';
import {
  AlertCircle,
  CalendarClock,
  Clock,
  Copy,
  ListChecks,
  PlayCircle,
  RefreshCcw,
  RotateCcw,
  Save,
  Trash2,
  Workflow,
} from 'lucide-react';

import { DetailSectionCard } from '../../components/DetailSectionCard';
import { ConfirmDialog, Dialog } from '../../components/Dialog';
import { EnhancementSummaryCard } from '../../components/EnhancementSummaryCard';
import {
  type ActionConfig,
  type BaseListItem,
  DetailView,
  type FilterPill,
  type FooterAction,
  ListSidebar,
  type TabConfig,
  TwoPaneLayout,
} from '../../components/layouts';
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
import { createBuildAction } from '../../utils/buildAction';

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

interface WorkflowFormState {
  nodes: TaskActionNode[];
  edges: TaskSequenceEdge[];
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
  workflow: WorkflowFormState;
  onChange: (next: WorkflowFormState) => void;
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

const TaskDetailsTab: React.FC<TaskDetailsTabProps> = ({ item: _item, form, onChange }) => {
  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="Task Details"
        description="Provide a descriptive name, categories, and summary so people understand what this task automates."
      >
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
      </DetailSectionCard>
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

const TaskActionTab: React.FC<TaskActionTabProps> = ({ workflow, onChange }) => {
  const askNode = findFirstAskNode(workflow);
  const askConfig: AskLLMActionConfig | null = askNode ? askNode.config : null;

  const updateAskConfig = useCallback(
    (updater: (current: AskLLMActionConfig) => AskLLMActionConfig) => {
      if (!askNode) return;
      const nextNodes = workflow.nodes.map(node => {
        if (node.id !== askNode.id) {
          return node;
        }
        const currentConfig = (node as AskLLMActionNode).config;
        return {
          ...node,
          config: updater(currentConfig),
        } as AskLLMActionNode;
      });
      onChange({ ...workflow, nodes: nextNodes });
    },
    [askNode, onChange, workflow]
  );

  const handleAgentIdChange = (value: string) => {
    if (!askNode || !askConfig) return;
    updateAskConfig(current => ({ ...current, agentId: value }));
  };

  const handlePromptChange = (value: string) => {
    if (!askNode || !askConfig) return;
    updateAskConfig(current => ({ ...current, promptTemplate: value }));
  };

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="Ask agent action"
        description="Tune the agent and prompt used when this task runs. More advanced workflow editing will return soon."
      >
        {askNode && askConfig ? (
          <div className="space-y-4">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                Agent ID
              </label>
              <input
                value={String(askConfig.agentId ?? '')}
                onChange={event => handleAgentIdChange(event.target.value)}
                placeholder="agent-id or slug"
                className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-500 focus:outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                Prompt template
              </label>
              <textarea
                value={askConfig.promptTemplate ?? ''}
                onChange={event => handlePromptChange(event.target.value)}
                rows={6}
                className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-500 focus:outline-none dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
                placeholder="Summarise the latest context and draft a concise update for the team..."
              />
              <p className="mt-2 text-xs text-neutral-500 dark:text-neutral-400">
                Use handlebars-style variables such as {'{{last_run_summary}}'} to reference data from
                previous steps.
              </p>
            </div>
          </div>
        ) : (
          <p className="text-sm text-neutral-500 dark:text-neutral-400">
            The workflow builder is temporarily offline. Existing steps are preserved, but only the
            ask-agent prompt can be edited right now.
          </p>
        )}
      </DetailSectionCard>

      <DetailSectionCard
        title="Workflow snapshot"
        description="A quick summary of the configured steps."
      >
        <div className="rounded-xl border border-dashed border-neutral-300 bg-neutral-50 p-4 text-sm text-neutral-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300">
          <p>
            {workflow.nodes.length === 0
              ? 'No workflow steps configured yet.'
              : `${workflow.nodes.length} step${workflow.nodes.length === 1 ? '' : 's'} configured.`}
          </p>
          <p className="mt-2 text-xs text-neutral-500 dark:text-neutral-400">
            Multi-step branching and tool integrations will return soon. For now, edit the prompt
            above and use test runs to validate behaviour.
          </p>
        </div>
      </DetailSectionCard>
    </div>
  );
};

interface WorkflowEditorProps {
  nodes: TaskActionNode[];
  edges: TaskSequenceEdge[];
  onChange: (next: WorkflowFormState) => void;
}

const DEFAULT_WORKFLOW_CONTEXT_ENV = 'AGLIT_WORKFLOW_CONTEXT';

function generateNodeId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

function createDefaultNode(type: TaskActionNode['type']): TaskActionNode {
  switch (type) {
    case 'call-tool':
      return {
        id: generateNodeId('tool'),
        type: 'call-tool',
        label: 'Call tool',
        description: 'Invoke an MCP tool',
        config: {
          toolId: '',
          arguments: {},
          resultKey: '',
          injectWorkflowContext: true,
          contextEnvironmentVariable: DEFAULT_WORKFLOW_CONTEXT_ENV,
        },
      };
    case 'condition':
      return {
        id: generateNodeId('condition'),
        type: 'condition',
        label: 'Condition',
        description: 'Evaluate workflow state',
        config: {
          script: {
            language: 'javascript',
            source: 'return false;',
            timeoutMs: 2000,
          },
          expectedResult: 'boolean',
        },
      } as TaskActionNode;
    case 'map':
      return {
        id: generateNodeId('map'),
        type: 'map',
        label: 'Map items',
        description: 'Iterate over an array result',
        config: {
          sourceKey: '',
          sourcePath: '',
          itemContextKey: '',
        },
      };
    case 'ask-llm':
    default:
      return {
        id: generateNodeId('ask-llm'),
        type: 'ask-llm',
        label: 'Draft message',
        description: 'Use the sandbox assistant to draft a quick response.',
        config: {
          agentId: 'sandbox-text-agent',
          promptTemplate: [
            'You are Allen’s sandbox drafting assistant.',
            'Summarise any context from the workflow and propose a concise text message Allen could send.',
            'Keep it friendly, professional, and under three sentences.',
            'Never send anything automatically—only return draft text.',
          ].join('\n'),
          handoffStrategy: 'append-to-chat',
        },
      };
  }
}

const WorkflowEditor: React.FC<WorkflowEditorProps> = ({ nodes, edges, onChange }) => {
  const askNode = useMemo(() => findFirstAskNode({ nodes, edges }), [nodes, edges]);

  useEffect(() => {
    if (!askNode) {
      const defaultAskNode = createDefaultNode('ask-llm') as AskLLMActionNode;
      onChange({ nodes: [...nodes, defaultAskNode], edges });
    }
  }, [askNode, nodes, edges, onChange]);

  const handleUpdateAskNode = useCallback(
    (updater: (current: AskLLMActionNode) => AskLLMActionNode) => {
      if (!askNode) return;
      const nextNodes = nodes.map(node =>
        node.id === askNode.id ? updater(node as AskLLMActionNode) : node,
      );
      onChange({ nodes: nextNodes, edges });
    },
    [askNode, nodes, edges, onChange],
  );

  const handleMetaChange = useCallback(
    (updates: Partial<Pick<TaskActionNode, 'label' | 'description'>>) => {
      handleUpdateAskNode(current => ({
        ...current,
        ...updates,
      }));
    },
    [handleUpdateAskNode],
  );

  const handleConfigChange = useCallback(
    (updates: Partial<AskLLMActionConfig>) => {
      handleUpdateAskNode(current => ({
        ...current,
        config: {
          ...current.config,
          ...updates,
        },
      }));
    },
    [handleUpdateAskNode],
  );

  const hasHiddenNodes = useMemo(() => nodes.some(node => node.type !== 'ask-llm'), [nodes]);

  if (!askNode) {
    return (
      <div className="space-y-6">
        <div className="rounded-2xl border border-dashed border-neutral-300 bg-neutral-50 p-6 text-sm text-neutral-500 dark:border-neutral-700 dark:bg-neutral-900/40 dark:text-neutral-400">
          Preparing Ask Agent action editor...
        </div>
      </div>
    );
  }

  const askConfig = askNode.config as AskLLMActionConfig;

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-neutral-200 bg-white px-4 py-3 text-xs text-neutral-500 shadow-sm dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-400">
        We&apos;re starting with a simple Ask Agent action. Advanced workflows will return soon.
      </div>

      {hasHiddenNodes ? (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-700 dark:border-amber-600/60 dark:bg-amber-950/30 dark:text-amber-300">
          Existing workflow steps are preserved but hidden while the visual builder is offline.
        </div>
      ) : null}

      <div className="rounded-2xl border border-neutral-200 bg-white p-6 dark:border-neutral-700 dark:bg-neutral-950">
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Display label
            </label>
            <input
              value={askNode.label ?? ''}
              onChange={e => handleMetaChange({ label: e.target.value })}
              placeholder="Ask agent"
              className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Description
            </label>
            <textarea
              value={askNode.description ?? ''}
              onChange={e => handleMetaChange({ description: e.target.value })}
              rows={3}
              placeholder="Explain what this Ask Agent step accomplishes."
              className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
            />
          </div>

          <div>
          <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
            Agent ID
          </label>
          <input
            value={askConfig.agentId}
            onChange={e => handleConfigChange({ agentId: e.target.value })}
            placeholder="sandbox-text-agent"
            className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
          />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Prompt template
            </label>
          <textarea
            value={askConfig.promptTemplate}
            onChange={e => handleConfigChange({ promptTemplate: e.target.value })}
            rows={8}
            placeholder="Provide the drafting guidance the sandbox agent should follow."
            className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
          />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Handoff strategy
            </label>
            <select
              value={askConfig.handoffStrategy ?? 'append-to-chat'}
              onChange={e =>
                handleConfigChange({
                  handoffStrategy: e.target.value as AskLLMActionConfig['handoffStrategy'],
                })
              }
              className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
            >
              <option value="append-to-chat">Append to existing chat</option>
              <option value="create-chat">Create new chat</option>
            </select>
          </div>
        </div>
      </div>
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

function createDefaultWorkflowForm(): WorkflowFormState {
  const defaultNode = createDefaultNode('ask-llm') as AskLLMActionNode;
  defaultNode.label = 'Draft quick message';
  defaultNode.description = 'Use the sandbox agent to propose a friendly text.';
  return {
    nodes: [defaultNode],
    edges: [],
  };
}

function cloneWorkflowFromTask(task: Task | null): WorkflowFormState {
  if (!task || !task.sequence || !task.sequence.nodes || task.sequence.nodes.length === 0) {
    return createDefaultWorkflowForm();
  }

  const nodes = task.sequence.nodes.map(node =>
    JSON.parse(JSON.stringify(node)) as TaskActionNode,
  );
  const edges = (task.sequence.edges ?? []).map(edge => ({ ...edge }));
  return { nodes, edges };
}

function serializeWorkflow(form: WorkflowFormState): string {
  const nodes = form.nodes.map(node => ({
    ...node,
    config: node.config ?? {},
  }));
  nodes.sort((a, b) => a.id.localeCompare(b.id));

  const edges = form.edges.map(edge => ({ ...edge }));
  edges.sort((a, b) => {
    const left = `${a.from}->${a.to}:${a.conditionOutcome ?? 'default'}`;
    const right = `${b.from}->${b.to}:${b.conditionOutcome ?? 'default'}`;
    return left.localeCompare(right);
  });

  return JSON.stringify({ nodes, edges });
}

function findFirstAskNode(form: WorkflowFormState): AskLLMActionNode | null {
  const node = form.nodes.find(candidate => candidate.type === 'ask-llm');
  return node ? (node as AskLLMActionNode) : null;
}

export function TasksPage() {
  const { data: tasks = [], isLoading, error } = useTasks();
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
  const [workflowForm, setWorkflowForm] = useState<WorkflowFormState>(createDefaultWorkflowForm);

  const [isSavingAll, setIsSavingAll] = useState(false);
  const [isTestDialogOpen, setIsTestDialogOpen] = useState(false);
  const [isEnhanceDialogOpen, setIsEnhanceDialogOpen] = useState(false);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [isCloneDialogOpen, setIsCloneDialogOpen] = useState(false);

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
      setWorkflowForm(createDefaultWorkflowForm());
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
    setWorkflowForm(cloneWorkflowFromTask(currentTask));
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
    if (!currentTask) {
      return false;
    }

    const savedSnapshot = serializeWorkflow(cloneWorkflowFromTask(currentTask));
    const currentSnapshot = serializeWorkflow(workflowForm);
    return currentSnapshot !== savedSnapshot;
  }, [currentTask, workflowForm]);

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

  const handleCloneTask = useCallback(async () => {
    if (!currentTask) return;
    try {
      const existingNames = new Set(
        tasks.map(task => (task.name || '').trim()).filter(Boolean)
      );
      const baseName = (currentTask.name || 'Task').trim() || 'Task';
      let candidate = `${baseName} (Copy)`;
      let counter = 2;
      while (existingNames.has(candidate)) {
        candidate = `${baseName} (Copy ${counter})`;
        counter += 1;
      }

      const triggerClone = JSON.parse(
        JSON.stringify(currentTask.trigger ?? getDefaultTrigger())
      );
      const sequenceClone = JSON.parse(
        JSON.stringify(
          currentTask.sequence ?? {
            nodes: [],
            edges: [],
          }
        )
      );

      const payload = {
        name: candidate,
        description: currentTask.description ?? '',
        categories: [...(currentTask.categories ?? [])],
        status: currentTask.status === 'active' ? 'draft' : currentTask.status,
        trigger: triggerClone,
        sequence: sequenceClone,
      };

      const newTask = await createTaskMutation.mutateAsync(payload);
      toast.success('Task cloned');
      setSelectedTaskId(newTask.id);
    } catch (error) {
      console.error('Failed to clone task:', error);
      toast.error('Failed to clone task');
    }
  }, [createTaskMutation, currentTask, tasks, toast]);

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
        await updateTaskMutation.mutateAsync({
          taskId: currentTask.id,
          updates: {
            sequence: {
              nodes: workflowForm.nodes,
              edges: workflowForm.edges,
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
    workflowForm,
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

    setWorkflowForm(cloneWorkflowFromTask(currentTask));
  }, [currentTask]);

  const handleSimulateRun = useCallback(async () => {
    if (!currentTask) return;

    const askNode = findFirstAskNode(workflowForm);
    if (!askNode) {
      toast.error('Add an ask-llm node before running the task');
      return;
    }

    if (!askNode.config.agentId) {
      toast.error('Select an agent on the ask-llm node before running the task');
      return;
    }

    if (!askNode.config.promptTemplate.trim()) {
      toast.error('Provide a prompt template on the ask-llm node before running the task');
      return;
    }

    const now = new Date().toISOString();

    try {
      const workflowSnapshot = JSON.parse(JSON.stringify(workflowForm));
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
            workflow: workflowSnapshot,
            primaryAskNode: {
              id: askNode.id,
              agentId: askNode.config.agentId,
              promptTemplate: askNode.config.promptTemplate,
              handoffStrategy: askNode.config.handoffStrategy,
            },
          },
          logs: [
            {
              timestamp: now,
              level: 'info',
              message: 'Manual task execution triggered from Tasks UI',
              metadata: {
                agentId: askNode.config.agentId,
                workflowNodeCount: workflowSnapshot.nodes.length,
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
  }, [currentTask, workflowForm, recordRunMutation, toast, refetchRuns]);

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
        label: 'Actions',
        icon: <Workflow size={14} />,
        component: TaskActionTab as React.ComponentType<{ item: any; [key: string]: any }>,
        additionalProps: {
          workflow: workflowForm,
          onChange: setWorkflowForm,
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
      workflowForm,
      setWorkflowForm,
      runs,
      runsLoading,
      refetchRuns,
      selectedRunId,
      setSelectedRunId,
      setIsTestDialogOpen,
    ]
  );

  const canExecuteWorkflow = useMemo(() => {
    const askNode = findFirstAskNode(workflowForm);
    return !!(askNode && askNode.config.agentId && askNode.config.promptTemplate.trim());
  }, [workflowForm]);

  const detailActions: ActionConfig[] = currentTask
    ? [
        {
          id: 'test-task',
          label: 'Test',
          variant: 'primary',
          icon: <PlayCircle size={14} />,
          onClick: () => setIsTestDialogOpen(true),
          disabled: !canExecuteWorkflow,
        },
        createBuildAction({
          onClick: () => setIsEnhanceDialogOpen(true),
        }),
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

        <DetailView
          item={currentTask}
          tabs={tabs}
          actions={detailActions}
          title={currentTask?.name || 'Select a task'}
          subtitle={currentTask ? formatStatus(currentTask.status) : 'Choose a task from the list'}
          quickActions={
            currentTask
              ? [
                  {
                    id: 'clone-task',
                    icon: <Copy size={14} />,
                    onClick: () => setIsCloneDialogOpen(true),
                    title: 'Clone task',
                  },
                ]
              : []
          }
          emptyStateTitle="Select a task to configure"
          emptyStateDescription="Choose a task or create a new one to begin"
          footerLeftActions={footerLeftActions}
          footerRightActions={footerRightActions}
        />
      </TwoPaneLayout>

      <ConfirmDialog
        isOpen={isTestDialogOpen}
        onClose={() => setIsTestDialogOpen(false)}
        onConfirm={handleSimulateRun}
        title="Run task now"
        message="Run this task immediately using the latest configuration? This ignores scheduling triggers and will execute the action right away."
        confirmText="Run now"
      />

      <ConfirmDialog
        isOpen={isCloneDialogOpen}
        onClose={() => setIsCloneDialogOpen(false)}
        onConfirm={() => {
          void handleCloneTask();
        }}
        title="Clone Task"
        message={
          currentTask
            ? `Create a copy of "${currentTask.name}" using the same schedule and workflow? The clone will be created as a draft so you can review before activating.`
            : 'Create a copy of this task?'
        }
        confirmText="Clone task"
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
