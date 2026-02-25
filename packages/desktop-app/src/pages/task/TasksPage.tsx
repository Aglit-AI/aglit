import { ROOT_AGENT_ID } from '@/components/chat/dialog/types';
import { useTypedTranslation } from '@/i18n';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { components } from '@aglit-ai/types/generated/desktop-api-types';
import type { ToolSummaryDef } from '@aglit-ai/types/generated/tool-schemas';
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
import { Dialog } from '../../components/Dialog';
import { ConfirmDialog } from '../../components/Dialog';
import { DocsButton } from '../../components/DocsButton';
import {
  type ActionConfig,
  type BaseListItem,
  DetailView,
  type FilterPill,
  type FooterAction,
  SearchList,
  SearchListLayout,
  type TabConfig,
} from '../../components/layouts';
import {
  type Task,
  type TaskRun,
  type TaskRunDetail,
  type TaskStatus,
  type TaskTrigger,
  useCancelTask,
  useCreateTask,
  useDeleteTask,
  useRecordTaskRun,
  useTaskRuns,
  useTasks,
  useUpdateTask,
} from '../../hooks/useTasks';
import { useToast } from '../../hooks/useToast';
import { executeTool } from '../../hooks/useToolsAPI';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { usePageStore } from '../../stores/pageStore';
import { createBuildAction } from '../../utils/buildAction';
import { ROOT_AGENT_CONTEXT_IDS, resolveRootAgentContext } from '../../utils/rootAgentContext';
import { ToolBuilderService } from '../tools/tool-builder-service';

interface TaskListItem extends BaseListItem {
  status: TaskStatus;
  nextRunAt?: string;
  categories: string[];
}

type TimeBasedTrigger = components['schemas']['TimeBasedTrigger'];
type WebhookTrigger = components['schemas']['WebhookTrigger'];
type TimeBasedTaskFrequency = TimeBasedTrigger['frequency'];
type TaskActionNode = components['schemas']['TaskActionNode'];
type ToolActionNode = components['schemas']['ToolActionNode'];
type ToolActionConfig = ToolActionNode['config'];
type TaskSequenceGraph = components['schemas']['TaskSequenceGraph'];
type BuiltinTool = ToolSummaryDef;

interface DetailsFormState {
  name: string;
  description: string;
  status: TaskStatus;
  categories: string[];
}

interface TriggerFormState extends TimeBasedTrigger {}

type WorkflowFormState = TaskSequenceGraph;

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
  webhookTriggers: WebhookTrigger[];
  onAddWebhookTrigger: () => void;
  onUpdateWebhookTrigger: (index: number, updates: Partial<WebhookTrigger>) => void;
  onRemoveWebhookTrigger: (index: number) => void;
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
  onCancelRun: () => void;
  canCancel: boolean;
  isCancelling: boolean;
  selectedRunId: string | null;
  onSelectRun: (runId: string) => void;
}

const DEFAULT_TIME = '09:00';
const HOURLY_CRON_EXPRESSION = '0 * * * *';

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

const getTimeTrigger = (triggers?: TaskTrigger[] | null): TimeBasedTrigger | null => {
  if (!Array.isArray(triggers)) {
    return null;
  }
  const match = triggers.find(trigger => trigger.type === 'time');
  return (match as TimeBasedTrigger) ?? null;
};

const getWebhookTriggers = (triggers?: TaskTrigger[] | null): WebhookTrigger[] => {
  if (!Array.isArray(triggers)) {
    return [];
  }
  return triggers.filter(trigger => trigger.type === 'webhook') as WebhookTrigger[];
};

const normalizeWebhookTriggers = (triggers: WebhookTrigger[]): WebhookTrigger[] =>
  triggers
    .map(trigger => ({
      ...trigger,
      eventType: trigger.eventType?.trim() ?? '',
    }))
    .filter(trigger => trigger.eventType.length > 0);

const upsertTimeTrigger = (
  triggers: TaskTrigger[] | null | undefined,
  timeTrigger: TimeBasedTrigger
): TaskTrigger[] => {
  const next = Array.isArray(triggers) ? [...triggers] : [];
  const index = next.findIndex(trigger => trigger.type === 'time');
  if (index >= 0) {
    next[index] = timeTrigger;
  } else {
    next.push(timeTrigger);
  }
  return next;
};

const TaskDetailsTab: React.FC<TaskDetailsTabProps> = ({ item: _item, form, onChange }) => {
  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="Task Details"
        description="Provide a descriptive name, categories, and summary so people understand what this task automates."
      >
        <div>
          <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
            Name
          </label>
          <input
            value={form.name}
            onChange={e => onChange({ name: e.target.value })}
            placeholder="Weekly status digest"
            className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 shadow-inner placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
          />
        </div>

        <div>
          <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
            Description
          </label>
          <textarea
            value={form.description}
            onChange={e => onChange({ description: e.target.value })}
            placeholder="Summarize the latest engineering updates and share them with the leadership team."
            rows={4}
            className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 shadow-inner placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
          />
        </div>

        <div>
          <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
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
            className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 shadow-inner placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
          />
        </div>

        <div>
          <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
            Status
          </label>
          <select
            value={form.status}
            onChange={e => onChange({ status: e.target.value as TaskStatus })}
            className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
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
  webhookTriggers,
  onAddWebhookTrigger,
  onUpdateWebhookTrigger,
  onRemoveWebhookTrigger,
}) => {
  const { t } = useTypedTranslation();
  const toast = useToast();
  const [webhookConfig, setWebhookConfig] = useState<{
    enabled: boolean;
    webhookUrl: string | null;
  } | null>(null);
  const [webhookConfigStatus, setWebhookConfigStatus] = useState<'idle' | 'loading' | 'error'>(
    'idle'
  );
  const [webhookKeyName, setWebhookKeyName] = useState('');
  const [generatedWebhookKey, setGeneratedWebhookKey] = useState<string | null>(null);
  const [webhookKeyStatus, setWebhookKeyStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const [showWebhookDocs, setShowWebhookDocs] = useState(false);
  const webhookRequestInFlight = useRef(false);

  const loadWebhookConfig = useCallback(async () => {
    if (webhookRequestInFlight.current) {
      return;
    }
    webhookRequestInFlight.current = true;
    setWebhookConfigStatus('loading');
    try {
      const result = await executeTool({
        toolName: 'p1_task',
        args: { action: 'get_config' },
        x_aglit_ai_tool_reason: 'UI: Load task webhook config',
      });
      if (!result.success || !result.data) {
        setWebhookConfigStatus('error');
        toast.error(result.error || t('taskManagement.webhooks.loadFailed'));
        return;
      }
      setWebhookConfig({
        enabled: result.data.enabled === true,
        webhookUrl: result.data.webhookUrl ?? null,
      });
      setWebhookConfigStatus('idle');
    } finally {
      webhookRequestInFlight.current = false;
    }
  }, [toast, t]);

  const enableWebhooks = useCallback(async () => {
    if (webhookRequestInFlight.current) {
      return;
    }
    webhookRequestInFlight.current = true;
    setWebhookConfigStatus('loading');
    try {
      const result = await executeTool({
        toolName: 'p1_task',
        args: { action: 'enable' },
        x_aglit_ai_tool_reason: 'UI: Enable task webhooks',
      });
      if (!result.success || !result.data) {
        setWebhookConfigStatus('error');
        toast.error(result.error || t('taskManagement.webhooks.enableFailed'));
        return;
      }
      setWebhookConfig({
        enabled: result.data.enabled === true,
        webhookUrl: result.data.webhookUrl ?? null,
      });
      setWebhookConfigStatus('idle');
    } finally {
      webhookRequestInFlight.current = false;
    }
  }, [toast, t]);

  const disableWebhooks = useCallback(async () => {
    if (webhookRequestInFlight.current) {
      return;
    }
    webhookRequestInFlight.current = true;
    setWebhookConfigStatus('loading');
    try {
      const result = await executeTool({
        toolName: 'p1_task',
        args: { action: 'disable' },
        x_aglit_ai_tool_reason: 'UI: Disable task webhooks',
      });
      if (!result.success || !result.data) {
        setWebhookConfigStatus('error');
        toast.error(result.error || t('taskManagement.webhooks.disableFailed'));
        return;
      }
      // P1SystemTaskWebhook_DisableOutput does not include webhookUrl since the webhook is now disabled
      setWebhookConfig({
        enabled: result.data.enabled === true,
        webhookUrl: null,
      });
      setWebhookConfigStatus('idle');
    } finally {
      webhookRequestInFlight.current = false;
    }
  }, [toast, t]);

  const createWebhookApiKey = useCallback(async () => {
    const trimmedName = webhookKeyName.trim();
    if (!trimmedName) {
      toast.error(t('taskManagement.apiKey.enterName'));
      return;
    }
    if (webhookRequestInFlight.current) {
      return;
    }
    webhookRequestInFlight.current = true;
    setWebhookKeyStatus('loading');
    try {
      const result = await executeTool({
        toolName: 'p1_task',
        args: { action: 'create_api_key', name: trimmedName },
        x_aglit_ai_tool_reason: 'UI: Create task webhook API key',
      });
      if (!result.success || !result.data?.key) {
        setWebhookKeyStatus('error');
        toast.error(result.error || t('taskManagement.apiKey.createFailed'));
        return;
      }
      setGeneratedWebhookKey(result.data.key.key ?? null);
      setWebhookKeyName('');
      setWebhookKeyStatus('idle');
    } finally {
      webhookRequestInFlight.current = false;
    }
  }, [toast, webhookKeyName, t]);

  const handleCopyWebhookValue = useCallback(
    async (value: string) => {
      try {
        await navigator.clipboard.writeText(value);
        toast.success(t('taskManagement.apiKey.copied'));
      } catch (error) {
        console.error('Failed to copy webhook value:', error);
        toast.error(t('taskManagement.apiKey.copyFailed'));
      }
    },
    [toast, t]
  );

  const timezoneOptions = useMemo(() => {
    const supportedValuesOf = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] })
      .supportedValuesOf;
    if (typeof supportedValuesOf === 'function') {
      return supportedValuesOf.call(Intl, 'timeZone') as string[];
    }
    return [form.timezone];
  }, [form.timezone]);

  const isHourlyPreset =
    form.frequency === 'custom' && (form.cronExpression ?? '').trim() === HOURLY_CRON_EXPRESSION;
  const selectedFrequency: TimeBasedTaskFrequency = isHourlyPreset ? 'hourly' : form.frequency;
  const showWeeklyControls = form.frequency === 'weekly';
  const showCronField = form.frequency === 'custom' && !isHourlyPreset;
  const showTimeAndTimezone = form.frequency !== 'custom' || isHourlyPreset;
  const webhookUrl = webhookConfig?.webhookUrl ?? null;
  const webhookDocsUrl =
    webhookUrl ?? 'https://{subdomain}.aglit.ai/remote-access/webhooks/{eventType}';

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="Schedule"
        description="Configure a recurring cadence. Time-based triggers will automatically wake this task up."
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
              Frequency
            </label>
            <select
              value={selectedFrequency}
              onChange={e => {
                const next = e.target.value as TimeBasedTaskFrequency;
                if (next === 'hourly') {
                  onChange({
                    frequency: 'hourly',
                  });
                  return;
                }
                if (next === 'custom') {
                  onChange({
                    frequency: 'custom',
                    cronExpression: isHourlyPreset ? '' : form.cronExpression,
                  });
                  return;
                }
                onChange({ frequency: next });
              }}
              className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
            >
              <option value="once">One time</option>
              <option value="hourly">Every hour</option>
              <option value="daily">Every day</option>
              <option value="weekly">Every week</option>
              <option value="monthly">Every month</option>
              <option value="custom">Cron expression</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
              Start Date
            </label>
            <input
              type="date"
              value={form.startDate}
              onChange={e => onChange({ startDate: e.target.value })}
              className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
            />
          </div>

          {showTimeAndTimezone && (
            <>
              <div>
                <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                  Time (24 hour)
                </label>
                <input
                  type="time"
                  value={form.timeOfDay}
                  onChange={e => onChange({ timeOfDay: e.target.value })}
                  className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                  Timezone
                </label>
                <select
                  value={form.timezone}
                  onChange={e => onChange({ timezone: e.target.value })}
                  className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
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

        {isHourlyPreset && (
          <p className="text-xs text-slate-500">
            Runs at minute 0 of every hour from the selected start date/time.
          </p>
        )}

        {showWeeklyControls && (
          <div className="pt-2">
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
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
                        : 'bg-slate-900/60 text-slate-300 hover:bg-slate-800/80'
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
          <div className="pt-2">
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
              Cron Expression
            </label>
            <input
              value={form.cronExpression || ''}
              onChange={e => onChange({ cronExpression: e.target.value })}
              placeholder="0 9 * * 1-5"
              className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
            />
            <p className="mt-2 text-xs text-slate-500">
              Provide a standard cron expression in UTC.
            </p>
          </div>
        )}
      </DetailSectionCard>

      <DetailSectionCard
        title="Webhook triggers"
        description="Listen for incoming webhook events and run this task when they match."
        headerRight={
          <div className="flex items-center gap-2">
            <button
              onClick={loadWebhookConfig}
              disabled={webhookConfigStatus === 'loading'}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-900/80 disabled:opacity-60"
            >
              <RefreshCcw size={14} />
              Refresh
            </button>
            <DocsButton onClick={() => setShowWebhookDocs(true)} variant="header" />
          </div>
        }
      >
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-800/60 bg-slate-950/50 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-slate-400">
                  Webhook endpoint
                </p>
                <p className="mt-1 text-sm text-slate-100">
                  {webhookConfig
                    ? webhookConfig.enabled
                      ? webhookUrl || 'Preparing webhook URL...'
                      : 'Disabled'
                    : 'Click Refresh to load webhook status.'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {webhookConfig?.enabled && webhookUrl ? (
                  <button
                    onClick={() => handleCopyWebhookValue(webhookUrl)}
                    className="inline-flex items-center gap-1 rounded-xl border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-900/80"
                  >
                    <Copy size={14} />
                    Copy URL
                  </button>
                ) : null}
                {webhookConfig?.enabled ? (
                  <button
                    onClick={disableWebhooks}
                    disabled={webhookConfigStatus === 'loading'}
                    className="inline-flex items-center gap-1 rounded-xl border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs font-medium text-rose-100 hover:border-rose-400/60 hover:bg-rose-900/40 disabled:opacity-60"
                  >
                    Disable
                  </button>
                ) : (
                  <button
                    onClick={enableWebhooks}
                    disabled={webhookConfigStatus === 'loading'}
                    className="inline-flex items-center gap-1 rounded-xl border border-emerald-500/40 bg-emerald-950/40 px-3 py-2 text-xs font-medium text-emerald-100 hover:border-emerald-400/60 hover:bg-emerald-900/40 disabled:opacity-60"
                  >
                    Enable
                  </button>
                )}
              </div>
            </div>
            <div className="mt-4">
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                API key
              </label>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <input
                  value={webhookKeyName}
                  onChange={e => setWebhookKeyName(e.target.value)}
                  placeholder="e.g. Production Webhook"
                  disabled={!webhookConfig?.enabled}
                  className="flex-1 rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none disabled:opacity-60"
                />
                <button
                  onClick={createWebhookApiKey}
                  disabled={!webhookConfig?.enabled || webhookKeyStatus === 'loading'}
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-900/80 disabled:opacity-60"
                >
                  Generate key
                </button>
              </div>
              {generatedWebhookKey ? (
                <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-slate-800/60 bg-slate-950/70 px-3 py-2">
                  <span className="text-xs text-slate-400">Key</span>
                  <code className="text-xs text-slate-100 break-all">{generatedWebhookKey}</code>
                  <button
                    onClick={() => handleCopyWebhookValue(generatedWebhookKey)}
                    className="ml-auto inline-flex items-center gap-1 rounded-xl border border-slate-700/60 bg-slate-900/60 px-2 py-1 text-[10px] font-medium text-slate-200 hover:bg-slate-900/80"
                  >
                    <Copy size={12} />
                    Copy
                  </button>
                </div>
              ) : null}
            </div>
          </div>
          {webhookTriggers.length === 0 ? (
            <p className="text-sm text-slate-400">
              No webhook triggers yet. Add one to respond to external events.
            </p>
          ) : (
            webhookTriggers.map((trigger, index) => (
              <div
                key={`webhook-${index}`}
                className="rounded-xl border border-slate-800/60 bg-slate-950/50 p-4"
              >
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                      Event type
                    </label>
                    <input
                      value={trigger.eventType}
                      onChange={e => onUpdateWebhookTrigger(index, { eventType: e.target.value })}
                      placeholder="github.push"
                      className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 shadow-inner placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                    />
                  </div>
                </div>
                <div className="mt-4 flex justify-end">
                  <button
                    onClick={() => onRemoveWebhookTrigger(index)}
                    className="inline-flex items-center gap-1 rounded-xl border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs font-medium text-rose-100 hover:border-rose-400/60 hover:bg-rose-900/40"
                  >
                    <Trash2 size={14} />
                    Remove
                  </button>
                </div>
              </div>
            ))
          )}
          <button
            onClick={onAddWebhookTrigger}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-900/80"
          >
            <Copy size={14} />
            Add webhook trigger
          </button>
        </div>
        <Dialog
          isOpen={showWebhookDocs}
          onClose={() => setShowWebhookDocs(false)}
          title="Webhook trigger docs"
          maxWidth="3xl"
        >
          <div className="space-y-4 text-sm text-slate-200">
            <p>
              Send a POST request with an API key to trigger tasks that subscribe to the matching
              event type.
            </p>
            <div className="rounded-xl border border-slate-800/60 bg-slate-950/70 p-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                Example request
              </p>
              <pre className="mt-2 whitespace-pre-wrap text-xs text-slate-100">{`curl -X POST "${webhookDocsUrl.replace('{eventType}', 'example.event')}" \\
  -H "Content-Type: application/json" \\
  -H "X-API-Key: YOUR_API_KEY" \\
  -d '{
    "message": "Hello from the webhook",
    "ticketId": "TKT-3412",
    "priority": "high"
  }'`}</pre>
            </div>
            <div className="rounded-xl border border-slate-800/60 bg-slate-950/70 p-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                Use payload in tool arguments
              </p>
              <p className="mt-2 text-xs text-slate-300">
                Tool arguments support template tokens that resolve from workflow context. The
                webhook payload is available at <code>results.webhook.payload</code>.
              </p>
              <pre className="mt-2 whitespace-pre-wrap text-xs text-slate-100">{`{
  "toolId": "p1_system_wait",
  "arguments": {
    "seconds": 1,
    "reason": "Webhook says: {{results.webhook.payload.message}}"
  }
}`}</pre>
            </div>
            <div className="rounded-xl border border-slate-800/60 bg-slate-950/70 p-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                Custom tool example
              </p>
              <p className="mt-2 text-xs text-slate-300">
                Configure the task to invoke one custom tool, then keep business logic inside that
                tool (including conditional debug chat calls).
              </p>
              <pre className="mt-2 whitespace-pre-wrap text-xs text-slate-100">{`{
  "toolId": "p1_custom_open_url",
  "arguments": {
    "url": "{{results.webhook.payload.url}}",
    "eventType": "{{results.webhook.eventType}}"
  }
}`}</pre>
              <pre className="mt-3 whitespace-pre-wrap text-xs text-slate-100">{`// p1_custom_open_url (custom tool)
export default async function handler({ args, tools }) {
  const openResult = await tools.execute('p1_browser', {
    action: 'navigate',
    url: args.url,
  });

  if (openResult?.is_error) {
    await tools.execute('p1_chat', {
      action: 'send_message',
      agent_id: 'root-agent',
      message: \`Failed to open \${args.url} from webhook \${args.eventType}. Please investigate.\`,
    });
  }

  return { success: true };
}`}</pre>
            </div>
          </div>
        </Dialog>
      </DetailSectionCard>
    </div>
  );
};

type ActionToolOption = {
  id: string;
  displayName: string;
  description: string;
  inputSchema?: Record<string, any> | null;
  isCustom?: boolean;
};

const DEFAULT_TASK_TOOL_ID = 'p1_chat';
const TASK_EXECUTION_METADATA_KEY = 'taskExecution';

type TaskExecutionMetadata = {
  openWindowedChat: boolean;
  autoApproveTools: boolean;
};

const DEFAULT_TASK_EXECUTION_METADATA: TaskExecutionMetadata = {
  openWindowedChat: true,
  autoApproveTools: false,
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const getTaskExecutionMetadata = (node?: ToolActionNode | null): TaskExecutionMetadata => {
  if (!node) {
    return { ...DEFAULT_TASK_EXECUTION_METADATA };
  }

  const metadata = isRecord(node.config?.metadata) ? node.config.metadata : {};
  const raw = metadata[TASK_EXECUTION_METADATA_KEY];
  if (!isRecord(raw)) {
    return { ...DEFAULT_TASK_EXECUTION_METADATA };
  }

  return {
    openWindowedChat:
      typeof raw['openWindowedChat'] === 'boolean'
        ? raw['openWindowedChat']
        : DEFAULT_TASK_EXECUTION_METADATA.openWindowedChat,
    autoApproveTools:
      typeof raw['autoApproveTools'] === 'boolean'
        ? raw['autoApproveTools']
        : DEFAULT_TASK_EXECUTION_METADATA.autoApproveTools,
  };
};

const withTaskExecutionMetadata = (
  node: ToolActionNode,
  taskExecution: TaskExecutionMetadata
): ToolActionNode => {
  const metadata = isRecord(node.config?.metadata) ? node.config.metadata : {};
  return {
    ...node,
    config: {
      ...node.config,
      metadata: {
        ...metadata,
        [TASK_EXECUTION_METADATA_KEY]: taskExecution,
      },
    } as ToolActionConfig,
  };
};

const buildDefaultToolArgs = (toolId: string, schema?: Record<string, any> | null) => {
  if (toolId === 'p1_chat') {
    return {
      action: 'send_message',
      agent_id: 'root-agent',
      message: 'Webhook event {{results.webhook.eventType}}: {{results.webhook.payload.message}}',
    };
  }

  const defaults: Record<string, any> = {};
  const properties = schema?.properties ?? {};
  Object.entries(properties).forEach(([key, value]) => {
    const prop = value as Record<string, any>;
    if (prop.default !== undefined) {
      defaults[key] = prop.default;
      return;
    }
    if (prop.type === 'string') {
      if (key.toLowerCase().includes('url')) {
        defaults[key] = '{{results.webhook.payload.url}}';
      } else if (key.toLowerCase().includes('message')) {
        defaults[key] = '{{results.webhook.payload.message}}';
      } else {
        defaults[key] = '';
      }
    } else if (prop.type === 'number') {
      defaults[key] = 0;
    } else if (prop.type === 'boolean') {
      defaults[key] = false;
    }
  });
  return defaults;
};

const flattenSchema = (
  schema: any,
  prefix = ''
): Array<{ key: string; schema: any; required: boolean }> => {
  if (!schema?.properties) return [];

  const flattened: Array<{ key: string; schema: any; required: boolean }> = [];

  Object.entries(schema.properties).forEach(([key, propSchema]: [string, any]) => {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    const isRequired = schema.required?.includes(key) || false;

    if (propSchema.type === 'object' && propSchema.properties) {
      flattened.push(...flattenSchema(propSchema, fullKey));
    } else {
      flattened.push({ key: fullKey, schema: propSchema, required: isRequired });
    }
  });

  return flattened;
};

const isValueProvidedForSchema = (value: unknown, schema?: any): boolean => {
  if (value === null || value === undefined) {
    return false;
  }
  if (typeof value === 'string') {
    return value.trim().length > 0;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value);
  }
  if (typeof value === 'boolean') {
    return true;
  }
  if (Array.isArray(value)) {
    return value.length > 0;
  }
  if (typeof value === 'object') {
    return Object.keys(value as Record<string, unknown>).length > 0;
  }
  if (schema?.type === 'boolean') {
    return typeof value === 'boolean';
  }
  return true;
};

const actionMatchesVariant = (variant: any, action: unknown): boolean => {
  const actionSchema = variant?.properties?.action;
  if (!actionSchema || !action) {
    return true;
  }
  const actionText = String(action);
  if (typeof actionSchema.const === 'string') {
    return actionSchema.const === actionText;
  }
  if (Array.isArray(actionSchema.enum)) {
    return actionSchema.enum.includes(actionText);
  }
  return true;
};

const resolveActionSpecificSchema = (
  schema: any,
  args: Record<string, any>
): { properties?: Record<string, any>; required?: string[] } | null => {
  if (!schema || typeof schema !== 'object') {
    return null;
  }
  const variants = Array.isArray(schema.oneOf) ? schema.oneOf : null;
  if (!variants || variants.length === 0) {
    return schema;
  }

  const actionValue = args.action;
  const eligibleVariants = variants.filter((variant: any) =>
    actionMatchesVariant(variant, actionValue)
  );
  const candidates = eligibleVariants.length > 0 ? eligibleVariants : variants;

  let bestVariant: any = candidates[0];
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const variant of candidates) {
    const requiredKeys = Array.isArray(variant?.required) ? variant.required : [];
    let satisfiedRequired = 0;
    let missingRequired = 0;
    for (const key of requiredKeys) {
      const provided = isValueProvidedForSchema(args[key], variant?.properties?.[key]);
      if (provided) {
        satisfiedRequired += 1;
      } else {
        missingRequired += 1;
      }
    }
    const optionalMatches = Object.keys(variant?.properties ?? {}).reduce((count, key) => {
      if (requiredKeys.includes(key)) {
        return count;
      }
      return isValueProvidedForSchema(args[key], variant?.properties?.[key]) ? count + 1 : count;
    }, 0);
    const score = satisfiedRequired * 10 + optionalMatches - missingRequired * 20;
    if (score > bestScore) {
      bestScore = score;
      bestVariant = variant;
    }
  }

  return bestVariant ?? schema;
};

const updateNestedValue = (value: Record<string, any>, path: string, nextValue: any) => {
  const next = { ...value };
  const segments = path.split('.');
  let current: any = next;
  for (let i = 0; i < segments.length - 1; i += 1) {
    const key = segments[i];
    if (!current[key] || typeof current[key] !== 'object') {
      current[key] = {};
    }
    current = current[key];
  }
  current[segments[segments.length - 1]] = nextValue;
  return next;
};

const readNestedValue = (value: Record<string, any>, path: string) => {
  const segments = path.split('.');
  let current: any = value;
  for (const segment of segments) {
    if (current == null) {
      return '';
    }
    current = current[segment];
  }
  return current ?? '';
};

const TaskActionTab: React.FC<TaskActionTabProps> = ({ workflow, onChange }) => {
  const { t } = useTypedTranslation();
  const toast = useToast();
  const [tools, setTools] = useState<ActionToolOption[]>([]);
  const [toolSearch, setToolSearch] = useState('');
  const [toolsStatus, setToolsStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const [showOptionalParams, setShowOptionalParams] = useState(false);

  const loadTools = useCallback(async () => {
    setToolsStatus('loading');
    const result = await executeTool({
      toolName: 'p1_tool',
      args: { action: 'list' },
      x_aglit_ai_tool_reason: 'UI: List tools for task actions',
    });
    if (!result.success || !result.data) {
      setToolsStatus('error');
      toast.error(result.error || t('taskManagement.failedToLoadTools'));
      return;
    }

    const builtin = (result.data.tools ?? []).map((tool: BuiltinTool) => {
      const listItem = ToolBuilderService.mapBuiltinTool(tool);
      return {
        id: listItem.id,
        displayName: listItem.displayName || listItem.name || listItem.id,
        description: listItem.shortDescription || listItem.description || 'Tool description',
        inputSchema: (listItem.inputSchema as Record<string, any>) ?? null,
        isCustom: listItem.isCustom,
      } as ActionToolOption;
    });
    const custom = (result.data.customTools ?? []).map((entry: any) => {
      const listItem = ToolBuilderService.mapCustomTool(entry);
      return {
        id: listItem.id,
        displayName: listItem.displayName || listItem.name || listItem.id,
        description: listItem.shortDescription || listItem.description || 'Custom tool',
        inputSchema: (listItem.inputSchema as Record<string, any>) ?? null,
        isCustom: true,
      } as ActionToolOption;
    });

    const merged = [...custom, ...builtin].sort((a, b) =>
      a.displayName.localeCompare(b.displayName)
    );
    setTools(merged);
    setToolsStatus('idle');
  }, [toast, t]);

  useEffect(() => {
    void loadTools();
  }, [loadTools]);

  const toolNode = useMemo(() => workflow.tool as ToolActionNode | undefined, [workflow.tool]);

  useEffect(() => {
    if (toolNode) {
      return;
    }
    const defaultTool = tools.find(tool => tool.id === DEFAULT_TASK_TOOL_ID) ?? null;
    const args = buildDefaultToolArgs(DEFAULT_TASK_TOOL_ID, defaultTool?.inputSchema ?? null);
    const nextNode = createDefaultToolNode(DEFAULT_TASK_TOOL_ID);
    nextNode.config.arguments = args;
    onChange({ tool: nextNode });
  }, [toolNode, onChange, tools]);

  const selectedToolId = toolNode?.config?.toolId ?? DEFAULT_TASK_TOOL_ID;
  const selectedTool = tools.find(tool => tool.id === selectedToolId) ?? null;
  const selectedArgs = (toolNode?.config?.arguments as Record<string, any>) ?? {};
  const taskExecution = useMemo(() => getTaskExecutionMetadata(toolNode), [toolNode]);
  const isChatToolSelected = selectedToolId === 'p1_chat';

  const filteredTools = useMemo(() => {
    const query = toolSearch.trim().toLowerCase();
    if (!query) return tools;
    return tools.filter(tool => tool.displayName.toLowerCase().includes(query));
  }, [toolSearch, tools]);

  useEffect(() => {
    setShowOptionalParams(false);
  }, [selectedToolId]);

  const handleToolChange = (toolId: string) => {
    const nextTool = tools.find(tool => tool.id === toolId) ?? null;
    const nextArgs = buildDefaultToolArgs(toolId, nextTool?.inputSchema ?? null);
    const nextExecution = getTaskExecutionMetadata(toolNode);
    const nextNode: ToolActionNode = {
      id: toolNode?.id ?? generateNodeId('call-tool'),
      type: 'call-tool',
      label: toolNode?.label ?? 'Run tool',
      description: toolNode?.description ?? 'Invoke a tool when the task triggers.',
      config: {
        toolId,
        arguments: nextArgs,
      } as ToolActionConfig,
    };
    onChange({ tool: withTaskExecutionMetadata(nextNode, nextExecution) });
  };

  const handleArgChange = (key: string, value: any) => {
    if (!toolNode) return;
    const nextArgs = updateNestedValue(selectedArgs, key, value);
    const nextNode: ToolActionNode = {
      ...toolNode,
      config: {
        ...toolNode.config,
        arguments: nextArgs,
      } as ToolActionConfig,
    };
    onChange({ tool: nextNode });
  };

  const handleTaskExecutionChange = (updates: Partial<TaskExecutionMetadata>) => {
    if (!toolNode) return;
    const nextNode = withTaskExecutionMetadata(toolNode, {
      ...taskExecution,
      ...updates,
    });
    onChange({ tool: nextNode });
  };

  const inputSchema = selectedTool?.inputSchema ?? null;
  const resolvedInputSchema = inputSchema
    ? resolveActionSpecificSchema(inputSchema, selectedArgs)
    : null;
  const flattenedParams = resolvedInputSchema ? flattenSchema(resolvedInputSchema) : [];
  const hasOptionalParams = flattenedParams.some(param => !param.required);
  const visibleParams = showOptionalParams
    ? flattenedParams
    : flattenedParams.filter(param => param.required);

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="Tool action"
        description="Pick a tool to run when the task triggers, then fill in its arguments."
      >
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-[1fr,2fr]">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-400">
                Search tools
              </label>
              <input
                value={toolSearch}
                onChange={event => setToolSearch(event.target.value)}
                placeholder="Search tools..."
                className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 shadow-inner placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-400">
                Tool
              </label>
              <select
                value={selectedToolId}
                onChange={event => handleToolChange(event.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
              >
                {toolsStatus === 'loading' ? (
                  <option value={selectedToolId}>Loading tools...</option>
                ) : (
                  filteredTools.map(tool => (
                    <option key={tool.id} value={tool.id}>
                      {tool.displayName}
                    </option>
                  ))
                )}
              </select>
              {selectedTool ? (
                <p className="mt-2 text-xs text-slate-400">{selectedTool.description}</p>
              ) : null}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold uppercase tracking-wide text-slate-400">
              Tool inputs
            </label>
            <div className="mt-3 rounded-xl border border-slate-800/60 bg-slate-950/50 p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                Task execution preferences
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Applies to <code>p1_chat</code> when <code>action=send_message</code>.
              </p>
              <div className="mt-3 space-y-3">
                <label className="flex items-start justify-between gap-3 text-sm text-slate-200">
                  <div>
                    <p className="font-medium text-slate-100">Open windowed chat</p>
                    <p className="text-xs text-slate-500">
                      Open/focus the task chat session window when the task runs.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={taskExecution.openWindowedChat}
                    onChange={event =>
                      handleTaskExecutionChange({ openWindowedChat: event.target.checked })
                    }
                    disabled={!isChatToolSelected}
                    className="mt-1 h-4 w-4 rounded border-slate-600 bg-slate-900 text-sky-500 focus:ring-sky-400 disabled:opacity-50"
                  />
                </label>
                <label className="flex items-start justify-between gap-3 text-sm text-slate-200">
                  <div>
                    <p className="font-medium text-slate-100">Autopilot (auto-approve tools)</p>
                    <p className="text-xs text-slate-500">
                      When off, the task chat run requires approvals.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={taskExecution.autoApproveTools}
                    onChange={event =>
                      handleTaskExecutionChange({ autoApproveTools: event.target.checked })
                    }
                    disabled={!isChatToolSelected}
                    className="mt-1 h-4 w-4 rounded border-slate-600 bg-slate-900 text-sky-500 focus:ring-sky-400 disabled:opacity-50"
                  />
                </label>
              </div>
              {!isChatToolSelected ? (
                <p className="mt-3 text-xs text-slate-500">
                  Select <code>p1_chat</code> to configure chat execution behavior.
                </p>
              ) : null}
            </div>
            {toolsStatus === 'error' ? (
              <p className="mt-2 text-sm text-rose-300">Failed to load tools.</p>
            ) : flattenedParams.length === 0 ? (
              <p className="mt-2 text-sm text-slate-400">No input parameters.</p>
            ) : visibleParams.length === 0 ? (
              <div className="mt-2 rounded-xl border border-slate-800/60 bg-slate-950/50 px-3 py-2 text-xs text-slate-400">
                All parameters are optional.
              </div>
            ) : (
              <div className="mt-2 space-y-3">
                {visibleParams.map(param => {
                  const inputValue = readNestedValue(selectedArgs, param.key);
                  const enumValues = Array.isArray(param.schema?.enum)
                    ? (param.schema.enum.filter((value: unknown) =>
                        ['string', 'number', 'boolean'].includes(typeof value)
                      ) as Array<string | number | boolean>)
                    : [];
                  const isBoolean = param.schema.type === 'boolean';
                  const isNumber = param.schema.type === 'number';
                  return (
                    <div key={param.key}>
                      <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                        {param.key}
                        {param.required ? ' *' : ''}
                      </label>
                      {enumValues.length > 0 ? (
                        <select
                          value={String(
                            inputValue === '' || inputValue === undefined || inputValue === null
                              ? enumValues[0]
                              : inputValue
                          )}
                          onChange={event => {
                            const nextValue =
                              enumValues.find(option => String(option) === event.target.value) ??
                              event.target.value;
                            handleArgChange(param.key, nextValue);
                          }}
                          className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
                        >
                          {enumValues.map(option => (
                            <option key={`${param.key}-${String(option)}`} value={String(option)}>
                              {String(option)}
                            </option>
                          ))}
                        </select>
                      ) : isBoolean ? (
                        <select
                          value={String(Boolean(inputValue))}
                          onChange={event =>
                            handleArgChange(param.key, event.target.value === 'true')
                          }
                          className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
                        >
                          <option value="false">False</option>
                          <option value="true">True</option>
                        </select>
                      ) : (
                        <input
                          type={isNumber ? 'number' : 'text'}
                          value={inputValue}
                          onChange={event =>
                            handleArgChange(
                              param.key,
                              isNumber ? Number(event.target.value) : event.target.value
                            )
                          }
                          placeholder={param.schema.description || `Enter ${param.key}`}
                          className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 shadow-inner placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                        />
                      )}
                      {param.schema.description ? (
                        <p className="mt-1 text-xs text-slate-500">{param.schema.description}</p>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
            {hasOptionalParams ? (
              <button
                type="button"
                onClick={() => setShowOptionalParams(current => !current)}
                className="mt-3 inline-flex items-center rounded-xl border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-900/80"
              >
                {showOptionalParams ? 'Show required only' : 'Show more parameters'}
              </button>
            ) : null}
            <p className="mt-3 text-xs text-slate-500">
              Use webhook data in inputs with templates like{' '}
              <code>{'{{results.webhook.payload.url}}'}</code>.
            </p>
          </div>
        </div>
      </DetailSectionCard>
    </div>
  );
};

function normalizeDays(days?: number[]): number[] | undefined {
  if (!days) return undefined;
  const unique = Array.from(new Set(days)).filter(day => day >= 0 && day <= 6);
  return unique.length > 0 ? unique.sort((a, b) => a - b) : undefined;
}

function createDefaultToolNode(toolId: string = DEFAULT_TASK_TOOL_ID): ToolActionNode {
  const node: ToolActionNode = {
    id: generateNodeId('call-tool'),
    type: 'call-tool',
    label: 'Run tool',
    description: 'Invoke a tool when the task triggers.',
    config: {
      toolId,
      arguments: buildDefaultToolArgs(toolId),
    } as ToolActionConfig,
  };
  return withTaskExecutionMetadata(node, { ...DEFAULT_TASK_EXECUTION_METADATA });
}

function createDefaultWorkflowForm(): WorkflowFormState {
  const defaultNode = createDefaultToolNode(DEFAULT_TASK_TOOL_ID) as ToolActionNode;
  return {
    tool: defaultNode,
  };
}

const generateNodeId = (prefix: string) =>
  `${prefix}-${Math.random().toString(36).slice(2, 8)}-${Date.now()}`;

const TaskRunsTab: React.FC<TaskRunsTabProps> = ({
  item: _item,
  runs,
  isLoading,
  onRefresh,
  onRequestRun,
  onCancelRun,
  canCancel,
  isCancelling,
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
      return <p className="text-sm text-slate-400">No action details captured.</p>;
    }

    const snapshot = run.actionSnapshot as Record<string, unknown>;

    return (
      <dl className="space-y-3 text-sm">
        {Object.entries(snapshot).map(([key, value]) => (
          <div key={key}>
            <dt className="text-xs font-semibold uppercase tracking-wide text-slate-400">{key}</dt>
            <dd className="mt-1 rounded-lg bg-slate-950/60 px-3 py-2 text-slate-200">
              <pre className="whitespace-pre-wrap break-all text-[13px] leading-snug text-slate-300">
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
        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
          Trigger context
        </h4>
        <dl className="mt-2 space-y-1 text-xs text-slate-400">
          {Object.entries(snapshot).map(([key, value]) => (
            <div key={key} className="flex justify-between gap-4">
              <dt className="font-medium text-slate-300">{key}</dt>
              <dd className="text-slate-200">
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
      <DetailSectionCard
        title="Run history"
        description="Monitor when this task executed and the outcome."
        headerRight={
          <div className="flex items-center gap-2">
            <button
              onClick={onCancelRun}
              disabled={!canCancel || isCancelling}
              className="inline-flex items-center gap-1 rounded-xl border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs font-medium text-rose-100 hover:border-rose-400/60 hover:bg-rose-900/40 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <RotateCcw size={14} />
              Cancel run
            </button>
            <button
              onClick={onRefresh}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-900/80"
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
        }
      >
        {isLoading ? (
          <div className="flex items-center gap-3 text-sm text-slate-400">
            <div className="h-4 w-4 animate-spin rounded-full border-2 border-sky-400 border-t-transparent" />
            Loading runs…
          </div>
        ) : runs.length === 0 ? (
          <div className="flex items-center gap-3 text-sm text-slate-400">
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
                className={`flex items-start justify-between rounded-xl border p-4 text-sm transition-colors cursor-pointer focus:outline-none focus:ring-2 focus:ring-sky-400 focus:ring-offset-2 focus:ring-offset-slate-900 ${
                  selectedRunId === run.id
                    ? 'border-sky-400/70 bg-sky-900/30'
                    : 'border-slate-700/60 bg-slate-950/60 hover:border-sky-300/70 hover:bg-slate-900/60'
                }`}
              >
                <div>
                  <div className="font-medium text-slate-100">
                    {new Date(run.startedAt).toLocaleString()}
                  </div>
                  <div className="mt-1 text-xs text-slate-400">
                    {run.summary || 'No summary provided'}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-medium ${
                      run.status === 'succeeded'
                        ? 'bg-emerald-900/30 text-emerald-200'
                        : run.status === 'failed'
                          ? 'bg-rose-900/30 text-rose-200'
                          : 'bg-slate-900/60 text-slate-300'
                    }`}
                  >
                    {run.status.charAt(0).toUpperCase() + run.status.slice(1)}
                  </span>
                  {run.finishedAt && (
                    <span className="text-xs text-slate-400">
                      Completed {new Date(run.finishedAt).toLocaleTimeString()}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </DetailSectionCard>

      <DetailSectionCard
        title="Run details"
        description="Inspect status, snapshots, and logs for the selected execution."
      >
        {selectedRun ? (
          <div className="space-y-6">
            <div>
              <p className="text-xs text-slate-400">
                {selectedRun.summary || 'No summary provided.'}
              </p>
              <div className="mt-4 grid gap-4 text-xs text-slate-400 sm:grid-cols-2">
                <div>
                  <span className="block font-semibold text-slate-300">Status</span>
                  <span className="mt-1 inline-flex items-center rounded-full bg-slate-900/60 px-2 py-1 text-[11px] font-medium text-slate-200">
                    {selectedRun.status.charAt(0).toUpperCase() + selectedRun.status.slice(1)}
                  </span>
                </div>
                <div>
                  <span className="block font-semibold text-slate-300">Duration</span>
                  <span className="mt-1 block text-slate-200">
                    {selectedRun.finishedAt
                      ? `${Math.max(0, (new Date(selectedRun.finishedAt).getTime() - new Date(selectedRun.startedAt).getTime()) / 1000).toFixed(1)}s`
                      : 'In progress'}
                  </span>
                </div>
                <div>
                  <span className="block font-semibold text-slate-300">Started</span>
                  <span className="mt-1 block text-slate-200">
                    {new Date(selectedRun.startedAt).toLocaleString()}
                  </span>
                </div>
                {selectedRun.finishedAt && (
                  <div>
                    <span className="block font-semibold text-slate-300">Finished</span>
                    <span className="mt-1 block text-slate-200">
                      {new Date(selectedRun.finishedAt).toLocaleString()}
                    </span>
                  </div>
                )}
              </div>
            </div>

            <div>
              <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                Action snapshot
              </h4>
              <div className="mt-2 rounded-xl border border-slate-800/60 bg-slate-950/50 p-4">
                {renderActionSnapshot(selectedRun)}
              </div>
            </div>

            {renderTriggerSnapshot(selectedRun)}

            {selectedRunDetail?.logs && selectedRunDetail.logs.length > 0 && (
              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                  Logs
                </h4>
                <div className="mt-2 space-y-2">
                  {selectedRunDetail.logs.map((log, index) => (
                    <div
                      key={`${log.timestamp}-${index}`}
                      className="rounded-lg border border-slate-800/60 bg-slate-950/50 px-3 py-2 text-xs text-slate-300"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span className="font-medium uppercase tracking-wide text-[10px] text-slate-400">
                          {log.level}
                        </span>
                        <span className="text-[10px] text-slate-500">
                          {log.timestamp ? new Date(log.timestamp).toLocaleTimeString() : ''}
                        </span>
                      </div>
                      <p className="mt-1 text-slate-200">{log.message}</p>
                      {log.metadata && (
                        <pre className="mt-2 whitespace-pre-wrap break-all text-[11px] leading-snug text-slate-400">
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
          <div className="text-sm text-slate-400">Select a run from the list to view details.</div>
        )}
      </DetailSectionCard>
    </div>
  );
};

function cloneWorkflowFromTask(task: Task | null): WorkflowFormState {
  if (!task || !task.sequence || !task.sequence.tool) {
    return createDefaultWorkflowForm();
  }

  const toolClone = JSON.parse(JSON.stringify(task.sequence.tool)) as TaskActionNode;
  return { tool: toolClone };
}

function serializeWorkflow(form: WorkflowFormState): string {
  const tool = form.tool ? { ...form.tool, config: form.tool.config ?? {} } : null;
  return JSON.stringify({ tool });
}

function findFirstToolNode(form: WorkflowFormState): ToolActionNode | null {
  const node = form.tool;
  return node ? (node as ToolActionNode) : null;
}

export function TasksPage() {
  const { t } = useTypedTranslation();
  const { data: tasks = [], isLoading, error } = useTasks();
  const createTaskMutation = useCreateTask();
  const cancelTaskMutation = useCancelTask();
  const updateTaskMutation = useUpdateTask();
  const deleteTaskMutation = useDeleteTask();
  const recordRunMutation = useRecordTaskRun();
  const toast = useToast();
  const pendingTaskNavigation = usePageStore(state => state.pendingTaskNavigation);
  const consumeTaskNavigation = usePageStore(state => state.consumeTaskNavigation);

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
  const [webhookTriggers, setWebhookTriggers] = useState<WebhookTrigger[]>([]);
  const [workflowForm, setWorkflowForm] = useState<WorkflowFormState>(createDefaultWorkflowForm);

  const [isSavingAll, setIsSavingAll] = useState(false);
  const [isTestDialogOpen, setIsTestDialogOpen] = useState(false);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [isCloneDialogOpen, setIsCloneDialogOpen] = useState(false);

  // Clear selection if selected task no longer exists, but don't auto-select
  useEffect(() => {
    if (selectedTaskId && !tasks.some(task => task.id === selectedTaskId)) {
      setSelectedTaskId(null);
    }
  }, [tasks, selectedTaskId]);

  useEffect(() => {
    const request = pendingTaskNavigation;
    if (!request) {
      return;
    }
    const exists = tasks.some(task => task.id === request.taskId);
    if (exists) {
      setSelectedTaskId(request.taskId);
      consumeTaskNavigation();
    }
  }, [consumeTaskNavigation, pendingTaskNavigation, tasks]);

  const currentTask = useMemo(
    () => tasks.find(task => task.id === selectedTaskId) || null,
    [tasks, selectedTaskId]
  );

  const taskBuilderSessionContext = useMemo(() => {
    if (!currentTask) {
      return null;
    }
    try {
      const contextPayload = {
        description:
          'Current task configuration snapshot for the builder session. Treat this as the canonical source when proposing updates.',
        taskId: currentTask.id,
        details: detailsForm,
        timeTrigger: triggerForm,
        webhookTriggers: normalizeWebhookTriggers(webhookTriggers),
        workflow: workflowForm,
      };
      return [
        'Session context: this is the current task configuration the user is editing. Use it as the reference when proposing changes.',
        JSON.stringify(contextPayload, null, 2),
      ].join('\n\n');
    } catch {
      return null;
    }
  }, [currentTask, detailsForm, triggerForm, webhookTriggers, workflowForm]);

  const openTaskBuilderOverlay = useCallback(
    (
      contextPayload: ReturnType<typeof resolveRootAgentContext>,
      options?: {
        sessionId?: string | null;
        summonMessage?: string;
        skipIntroPhrase?: boolean;
      }
    ): boolean => {
      const electronAPI = (
        window as {
          electronAPI?: {
            avatarMode?: {
              enable: (
                agent: string,
                session: string | null,
                mode: 'text' | 'voice',
                data?: {
                  examplePhraseTagFilter?: string | string[];
                  sessionContext?: string | null;
                  skipMinimize?: boolean;
                  summonMessage?: string;
                  skipIntroPhrase?: boolean;
                }
              ) => Promise<{ success: boolean }>;
            };
          };
        }
      ).electronAPI;
      if (!electronAPI?.avatarMode?.enable) {
        return false;
      }
      void electronAPI.avatarMode.enable(ROOT_AGENT_ID, options?.sessionId ?? null, 'text', {
        examplePhraseTagFilter: contextPayload.examplePhraseTagFilter ?? undefined,
        sessionContext: contextPayload.sessionContext ?? null,
        skipMinimize: true,
        summonMessage: options?.summonMessage,
        skipIntroPhrase: options?.skipIntroPhrase,
      });
      return true;
    },
    []
  );

  const handleBuildTask = useCallback(() => {
    const contextPayload = resolveRootAgentContext(
      ROOT_AGENT_CONTEXT_IDS.taskBuilder,
      taskBuilderSessionContext
    );
    const opened = openTaskBuilderOverlay(contextPayload);
    if (!opened) {
      toast.error('Failed to open task builder session.');
    }
  }, [openTaskBuilderOverlay, taskBuilderSessionContext, toast]);

  useEffect(() => {
    if (!currentTask) {
      setDetailsForm({ name: '', description: '', categories: [], status: 'draft' });
      setTriggerForm(getDefaultTrigger());
      setWebhookTriggers([]);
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

    const trigger = getTimeTrigger(currentTask.trigger) ?? getDefaultTrigger();
    setTriggerForm({
      ...trigger,
      daysOfWeek: normalizeDays(trigger.daysOfWeek),
    });
    setWebhookTriggers(getWebhookTriggers(currentTask.trigger));
    setWorkflowForm(cloneWorkflowFromTask(currentTask));
  }, [currentTask]);

  const {
    data: runsData,
    isLoading: runsLoading,
    refetch: refetchRuns,
  } = useTaskRuns(currentTask?.id ?? null);
  const runs: TaskRun[] = runsData?.runs || [];

  const isRecordingRun = recordRunMutation.isPending;
  const isCancellingRun = cancelTaskMutation.isPending;
  const canCancelRun = runs.some(run => run.status === 'running');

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
        name: task.name || t('taskManagement.untitledTask'),
        description: task.description || t('taskManagement.noDescription'),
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
  }, [tasks, t]);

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
      { id: 'all', label: t('common.filter.all'), count: filterCounts.all },
      { id: 'active', label: t('taskManagement.taskStatus.active'), count: filterCounts.active },
      { id: 'paused', label: t('taskManagement.taskStatus.paused'), count: filterCounts.paused },
      { id: 'draft', label: t('taskManagement.taskStatus.draft'), count: filterCounts.draft },
    ],
    [filterCounts, t]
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

  const handleAddWebhookTrigger = useCallback(() => {
    setWebhookTriggers(prev => [
      ...prev,
      {
        type: 'webhook',
        eventType: '',
      },
    ]);
  }, []);

  const handleUpdateWebhookTrigger = useCallback(
    (index: number, updates: Partial<WebhookTrigger>) => {
      setWebhookTriggers(prev =>
        prev.map((trigger, idx) => (idx === index ? { ...trigger, ...updates } : trigger))
      );
    },
    []
  );

  const handleRemoveWebhookTrigger = useCallback((index: number) => {
    setWebhookTriggers(prev => prev.filter((_, idx) => idx !== index));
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
    const currentTimeTrigger = getTimeTrigger(currentTask.trigger) ?? getDefaultTrigger();
    const timeChanged =
      JSON.stringify(triggerForm) !==
      JSON.stringify({
        ...currentTimeTrigger,
        daysOfWeek: normalizeDays(currentTimeTrigger.daysOfWeek),
      });
    const currentWebhookTriggers = normalizeWebhookTriggers(
      getWebhookTriggers(currentTask.trigger)
    );
    const webhookChanged =
      JSON.stringify(normalizeWebhookTriggers(webhookTriggers)) !==
      JSON.stringify(currentWebhookTriggers);
    return timeChanged || webhookChanged;
  }, [currentTask, triggerForm, webhookTriggers]);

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

  useUnsavedChangesGuard('tasks-page', hasAnyUnsaved, t('taskManagement.unsavedChangesWarning'));

  const handleCreateTask = useCallback(async () => {
    try {
      const newTask = await createTaskMutation.mutateAsync({});
      toast.success(t('taskManagement.messages.taskCreated'));
      setSelectedTaskId(newTask.id);
    } catch (err) {
      toast.error(t('taskManagement.messages.taskCreateFailed'));
      console.error('Failed to create task:', err);
    }
  }, [createTaskMutation, toast, t]);

  const handleDeleteTask = useCallback(async () => {
    if (!currentTask) return;
    if (!window.confirm(t('taskManagement.confirmDelete', { name: currentTask.name }))) {
      return;
    }

    try {
      await deleteTaskMutation.mutateAsync(currentTask.id);
      toast.success(t('taskManagement.messages.taskDeleted'));
      setSelectedTaskId(prev => {
        if (prev === currentTask.id) {
          const remaining = tasks.filter(task => task.id !== currentTask.id);
          return remaining[0]?.id || null;
        }
        return prev;
      });
    } catch (err) {
      toast.error(t('taskManagement.messages.taskDeleteFailed'));
      console.error('Failed to delete task:', err);
    }
  }, [currentTask, deleteTaskMutation, tasks, toast, t]);

  const handleCancelRun = useCallback(async () => {
    if (!currentTask) return;
    try {
      const response = await cancelTaskMutation.mutateAsync(currentTask.id);
      if (response.cancelled) {
        toast.success(t('taskManagement.messages.cancellationRequested'));
      } else {
        toast.info(t('taskManagement.messages.noRunningTask'));
      }
      await refetchRuns();
    } catch (error) {
      toast.error(t('taskManagement.messages.taskCancelFailed'));
      console.error('Failed to cancel task:', error);
    }
  }, [cancelTaskMutation, currentTask, refetchRuns, toast, t]);

  const handleCloneTask = useCallback(async () => {
    if (!currentTask) return;
    try {
      const existingNames = new Set(tasks.map(task => (task.name || '').trim()).filter(Boolean));
      const baseName = (currentTask.name || 'Task').trim() || 'Task';
      let candidate = `${baseName} (Copy)`;
      let counter = 2;
      while (existingNames.has(candidate)) {
        candidate = `${baseName} (Copy ${counter})`;
        counter += 1;
      }

      const triggerClone = JSON.parse(JSON.stringify(currentTask.trigger ?? [getDefaultTrigger()]));
      const sequenceClone = JSON.parse(
        JSON.stringify(
          currentTask.sequence ?? {
            tool: createDefaultToolNode(DEFAULT_TASK_TOOL_ID),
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
      toast.success(t('taskManagement.messages.taskCloned'));
      setSelectedTaskId(newTask.id);
    } catch (error) {
      console.error('Failed to clone task:', error);
      toast.error(t('taskManagement.messages.taskCloneFailed'));
    }
  }, [createTaskMutation, currentTask, tasks, toast, t]);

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

        const normalizedWebhooks = normalizeWebhookTriggers(webhookTriggers);
        const updatedTriggers = upsertTimeTrigger(normalizedWebhooks, payload);
        await updateTaskMutation.mutateAsync({
          taskId: currentTask.id,
          updates: { trigger: updatedTriggers },
        });
      }

      if (hasActionChanges) {
        await updateTaskMutation.mutateAsync({
          taskId: currentTask.id,
          updates: {
            sequence: workflowForm,
          },
        });
      }

      if (hasDetailsChanges || hasTriggerChanges || hasActionChanges) {
        toast.success(t('taskManagement.messages.taskUpdated'));
      }
    } catch (err) {
      toast.error(t('taskManagement.messages.taskSaveFailed'));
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
    webhookTriggers,
    workflowForm,
    updateTaskMutation,
    toast,
    t,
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

    const trigger = getTimeTrigger(currentTask.trigger) ?? getDefaultTrigger();
    setTriggerForm({
      ...trigger,
      daysOfWeek: normalizeDays(trigger.daysOfWeek),
    });
    setWebhookTriggers(getWebhookTriggers(currentTask.trigger));

    setWorkflowForm(cloneWorkflowFromTask(currentTask));
  }, [currentTask]);

  const handleSimulateRun = useCallback(async () => {
    if (!currentTask) return;

    const toolNode = findFirstToolNode(workflowForm);
    if (!toolNode) {
      toast.error(t('taskManagement.messages.selectToolFirst'));
      return;
    }

    if (!toolNode.config.toolId) {
      toast.error(t('taskManagement.messages.chooseToolFirst'));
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
            type: getTimeTrigger(currentTask.trigger)?.type ?? 'manual',
            frequency: getTimeTrigger(currentTask.trigger)?.frequency,
            nextRunAt: currentTask.nextRunAt ?? null,
            triggers: currentTask.trigger,
          },
          actionSnapshot: {
            workflow: workflowSnapshot,
            tool: {
              id: toolNode.id,
              toolId: toolNode.config.toolId,
              arguments: toolNode.config.arguments ?? {},
            },
          },
          logs: [
            {
              timestamp: now,
              level: 'info',
              message: 'Manual task execution triggered from Tasks UI',
              metadata: {
                toolId: toolNode.config.toolId,
              },
            },
          ],
        },
      });

      toast.success(t('taskManagement.messages.runRecorded'));
      setSelectedRunId(run.id);
      await refetchRuns();
    } catch (err) {
      toast.error(t('taskManagement.messages.runRecordFailed'));
      console.error('Failed to record run:', err);
    }
  }, [currentTask, workflowForm, recordRunMutation, toast, refetchRuns, t]);

  const tabs: TabConfig[] = useMemo(
    () => [
      {
        id: 'details',
        label: t('taskManagement.tabs.details'),
        icon: <ListChecks size={14} />,
        component: TaskDetailsTab as React.ComponentType<{ item: any; [key: string]: any }>,
        additionalProps: {
          form: detailsForm,
          onChange: updateDetailsForm,
        },
      },
      {
        id: 'trigger',
        label: t('taskManagement.tabs.triggers'),
        icon: <CalendarClock size={14} />,
        component: TaskTriggerTab as React.ComponentType<{ item: any; [key: string]: any }>,
        additionalProps: {
          form: triggerForm,
          onChange: updateTriggerForm,
          onToggleDay: toggleDayOfWeek,
          webhookTriggers,
          onAddWebhookTrigger: handleAddWebhookTrigger,
          onUpdateWebhookTrigger: handleUpdateWebhookTrigger,
          onRemoveWebhookTrigger: handleRemoveWebhookTrigger,
        },
      },
      {
        id: 'actions',
        label: t('taskManagement.tabs.actions'),
        icon: <Workflow size={14} />,
        component: TaskActionTab as React.ComponentType<{ item: any; [key: string]: any }>,
        additionalProps: {
          workflow: workflowForm,
          onChange: setWorkflowForm,
        },
      },
      {
        id: 'runs',
        label: t('taskManagement.tabs.runs'),
        icon: <Clock size={14} />,
        component: TaskRunsTab as React.ComponentType<{ item: any; [key: string]: any }>,
        additionalProps: {
          runs,
          isLoading: runsLoading,
          onRefresh: () => refetchRuns(),
          onRequestRun: () => setIsTestDialogOpen(true),
          onCancelRun: handleCancelRun,
          canCancel: canCancelRun,
          isCancelling: isCancellingRun,
          selectedRunId,
          onSelectRun: setSelectedRunId,
        },
      },
    ],
    [
      t,
      detailsForm,
      updateDetailsForm,
      triggerForm,
      updateTriggerForm,
      toggleDayOfWeek,
      webhookTriggers,
      handleAddWebhookTrigger,
      handleUpdateWebhookTrigger,
      handleRemoveWebhookTrigger,
      workflowForm,
      setWorkflowForm,
      runs,
      runsLoading,
      refetchRuns,
      handleCancelRun,
      canCancelRun,
      isCancellingRun,
      selectedRunId,
      setSelectedRunId,
      setIsTestDialogOpen,
    ]
  );

  const canExecuteWorkflow = useMemo(() => {
    const toolNode = findFirstToolNode(workflowForm);
    return !!(toolNode && toolNode.config.toolId);
  }, [workflowForm]);

  const currentTaskDescription = currentTask?.description?.trim();
  const detailSubtitle = currentTask
    ? currentTaskDescription || formatStatus(currentTask.status)
    : t('taskManagement.noTasks');
  const detailSubtitleClassName = currentTaskDescription
    ? 'text-slate-400 line-clamp-2'
    : 'text-slate-400';

  const detailActions: ActionConfig[] = currentTask
    ? [
        {
          id: 'test-task',
          label: t('common.action.test'),
          variant: 'primary',
          icon: <PlayCircle size={14} />,
          onClick: () => setIsTestDialogOpen(true),
          disabled: !canExecuteWorkflow,
        },
        createBuildAction({
          onClick: () => handleBuildTask(),
        }),
      ]
    : [];

  const footerLeftActions: FooterAction[] = currentTask
    ? [
        {
          id: 'delete-task',
          label: t('common.action.delete'),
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
          label: t('common.action.reset'),
          icon: <RotateCcw size={14} />,
          variant: 'secondary',
          onClick: handleReset,
          disabled: !hasFormChanges || isSavingAll,
        },
        {
          id: 'save-task',
          label: t('common.action.saveChanges'),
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
      <SearchListLayout selectedId={selectedTaskId} onBack={() => setSelectedTaskId(null)}>
        <SearchList
          items={filteredTaskItems}
          selectedId={selectedTaskId}
          onSelect={setSelectedTaskId}
          loading={isLoading}
          error={error instanceof Error ? error.message : null}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder={t('taskManagement.searchPlaceholder')}
          filters={filters}
          activeFilter={activeFilter}
          onFilterChange={filterId => setActiveFilter(filterId as 'all' | TaskStatus)}
          onCreateAction={handleCreateTask}
          createButtonText={t('taskManagement.newTask')}
          pageTitle={t('taskManagement.title')}
          pageDescription={t('taskManagement.description')}
          emptyStateTitle={t('taskManagement.emptyState.title')}
          emptyStateDescription={t('taskManagement.emptyState.description')}
          noResultsTitle={t('taskManagement.noResults.title')}
          noResultsDescription={t('taskManagement.noResults.description')}
        />

        <DetailView
          item={currentTask}
          tabs={tabs}
          actions={detailActions}
          title={currentTask?.name || t('taskManagement.selectTask')}
          subtitle={detailSubtitle}
          subtitleClassName={detailSubtitleClassName}
          quickActions={
            currentTask
              ? [
                  {
                    id: 'clone-task',
                    icon: <Copy size={14} />,
                    onClick: () => setIsCloneDialogOpen(true),
                    title: t('taskManagement.cloneTask'),
                  },
                ]
              : []
          }
          emptyStateTitle={t('taskManagement.emptyDetail.title')}
          emptyStateDescription={t('taskManagement.emptyDetail.description')}
          footerLeftActions={footerLeftActions}
          footerRightActions={footerRightActions}
          onBack={() => setSelectedTaskId(null)}
        />
      </SearchListLayout>

      <ConfirmDialog
        isOpen={isTestDialogOpen}
        onClose={() => setIsTestDialogOpen(false)}
        onConfirm={handleSimulateRun}
        title={t('taskManagement.runNow.title')}
        message={t('taskManagement.runNow.message')}
        confirmText={t('taskManagement.runNow.confirm')}
      />

      <ConfirmDialog
        isOpen={isCloneDialogOpen}
        onClose={() => setIsCloneDialogOpen(false)}
        onConfirm={() => {
          void handleCloneTask();
        }}
        title={t('taskManagement.clone.title')}
        message={
          currentTask
            ? t('taskManagement.clone.message', { name: currentTask.name })
            : t('taskManagement.clone.messageGeneric')
        }
        confirmText={t('taskManagement.clone.confirm')}
      />
    </div>
  );
}
