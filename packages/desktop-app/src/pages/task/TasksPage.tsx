import { ROOT_AGENT_ID } from '@/components/chat/dialog/types';
import { useTypedTranslation } from '@/i18n';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { isHiddenAgentId } from '@aglit-ai/types';
import type { components } from '@aglit-ai/types/generated/desktop-api-types';
import {
  AlertCircle,
  CalendarClock,
  Clock,
  Copy,
  ListChecks,
  Mail,
  PlayCircle,
  RefreshCcw,
  RotateCcw,
  Save,
  Slack,
  Trash2,
  Workflow,
} from 'lucide-react';

import { DetailSectionCard } from '../../components/DetailSectionCard';
import { Dialog } from '../../components/Dialog';
import { ConfirmDialog } from '../../components/Dialog';
import { DocsButton } from '../../components/DocsButton';
import { makeScopeBadge, parseScopeBadge } from '../../components/ScopeBadge';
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
  useRunTask,
  useTaskRuns,
  useTasks,
  useUpdateTask,
} from '../../hooks/useTasks';
import { useToast } from '../../hooks/useToast';
import { executeTool } from '../../hooks/useToolsAPI';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { useWorkspaceReferenceResources } from '../../hooks/useWorkspaceReferenceResources';
import { useAgentStore } from '../../stores/agentStore';
import { usePageStore } from '../../stores/pageStore';
import { useWorkspaceAccessStore } from '../../stores/workspaceAccessStore';
import { createBuildAction } from '../../utils/buildAction';
import { ROOT_AGENT_CONTEXT_IDS, resolveRootAgentContext } from '../../utils/rootAgentContext';

interface TaskListItem extends BaseListItem {
  status: TaskStatus;
  nextRunAt?: string;
  categories: string[];
}

type TimeBasedTrigger = components['schemas']['TimeBasedTrigger'];
type WebhookTrigger = components['schemas']['WebhookTrigger'];
type EmailTrigger = components['schemas']['EmailTrigger'];
type GoogleMailboxStatusResponse = {
  provider: 'google';
  connected: boolean;
  ready: boolean;
  email?: string;
  requiredScopes: string[];
  grantedScopes: string[];
  missingScopes: string[];
  lastActivity?: string;
};
type TimeBasedTaskFrequency = TimeBasedTrigger['frequency'];
type TaskActionNode = components['schemas']['TaskActionNode'];
type ToolActionNode = components['schemas']['ToolActionNode'];
type ToolActionConfig = ToolActionNode['config'];
type TaskSequenceGraph = components['schemas']['TaskSequenceGraph'];
interface DetailsFormState {
  name: string;
  description: string;
  status: TaskStatus;
  categories: string[];
  openWindowedChat: boolean;
  autoApproveTools: boolean;
}

interface TriggerFormState extends TimeBasedTrigger {}

type WorkflowFormState = TaskSequenceGraph;

interface TaskDetailsTabProps {
  item: Task;
  readOnly?: boolean;
  form: DetailsFormState;
  onChange: (updates: Partial<DetailsFormState>) => void;
}

interface TaskTriggerTabProps {
  item: Task;
  readOnly?: boolean;
  form: TriggerFormState;
  onChange: (updates: Partial<TriggerFormState>) => void;
  onToggleDay: (dayIndex: number) => void;
  webhookTriggers: WebhookTrigger[];
  emailTriggers: EmailTrigger[];
  onAddWebhookTrigger: (eventType?: string) => void;
  onUpdateWebhookTrigger: (index: number, updates: Partial<WebhookTrigger>) => void;
  onRemoveWebhookTrigger: (index: number) => void;
  onAddEmailTrigger: () => void;
  onUpdateEmailTrigger: (index: number, updates: Partial<EmailTrigger>) => void;
  onRemoveEmailTrigger: (index: number) => void;
}

interface TaskActionTabProps {
  item: Task;
  readOnly?: boolean;
  workflow: WorkflowFormState;
  onChange: (next: WorkflowFormState) => void;
}

interface TaskRunsTabProps {
  item: Task;
  runs: TaskRun[];
  isLoading: boolean;
  onRefresh: () => void;
  onCancelRun: () => void;
  canCancel: boolean;
  isCancelling: boolean;
  selectedRunId: string | null;
  onSelectRun: (runId: string) => void;
}

const DEFAULT_TIME = '09:00';
const HOURLY_CRON_EXPRESSION = '0 * * * *';
const SLACK_WEBHOOK_EVENT_TYPE = 'slack.message_received';
const SLACK_WEBHOOK_EVENT_ALIASES = [
  SLACK_WEBHOOK_EVENT_TYPE,
  'slack.message.received',
  'slack.message',
] as const;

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

type ManagedTaskSource = {
  workspaceId?: string;
  resourceId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
};

const stripImportedPrefix = (value: string | undefined): string => {
  const normalized = (value || '').trim();
  if (!normalized) {
    return '';
  }
  return normalized.replace(/^\[imported\]\s*/i, '').trim();
};

const hasImportedPrefix = (value: string | undefined): boolean =>
  /^\[imported\]\s*/i.test((value || '').trim());

const parseManagedScopeFromUrl = (sourceUrl: string | undefined): Partial<ManagedTaskSource> => {
  if (!sourceUrl) {
    return {};
  }
  const extract = (params: URLSearchParams) => {
    const read = (key: string) => {
      const value = params.get(key)?.trim();
      return value || undefined;
    };
    return {
      workspaceId: read('workspaceId'),
      companyId: read('companyId'),
      organizationId: read('organizationId'),
      teamId: read('teamId'),
      companyName: read('companyName'),
      organizationName: read('organizationName'),
      teamName: read('teamName'),
      companyLogoUrl: read('companyLogoUrl'),
    };
  };
  try {
    return extract(new URL(sourceUrl).searchParams);
  } catch {
    const queryIndex = sourceUrl.indexOf('?');
    if (queryIndex < 0) {
      return {};
    }
    return extract(new URLSearchParams(sourceUrl.slice(queryIndex + 1)));
  }
};

const getManagedTaskSource = (task: Task | null | undefined): ManagedTaskSource | null => {
  if (!task || typeof task !== 'object') {
    return null;
  }
  const source = (task as any).managedSource;
  if (!source || typeof source !== 'object') {
    return null;
  }
  const companyId = typeof source.companyId === 'string' ? source.companyId.trim() : '';
  const organizationId =
    typeof source.organizationId === 'string' ? source.organizationId.trim() : '';
  const teamId = typeof source.teamId === 'string' ? source.teamId.trim() : '';
  const workspaceId = typeof source.workspaceId === 'string' ? source.workspaceId.trim() : '';
  const companyName = typeof source.companyName === 'string' ? source.companyName.trim() : '';
  const organizationName =
    typeof source.organizationName === 'string' ? source.organizationName.trim() : '';
  const teamName = typeof source.teamName === 'string' ? source.teamName.trim() : '';
  const companyLogoUrl =
    typeof source.companyLogoUrl === 'string' ? source.companyLogoUrl.trim() : '';
  const sourceUrl =
    typeof (task as any).managedSourceUrl === 'string' ? (task as any).managedSourceUrl : '';
  const parsedUrlScope = parseManagedScopeFromUrl(sourceUrl);
  if (
    !workspaceId &&
    !companyId &&
    !organizationId &&
    !teamId &&
    !companyName &&
    !organizationName &&
    !teamName &&
    !parsedUrlScope.workspaceId &&
    !parsedUrlScope.companyName &&
    !parsedUrlScope.organizationName &&
    !parsedUrlScope.teamName
  ) {
    return null;
  }
  return {
    ...(workspaceId || parsedUrlScope.workspaceId
      ? { workspaceId: workspaceId || parsedUrlScope.workspaceId }
      : {}),
    ...(companyId || parsedUrlScope.companyId
      ? { companyId: companyId || parsedUrlScope.companyId }
      : {}),
    ...(organizationId || parsedUrlScope.organizationId
      ? { organizationId: organizationId || parsedUrlScope.organizationId }
      : {}),
    ...(teamId || parsedUrlScope.teamId ? { teamId: teamId || parsedUrlScope.teamId } : {}),
    ...(companyName || parsedUrlScope.companyName
      ? { companyName: companyName || parsedUrlScope.companyName }
      : {}),
    ...(organizationName || parsedUrlScope.organizationName
      ? { organizationName: organizationName || parsedUrlScope.organizationName }
      : {}),
    ...(teamName || parsedUrlScope.teamName
      ? { teamName: teamName || parsedUrlScope.teamName }
      : {}),
    ...(companyLogoUrl ? { companyLogoUrl } : {}),
  };
};

const buildManagedTaskBadges = (source: ManagedTaskSource | null | undefined): string[] => {
  if (!source) {
    return [];
  }
  const badges: string[] = [];
  if (source.companyName || source.companyId) {
    badges.push(makeScopeBadge('company', source.companyName || source.companyId || ''));
  }
  if (source.organizationName || source.organizationId) {
    badges.push(makeScopeBadge('org', source.organizationName || source.organizationId || ''));
  }
  if (source.teamName || source.teamId) {
    badges.push(makeScopeBadge('team', source.teamName || source.teamId || ''));
  }
  return badges.filter(Boolean);
};

const buildManagedTaskLabel = (source: ManagedTaskSource | null | undefined): string | null => {
  const badges = buildManagedTaskBadges(source);
  if (badges.length === 0) {
    return null;
  }
  const formatted = badges
    .map(badge => parseScopeBadge(badge).label)
    .filter(Boolean)
    .join(', ');
  return formatted ? `Managed by ${formatted}` : null;
};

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

const getEmailTriggers = (triggers?: TaskTrigger[] | null): EmailTrigger[] => {
  if (!Array.isArray(triggers)) {
    return [];
  }
  return triggers.filter(trigger => trigger.type === 'email') as EmailTrigger[];
};

const normalizeWebhookTriggers = (triggers: WebhookTrigger[]): WebhookTrigger[] =>
  triggers
    .map(trigger => ({
      ...trigger,
      eventType: trigger.eventType?.trim() ?? '',
    }))
    .filter(trigger => trigger.eventType.length > 0);

const parseEmailPatternList = (value: string): string[] =>
  Array.from(
    new Set(
      value
        .split(/[,\n]/)
        .map(entry => entry.trim())
        .filter(Boolean)
    )
  );

const formatEmailPatternList = (value?: string[] | null): string =>
  Array.isArray(value) ? value.join(', ') : '';

const normalizeEmailTriggers = (triggers: EmailTrigger[]): EmailTrigger[] =>
  triggers.map(trigger => ({
    type: 'email',
    provider: 'gmail',
    ...(trigger.mailbox?.trim() ? { mailbox: trigger.mailbox.trim() } : {}),
    ...(trigger.from?.trim() ? { from: trigger.from.trim() } : {}),
    ...(trigger.to?.trim() ? { to: trigger.to.trim() } : {}),
    ...(Array.isArray(trigger.allowedFromEmailPatterns) &&
    trigger.allowedFromEmailPatterns.some(pattern => pattern.trim().length > 0)
      ? {
          allowedFromEmailPatterns: Array.from(
            new Set(trigger.allowedFromEmailPatterns.map(pattern => pattern.trim()).filter(Boolean))
          ),
        }
      : {}),
    ...(Array.isArray(trigger.allowedToEmailPatterns) &&
    trigger.allowedToEmailPatterns.some(pattern => pattern.trim().length > 0)
      ? {
          allowedToEmailPatterns: Array.from(
            new Set(trigger.allowedToEmailPatterns.map(pattern => pattern.trim()).filter(Boolean))
          ),
        }
      : {}),
    ...(trigger.subjectIncludes?.trim() ? { subjectIncludes: trigger.subjectIncludes.trim() } : {}),
    ...(trigger.query?.trim() ? { query: trigger.query.trim() } : {}),
    allowPolicy: trigger.allowPolicy ?? 'match_only',
    ...(trigger.onDenied?.action
      ? {
          onDenied:
            trigger.onDenied.action === 'reply_and_stop'
              ? {
                  action: 'reply_and_stop' as const,
                  ...(trigger.onDenied.templateId
                    ? { templateId: trigger.onDenied.templateId }
                    : {}),
                }
              : { action: 'ignore' as const },
        }
      : {}),
    ...(trigger.consumeMessage ? { consumeMessage: true } : {}),
  }));

const GOOGLE_MONITORED_MAILBOX_SCOPES = [
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.send',
];
const GOOGLE_MONITORED_MAILBOX_SCOPE_QUERY = encodeURIComponent(
  GOOGLE_MONITORED_MAILBOX_SCOPES.join(',')
);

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

const normalizeWebhookEventType = (eventType: string | undefined | null): string =>
  (eventType || '').trim().toLowerCase();

const isSlackWebhookEventType = (eventType: string | undefined | null): boolean =>
  SLACK_WEBHOOK_EVENT_ALIASES.includes(
    normalizeWebhookEventType(eventType) as (typeof SLACK_WEBHOOK_EVENT_ALIASES)[number]
  );

const TaskDetailsTab: React.FC<TaskDetailsTabProps> = ({
  item: _item,
  readOnly,
  form,
  onChange,
}) => {
  const { t } = useTypedTranslation();

  return (
    <div className={`space-y-6 py-8 ${readOnly ? 'pointer-events-none opacity-70' : ''}`}>
      <DetailSectionCard
        title={t('taskManagement.taskDetails')}
        description={t('taskManagement.provideDetails')}
      >
        <div>
          <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
            {t('tasks.name')}
          </label>
          <input
            value={form.name}
            onChange={e => onChange({ name: e.target.value })}
            placeholder={t('taskManagement.taskNamePlaceholder')}
            className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 shadow-inner placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
          />
        </div>

        <div>
          <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
            {t('tasks.description')}
          </label>
          <textarea
            value={form.description}
            onChange={e => onChange({ description: e.target.value })}
            placeholder={t('taskManagement.taskDescriptionPlaceholder')}
            rows={4}
            className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 shadow-inner placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
          />
        </div>

        <div>
          <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
            {t('taskManagement.categoriesLabel')}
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
            placeholder={t('taskManagement.categoriesPlaceholder')}
            className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 shadow-inner placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
          />
        </div>

        <div>
          <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
            {t('taskManagement.status')}
          </label>
          <select
            value={form.status}
            onChange={e => onChange({ status: e.target.value as TaskStatus })}
            className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
          >
            <option value="draft">{t('taskManagement.draft')}</option>
            <option value="active">{t('taskManagement.active')}</option>
            <option value="paused">{t('taskManagement.paused')}</option>
          </select>
        </div>

        <div className="rounded-xl border border-slate-800/60 bg-slate-950/50 p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
            {t('taskManagement.chatBehavior.title')}
          </p>
          <div className="mt-3 space-y-3">
            <label className="flex items-start gap-3">
              <input
                type="checkbox"
                checked={form.openWindowedChat}
                onChange={event => onChange({ openWindowedChat: event.target.checked })}
                className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-900 text-sky-500 focus:ring-sky-500"
              />
              <span>
                <span className="block text-sm text-slate-100">
                  {t('taskManagement.chatBehavior.openWindowedChat')}
                </span>
                <span className="block text-xs text-slate-400">
                  {t('taskManagement.chatBehavior.openWindowedChatDescription')}
                </span>
              </span>
            </label>
            <label className="flex items-start gap-3">
              <input
                type="checkbox"
                checked={form.autoApproveTools}
                onChange={event => onChange({ autoApproveTools: event.target.checked })}
                className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-900 text-sky-500 focus:ring-sky-500"
              />
              <span>
                <span className="block text-sm text-slate-100">
                  {t('taskManagement.chatBehavior.autoApproveTools')}
                </span>
                <span className="block text-xs text-slate-400">
                  {t('taskManagement.chatBehavior.autoApproveToolsDescription')}
                </span>
              </span>
            </label>
          </div>
        </div>
      </DetailSectionCard>
    </div>
  );
};

const TaskTriggerTab: React.FC<TaskTriggerTabProps> = ({
  item: _item,
  readOnly,
  form,
  onChange,
  onToggleDay,
  webhookTriggers,
  emailTriggers,
  onAddWebhookTrigger,
  onUpdateWebhookTrigger,
  onRemoveWebhookTrigger,
  onAddEmailTrigger,
  onUpdateEmailTrigger,
  onRemoveEmailTrigger,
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
  const [mailboxStatus, setMailboxStatus] = useState<GoogleMailboxStatusResponse | null>(null);
  const [mailboxStatusState, setMailboxStatusState] = useState<'idle' | 'loading' | 'error'>(
    'idle'
  );
  const [mailboxAuthInFlight, setMailboxAuthInFlight] = useState(false);
  const webhookRequestInFlight = useRef(false);
  const mailboxPollTimeoutRef = useRef<number | null>(null);

  const resolveElectronInvoke = useCallback(() => {
    const electronAPI = (
      window as typeof window & {
        electronAPI?: {
          invoke?: (channel: string, request: any) => Promise<any>;
        };
      }
    ).electronAPI;
    if (!electronAPI?.invoke) {
      throw new Error('Electron IPC invoke not available in this environment');
    }
    return electronAPI.invoke;
  }, []);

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

  const loadMailboxStatus = useCallback(
    async (options?: { silent?: boolean }): Promise<GoogleMailboxStatusResponse | null> => {
      try {
        if (!options?.silent) {
          setMailboxStatusState('loading');
        }
        const invoke = resolveElectronInvoke();
        const response = (await invoke('api', {
          method: 'GET',
          path: `/oauth/google/mailbox-status?scopes=${GOOGLE_MONITORED_MAILBOX_SCOPE_QUERY}`,
        })) as GoogleMailboxStatusResponse & { error?: string };
        if (response?.error) {
          throw new Error(response.error);
        }
        setMailboxStatus(response);
        setMailboxStatusState('idle');
        return response;
      } catch (error) {
        console.error('Failed to load monitored mailbox status:', error);
        setMailboxStatusState('error');
        if (!options?.silent) {
          toast.error('Failed to load monitored mailbox status.');
        }
        return null;
      }
    },
    [resolveElectronInvoke, toast]
  );

  const connectMonitoredMailbox = useCallback(async () => {
    try {
      setMailboxAuthInFlight(true);
      const invoke = resolveElectronInvoke();
      const response = (await invoke('api', {
        method: 'GET',
        path: `/oauth/google/auth-url?scopes=${GOOGLE_MONITORED_MAILBOX_SCOPE_QUERY}`,
      })) as { authUrl?: string; error?: string };
      if (!response?.authUrl) {
        throw new Error(response?.error || 'Failed to get Google auth URL');
      }
      await invoke('api', {
        method: 'POST',
        path: '/system/open-external',
        body: { url: response.authUrl },
      });

      const pollForMailboxReady = async (attempt: number) => {
        const nextStatus = await loadMailboxStatus({ silent: true });
        if (nextStatus?.ready) {
          setMailboxAuthInFlight(false);
          toast.success(
            `Monitored mailbox ready: ${nextStatus.email || 'Google account connected'}`
          );
          return;
        }
        if (attempt >= 60) {
          setMailboxAuthInFlight(false);
          toast.error(
            'Mailbox connection timed out before the required Gmail scopes were granted.'
          );
          return;
        }
        mailboxPollTimeoutRef.current = window.setTimeout(() => {
          void pollForMailboxReady(attempt + 1);
        }, 2000);
      };

      void pollForMailboxReady(0);
    } catch (error) {
      console.error('Failed to connect monitored mailbox:', error);
      setMailboxAuthInFlight(false);
      toast.error('Failed to start Google mailbox connection.');
    }
  }, [loadMailboxStatus, resolveElectronInvoke, toast]);

  useEffect(() => {
    void loadMailboxStatus({ silent: true });
    return () => {
      if (mailboxPollTimeoutRef.current !== null) {
        window.clearTimeout(mailboxPollTimeoutRef.current);
      }
    };
  }, [loadMailboxStatus]);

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
  const hasSlackWebhookTrigger = webhookTriggers.some(trigger =>
    isSlackWebhookEventType(trigger.eventType)
  );

  const handleAddSlackWebhookTrigger = useCallback(() => {
    if (hasSlackWebhookTrigger) {
      toast.success(t('taskManagement.webhookDocs.slackTriggerAlreadyExists'));
      return;
    }
    onAddWebhookTrigger(SLACK_WEBHOOK_EVENT_TYPE);
    toast.success(t('taskManagement.webhookDocs.slackTriggerAdded'));
  }, [hasSlackWebhookTrigger, onAddWebhookTrigger, t, toast]);

  return (
    <div className={`space-y-6 py-8 ${readOnly ? 'pointer-events-none opacity-70' : ''}`}>
      <DetailSectionCard
        title={t('taskManagement.schedule')}
        description={t('taskManagement.scheduleDescription')}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
              {t('taskManagement.frequency')}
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
              <option value="once">{t('taskManagement.oneTime')}</option>
              <option value="hourly">{t('taskManagement.everyHour')}</option>
              <option value="daily">{t('taskManagement.everyDay')}</option>
              <option value="weekly">{t('taskManagement.everyWeek')}</option>
              <option value="monthly">{t('taskManagement.everyMonth')}</option>
              <option value="custom">{t('taskManagement.cronExpression')}</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
              {t('taskManagement.startDate')}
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
                  {t('taskManagement.time24Hour')}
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
                  {t('taskManagement.timezone')}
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
          <p className="text-xs text-slate-500">{t('taskManagement.hourlyPresetHint')}</p>
        )}

        {showWeeklyControls && (
          <div className="pt-2">
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
              {t('taskManagement.daysOfWeek')}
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
              {t('taskManagement.cronExpression')}
            </label>
            <input
              value={form.cronExpression || ''}
              onChange={e => onChange({ cronExpression: e.target.value })}
              placeholder="0 9 * * 1-5"
              className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
            />
            <p className="mt-2 text-xs text-slate-500">{t('taskManagement.cronExpressionHint')}</p>
          </div>
        )}
      </DetailSectionCard>

      <DetailSectionCard
        title={t('taskManagement.webhookTriggers')}
        description={t('taskManagement.webhookTriggersDescription')}
        headerRight={
          <div className="flex items-center gap-2">
            <button
              onClick={loadWebhookConfig}
              disabled={webhookConfigStatus === 'loading'}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-900/80 disabled:opacity-60"
            >
              <RefreshCcw size={14} />
              {t('common.action.refresh')}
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
                  {t('taskManagement.webhookEndpoint')}
                </p>
                <p className="mt-1 text-sm text-slate-100">
                  {webhookConfig
                    ? webhookConfig.enabled
                      ? webhookUrl || t('taskManagement.webhookPreparingUrl')
                      : t('common.status.disabled')
                    : t('taskManagement.webhookClickRefresh')}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {webhookConfig?.enabled && webhookUrl ? (
                  <button
                    onClick={() => handleCopyWebhookValue(webhookUrl)}
                    className="inline-flex items-center gap-1 rounded-xl border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-900/80"
                  >
                    <Copy size={14} />
                    {t('taskManagement.copyUrl')}
                  </button>
                ) : null}
                {webhookConfig?.enabled ? (
                  <button
                    onClick={disableWebhooks}
                    disabled={webhookConfigStatus === 'loading'}
                    className="inline-flex items-center gap-1 rounded-xl border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs font-medium text-rose-100 hover:border-rose-400/60 hover:bg-rose-900/40 disabled:opacity-60"
                  >
                    {t('common.action.disable')}
                  </button>
                ) : (
                  <button
                    onClick={enableWebhooks}
                    disabled={webhookConfigStatus === 'loading'}
                    className="inline-flex items-center gap-1 rounded-xl border border-emerald-500/40 bg-emerald-950/40 px-3 py-2 text-xs font-medium text-emerald-100 hover:border-emerald-400/60 hover:bg-emerald-900/40 disabled:opacity-60"
                  >
                    {t('common.action.enable')}
                  </button>
                )}
              </div>
            </div>
            <div className="mt-4">
              <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                {t('taskManagement.apiKeyLabel')}
              </label>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <input
                  value={webhookKeyName}
                  onChange={e => setWebhookKeyName(e.target.value)}
                  placeholder={t('taskManagement.apiKeyPlaceholder')}
                  disabled={!webhookConfig?.enabled}
                  className="flex-1 rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none disabled:opacity-60"
                />
                <button
                  onClick={createWebhookApiKey}
                  disabled={!webhookConfig?.enabled || webhookKeyStatus === 'loading'}
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-900/80 disabled:opacity-60"
                >
                  {t('taskManagement.generateKey')}
                </button>
              </div>
              {generatedWebhookKey ? (
                <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-slate-800/60 bg-slate-950/70 px-3 py-2">
                  <span className="text-xs text-slate-400">{t('taskManagement.key')}</span>
                  <code className="text-xs text-slate-100 break-all">{generatedWebhookKey}</code>
                  <button
                    onClick={() => handleCopyWebhookValue(generatedWebhookKey)}
                    className="ml-auto inline-flex items-center gap-1 rounded-xl border border-slate-700/60 bg-slate-900/60 px-2 py-1 text-[10px] font-medium text-slate-200 hover:bg-slate-900/80"
                  >
                    <Copy size={12} />
                    {t('common.action.copy')}
                  </button>
                </div>
              ) : null}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800/60 bg-slate-950/50 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Slack size={16} className="text-[#e01e5a]" />
                  <p className="text-xs font-medium uppercase tracking-wide text-slate-400">
                    {t('taskManagement.webhookDocs.slackPresetTitle')}
                  </p>
                </div>
                <p className="mt-2 text-sm text-slate-200">
                  {t('taskManagement.webhookDocs.slackPresetDescriptionPrefix')}{' '}
                  <code>{SLACK_WEBHOOK_EVENT_TYPE}</code>.
                </p>
              </div>
              <button
                onClick={handleAddSlackWebhookTrigger}
                disabled={hasSlackWebhookTrigger}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-900/80 disabled:opacity-60"
              >
                <Slack size={14} />
                {hasSlackWebhookTrigger
                  ? t('taskManagement.webhookDocs.slackPresetAlreadyAdded')
                  : t('taskManagement.webhookDocs.addSlackTrigger')}
              </button>
            </div>
          </div>
          {webhookTriggers.length === 0 ? (
            <p className="text-sm text-slate-400">{t('taskManagement.noWebhookTriggers')}</p>
          ) : (
            webhookTriggers.map((trigger, index) => {
              const isSlackTrigger = isSlackWebhookEventType(trigger.eventType);
              return (
                <div
                  key={`webhook-${index}`}
                  className="rounded-xl border border-slate-800/60 bg-slate-950/50 p-4"
                >
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                        {t('taskManagement.eventType')}
                      </label>
                      <input
                        value={trigger.eventType}
                        onChange={e => onUpdateWebhookTrigger(index, { eventType: e.target.value })}
                        placeholder={t('taskManagement.eventTypePlaceholder')}
                        className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 shadow-inner placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                      />
                    </div>
                  </div>
                  {isSlackTrigger ? (
                    <div className="mt-3 inline-flex items-center gap-2 rounded-xl border border-slate-700/60 bg-slate-900/60 px-2 py-1 text-xs text-slate-200">
                      <Slack size={14} className="text-[#e01e5a]" />
                      {t('taskManagement.webhookDocs.slackEventTypeBadge')}
                    </div>
                  ) : null}
                  <div className="mt-4 flex justify-end">
                    <button
                      onClick={() => onRemoveWebhookTrigger(index)}
                      className="inline-flex items-center gap-1 rounded-xl border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs font-medium text-rose-100 hover:border-rose-400/60 hover:bg-rose-900/40"
                    >
                      <Trash2 size={14} />
                      {t('common.action.remove')}
                    </button>
                  </div>
                </div>
              );
            })
          )}
          <button
            onClick={() => onAddWebhookTrigger()}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-900/80"
          >
            <Copy size={14} />
            {t('taskManagement.addWebhookTrigger')}
          </button>
        </div>

        <div className="mt-6 space-y-4 rounded-xl border border-slate-800/60 bg-slate-950/30 p-4">
          <div className="flex items-center gap-2">
            <Mail size={16} className="text-sky-300" />
            <p className="text-xs font-medium uppercase tracking-wide text-slate-400">
              Email triggers
            </p>
          </div>
          <p className="text-sm text-slate-300">
            Watch your Gmail inbox for matching messages and reply back into the same thread.
          </p>
          <div className="rounded-xl border border-slate-800/60 bg-slate-950/50 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-slate-400">
                  Monitored mailbox
                </p>
                <p className="mt-1 text-sm text-slate-100">
                  {mailboxStatus?.connected
                    ? mailboxStatus.email || 'Google mailbox connected'
                    : 'No Google mailbox connected'}
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  {mailboxStatus?.ready
                    ? 'Ready to monitor inbox messages and send task replies.'
                    : 'Requires a connected Google mailbox with Gmail read/send scopes.'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span
                  className={`rounded-full px-2 py-1 text-[11px] font-medium ${
                    mailboxStatus?.ready
                      ? 'bg-emerald-950/50 text-emerald-200 border border-emerald-500/30'
                      : mailboxStatus?.connected
                        ? 'bg-amber-950/50 text-amber-200 border border-amber-500/30'
                        : 'bg-slate-900/70 text-slate-300 border border-slate-700/60'
                  }`}
                >
                  {mailboxStatus?.ready
                    ? 'Ready'
                    : mailboxStatus?.connected
                      ? 'Missing scopes'
                      : 'Not connected'}
                </span>
                <button
                  onClick={() => void loadMailboxStatus()}
                  disabled={mailboxStatusState === 'loading' || mailboxAuthInFlight}
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-900/80 disabled:opacity-60"
                >
                  <RefreshCcw size={14} />
                  Refresh
                </button>
                <button
                  onClick={() => void connectMonitoredMailbox()}
                  disabled={mailboxAuthInFlight}
                  className="inline-flex items-center gap-1 rounded-xl border border-sky-500/40 bg-sky-950/40 px-3 py-2 text-xs font-medium text-sky-100 hover:border-sky-400/60 hover:bg-sky-900/40 disabled:opacity-60"
                >
                  <Mail size={14} />
                  {mailboxStatus?.connected ? 'Reconnect Gmail' : 'Connect Gmail'}
                </button>
              </div>
            </div>
            {mailboxStatusState === 'error' ? (
              <div className="mt-3 inline-flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-950/30 px-3 py-2 text-xs text-rose-100">
                <AlertCircle size={14} />
                Failed to load mailbox status.
              </div>
            ) : null}
            {mailboxAuthInFlight ? (
              <div className="mt-3 inline-flex items-center gap-2 rounded-xl border border-sky-500/30 bg-sky-950/30 px-3 py-2 text-xs text-sky-100">
                <RefreshCcw size={14} className="animate-spin" />
                Waiting for Google OAuth to finish and required Gmail scopes to appear.
              </div>
            ) : null}
            {mailboxStatus?.missingScopes?.length ? (
              <div className="mt-3 rounded-xl border border-amber-500/30 bg-amber-950/20 p-3">
                <p className="text-xs font-medium uppercase tracking-wide text-amber-200">
                  Missing Gmail scopes
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {mailboxStatus.missingScopes.map(scope => (
                    <code
                      key={scope}
                      className="rounded-lg border border-amber-500/20 bg-slate-950/70 px-2 py-1 text-[11px] text-amber-100"
                    >
                      {scope}
                    </code>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
          {emailTriggers.length === 0 ? (
            <p className="text-sm text-slate-400">
              No email triggers yet. Add one to start runs from inbound email.
            </p>
          ) : (
            emailTriggers.map((trigger, index) => (
              <div
                key={`email-trigger-${index}`}
                className="rounded-xl border border-slate-800/60 bg-slate-950/50 p-4"
              >
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                      Provider
                    </label>
                    <input
                      value="gmail"
                      disabled
                      className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/40 px-3 py-2 text-sm text-slate-400 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                      From
                    </label>
                    <input
                      value={trigger.from ?? ''}
                      onChange={e => onUpdateEmailTrigger(index, { from: e.target.value })}
                      placeholder="alerts@example.com"
                      className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 shadow-inner placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                      To
                    </label>
                    <input
                      value={trigger.to ?? ''}
                      onChange={e => onUpdateEmailTrigger(index, { to: e.target.value })}
                      placeholder="allen@aglit.ai"
                      className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 shadow-inner placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                      Allowed sender patterns
                    </label>
                    <input
                      value={formatEmailPatternList(trigger.allowedFromEmailPatterns)}
                      onChange={e =>
                        onUpdateEmailTrigger(index, {
                          allowedFromEmailPatterns: parseEmailPatternList(e.target.value),
                        })
                      }
                      placeholder="*@aglit.ai, *@meridian.ai"
                      className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 shadow-inner placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                      Allow policy
                    </label>
                    <select
                      value={trigger.allowPolicy ?? 'match_only'}
                      onChange={e =>
                        onUpdateEmailTrigger(index, {
                          allowPolicy: e.target.value as EmailTrigger['allowPolicy'],
                        })
                      }
                      className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
                    >
                      <option value="match_only">Match only</option>
                      <option value="registered_company">Registered company only</option>
                      <option value="registered_company_or_allowed_sender">
                        Registered company or allowed sender
                      </option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                      Allowed recipient patterns
                    </label>
                    <input
                      value={formatEmailPatternList(trigger.allowedToEmailPatterns)}
                      onChange={e =>
                        onUpdateEmailTrigger(index, {
                          allowedToEmailPatterns: parseEmailPatternList(e.target.value),
                        })
                      }
                      placeholder="allen@aglit.ai"
                      className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 shadow-inner placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                      Subject includes
                    </label>
                    <input
                      value={trigger.subjectIncludes ?? ''}
                      onChange={e =>
                        onUpdateEmailTrigger(index, { subjectIncludes: e.target.value })
                      }
                      placeholder="Need approval"
                      className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 shadow-inner placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                    />
                  </div>
                </div>
                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                      On denied
                    </label>
                    <select
                      value={trigger.onDenied?.action ?? 'ignore'}
                      onChange={e =>
                        onUpdateEmailTrigger(index, {
                          onDenied:
                            e.target.value === 'reply_and_stop'
                              ? {
                                  action: 'reply_and_stop',
                                  templateId: trigger.onDenied?.templateId ?? 'request_access_v1',
                                }
                              : { action: 'ignore' },
                        })
                      }
                      className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
                    >
                      <option value="ignore">Ignore</option>
                      <option value="reply_and_stop">Reply and stop</option>
                    </select>
                  </div>
                  {trigger.onDenied?.action === 'reply_and_stop' ? (
                    <div>
                      <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                        Denied reply template
                      </label>
                      <select
                        value={trigger.onDenied.templateId ?? 'request_access_v1'}
                        onChange={e =>
                          onUpdateEmailTrigger(index, {
                            onDenied: {
                              action: 'reply_and_stop',
                              templateId: e.target.value as NonNullable<
                                EmailTrigger['onDenied']
                              >['templateId'],
                            },
                          })
                        }
                        className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-400 focus:outline-none"
                      >
                        <option value="request_access_v1">Access request v1</option>
                        <option value="request_access_v2">Access request v2</option>
                        <option value="request_access_v3">Access request v3</option>
                      </select>
                    </div>
                  ) : null}
                </div>
                <label className="mt-4 flex items-center gap-2 text-sm text-slate-300">
                  <input
                    type="checkbox"
                    checked={trigger.consumeMessage === true}
                    onChange={e =>
                      onUpdateEmailTrigger(index, { consumeMessage: e.target.checked })
                    }
                    className="h-4 w-4 rounded border border-slate-600 bg-slate-950 text-sky-400 focus:ring-sky-400"
                  />
                  Consume this message after handling it
                </label>
                <div className="mt-4">
                  <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
                    Gmail query
                  </label>
                  <input
                    value={trigger.query ?? ''}
                    onChange={e => onUpdateEmailTrigger(index, { query: e.target.value })}
                    placeholder="label:important newer_than:2d"
                    className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 shadow-inner placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                  />
                </div>
                <div className="mt-4 flex justify-end">
                  <button
                    onClick={() => onRemoveEmailTrigger(index)}
                    className="inline-flex items-center gap-1 rounded-xl border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs font-medium text-rose-100 hover:border-rose-400/60 hover:bg-rose-900/40"
                  >
                    <Trash2 size={14} />
                    {t('common.action.remove')}
                  </button>
                </div>
              </div>
            ))
          )}
          <button
            onClick={onAddEmailTrigger}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-900/80"
          >
            <Mail size={14} />
            Add email trigger
          </button>
        </div>
        <Dialog
          isOpen={showWebhookDocs}
          onClose={() => setShowWebhookDocs(false)}
          title={t('taskManagement.webhookDocs.title')}
          maxWidth="3xl"
        >
          <div className="space-y-4 text-sm text-slate-200">
            <p>{t('taskManagement.webhookDocs.sendPostDescription')}</p>
            <div className="rounded-xl border border-slate-800/60 bg-slate-950/70 p-3">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
                <Slack size={14} className="text-[#e01e5a]" />
                {t('taskManagement.webhookDocs.slackIntegrationTitle')}
              </div>
              <p className="mt-2 text-xs text-slate-300">
                {t('taskManagement.webhookDocs.slackIntegrationDescriptionPrefix')}{' '}
                <code>{SLACK_WEBHOOK_EVENT_TYPE}</code>.
              </p>
              <p className="mt-2 text-xs text-slate-300">
                {t('taskManagement.webhookDocs.slackIntegrationDescriptionSuffix')}
              </p>
            </div>
            <div className="rounded-xl border border-slate-800/60 bg-slate-950/70 p-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                {t('taskManagement.webhookDocs.exampleRequest')}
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
                {t('taskManagement.webhookDocs.devModeTitle')}
              </p>
              <ol className="mt-2 list-decimal space-y-1 pl-4 text-xs text-slate-300">
                <li>{t('taskManagement.webhookDocs.devModeStepEnableWebhook')}</li>
                <li>{t('taskManagement.webhookDocs.devModeStepPublicUrl')}</li>
                <li>
                  {t('taskManagement.webhookDocs.devModeStepRequestUrlPrefix')}{' '}
                  <code>{webhookDocsUrl.replace('{eventType}', SLACK_WEBHOOK_EVENT_TYPE)}</code>.
                </li>
                <li>{t('taskManagement.webhookDocs.devModeStepSendMessage')}</li>
              </ol>
            </div>
            <div className="rounded-xl border border-slate-800/60 bg-slate-950/70 p-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                {t('taskManagement.webhookDocs.prodModeTitle')}
              </p>
              <ol className="mt-2 list-decimal space-y-1 pl-4 text-xs text-slate-300">
                <li>{t('taskManagement.webhookDocs.prodModeStepDeploy')}</li>
                <li>
                  {t('taskManagement.webhookDocs.prodModeStepRequestUrlPrefix')}{' '}
                  <code>{webhookDocsUrl.replace('{eventType}', SLACK_WEBHOOK_EVENT_TYPE)}</code>.
                </li>
                <li>{t('taskManagement.webhookDocs.prodModeStepMention')}</li>
                <li>{t('taskManagement.webhookDocs.prodModeStepVerifyReply')}</li>
              </ol>
            </div>
            <div className="rounded-xl border border-slate-800/60 bg-slate-950/70 p-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                {t('taskManagement.webhookDocs.socketModeTitle')}
              </p>
              <p className="mt-2 text-xs text-slate-300">
                {t('taskManagement.webhookDocs.socketModeDescription')}
              </p>
              <pre className="mt-2 whitespace-pre-wrap text-xs text-slate-100">{`AGLIT_SLACK_SOCKET_MODE_ENABLED=1
AGLIT_SLACK_APP_TOKEN=xapp-...
AGLIT_SLACK_BOT_TOKEN=xoxb-...`}</pre>
              <ol className="mt-2 list-decimal space-y-1 pl-4 text-xs text-slate-300">
                <li>{t('taskManagement.webhookDocs.socketModeStepEnableEnv')}</li>
                <li>{t('taskManagement.webhookDocs.socketModeStepRestart')}</li>
                <li>{t('taskManagement.webhookDocs.socketModeStepVerify')}</li>
              </ol>
            </div>
            <div className="rounded-xl border border-slate-800/60 bg-slate-950/70 p-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                {t('taskManagement.webhookDocs.usePayloadInToolArguments')}
              </p>
              <p className="mt-2 text-xs text-slate-300">
                {t('taskManagement.webhookDocs.usePayloadDescriptionPrefix')}{' '}
                <code>results.webhook.payload</code>.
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
                {t('taskManagement.webhookDocs.customToolExample')}
              </p>
              <p className="mt-2 text-xs text-slate-300">
                {t('taskManagement.webhookDocs.customToolDescription')}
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

type LambdaExecutionMode = 'inline' | 'entryPath';
type TaskEntryPointMode = 'createChat' | 'lambdaInline' | 'lambdaEntryPath';

type LambdaEnvEntry = {
  id: string;
  key: string;
  value: string;
};

type LambdaTaskConfig = {
  mode: LambdaExecutionMode;
  inlineCode: string;
  entryPath: string;
  env: Record<string, string>;
};

type LambdaRuntimeErrorMessages = {
  desktopApiUnavailable: string;
  entryPathRequired: string;
  entryModuleExportRequired: string;
};

type ChatTaskConfig = {
  agentId: string;
  message: string;
  attachments: Array<{
    path: string;
    label?: string;
  }>;
};

type TaskEntryPointConfig = {
  mode: TaskEntryPointMode;
  chat: ChatTaskConfig;
  lambda: LambdaTaskConfig;
};

const CHAT_TASK_TOOL_ID = 'p1_chat';
const LAMBDA_RUNTIME_TOOL_ID = 'p1_system';
const LAMBDA_TASK_METADATA_KEY = 'lambdaTask';
const TASK_EXECUTION_METADATA_KEY = 'taskExecution';
const DEFAULT_CHAT_AGENT_ID = 'root-agent';
const DEFAULT_CHAT_MESSAGE = 'Describe the task that should be performed.';
const DEFAULT_TASK_EXECUTION_CONFIG = {
  openWindowedChat: true,
  autoApproveTools: false,
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const toTaskExecutionConfig = (
  value: unknown
): { openWindowedChat: boolean; autoApproveTools: boolean } => {
  if (!isRecord(value)) {
    return { ...DEFAULT_TASK_EXECUTION_CONFIG };
  }
  return {
    openWindowedChat:
      typeof value.openWindowedChat === 'boolean'
        ? value.openWindowedChat
        : DEFAULT_TASK_EXECUTION_CONFIG.openWindowedChat,
    autoApproveTools:
      typeof value.autoApproveTools === 'boolean'
        ? value.autoApproveTools
        : DEFAULT_TASK_EXECUTION_CONFIG.autoApproveTools,
  };
};

const getTaskExecutionConfigFromNode = (node?: ToolActionNode | null) => {
  const metadata = isRecord(node?.config?.metadata) ? node.config.metadata : {};
  return toTaskExecutionConfig(metadata[TASK_EXECUTION_METADATA_KEY]);
};

const applyTaskExecutionConfigToWorkflow = (
  workflow: WorkflowFormState,
  config: { openWindowedChat: boolean; autoApproveTools: boolean }
): WorkflowFormState => {
  if (!workflow?.tool) {
    return workflow;
  }
  const tool = workflow.tool as ToolActionNode;
  const current = getTaskExecutionConfigFromNode(tool);
  if (
    current.openWindowedChat === config.openWindowedChat &&
    current.autoApproveTools === config.autoApproveTools
  ) {
    return workflow;
  }
  const metadata = isRecord(tool.config?.metadata) ? tool.config.metadata : {};
  return {
    ...workflow,
    tool: {
      ...tool,
      config: {
        ...tool.config,
        metadata: {
          ...metadata,
          [TASK_EXECUTION_METADATA_KEY]: {
            openWindowedChat: config.openWindowedChat,
            autoApproveTools: config.autoApproveTools,
          },
        },
      },
    },
  };
};

const DEFAULT_INLINE_LAMBDA_CODE = `// Params: { env, workflow }
// Example: open example.com in the background and return useful run metadata.
const navigationResult = await aglit.executeTool('p1_browser', {
  action: 'navigate',
  browserType: 'chrome',
  url: 'https://example.com',
  openInBackground: true,
  background: true,
  active: false,
});

return {
  ok: true,
  taskId: workflow?.taskId ?? null,
  sessionId: workflow?.sessionId ?? null,
  usedEnvKeys: Object.keys(env || {}),
  navigationResult,
};`;

const DEFAULT_LAMBDA_RUNTIME_ERROR_MESSAGES: LambdaRuntimeErrorMessages = {
  desktopApiUnavailable: 'Aglit desktop API bridge is unavailable.',
  entryPathRequired: 'Entry path is required.',
  entryModuleExportRequired: 'Entry module must export default/handler/main function.',
};

const normalizeEnvObject = (value: unknown): Record<string, string> => {
  if (!isRecord(value)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value)
      .map(([key, rawValue]) => [
        key.trim(),
        typeof rawValue === 'string' ? rawValue : String(rawValue),
      ])
      .filter(([key]) => key.length > 0)
  );
};

const envObjectToEntries = (env: Record<string, string>): LambdaEnvEntry[] => {
  const entries = Object.entries(env).map(([key, value]) => ({
    id: `env-${key}-${Math.random().toString(36).slice(2, 8)}`,
    key,
    value,
  }));
  return entries.length > 0 ? entries : [{ id: `env-${Date.now()}`, key: '', value: '' }];
};

const envEntriesToObject = (entries: LambdaEnvEntry[]): Record<string, string> =>
  Object.fromEntries(
    entries.map(entry => [entry.key.trim(), entry.value] as const).filter(([key]) => key.length > 0)
  );

const indentCode = (code: string, spaces: number): string => {
  const pad = ' '.repeat(spaces);
  return code
    .split('\n')
    .map(line => `${pad}${line}`)
    .join('\n');
};

const buildLambdaRuntimeCode = (
  config: LambdaTaskConfig,
  errorMessages: LambdaRuntimeErrorMessages = DEFAULT_LAMBDA_RUNTIME_ERROR_MESSAGES
): string => {
  const envJson = JSON.stringify(config.env, null, 2);
  const aglitHelper = `{
  executeTool: async (toolName, args = {}, meta = {}) => {
    if (!window?.electronAPI?.invoke) {
      throw new Error(${JSON.stringify(errorMessages.desktopApiUnavailable)});
    }
    const agentId =
      typeof meta.agentId === 'string' && meta.agentId.trim().length > 0
        ? meta.agentId.trim()
        : 'root-agent';
    const workflowSessionId = (() => {
      try {
        const raw =
          (typeof process !== 'undefined' && process?.env?.AGLIT_WORKFLOW_CONTEXT) || '{}';
        const parsed = JSON.parse(raw);
        return typeof parsed?.sessionId === 'string' && parsed.sessionId.trim().length > 0
          ? parsed.sessionId.trim()
          : null;
      } catch {
        return null;
      }
    })();
    const sessionId =
      typeof meta.sessionId === 'string' && meta.sessionId.trim().length > 0
        ? meta.sessionId.trim()
        : workflowSessionId || 'hidden';
    const isCreateChatSend =
      toolName === 'p1_chat' &&
      args &&
      typeof args.action === 'string' &&
      args.action.trim().toLowerCase() === 'send_message' &&
      typeof args.session_id !== 'string' &&
      typeof args.sessionId !== 'string' &&
      typeof args.create_session_id !== 'string' &&
      typeof args.createSessionId !== 'string';
    const createSessionId = isCreateChatSend && sessionId !== 'hidden' ? sessionId : null;
    const effectiveArgs =
      createSessionId && args && typeof args === 'object'
        ? { ...args, create_session_id: createSessionId }
        : { ...(args || {}) };
    const effectiveSessionId = createSessionId ? 'hidden' : sessionId;
    const requestId = 'lambda:' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    const request = {
      jsonrpc: '2.0',
      id: requestId,
      params: {
        name: toolName,
        arguments: {
          ...effectiveArgs,
          x_aglit_ai_tool_reason:
            (typeof meta.reason === 'string' && meta.reason) || 'Task lambda execution',
          __userInitiated: true,
        },
      },
      context: {
        sessionId: effectiveSessionId,
        agentId,
        userHidden: true,
      },
      _meta: {
        sessionId: effectiveSessionId,
        conversationSessionId: createSessionId || effectiveSessionId,
        stream: false,
        source: 'user',
        hiddenFromConversation: true,
      },
    };
    const response = await window.electronAPI.invoke('api', {
      method: 'POST',
      path: '/agents/' + agentId + '/tools/execute',
      body: request,
    });
    if (response?.error) {
      throw new Error(response.error.message || 'Tool execution failed');
    }
    const result = response?.result;
    return result?._meta?.result ?? result?._meta ?? result;
  },
}`;
  const workflowContext = `(() => {
  try {
    return JSON.parse((typeof process !== 'undefined' && process?.env?.AGLIT_WORKFLOW_CONTEXT) || '{}');
  } catch {
    return {};
  }
})()`;

  if (config.mode === 'entryPath') {
    const entryPath = config.entryPath.trim();
    return `const env = ${envJson};
  const aglit = ${aglitHelper};
  const workflow = ${workflowContext};
  const rawEntry = ${JSON.stringify(entryPath)};
  const toFileSpecifier = (value) => {
    if (!value) return '';
    if (value.startsWith('file://')) return value;
    if (/^[a-zA-Z]:[\\\\/]/.test(value)) return 'file:///' + value.replace(/\\\\/g, '/');
    if (value.startsWith('/')) return 'file://' + value;
    return value;
  };
  return (async () => {
    if (!rawEntry) {
      throw new Error(${JSON.stringify(errorMessages.entryPathRequired)});
    }
    const moduleUrl = toFileSpecifier(rawEntry);
    const loaded = await import(moduleUrl);
    const handler = loaded?.default ?? loaded?.handler ?? loaded?.main;
    if (typeof handler !== 'function') {
      throw new Error(${JSON.stringify(errorMessages.entryModuleExportRequired)});
    }
    return await handler({ env, workflow, aglit });
  })();
`;
  }

  const inlineCode =
    config.inlineCode.trim().length > 0 ? config.inlineCode : DEFAULT_INLINE_LAMBDA_CODE;
  return `const env = ${envJson};
  const aglit = ${aglitHelper};
  const workflow = ${workflowContext};
  return (async () => {
    const lambda = async ({ env, workflow, aglit }) => {
${indentCode(inlineCode, 6)}
    };
    return await lambda({ env, workflow, aglit });
  })();
`;
};

const parseChatConfig = (node?: ToolActionNode | null): ChatTaskConfig => {
  const args = isRecord(node?.config?.arguments) ? node.config.arguments : {};
  const agentId =
    typeof args.agent_id === 'string' && args.agent_id.trim().length > 0
      ? args.agent_id.trim()
      : typeof args.agentId === 'string' && args.agentId.trim().length > 0
        ? args.agentId.trim()
        : DEFAULT_CHAT_AGENT_ID;
  const message =
    typeof args.message === 'string' && args.message.trim().length > 0
      ? args.message
      : DEFAULT_CHAT_MESSAGE;
  const attachments = Array.isArray(args.attachments)
    ? args.attachments
        .map(raw => {
          if (!isRecord(raw) || typeof raw.path !== 'string') {
            return null;
          }
          const path = raw.path.trim();
          if (!path) {
            return null;
          }
          const label =
            typeof raw.label === 'string' && raw.label.trim().length > 0
              ? raw.label.trim()
              : undefined;
          return {
            path,
            ...(label ? { label } : {}),
          };
        })
        .filter((attachment): attachment is { path: string; label?: string } => Boolean(attachment))
    : [];
  return { agentId, message, attachments };
};

const formatChatAttachments = (attachments: ChatTaskConfig['attachments']): string =>
  attachments
    .map(attachment =>
      attachment.label && attachment.label.trim().length > 0
        ? `${attachment.path} | ${attachment.label.trim()}`
        : attachment.path
    )
    .join('\n');

const parseChatAttachments = (value: string): ChatTaskConfig['attachments'] =>
  value
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      const separatorIndex = line.indexOf('|');
      if (separatorIndex < 0) {
        return { path: line };
      }
      const path = line.slice(0, separatorIndex).trim();
      const label = line.slice(separatorIndex + 1).trim();
      return {
        path,
        ...(label ? { label } : {}),
      };
    })
    .filter(attachment => attachment.path.length > 0);

const parseLambdaConfig = (node?: ToolActionNode | null): LambdaTaskConfig => {
  const metadata = isRecord(node?.config?.metadata) ? node?.config?.metadata : null;
  const persisted = metadata?.[LAMBDA_TASK_METADATA_KEY];
  if (isRecord(persisted)) {
    const mode = persisted.mode === 'entryPath' ? 'entryPath' : 'inline';
    const inlineCode =
      typeof persisted.inlineCode === 'string' && persisted.inlineCode.trim().length > 0
        ? persisted.inlineCode
        : DEFAULT_INLINE_LAMBDA_CODE;
    const entryPath = typeof persisted.entryPath === 'string' ? persisted.entryPath : '';
    const env = normalizeEnvObject(persisted.env);
    return { mode, inlineCode, entryPath, env };
  }

  const args = isRecord(node?.config?.arguments) ? node?.config?.arguments : {};
  const inlineCode =
    typeof args.code === 'string' && args.code.trim().length > 0
      ? args.code
      : DEFAULT_INLINE_LAMBDA_CODE;

  return {
    mode: 'inline',
    inlineCode,
    entryPath: '',
    env: {},
  };
};

const parseTaskEntryPointConfig = (node?: ToolActionNode | null): TaskEntryPointConfig => {
  const args = isRecord(node?.config?.arguments) ? node.config.arguments : {};
  const action = typeof args.action === 'string' ? args.action.trim().toLowerCase() : '';
  const isCreateChat = node?.config?.toolId === CHAT_TASK_TOOL_ID && action === 'send_message';
  const isLambda = node?.config?.toolId === LAMBDA_RUNTIME_TOOL_ID && action === 'execute_app_js';
  const lambda = parseLambdaConfig(node);

  if (isCreateChat) {
    return {
      mode: 'createChat',
      chat: parseChatConfig(node),
      lambda,
    };
  }

  if (isLambda) {
    return {
      mode: lambda.mode === 'entryPath' ? 'lambdaEntryPath' : 'lambdaInline',
      chat: parseChatConfig(null),
      lambda,
    };
  }

  return {
    mode: 'createChat',
    chat: parseChatConfig(node),
    lambda: parseLambdaConfig(null),
  };
};

const buildChatToolNode = (
  config: ChatTaskConfig,
  currentNode?: ToolActionNode | null
): ToolActionNode => {
  const metadata = isRecord(currentNode?.config?.metadata) ? currentNode?.config?.metadata : {};
  return {
    id: currentNode?.id ?? generateNodeId('call-tool'),
    type: 'call-tool',
    label: currentNode?.label ?? 'Create chat',
    description: currentNode?.description ?? 'Send a message to an agent.',
    config: {
      toolId: CHAT_TASK_TOOL_ID,
      arguments: {
        action: 'send_message',
        agent_id: config.agentId.trim() || DEFAULT_CHAT_AGENT_ID,
        message: config.message,
        create_session_id: '{{workflow.runId}}',
        ...(config.attachments.length > 0 ? { attachments: config.attachments } : {}),
      },
      metadata,
    } as ToolActionConfig,
  };
};

const buildLambdaToolNode = (
  config: LambdaTaskConfig,
  currentNode?: ToolActionNode | null,
  errorMessages: LambdaRuntimeErrorMessages = DEFAULT_LAMBDA_RUNTIME_ERROR_MESSAGES
): ToolActionNode => {
  const metadata = isRecord(currentNode?.config?.metadata) ? currentNode?.config?.metadata : {};
  return {
    id: currentNode?.id ?? generateNodeId('call-tool'),
    type: 'call-tool',
    label: currentNode?.label ?? 'Run lambda',
    description: currentNode?.description ?? 'Execute inline code or a module entry path.',
    config: {
      toolId: LAMBDA_RUNTIME_TOOL_ID,
      arguments: {
        action: 'execute_app_js',
        code: buildLambdaRuntimeCode(config, errorMessages),
        timeout: 30000,
      },
      metadata: {
        ...metadata,
        [LAMBDA_TASK_METADATA_KEY]: config,
      },
    } as ToolActionConfig,
  };
};

const buildTaskEntryPointNode = (
  config: TaskEntryPointConfig,
  currentNode?: ToolActionNode | null,
  errorMessages: LambdaRuntimeErrorMessages = DEFAULT_LAMBDA_RUNTIME_ERROR_MESSAGES
): ToolActionNode => {
  if (config.mode === 'createChat') {
    return buildChatToolNode(config.chat, currentNode);
  }

  return buildLambdaToolNode(
    {
      mode: config.mode === 'lambdaEntryPath' ? 'entryPath' : 'inline',
      inlineCode: config.lambda.inlineCode,
      entryPath: config.lambda.entryPath,
      env: config.lambda.env,
    },
    currentNode,
    errorMessages
  );
};

const TaskActionTab: React.FC<TaskActionTabProps> = ({ readOnly, workflow, onChange }) => {
  const { t } = useTypedTranslation();
  const runtimeErrorMessages = useMemo<LambdaRuntimeErrorMessages>(
    () => ({
      desktopApiUnavailable: t('taskManagement.action.runtimeErrors.desktopApiUnavailable'),
      entryPathRequired: t('taskManagement.action.runtimeErrors.entryPathRequired'),
      entryModuleExportRequired: t('taskManagement.action.runtimeErrors.entryModuleExportRequired'),
    }),
    [t]
  );
  const toolNode = useMemo(() => workflow.tool as ToolActionNode | undefined, [workflow.tool]);
  const agents = useAgentStore(state => state.agents);
  const visibleAgents = useMemo(
    () =>
      agents
        .filter(agent => !agent.hidden && !isHiddenAgentId(agent.id))
        .sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id)),
    [agents]
  );
  const agentOptions = useMemo(
    () =>
      visibleAgents.length > 0
        ? visibleAgents.map(agent => ({
            id: agent.id,
            label: agent.name || agent.id,
          }))
        : [
            {
              id: DEFAULT_CHAT_AGENT_ID,
              label: t('taskManagement.action.rootAgentFallback'),
            },
          ],
    [visibleAgents, t]
  );
  const entryPointConfig = useMemo(() => parseTaskEntryPointConfig(toolNode ?? null), [toolNode]);
  const mode = entryPointConfig.mode;
  const lambdaConfig = entryPointConfig.lambda;
  const selectedAgentId =
    agentOptions.find(agent => agent.id === entryPointConfig.chat.agentId)?.id ??
    agentOptions[0]?.id ??
    DEFAULT_CHAT_AGENT_ID;
  const [envEntries, setEnvEntries] = useState<LambdaEnvEntry[]>(() =>
    envObjectToEntries(lambdaConfig.env)
  );

  useEffect(() => {
    if (toolNode) {
      return;
    }
    onChange({
      tool: buildTaskEntryPointNode(parseTaskEntryPointConfig(null), null, runtimeErrorMessages),
    });
  }, [onChange, runtimeErrorMessages, toolNode]);

  useEffect(() => {
    setEnvEntries(envObjectToEntries(lambdaConfig.env));
  }, [lambdaConfig.env]);

  const applyEntryPointConfig = useCallback(
    (nextConfig: TaskEntryPointConfig) => {
      onChange({
        tool: buildTaskEntryPointNode(nextConfig, toolNode ?? null, runtimeErrorMessages),
      });
    },
    [onChange, runtimeErrorMessages, toolNode]
  );

  const updateMode = (nextMode: TaskEntryPointMode) => {
    applyEntryPointConfig({
      ...entryPointConfig,
      mode: nextMode,
      lambda: {
        ...entryPointConfig.lambda,
        mode: nextMode === 'lambdaEntryPath' ? 'entryPath' : 'inline',
      },
    });
  };

  const updateChatAgentId = (agentId: string) => {
    applyEntryPointConfig({
      ...entryPointConfig,
      chat: {
        ...entryPointConfig.chat,
        agentId,
      },
    });
  };

  useEffect(() => {
    if (mode !== 'createChat') {
      return;
    }
    if (entryPointConfig.chat.agentId === selectedAgentId) {
      return;
    }
    updateChatAgentId(selectedAgentId);
  }, [entryPointConfig.chat.agentId, mode, selectedAgentId, updateChatAgentId]);

  const updateChatMessage = (message: string) => {
    applyEntryPointConfig({
      ...entryPointConfig,
      chat: {
        ...entryPointConfig.chat,
        message,
      },
    });
  };

  const updateChatAttachments = (attachmentsText: string) => {
    applyEntryPointConfig({
      ...entryPointConfig,
      chat: {
        ...entryPointConfig.chat,
        attachments: parseChatAttachments(attachmentsText),
      },
    });
  };

  const updateInlineCode = (inlineCode: string) => {
    applyEntryPointConfig({
      ...entryPointConfig,
      lambda: {
        ...entryPointConfig.lambda,
        inlineCode,
      },
    });
  };

  const updateEntryPath = (entryPath: string) => {
    applyEntryPointConfig({
      ...entryPointConfig,
      lambda: {
        ...entryPointConfig.lambda,
        entryPath,
      },
    });
  };

  const updateEnvEntries = (nextEntries: LambdaEnvEntry[]) => {
    setEnvEntries(nextEntries);
    applyEntryPointConfig({
      ...entryPointConfig,
      lambda: {
        ...entryPointConfig.lambda,
        env: envEntriesToObject(nextEntries),
      },
    });
  };

  return (
    <div className={`space-y-6 py-8 ${readOnly ? 'pointer-events-none opacity-70' : ''}`}>
      <DetailSectionCard
        title={t('taskManagement.action.title')}
        description={t('taskManagement.action.description')}
      >
        <div className="space-y-5">
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wide text-slate-400">
              {t('taskManagement.action.entryPoint')}
            </label>
            <select
              value={mode}
              onChange={event => updateMode(event.target.value as TaskEntryPointMode)}
              className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
            >
              <option value="createChat">{t('taskManagement.action.modes.createChat')}</option>
              <option value="lambdaInline">{t('taskManagement.action.modes.lambdaInline')}</option>
              <option value="lambdaEntryPath">
                {t('taskManagement.action.modes.lambdaEntryPath')}
              </option>
            </select>
          </div>

          {mode === 'createChat' ? (
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-400">
                {t('tasks.agent')}
              </label>
              <select
                value={selectedAgentId}
                onChange={event => updateChatAgentId(event.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/70 px-3 py-2 text-sm text-slate-100 shadow-inner focus:border-sky-500 focus:outline-none"
              >
                {agentOptions.map(agent => (
                  <option key={agent.id} value={agent.id}>
                    {agent.label}
                  </option>
                ))}
              </select>
              {visibleAgents.length === 0 ? (
                <p className="mt-2 text-xs text-slate-500">
                  {t('taskManagement.action.noVisibleAgents')}
                </p>
              ) : null}
              <label className="mt-4 block text-xs font-semibold uppercase tracking-wide text-slate-400">
                {t('taskManagement.action.message')}
              </label>
              <textarea
                value={entryPointConfig.chat.message}
                onChange={event => updateChatMessage(event.target.value)}
                rows={6}
                className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/70 px-3 py-3 text-sm text-slate-100 shadow-inner placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
              />
              <label className="mt-4 block text-xs font-semibold uppercase tracking-wide text-slate-400">
                Attachments (optional)
              </label>
              <textarea
                value={formatChatAttachments(entryPointConfig.chat.attachments)}
                onChange={event => updateChatAttachments(event.target.value)}
                rows={4}
                placeholder={
                  'C:\\\\path\\\\reference.png | Reference image\n{{parameters.imagePath}} | Input image'
                }
                className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/70 px-3 py-3 font-mono text-xs text-slate-100 shadow-inner placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
              />
              <p className="mt-2 text-xs text-slate-500">
                One attachment per line. Use <code>path | optional label</code>. Paths can use task
                parameters like <code>{'{{parameters.imagePath}}'}</code>.
              </p>
            </div>
          ) : mode === 'lambdaInline' ? (
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-400">
                {t('taskManagement.action.inlineCode')}
              </label>
              <textarea
                value={lambdaConfig.inlineCode}
                onChange={event => updateInlineCode(event.target.value)}
                rows={14}
                className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/70 px-3 py-3 font-mono text-xs text-slate-100 shadow-inner placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
              />
              <p className="mt-2 text-xs text-slate-500">
                {t('taskManagement.action.inlineCodeHintPrefix')}{' '}
                <code>
                  async ({`{ env, workflow, aglit }`}) =&gt; {`{ ... }`}
                </code>
                . {t('taskManagement.action.inlineCodeHintUse')}{' '}
                <code>
                  await aglit.executeTool('p1_browser',{' '}
                  {`{ action: 'navigate', url: 'https://example.com' }`})
                </code>{' '}
                {t('taskManagement.action.inlineCodeHintSuffix')}
              </p>
            </div>
          ) : (
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-400">
                {t('taskManagement.action.entryPath')}
              </label>
              <input
                value={lambdaConfig.entryPath}
                onChange={event => updateEntryPath(event.target.value)}
                placeholder={t('taskManagement.action.entryPathPlaceholder')}
                className="mt-1 w-full rounded-xl border border-slate-700/60 bg-slate-950/70 px-3 py-2 text-sm text-slate-100 shadow-inner placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
              />
              <p className="mt-2 text-xs text-slate-500">
                {t('taskManagement.action.entryPathHintPrefix')} <code>default</code>,{' '}
                <code>handler</code>, {t('taskManagement.action.entryPathHintOr')} <code>main</code>{' '}
                {t('taskManagement.action.entryPathHintSuffix')}
              </p>
            </div>
          )}

          {mode !== 'createChat' && (
            <div className="rounded-xl border border-slate-800/60 bg-slate-950/50 p-4">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                  {t('taskManagement.action.environmentVariables')}
                </p>
                <button
                  type="button"
                  onClick={() =>
                    updateEnvEntries([
                      ...envEntries,
                      {
                        id: `env-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                        key: '',
                        value: '',
                      },
                    ])
                  }
                  className="rounded-lg border border-slate-700/60 bg-slate-900/70 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-900"
                >
                  {t('taskManagement.action.addVariable')}
                </button>
              </div>
              <div className="mt-3 space-y-2">
                {envEntries.map(entry => (
                  <div key={entry.id} className="grid gap-2 sm:grid-cols-[1fr,1fr,auto]">
                    <input
                      value={entry.key}
                      onChange={event =>
                        updateEnvEntries(
                          envEntries.map(current =>
                            current.id === entry.id
                              ? { ...current, key: event.target.value }
                              : current
                          )
                        )
                      }
                      placeholder={t('taskManagement.action.keyPlaceholder')}
                      className="rounded-xl border border-slate-700/60 bg-slate-950/70 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                    />
                    <input
                      value={entry.value}
                      onChange={event =>
                        updateEnvEntries(
                          envEntries.map(current =>
                            current.id === entry.id
                              ? { ...current, value: event.target.value }
                              : current
                          )
                        )
                      }
                      placeholder={t('taskManagement.action.valuePlaceholder')}
                      className="rounded-xl border border-slate-700/60 bg-slate-950/70 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        updateEnvEntries(
                          envEntries.length > 1
                            ? envEntries.filter(current => current.id !== entry.id)
                            : [{ ...entry, key: '', value: '' }]
                        )
                      }
                      className="rounded-xl border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs font-medium text-rose-100 hover:border-rose-400/60 hover:bg-rose-900/40"
                    >
                      {t('common.action.remove')}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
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

function createDefaultToolNode(): ToolActionNode {
  return buildChatToolNode(
    {
      agentId: DEFAULT_CHAT_AGENT_ID,
      message: DEFAULT_CHAT_MESSAGE,
      attachments: [],
    },
    {
      id: generateNodeId('call-tool'),
      type: 'call-tool',
      label: 'Create chat',
      description: 'Send a message to an agent.',
      config: {
        toolId: CHAT_TASK_TOOL_ID,
        arguments: {},
      } as ToolActionConfig,
    } as ToolActionNode
  );
}

function createDefaultWorkflowForm(): WorkflowFormState {
  return {
    tool: createDefaultToolNode(),
  };
}

const generateNodeId = (prefix: string) =>
  `${prefix}-${Math.random().toString(36).slice(2, 8)}-${Date.now()}`;

const TaskRunsTab: React.FC<TaskRunsTabProps> = ({
  item: _item,
  runs,
  isLoading,
  onRefresh,
  onCancelRun,
  canCancel,
  isCancelling,
  selectedRunId,
  onSelectRun,
}) => {
  const { t } = useTypedTranslation();
  const selectedRun = useMemo(
    () => runs.find(run => run.id === selectedRunId) ?? null,
    [runs, selectedRunId]
  );
  const selectedRunDetail = selectedRun as TaskRunDetail | null;

  const renderActionSnapshot = (run: TaskRun | null) => {
    if (!run?.actionSnapshot) {
      return <p className="text-sm text-slate-400">{t('taskManagement.noActionDetails')}</p>;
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
          {t('taskManagement.runDetailsLabels.triggerContext')}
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
        title={t('taskManagement.runHistory')}
        description={t('taskManagement.runHistoryDescription')}
        headerRight={
          <div className="flex items-center gap-2">
            <button
              onClick={onCancelRun}
              disabled={!canCancel || isCancelling}
              className="inline-flex items-center gap-1 rounded-xl border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs font-medium text-rose-100 hover:border-rose-400/60 hover:bg-rose-900/40 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <RotateCcw size={14} />
              {t('taskManagement.cancelRun')}
            </button>
            <button
              onClick={onRefresh}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-900/80"
            >
              <RefreshCcw size={14} />
              {t('common.action.refresh')}
            </button>
          </div>
        }
      >
        {isLoading ? (
          <div className="flex items-center gap-3 text-sm text-slate-400">
            <div className="h-4 w-4 animate-spin rounded-full border-2 border-sky-400 border-t-transparent" />
            {t('taskManagement.loadingRuns')}
          </div>
        ) : runs.length === 0 ? (
          <div className="flex items-center gap-3 text-sm text-slate-400">
            <AlertCircle size={16} />
            {t('taskManagement.noRunsYet')}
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
                    {run.summary || t('taskManagement.noSummaryProvided')}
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
                      {t('taskManagement.completedAt', {
                        time: new Date(run.finishedAt).toLocaleTimeString(),
                      })}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </DetailSectionCard>

      <DetailSectionCard
        title={t('taskManagement.runDetails')}
        description={t('taskManagement.runDetailsDescription')}
      >
        {selectedRun ? (
          <div className="space-y-6">
            <div>
              <p className="text-xs text-slate-400">
                {selectedRun.summary || t('taskManagement.noSummaryProvidedDetailed')}
              </p>
              <div className="mt-4 grid gap-4 text-xs text-slate-400 sm:grid-cols-2">
                <div>
                  <span className="block font-semibold text-slate-300">
                    {t('taskManagement.status')}
                  </span>
                  <span className="mt-1 inline-flex items-center rounded-full bg-slate-900/60 px-2 py-1 text-[11px] font-medium text-slate-200">
                    {selectedRun.status.charAt(0).toUpperCase() + selectedRun.status.slice(1)}
                  </span>
                </div>
                <div>
                  <span className="block font-semibold text-slate-300">
                    {t('taskManagement.duration')}
                  </span>
                  <span className="mt-1 block text-slate-200">
                    {selectedRun.finishedAt
                      ? `${Math.max(0, (new Date(selectedRun.finishedAt).getTime() - new Date(selectedRun.startedAt).getTime()) / 1000).toFixed(1)}s`
                      : t('taskManagement.inProgress')}
                  </span>
                </div>
                <div>
                  <span className="block font-semibold text-slate-300">
                    {t('taskManagement.started')}
                  </span>
                  <span className="mt-1 block text-slate-200">
                    {new Date(selectedRun.startedAt).toLocaleString()}
                  </span>
                </div>
                {selectedRun.finishedAt && (
                  <div>
                    <span className="block font-semibold text-slate-300">
                      {t('taskManagement.finished')}
                    </span>
                    <span className="mt-1 block text-slate-200">
                      {new Date(selectedRun.finishedAt).toLocaleString()}
                    </span>
                  </div>
                )}
              </div>
            </div>

            <div>
              <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                {t('taskManagement.runDetailsLabels.actionSnapshot')}
              </h4>
              <div className="mt-2 rounded-xl border border-slate-800/60 bg-slate-950/50 p-4">
                {renderActionSnapshot(selectedRun)}
              </div>
            </div>

            {renderTriggerSnapshot(selectedRun)}

            {selectedRunDetail?.logs && selectedRunDetail.logs.length > 0 && (
              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                  {t('taskManagement.runDetailsLabels.logs')}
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
          <div className="text-sm text-slate-400">{t('taskManagement.selectRunToView')}</div>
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
  const normalizedTool = {
    ...toolClone,
    type: 'call-tool',
  } as TaskActionNode;
  return { tool: normalizedTool };
}

function serializeWorkflow(form: WorkflowFormState): string {
  const tool = form.tool ? { ...form.tool, config: form.tool.config ?? {} } : null;
  return JSON.stringify({ tool });
}

export function TasksPage() {
  const { t } = useTypedTranslation();
  const { data: allTasks = [], isLoading, error } = useTasks();
  const visibleTasks = useMemo(
    () => allTasks.filter(task => task.isSystemTask !== true),
    [allTasks]
  );
  const createTaskMutation = useCreateTask();
  const cancelTaskMutation = useCancelTask();
  const runTaskMutation = useRunTask();
  const updateTaskMutation = useUpdateTask();
  const deleteTaskMutation = useDeleteTask();
  const toast = useToast();
  const activeWorkspaceAccess = useWorkspaceAccessStore(state => state.activeAccess);
  const workspaceReferenceResources = useWorkspaceReferenceResources(
    activeWorkspaceAccess?.workspaceId
  );
  const pendingTaskNavigation = usePageStore(state => state.pendingTaskNavigation);
  const consumeTaskNavigation = usePageStore(state => state.consumeTaskNavigation);

  const tasks = useMemo(() => {
    if (!activeWorkspaceAccess?.workspaceId) {
      return visibleTasks;
    }
    const scopedTasks = visibleTasks.filter(task => {
      const source = getManagedTaskSource(task);
      return source?.workspaceId === activeWorkspaceAccess.workspaceId;
    });

    const existingIds = new Set(scopedTasks.map(task => task.id));
    const shadowTasks = workspaceReferenceResources.tasks
      .filter(resource => !existingIds.has(resource.id))
      .map(resource => {
        const nowIso = new Date(0).toISOString();
        const managedSource: ManagedTaskSource & {
          slug?: string;
        } = {
          workspaceId: activeWorkspaceAccess.workspaceId,
          ...(activeWorkspaceAccess.companyId
            ? { companyId: activeWorkspaceAccess.companyId }
            : {}),
          ...(activeWorkspaceAccess.organizationId
            ? { organizationId: activeWorkspaceAccess.organizationId }
            : {}),
          ...(activeWorkspaceAccess.teamId ? { teamId: activeWorkspaceAccess.teamId } : {}),
          ...(activeWorkspaceAccess.companyName
            ? { companyName: activeWorkspaceAccess.companyName }
            : {}),
          ...(activeWorkspaceAccess.organizationName
            ? { organizationName: activeWorkspaceAccess.organizationName }
            : {}),
          ...(activeWorkspaceAccess.teamName ? { teamName: activeWorkspaceAccess.teamName } : {}),
          ...(activeWorkspaceAccess.companyLogoUrl
            ? { companyLogoUrl: activeWorkspaceAccess.companyLogoUrl }
            : {}),
          resourceId: resource.id,
          slug: activeWorkspaceAccess.slug,
        };

        return {
          id: resource.id,
          name: resource.name?.trim() || t('taskManagement.untitledTask'),
          description: resource.description?.trim() || '',
          categories: ['Managed'],
          status: 'draft',
          trigger: [getDefaultTrigger()],
          sequence: createDefaultWorkflowForm(),
          createdAt: nowIso,
          updatedAt: nowIso,
          managedSource,
          isSystemTask: false,
        } as Task;
      });

    return [...scopedTasks, ...shadowTasks];
  }, [activeWorkspaceAccess, t, visibleTasks, workspaceReferenceResources.tasks]);

  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState<'all' | TaskStatus>('all');

  const [detailsForm, setDetailsForm] = useState<DetailsFormState>({
    name: '',
    description: '',
    categories: [],
    status: 'draft',
    openWindowedChat: DEFAULT_TASK_EXECUTION_CONFIG.openWindowedChat,
    autoApproveTools: DEFAULT_TASK_EXECUTION_CONFIG.autoApproveTools,
  });
  const [triggerForm, setTriggerForm] = useState<TriggerFormState>(getDefaultTrigger);
  const [webhookTriggers, setWebhookTriggers] = useState<WebhookTrigger[]>([]);
  const [emailTriggers, setEmailTriggers] = useState<EmailTrigger[]>([]);
  const [workflowForm, setWorkflowForm] = useState<WorkflowFormState>(createDefaultWorkflowForm);

  const [isSavingAll, setIsSavingAll] = useState(false);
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
  const currentTaskManagedSource = useMemo(() => getManagedTaskSource(currentTask), [currentTask]);
  const isManagedTaskSelected = Boolean(currentTaskManagedSource);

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
        emailTriggers: normalizeEmailTriggers(emailTriggers),
        workflow: workflowForm,
      };
      return [
        'Session context: this is the current task configuration the user is editing. Use it as the reference when proposing changes.',
        JSON.stringify(contextPayload, null, 2),
      ].join('\n\n');
    } catch {
      return null;
    }
  }, [currentTask, detailsForm, triggerForm, webhookTriggers, emailTriggers, workflowForm]);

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
      toast.error(t('taskManagement.messages.taskBuilderSessionFailed'));
    }
  }, [openTaskBuilderOverlay, taskBuilderSessionContext, t, toast]);

  useEffect(() => {
    if (!currentTask) {
      setDetailsForm({
        name: '',
        description: '',
        categories: [],
        status: 'draft',
        openWindowedChat: DEFAULT_TASK_EXECUTION_CONFIG.openWindowedChat,
        autoApproveTools: DEFAULT_TASK_EXECUTION_CONFIG.autoApproveTools,
      });
      setTriggerForm(getDefaultTrigger());
      setWebhookTriggers([]);
      setEmailTriggers([]);
      setWorkflowForm(createDefaultWorkflowForm());
      return;
    }

    const normalizedCategories = Array.from(
      new Set((currentTask.categories ?? []).map(category => category.trim()).filter(Boolean))
    );
    const currentWorkflow = cloneWorkflowFromTask(currentTask);
    const taskExecution = getTaskExecutionConfigFromNode(currentWorkflow.tool as ToolActionNode);

    setDetailsForm({
      name: currentTask.name,
      description: currentTask.description || '',
      categories: normalizedCategories,
      status: currentTask.status,
      openWindowedChat: taskExecution.openWindowedChat,
      autoApproveTools: taskExecution.autoApproveTools,
    });

    const trigger = getTimeTrigger(currentTask.trigger) ?? getDefaultTrigger();
    setTriggerForm({
      ...trigger,
      daysOfWeek: normalizeDays(trigger.daysOfWeek),
    });
    setWebhookTriggers(getWebhookTriggers(currentTask.trigger));
    setEmailTriggers(getEmailTriggers(currentTask.trigger));
    setWorkflowForm(currentWorkflow);
  }, [currentTask]);

  const {
    data: runsData,
    isLoading: runsLoading,
    refetch: refetchRuns,
  } = useTaskRuns(currentTask?.id ?? null);
  const runs: TaskRun[] = runsData?.runs || [];

  const isRunningTask = runTaskMutation.isPending;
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

    if (!runs.some(run => run.id === selectedRunId) && !isRunningTask) {
      setSelectedRunId(runs[0].id);
    }
  }, [currentTask, runs, selectedRunId, isRunningTask]);

  const taskItems: TaskListItem[] = useMemo(() => {
    const mappedWithMeta = tasks.map(task => {
      const categories = Array.from(
        new Set((task.categories ?? []).map(category => category.trim()).filter(Boolean))
      );
      const managedSource = getManagedTaskSource(task);
      const managedBadges = buildManagedTaskBadges(managedSource);
      const normalizedName = stripImportedPrefix(task.name) || t('taskManagement.untitledTask');

      return {
        item: {
          id: task.id,
          name: normalizedName,
          description: task.description || t('taskManagement.noDescription'),
          createdAt: task.createdAt,
          lastUsed: task.lastRunAt,
          isActive: task.status === 'active',
          status: task.status,
          nextRunAt: task.nextRunAt,
          categories,
          tags: [
            ...managedBadges.map((badge, index) => ({
              id: `managed-${task.id}-${index}`,
              name: badge,
              color: 'bg-cyan-900/30 text-cyan-200',
            })),
            ...categories.map(category => ({
              id: `category-${category.toLowerCase().replace(/\s+/g, '-')}`,
              name: category,
            })),
          ],
        },
        isManaged: managedBadges.length > 0,
        isLegacyCandidate: hasImportedPrefix(task.name) && managedBadges.length === 0,
        dedupeKey: normalizedName.toLowerCase(),
      };
    });
    const managedKeys = new Set(
      mappedWithMeta.filter(entry => entry.isManaged).map(entry => entry.dedupeKey)
    );
    return mappedWithMeta
      .filter(entry => !(entry.isLegacyCandidate && managedKeys.has(entry.dedupeKey)))
      .map(entry => entry.item);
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
        item.categories.some(category => category.toLowerCase().includes(query)) ||
        (Array.isArray(item.tags)
          ? item.tags.some(tag => tag.name.toLowerCase().includes(query))
          : false)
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

  const updateDetailsForm = useCallback(
    (updates: Partial<DetailsFormState>) => {
      if (isManagedTaskSelected) {
        return;
      }
      setDetailsForm(prev => {
        const next = { ...prev, ...updates };
        if (updates.openWindowedChat !== undefined || updates.autoApproveTools !== undefined) {
          setWorkflowForm(current =>
            applyTaskExecutionConfigToWorkflow(current, {
              openWindowedChat: next.openWindowedChat,
              autoApproveTools: next.autoApproveTools,
            })
          );
        }
        return next;
      });
    },
    [isManagedTaskSelected]
  );

  const updateTriggerForm = useCallback(
    (updates: Partial<TriggerFormState>) => {
      if (isManagedTaskSelected) {
        return;
      }
      setTriggerForm(prev => ({
        ...prev,
        ...updates,
        daysOfWeek: updates.daysOfWeek ? normalizeDays(updates.daysOfWeek) : prev.daysOfWeek,
      }));
    },
    [isManagedTaskSelected]
  );

  const toggleDayOfWeek = useCallback(
    (dayIndex: number) => {
      if (isManagedTaskSelected) {
        return;
      }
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
    },
    [isManagedTaskSelected]
  );

  const handleAddWebhookTrigger = useCallback(
    (eventType?: string) => {
      if (isManagedTaskSelected) {
        return;
      }
      setWebhookTriggers(prev => [
        ...prev,
        {
          type: 'webhook',
          eventType: eventType?.trim() ?? '',
        },
      ]);
    },
    [isManagedTaskSelected]
  );

  const handleUpdateWebhookTrigger = useCallback(
    (index: number, updates: Partial<WebhookTrigger>) => {
      if (isManagedTaskSelected) {
        return;
      }
      setWebhookTriggers(prev =>
        prev.map((trigger, idx) => (idx === index ? { ...trigger, ...updates } : trigger))
      );
    },
    [isManagedTaskSelected]
  );

  const handleRemoveWebhookTrigger = useCallback(
    (index: number) => {
      if (isManagedTaskSelected) {
        return;
      }
      setWebhookTriggers(prev => prev.filter((_, idx) => idx !== index));
    },
    [isManagedTaskSelected]
  );

  const handleAddEmailTrigger = useCallback(() => {
    if (isManagedTaskSelected) {
      return;
    }
    setEmailTriggers(prev => [
      ...prev,
      {
        type: 'email',
        provider: 'gmail',
        allowPolicy: 'match_only',
      },
    ]);
  }, [isManagedTaskSelected]);

  const handleUpdateEmailTrigger = useCallback(
    (index: number, updates: Partial<EmailTrigger>) => {
      if (isManagedTaskSelected) {
        return;
      }
      setEmailTriggers(prev =>
        prev.map((trigger, idx) =>
          idx === index ? { ...trigger, ...updates, type: 'email', provider: 'gmail' } : trigger
        )
      );
    },
    [isManagedTaskSelected]
  );

  const handleRemoveEmailTrigger = useCallback(
    (index: number) => {
      if (isManagedTaskSelected) {
        return;
      }
      setEmailTriggers(prev => prev.filter((_, idx) => idx !== index));
    },
    [isManagedTaskSelected]
  );

  const hasDetailsChanges = useMemo(() => {
    if (!currentTask) return false;

    const normalizeCategories = (categories: string[]) =>
      Array.from(new Set(categories.map(category => category.trim()).filter(Boolean)));

    const currentSnapshot = JSON.stringify({
      name: detailsForm.name || '',
      description: detailsForm.description || '',
      categories: normalizeCategories(detailsForm.categories),
      status: detailsForm.status,
      openWindowedChat: detailsForm.openWindowedChat,
      autoApproveTools: detailsForm.autoApproveTools,
    });
    const savedExecution = getTaskExecutionConfigFromNode(
      currentTask.sequence?.tool as ToolActionNode
    );

    const savedSnapshot = JSON.stringify({
      name: currentTask.name || '',
      description: currentTask.description || '',
      categories: normalizeCategories(currentTask.categories ?? []),
      status: currentTask.status,
      openWindowedChat: savedExecution.openWindowedChat,
      autoApproveTools: savedExecution.autoApproveTools,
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
    const currentEmailTriggers = normalizeEmailTriggers(getEmailTriggers(currentTask.trigger));
    const emailChanged =
      JSON.stringify(normalizeEmailTriggers(emailTriggers)) !==
      JSON.stringify(currentEmailTriggers);
    return timeChanged || webhookChanged || emailChanged;
  }, [currentTask, triggerForm, webhookTriggers, emailTriggers]);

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
    if (isManagedTaskSelected) {
      toast.error(t('profiles.status.cannotDeleteManaged'));
      return;
    }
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
  }, [currentTask, deleteTaskMutation, isManagedTaskSelected, tasks, toast, t]);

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
            tool: createDefaultToolNode(),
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
        const normalizedEmails = normalizeEmailTriggers(emailTriggers);
        const updatedTriggers = upsertTimeTrigger(
          [...normalizedWebhooks, ...normalizedEmails],
          payload
        );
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
    emailTriggers,
    workflowForm,
    updateTaskMutation,
    toast,
    t,
  ]);

  const handleReset = useCallback(() => {
    if (!currentTask) return;
    const currentWorkflow = cloneWorkflowFromTask(currentTask);
    const taskExecution = getTaskExecutionConfigFromNode(currentWorkflow.tool as ToolActionNode);
    const normalizedCategories = Array.from(
      new Set((currentTask.categories ?? []).map(category => category.trim()).filter(Boolean))
    );

    setDetailsForm({
      name: currentTask.name,
      description: currentTask.description || '',
      categories: normalizedCategories,
      status: currentTask.status,
      openWindowedChat: taskExecution.openWindowedChat,
      autoApproveTools: taskExecution.autoApproveTools,
    });

    const trigger = getTimeTrigger(currentTask.trigger) ?? getDefaultTrigger();
    setTriggerForm({
      ...trigger,
      daysOfWeek: normalizeDays(trigger.daysOfWeek),
    });
    setWebhookTriggers(getWebhookTriggers(currentTask.trigger));
    setEmailTriggers(getEmailTriggers(currentTask.trigger));

    setWorkflowForm(currentWorkflow);
  }, [currentTask]);

  const handleRunTaskNow = useCallback(async () => {
    if (!currentTask) {
      return;
    }
    if (hasFormChanges) {
      toast.error(t('taskManagement.messages.saveBeforeRun'));
      return;
    }

    try {
      const result = await runTaskMutation.mutateAsync({
        taskId: currentTask.id,
        triggerSource: 'manual',
      });
      toast.success(t('taskManagement.messages.taskRunStarted'));
      setSelectedRunId(result.runId);
      await refetchRuns();
    } catch (err) {
      toast.error(t('taskManagement.messages.taskRunFailed'));
      console.error('Failed to run task:', err);
    }
  }, [currentTask, hasFormChanges, refetchRuns, runTaskMutation, t, toast]);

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
          emailTriggers,
          onAddWebhookTrigger: handleAddWebhookTrigger,
          onUpdateWebhookTrigger: handleUpdateWebhookTrigger,
          onRemoveWebhookTrigger: handleRemoveWebhookTrigger,
          onAddEmailTrigger: handleAddEmailTrigger,
          onUpdateEmailTrigger: handleUpdateEmailTrigger,
          onRemoveEmailTrigger: handleRemoveEmailTrigger,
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
      emailTriggers,
      handleAddWebhookTrigger,
      handleUpdateWebhookTrigger,
      handleRemoveWebhookTrigger,
      handleAddEmailTrigger,
      handleUpdateEmailTrigger,
      handleRemoveEmailTrigger,
      workflowForm,
      setWorkflowForm,
      handleRunTaskNow,
      currentTask,
      hasFormChanges,
      isRunningTask,
      runs,
      runsLoading,
      refetchRuns,
      handleCancelRun,
      canCancelRun,
      isCancellingRun,
      selectedRunId,
      setSelectedRunId,
    ]
  );

  const currentTaskDescription = currentTask?.description?.trim();
  const currentTaskManagedLabel = buildManagedTaskLabel(getManagedTaskSource(currentTask));
  const detailSubtitle = currentTask
    ? currentTaskManagedLabel || currentTaskDescription || formatStatus(currentTask.status)
    : t('taskManagement.noTasks');
  const detailSubtitleClassName = currentTaskDescription
    ? 'text-slate-400 line-clamp-2'
    : 'text-slate-400';

  const detailActions: ActionConfig[] = currentTask
    ? [
        {
          id: 'launch-task',
          label: 'Launch',
          icon: <PlayCircle size={14} />,
          variant: 'primary',
          onClick: () => {
            void handleRunTaskNow();
          },
          disabled: hasFormChanges || isRunningTask,
          loading: isRunningTask,
          tooltip: hasFormChanges ? 'Save changes before launching.' : undefined,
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
          disabled: isManagedTaskSelected,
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
          disabled: !hasFormChanges || isSavingAll || isManagedTaskSelected,
        },
        {
          id: 'save-task',
          label: t('common.action.saveChanges'),
          icon: <Save size={14} />,
          variant: 'primary',
          onClick: handleSaveAll,
          disabled: !hasFormChanges || isManagedTaskSelected,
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
          title={stripImportedPrefix(currentTask?.name) || t('taskManagement.selectTask')}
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
