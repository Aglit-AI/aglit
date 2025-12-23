import React, { useCallback, useEffect, useMemo, useState } from 'react';

import { BUILDER_SHORTCUT_COPY } from '@aglit-ai/types';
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

import type { components } from '@aglit-ai/types/generated/api-types';
import { DetailSectionCard } from '../../components/DetailSectionCard';
import { DocsButton } from '../../components/DocsButton';
import { Dialog } from '../../components/Dialog';
import { ConfirmDialog } from '../../components/Dialog';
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
import { createBuildAction } from '../../utils/buildAction';

interface TaskListItem extends BaseListItem {
  status: TaskStatus;
  nextRunAt?: string;
  categories: string[];
}

type TimeBasedTrigger = components['schemas']['TimeBasedTrigger'];
type WebhookTrigger = components['schemas']['WebhookTrigger'];
type TimeBasedTaskFrequency = TimeBasedTrigger['frequency'];
type TaskActionNode = components['schemas']['TaskActionNode'];
type AskLLMActionNode = components['schemas']['AskLLMActionNode'];
type AskLLMActionConfig = AskLLMActionNode['config'];
type TaskSequenceEdge = components['schemas']['TaskSequenceEdge'];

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
  const toast = useToast();
  const [webhookConfig, setWebhookConfig] = useState<{ enabled: boolean; webhookUrl: string | null } | null>(null);
  const [webhookConfigStatus, setWebhookConfigStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const [webhookKeyName, setWebhookKeyName] = useState('');
  const [generatedWebhookKey, setGeneratedWebhookKey] = useState<string | null>(null);
  const [webhookKeyStatus, setWebhookKeyStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const [showWebhookDocs, setShowWebhookDocs] = useState(false);

  const loadWebhookConfig = useCallback(async () => {
    setWebhookConfigStatus('loading');
    const result = await executeTool({
      toolName: 'p1_system_task_webhook',
      args: { action: 'get_config' },
      reason: 'UI: Load task webhook config',
    });
    if (!result.success || !result.data) {
      setWebhookConfigStatus('error');
      toast.error(result.error || 'Failed to load webhook config');
      return;
    }
    setWebhookConfig({
      enabled: result.data.enabled === true,
      webhookUrl: result.data.webhookUrl ?? null,
    });
    setWebhookConfigStatus('idle');
  }, [toast]);

  const enableWebhooks = useCallback(async () => {
    setWebhookConfigStatus('loading');
    const result = await executeTool({
      toolName: 'p1_system_task_webhook',
      args: { action: 'enable' },
      reason: 'UI: Enable task webhooks',
    });
    if (!result.success || !result.data) {
      setWebhookConfigStatus('error');
      toast.error(result.error || 'Failed to enable webhooks');
      return;
    }
    setWebhookConfig({
      enabled: result.data.enabled === true,
      webhookUrl: result.data.webhookUrl ?? null,
    });
    setWebhookConfigStatus('idle');
  }, [toast]);

  const disableWebhooks = useCallback(async () => {
    setWebhookConfigStatus('loading');
    const result = await executeTool({
      toolName: 'p1_system_task_webhook',
      args: { action: 'disable' },
      reason: 'UI: Disable task webhooks',
    });
    if (!result.success || !result.data) {
      setWebhookConfigStatus('error');
      toast.error(result.error || 'Failed to disable webhooks');
      return;
    }
    setWebhookConfig({
      enabled: result.data.enabled === true,
      webhookUrl: result.data.webhookUrl ?? null,
    });
    setWebhookConfigStatus('idle');
  }, [toast]);

  const createWebhookApiKey = useCallback(async () => {
    const trimmedName = webhookKeyName.trim();
    if (!trimmedName) {
      toast.error('Enter a name for the API key');
      return;
    }
    setWebhookKeyStatus('loading');
    const result = await executeTool({
      toolName: 'p1_system_task_webhook',
      args: { action: 'create_api_key', name: trimmedName },
      reason: 'UI: Create task webhook API key',
    });
    if (!result.success || !result.data?.key) {
      setWebhookKeyStatus('error');
      toast.error(result.error || 'Failed to create API key');
      return;
    }
    setGeneratedWebhookKey(result.data.key.key ?? null);
    setWebhookKeyName('');
    setWebhookKeyStatus('idle');
  }, [toast, webhookKeyName]);

  const handleCopyWebhookValue = useCallback(
    async (value: string) => {
      try {
        await navigator.clipboard.writeText(value);
        toast.success('Copied to clipboard');
      } catch (error) {
        console.error('Failed to copy webhook value:', error);
        toast.error('Failed to copy');
      }
    },
    [toast]
  );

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
              value={form.frequency}
              onChange={e => onChange({ frequency: e.target.value as TimeBasedTaskFrequency })}
              className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
            >
              <option value="once">One time</option>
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

          {form.frequency !== 'custom' && (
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
  "toolId": "p1_custom_handle_webhook",
  "arguments": {
    "eventType": "{{results.webhook.eventType}}",
    "payload": "{{results.webhook.payload}}",
    "receivedAt": "{{results.webhook.receivedAt}}"
  }
}`}</pre>
              <pre className="mt-3 whitespace-pre-wrap text-xs text-slate-100">{`// p1_custom_handle_webhook (custom tool)
export default async function handler({ args, tools }) {
  const openResult = await tools.execute('p1_browser_session', {
    action: 'open',
    url: args.payload?.url,
    reason: 'Webhook-driven navigation',
  });

  if (openResult?.isError) {
    await tools.execute('p1_system_chat', {
      action: 'send_message',
      agent_id: 'root-agent',
      message: \`Failed to open \${args.payload?.url}. Please investigate and suggest a fix.\`,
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
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-400">
                Agent ID
              </label>
              <input
                value={String(askConfig.agentId ?? '')}
                onChange={event => handleAgentIdChange(event.target.value)}
                placeholder="agent-id or slug"
                className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 shadow-inner placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-400">
                Prompt template
              </label>
              <textarea
                value={askConfig.promptTemplate ?? ''}
                onChange={event => handlePromptChange(event.target.value)}
                rows={6}
                className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 shadow-inner placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                placeholder="Summarise the latest context and draft a concise update for the team..."
              />
              <p className="mt-2 text-xs text-slate-500">
                Use handlebars-style variables such as {'{{last_run_summary}}'} to reference data
                from previous steps.
              </p>
            </div>
          </div>
        ) : (
          <p className="text-sm text-slate-400">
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

function normalizeDays(days?: number[]): number[] | undefined {
  if (!days) return undefined;
  const unique = Array.from(new Set(days)).filter(day => day >= 0 && day <= 6);
  return unique.length > 0 ? unique.sort((a, b) => a - b) : undefined;
}

function createDefaultNode(type: AskLLMActionNode['type']): AskLLMActionNode {
  switch (type) {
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

function createDefaultWorkflowForm(): WorkflowFormState {
  const defaultNode = createDefaultNode('ask-llm') as AskLLMActionNode;
  return {
    nodes: [defaultNode],
    edges: [],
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
  if (!task || !task.sequence || !task.sequence.nodes || task.sequence.nodes.length === 0) {
    return createDefaultWorkflowForm();
  }

  const firstAskNode = task.sequence.nodes.find(node => node.type === 'ask-llm');
  if (!firstAskNode) {
    return createDefaultWorkflowForm();
  }

  const askClone = JSON.parse(JSON.stringify(firstAskNode)) as TaskActionNode;
  return { nodes: [askClone], edges: [] };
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
  const cancelTaskMutation = useCancelTask();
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
  const [webhookTriggers, setWebhookTriggers] = useState<WebhookTrigger[]>([]);
  const [workflowForm, setWorkflowForm] = useState<WorkflowFormState>(createDefaultWorkflowForm);

  const [isSavingAll, setIsSavingAll] = useState(false);
  const [isTestDialogOpen, setIsTestDialogOpen] = useState(false);
  const [_isEnhanceDialogOpen, setIsEnhanceDialogOpen] = useState(false);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [isCloneDialogOpen, setIsCloneDialogOpen] = useState(false);

  // Clear selection if selected task no longer exists, but don't auto-select
  useEffect(() => {
    if (selectedTaskId && !tasks.some(task => task.id === selectedTaskId)) {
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
    const currentWebhookTriggers = normalizeWebhookTriggers(getWebhookTriggers(currentTask.trigger));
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

  const handleCancelRun = useCallback(async () => {
    if (!currentTask) return;
    try {
      const response = await cancelTaskMutation.mutateAsync(currentTask.id);
      if (response.cancelled) {
        toast.success('Cancellation requested');
      } else {
        toast.info(response.message || 'No running task to cancel.');
      }
      await refetchRuns();
    } catch (error) {
      toast.error('Failed to cancel task');
      console.error('Failed to cancel task:', error);
    }
  }, [cancelTaskMutation, currentTask, refetchRuns, toast]);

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

      const triggerClone = JSON.parse(
        JSON.stringify(currentTask.trigger ?? [getDefaultTrigger()])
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
    webhookTriggers,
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
            type: getTimeTrigger(currentTask.trigger)?.type ?? 'manual',
            frequency: getTimeTrigger(currentTask.trigger)?.frequency,
            nextRunAt: currentTask.nextRunAt ?? null,
            triggers: currentTask.trigger,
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
        label: 'Triggers',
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
          onCancelRun: handleCancelRun,
          canCancel: canCancelRun,
          isCancelling: isCancellingRun,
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
    const askNode = findFirstAskNode(workflowForm);
    return !!(askNode && askNode.config.agentId && askNode.config.promptTemplate.trim());
  }, [workflowForm]);

  const currentTaskDescription = currentTask?.description?.trim();
  const detailSubtitle = currentTask
    ? currentTaskDescription || formatStatus(currentTask.status)
    : 'Choose a task from the list';
  const detailSubtitleClassName = currentTaskDescription
    ? 'text-slate-400 line-clamp-2'
    : 'text-slate-400';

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
      <SearchListLayout selectedId={selectedTaskId} onBack={() => setSelectedTaskId(null)}>
        <SearchList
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
          pageTitle={BUILDER_SHORTCUT_COPY['build-tasks'].title}
          pageDescription={BUILDER_SHORTCUT_COPY['build-tasks'].description}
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
          subtitle={detailSubtitle}
          subtitleClassName={detailSubtitleClassName}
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
          onBack={() => setSelectedTaskId(null)}
        />
      </SearchListLayout>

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
    </div>
  );
}
