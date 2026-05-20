import analyticsService from '@/analytics';
import { AnchoredLauncherMenu, LauncherMenuItem } from '@/components/AnchoredLauncherMenu';
import { RemoteWorkspaceDeviceSelector } from '@/components/aglit/RemoteWorkspaceDeviceSelector';
import { WorkspaceSelector } from '@/components/aglit/WorkspaceSelector';
import {
  isDefaultWorkspace,
  normalizePrimaryAssistantAgentId,
  resolveWorkspaceCanonicalId,
  resolveWorkspaceReferenceId,
} from '@/components/aglit/aglitWorkspaceModel';
import { ChatDialog } from '@/components/chat/dialog/ChatDialog';
import { HomePersonalizationPanel } from '@/components/chat/dialog/HomePersonalizationPanel';
import { ROOT_AGENT_ID } from '@/components/chat/dialog/types';
import type { ChatDialogWorkspaceBrandingScope, ChatUIMode } from '@/components/chat/dialog/types';
import { HomeAgentCard } from '@/components/home/HomeAgentCard';
import { HomeTaskSettingsDialog } from '@/components/home/HomeTaskSettingsDialog';
import { SecureImage } from '@/components/shared/SecureMedia';
import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { matchRemoteRoute } from '@/config/remote-route-paths';
import { useActiveSessionsStream } from '@/hooks/useActiveSessionsStream';
import { useHomePersonalization } from '@/hooks/useHomePersonalization';
import {
  type Task as UITask,
  useDeleteTask,
  useRunTask,
  useTasks,
  useUpdateTask,
} from '@/hooks/useTasks';
import { useToast } from '@/hooks/useToast';
import { executeTool } from '@/hooks/useToolsAPI';
import { useWorkspace } from '@/hooks/useWorkspace';
import { useWorkspaceBranding, useWorkspaceThemeStyle } from '@/hooks/useWorkspaceBranding';
import { useTypedTranslation } from '@/i18n';
import type { Agent } from '@/stores/agentStore';
import { useAgentStore } from '@/stores/agentStore';
import { useProviderSettingsStore } from '@/stores/providerSettingsStore';
import { useRemoteBootstrapStore } from '@/stores/remoteBootstrapStore';
import { useRemoteResolvedContextStore } from '@/stores/remoteResolvedContextStore';
import { useRemoteRouteStore } from '@/stores/remoteRouteStore';
import { useRemoteScopeStore } from '@/stores/remoteScopeStore';
import { useSettingsStore } from '@/stores/settingsStore';
import type { ApiAgent } from '@/types/api';
import {
  createReferencesBySlug,
  matchesWorkspace,
  matchesWorkspaceAgent,
  resolveManagedAgentSource,
  resolveManagedTaskSource,
} from '@/utils/aglitWorkspace';
import { scheduleForegroundResume } from '@/utils/foregroundResume';
import { usePerformanceMonitor } from '@/utils/performanceMonitor';
import { fetchProviderSettings } from '@/utils/providerSettings';
import { ROOT_AGENT_CONTEXT_IDS, resolveRootAgentContext } from '@/utils/rootAgentContext';
import { useWhyDidYouUpdate } from '@/utils/useWhyDidYouUpdate';

import {
  type CSSProperties,
  type RefObject,
  type WheelEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { normalizeExamplePhrase } from '@aglit-ai/types';
import type {
  AgentExamplePhrase,
  EmailTrigger,
  Provider,
  RootAgentContextId,
  SessionConversation,
  TaskTrigger,
  TimeBasedTrigger,
} from '@aglit-ai/types';
import {
  Bot,
  CalendarClock,
  ChevronRight,
  Globe,
  MoreHorizontal,
  Pause,
  PlayCircle,
  Plus,
  Settings2,
  Smartphone,
  Sparkles,
  Trash2,
  Wrench,
} from 'lucide-react';

import { runtimeAPI } from '../api/runtime-api';
import { ensurePersonalizationRefreshTask } from '../personalization/personalization-tasks';
import { usePageStore } from '../stores/pageStore';
import { useSessionHistoryStore } from '../stores/sessionHistoryStore';
import {
  getChatLaunchError,
  getChatLaunchSessionId,
  resolveLatestChatSessionId,
} from '../utils/chatLaunchResult';
import {
  isRemoteScopedLocation,
  navigateToRemoteScopedChatSession,
} from '../utils/remoteScopedNavigation';
import { markOptimisticRemoteSessionActive } from '../utils/sessionStreaming';
import { getTaskRunSessionIdFromRunResponse } from '../utils/taskRunSession';

type AgentConfig = Agent | ApiAgent;

type WorkspaceDashboardAgent = Pick<
  Agent,
  'id' | 'name' | 'description' | 'shortDescription' | 'examplePhrases' | 'categories'
>;

const AGLIT_ASSISTANT_ID = ROOT_AGENT_ID;

const hasImportedPrefix = (name: string | undefined): boolean =>
  /^\[imported\]\s*/i.test((name || '').trim());

const stripImportedPrefix = (name: string | undefined): string =>
  (name || '')
    .trim()
    .replace(/^\[imported\]\s*/i, '')
    .trim();

const matchesPrimaryAssistantAgentId = (
  expectedAgentId: string,
  agent: Pick<WorkspaceDashboardAgent, 'id'>
): boolean => {
  const normalizedExpected = normalizePrimaryAssistantAgentId(expectedAgentId)?.toLowerCase();
  if (!normalizedExpected) {
    return false;
  }

  const normalizedAgentId = normalizePrimaryAssistantAgentId(agent.id)?.toLowerCase();
  return normalizedAgentId === normalizedExpected;
};

const isSystemAgent = (agent: { id?: string; categories?: string[] | null | undefined }): boolean =>
  agent.id === ROOT_AGENT_ID || (agent.categories ?? []).some(category => category === 'System');

const isPageActiveForPolling = (): boolean => {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return true;
  }
  return document.visibilityState === 'visible' && window.document.hasFocus();
};

const isElectronDesktopShell = (): boolean =>
  typeof window !== 'undefined' && Boolean((window as { electronAPI?: unknown }).electronAPI);

const hasTaskCategory = (task: Record<string, unknown>, category: string): boolean =>
  Array.isArray(task.categories) &&
  task.categories.some(
    value => typeof value === 'string' && value.trim().toLowerCase() === category
  );

const isHomeTaskVisible = (task: Record<string, unknown>): boolean => {
  const source = typeof task.source === 'string' ? task.source.trim().toLowerCase() : '';
  return source !== 'personalization' && !hasTaskCategory(task, 'personalization');
};

const WEEKDAY_LABELS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

const formatTimeOfDay = (
  timeOfDay: string | undefined,
  options?: { omitZeroMinutes?: boolean }
): string => {
  if (!timeOfDay || !/^\d{2}:\d{2}$/.test(timeOfDay)) {
    return 'scheduled time';
  }
  const [hoursText, minutesText] = timeOfDay.split(':');
  const hours = Number.parseInt(hoursText, 10);
  const minutes = Number.parseInt(minutesText, 10);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) {
    return timeOfDay;
  }

  const value = new Date();
  value.setHours(hours, minutes, 0, 0);
  return new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    ...(options?.omitZeroMinutes && minutes === 0 ? {} : { minute: '2-digit' }),
  }).format(value);
};

const formatDateLabel = (dateText: string | undefined): string | null => {
  if (!dateText) {
    return null;
  }
  const date = new Date(`${dateText}T00:00:00`);
  if (Number.isNaN(date.getTime())) {
    return dateText;
  }
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
  }).format(date);
};

const isTimeTrigger = (trigger: TaskTrigger): trigger is TimeBasedTrigger =>
  trigger.type === 'time';

const formatTimeTriggerSummary = (trigger: TimeBasedTrigger): string => {
  const timeLabel = formatTimeOfDay(trigger.timeOfDay, { omitZeroMinutes: true });
  const catchUpLabel = trigger.runOnNextAvailability === true ? ' + catch up on wake' : '';

  switch (trigger.frequency) {
    case 'once': {
      const dateLabel = formatDateLabel(trigger.startDate);
      return dateLabel
        ? `Runs once on ${dateLabel} at ${timeLabel}${catchUpLabel}.`
        : `Runs once at ${timeLabel}${catchUpLabel}.`;
    }
    case 'hourly':
      return `Runs hourly${catchUpLabel}.`;
    case 'daily':
      return `Runs daily at ${timeLabel}${catchUpLabel}.`;
    case 'weekly': {
      const dayLabel =
        Array.isArray(trigger.daysOfWeek) && trigger.daysOfWeek.length > 0
          ? trigger.daysOfWeek
              .filter(day => Number.isInteger(day) && day >= 0 && day <= 6)
              .map(day => WEEKDAY_LABELS[day as keyof typeof WEEKDAY_LABELS])
              .join(', ')
          : 'weekly';
      return dayLabel === 'weekly'
        ? `Runs weekly at ${timeLabel}${catchUpLabel}.`
        : `Runs at ${timeLabel} on ${dayLabel}${catchUpLabel}.`;
    }
    case 'monthly':
      return `Runs monthly at ${timeLabel}${catchUpLabel}.`;
    case 'custom':
      return trigger.cronExpression?.trim()
        ? `Runs on cron ${trigger.cronExpression.trim()}${catchUpLabel}.`
        : `Runs on a custom schedule${catchUpLabel}.`;
    default:
      return `Runs on a schedule${catchUpLabel}.`;
  }
};

const readFirstTriggerValue = (...values: unknown[]): string | null => {
  for (const value of values) {
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
    if (Array.isArray(value)) {
      const match = value.find(entry => typeof entry === 'string' && entry.trim().length > 0);
      if (typeof match === 'string') {
        return match.trim();
      }
    }
  }
  return null;
};

const formatEmailTriggerSummary = (trigger: EmailTrigger): string => {
  const routedMailbox = readFirstTriggerValue(
    trigger.mailbox,
    trigger.to,
    trigger.allowedToEmailPatterns
  );
  if (routedMailbox) {
    return `Runs when you email ${routedMailbox}.`;
  }
  const sender = readFirstTriggerValue(trigger.from, trigger.allowedFromEmailPatterns);
  if (sender) {
    return `Runs when ${sender} emails you.`;
  }
  if (typeof trigger.subjectIncludes === 'string' && trigger.subjectIncludes.trim().length > 0) {
    return `Runs when an email subject includes "${trigger.subjectIncludes.trim()}".`;
  }
  if (typeof trigger.query === 'string' && trigger.query.trim().length > 0) {
    return 'Runs when an email matches its query.';
  }
  return 'Runs when an email arrives.';
};

const formatTaskTriggerSummary = (task: Record<string, unknown>): string | null => {
  const triggers = Array.isArray(task.trigger) ? (task.trigger as TaskTrigger[]) : [];
  if (triggers.length === 0) {
    return 'Runs when you click this card.';
  }

  const emailTrigger = triggers.find(
    (trigger): trigger is EmailTrigger => trigger?.type === 'email'
  );
  if (emailTrigger) {
    return formatEmailTriggerSummary(emailTrigger);
  }

  const timeTrigger = triggers.find(isTimeTrigger);
  if (timeTrigger) {
    return formatTimeTriggerSummary(timeTrigger);
  }

  const webhookTrigger = triggers.find(
    trigger =>
      trigger?.type === 'webhook' &&
      typeof (trigger as { eventType?: unknown }).eventType === 'string' &&
      ((trigger as { eventType: string }).eventType || '').trim().length > 0
  ) as { eventType: string } | undefined;
  if (webhookTrigger) {
    return `Runs when ${webhookTrigger.eventType.trim()} fires.`;
  }

  return 'Runs when you click this card.';
};

const readTaskPreviewString = (
  record: Record<string, unknown> | null | undefined,
  key: string
): string | undefined =>
  record && typeof record[key] === 'string' && (record[key] as string).trim().length > 0
    ? ((record[key] as string).trim() as string)
    : undefined;

const extractTaskPreviewMetadata = (
  task: Record<string, unknown>
): { title?: string; subtitle?: string; imageUrl?: string } => {
  const topLevelPreview =
    task.preview && typeof task.preview === 'object'
      ? (task.preview as Record<string, unknown>)
      : null;
  const sequence =
    task.sequence && typeof task.sequence === 'object'
      ? (task.sequence as Record<string, unknown>)
      : null;
  const tool =
    sequence?.tool && typeof sequence.tool === 'object'
      ? (sequence.tool as Record<string, unknown>)
      : null;
  const config =
    tool?.config && typeof tool.config === 'object'
      ? (tool.config as Record<string, unknown>)
      : null;
  const metadata =
    config?.metadata && typeof config.metadata === 'object'
      ? (config.metadata as Record<string, unknown>)
      : null;
  const preview =
    topLevelPreview ??
    (metadata?.uiPreview && typeof metadata.uiPreview === 'object'
      ? (metadata.uiPreview as Record<string, unknown>)
      : null);

  return {
    title: readTaskPreviewString(preview, 'title'),
    subtitle:
      readTaskPreviewString(preview, 'subtitle') || readTaskPreviewString(preview, 'source'),
    imageUrl: readTaskPreviewString(preview, 'imageUrl'),
  };
};

type HomeTaskCardProps = {
  task: UITask | null;
  taskId: string;
  taskName: string;
  taskSubtitle: string;
  triggerSummary: string | null;
  previewImageUrl: string | null;
  isRunning: boolean;
  isMutatingTask: boolean;
  launchLabel: string;
  launchTitle: string;
  onLaunchTask: (taskId: string, taskName: string) => void;
  onOpenTaskSettings: (taskId: string) => void;
  onToggleTaskStatus: (taskId: string, nextStatus: 'active' | 'paused', taskName: string) => void;
  onDeleteTask: (taskId: string, taskName: string) => void;
};

function HomeTaskCard({
  task,
  taskId,
  taskName,
  taskSubtitle,
  triggerSummary,
  previewImageUrl,
  isRunning,
  isMutatingTask,
  launchLabel,
  launchTitle,
  onLaunchTask,
  onOpenTaskSettings,
  onToggleTaskStatus,
  onDeleteTask,
}: HomeTaskCardProps) {
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const canManageTask = task !== null;
  const effectiveTaskStatus = task?.status ?? 'active';
  const canActivateTask = effectiveTaskStatus !== 'active';
  const accentIconStyle = useMemo(
    () =>
      ({
        borderColor: 'rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.34)',
        background:
          'linear-gradient(135deg, rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.18), rgb(var(--aglit-theme-secondary-rgb, 59 130 246) / 0.08))',
        color: 'rgb(var(--aglit-theme-primary-rgb, 224 242 254) / 0.94)',
      }) as CSSProperties,
    []
  );

  return (
    <article className="aglit-accent-card group relative w-[15rem] shrink-0 rounded-lg border bg-slate-950/70 transition hover:bg-slate-900/80 sm:w-[16rem]">
      {canManageTask ? (
        <div
          className="absolute right-1.5 top-1.5 z-10"
          onClick={event => event.stopPropagation()}
          onMouseDown={event => event.stopPropagation()}
        >
          <button
            ref={menuButtonRef}
            type="button"
            aria-label={`Open actions for ${taskName}`}
            onClick={event => {
              event.stopPropagation();
              setMenuOpen(open => !open);
            }}
            className="inline-flex h-6 w-6 items-center justify-center bg-transparent p-0 text-slate-500 opacity-0 transition hover:text-slate-100 group-hover:opacity-100 group-focus-within:opacity-100"
          >
            <MoreHorizontal className="h-4 w-4" />
          </button>
        </div>
      ) : null}

      <button
        type="button"
        onClick={() => onLaunchTask(taskId, taskName)}
        disabled={isRunning || isMutatingTask}
        className="flex min-h-[4.25rem] w-full items-center gap-2 px-2 py-2 pr-8 text-left disabled:cursor-not-allowed disabled:opacity-60 sm:min-h-[4.5rem] sm:px-2.5"
        aria-label={launchLabel}
        title={launchTitle}
      >
        <span
          aria-hidden="true"
          className="inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md border sm:h-6 sm:w-6"
          style={accentIconStyle}
        >
          <PlayCircle size={12} />
        </span>
        {previewImageUrl ? (
          <SecureImage
            src={previewImageUrl}
            alt=""
            className="h-8 w-12 shrink-0 rounded object-cover"
          />
        ) : null}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-xs text-slate-200" title={taskName}>
            {taskName}
          </span>
          {taskSubtitle ? (
            <span className="line-clamp-1 text-[11px] text-slate-400" title={taskSubtitle}>
              {taskSubtitle}
            </span>
          ) : null}
          {triggerSummary ? (
            <span
              className="aglit-accent-text mt-0.5 truncate text-[10px] opacity-80"
              title={triggerSummary}
            >
              {triggerSummary}
            </span>
          ) : null}
        </span>
      </button>

      {task ? (
        <AnchoredLauncherMenu
          isOpen={menuOpen}
          onClose={() => setMenuOpen(false)}
          anchorRef={menuButtonRef}
          side="bottom"
          align="end"
          widthClassName="w-[240px]"
        >
          <div className="pb-1">
            <div className="px-1">
              <LauncherMenuItem
                icon={<Settings2 className="h-[11px] w-[11px]" />}
                label="Details"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenTaskSettings(task.id);
                }}
              />
              <LauncherMenuItem
                icon={
                  canActivateTask ? (
                    <PlayCircle className="h-[11px] w-[11px]" />
                  ) : (
                    <Pause className="h-[11px] w-[11px]" />
                  )
                }
                label={canActivateTask ? 'Activate task' : 'Pause task'}
                onClick={() => {
                  setMenuOpen(false);
                  onToggleTaskStatus(task.id, canActivateTask ? 'active' : 'paused', taskName);
                }}
              />
              {task.isSystemTask === true ? null : (
                <LauncherMenuItem
                  icon={<Trash2 className="h-[11px] w-[11px]" />}
                  label="Delete task"
                  onClick={() => {
                    setMenuOpen(false);
                    onDeleteTask(task.id, taskName);
                  }}
                />
              )}
            </div>
          </div>
        </AnchoredLauncherMenu>
      ) : null}
    </article>
  );
}

interface DashboardPageProps {
  onNavigateToAgents?: () => void;
}

type LaunchOptions = {
  examplePhraseTagFilter?: string | string[] | null;
};

export function DashboardPage({ onNavigateToAgents }: DashboardPageProps) {
  const { t } = useTypedTranslation();
  usePerformanceMonitor('DashboardPage');
  useWhyDidYouUpdate('DashboardPage', { onNavigateToAgents });
  const toast = useToast();
  useActiveSessionsStream(!isRemoteScopedLocation());

  const agentBuilderDefaultPhrase = useMemo(() => {
    const context = resolveRootAgentContext(ROOT_AGENT_CONTEXT_IDS.agentBuilder);
    return context.defaultInitialMessage || t('home.builderFallback.agent');
  }, [t]);
  const taskBuilderDefaultPhrase = useMemo(() => {
    const context = resolveRootAgentContext(ROOT_AGENT_CONTEXT_IDS.taskBuilder);
    return context.defaultInitialMessage || t('home.builderFallback.task');
  }, [t]);
  const toolBuilderDefaultPhrase = useMemo(() => {
    const context = resolveRootAgentContext(ROOT_AGENT_CONTEXT_IDS.toolBuilder);
    return context.defaultInitialMessage || t('home.builderFallback.tool');
  }, [t]);
  const agents = useAgentStore(state => state.agents);
  const refreshAgents = useAgentStore(state => state.refreshAgents);
  const developerModeEnabled = useProviderSettingsStore(state => state.developerModeEnabled);
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const loadRecentConversations = useSessionHistoryStore(state => state.loadRecentConversations);
  const remoteHeaderDevices = useRemoteBootstrapStore(state => state.remoteHeaderDevices);
  const remoteHeaderSelectedDeviceId = useRemoteBootstrapStore(
    state => state.remoteHeaderSelectedDeviceId
  );
  const onSelectRemoteHeaderDevice = useRemoteBootstrapStore(
    state => state.onSelectRemoteHeaderDevice
  );
  const onDeleteRemoteHeaderDevice = useRemoteBootstrapStore(
    state => state.onDeleteRemoteHeaderDevice
  );
  const onSelectRemoteHeaderWorkspace = useRemoteBootstrapStore(
    state => state.onSelectRemoteHeaderWorkspace
  );
  const remoteScopeWorkspaceId = useRemoteScopeStore(state => state.workspaceId);
  const routeWorkspaceId = useRemoteRouteStore(state => state.workspaceId);
  const remoteResolvedContext = useRemoteResolvedContextStore(state => state.activeContext);
  const forcedReferenceId = useMemo(() => {
    const activeWorkspaceId = remoteScopeWorkspaceId?.trim();
    const routedWorkspaceId = routeWorkspaceId?.trim();
    return activeWorkspaceId || routedWorkspaceId || null;
  }, [remoteScopeWorkspaceId, routeWorkspaceId]);
  const isScopedRemoteWorkspace = forcedReferenceId !== null;
  const hideRemoteHomeExtras = isRemoteScopedLocation();
  const {
    canShowWorkspaceSelector,
    references: availableWorkspaceReferences,
    refreshing: refreshingWorkspaces,
    refreshWorkspaces,
    workspaces,
    selectedWorkspace,
    setSelectedWorkspaceId,
  } = useWorkspace({ forcedReferenceId });
  const remoteHeaderWorkspaces = useMemo(
    () =>
      isRemoteScopedLocation()
        ? workspaces.filter(
            workspace =>
              !isDefaultWorkspace(workspace) &&
              workspace.slug?.trim().toLowerCase() !== 'default-workspace'
          )
        : workspaces,
    [workspaces]
  );
  const hasRoutedWorkspaceScope = Boolean(
    (routeWorkspaceId && routeWorkspaceId.trim().length > 0) ||
      (remoteScopeWorkspaceId && remoteScopeWorkspaceId.trim().length > 0) ||
      (forcedReferenceId && forcedReferenceId.trim().length > 0)
  );
  const selectedRemoteHeaderWorkspaceId = useMemo(() => {
    const matchingWorkspace = remoteHeaderWorkspaces.find(
      workspace => workspace.id === selectedWorkspace.id
    );
    return matchingWorkspace?.id ?? remoteHeaderWorkspaces[0]?.id ?? selectedWorkspace.id;
  }, [remoteHeaderWorkspaces, selectedWorkspace.id]);
  const isDefaultSelectedWorkspace = isDefaultWorkspace(selectedWorkspace);
  const canonicalSelectedWorkspaceId = isDefaultSelectedWorkspace
    ? null
    : resolveWorkspaceCanonicalId(selectedWorkspace);
  const selectedWorkspaceTaskScopeId = isDefaultSelectedWorkspace
    ? null
    : canonicalSelectedWorkspaceId;
  const shouldLoadTasks = !isDefaultSelectedWorkspace || !isRemoteScopedLocation();
  const { data: tasks = [] } = useTasks({
    enabled: shouldLoadTasks,
    workspaceId: selectedWorkspaceTaskScopeId,
  });
  const referencesBySlug = useMemo(
    () => createReferencesBySlug(availableWorkspaceReferences),
    [availableWorkspaceReferences]
  );
  const runTaskMutation = useRunTask();
  const updateTaskMutation = useUpdateTask();
  const deleteTaskMutation = useDeleteTask();
  const [activeTaskSettingsTaskId, setActiveTaskSettingsTaskId] = useState<string | null>(null);
  const sessionApiConfig = useMemo(() => {
    if (!forcedReferenceId) {
      return undefined;
    }
    return {
      buildInitSessionPath: (targetAgentId: string | null | undefined) =>
        targetAgentId ? '/chats/init' : null,
      buildStopChatPath: (sessionId: string, _agentId: string) =>
        `/chats/${encodeURIComponent(sessionId)}/stop`,
    };
  }, [forcedReferenceId]);
  const setCurrentAgent = useAgentStore(state => state.setCurrentAgent);
  const openSettings = useSettingsStore(state => state.openSettings);
  const [_remoteConfigStatus, setRemoteConfigStatus] = useState<Record<string, boolean>>({});
  const fetchPreferredProvider = useCallback(async (): Promise<{
    provider: Provider;
    model?: string;
  }> => {
    if (isScopedRemoteWorkspace) {
      return {
        provider: preferredProviderRef.current,
        model: preferredModelRef.current,
      };
    }

    try {
      const { chatProvider: provider, chatModel: model } = await fetchProviderSettings();
      const safeModel = model ?? undefined;

      if (preferredProviderRef.current !== provider) {
        preferredProviderRef.current = provider;
        setSessionProvider(provider);
      }

      if (preferredModelRef.current !== safeModel) {
        preferredModelRef.current = safeModel;
        setSessionModel(safeModel);
      }

      return { provider, model: safeModel };
    } catch (error) {
      console.error('❌ [DashboardPage] Failed to resolve preferred provider:', error);
      return {
        provider: preferredProviderRef.current,
        model: preferredModelRef.current,
      };
    }
  }, [isScopedRemoteWorkspace]);
  const [showChatDialog, setShowChatDialog] = useState(false);
  const [sessionAgentId, setSessionAgentId] = useState('');
  const [, setSessionProvider] = useState<Provider>('codex');
  const [, setSessionModel] = useState<string | undefined>(undefined);
  const preferredProviderRef = useRef<Provider>('codex');
  const preferredModelRef = useRef<string | undefined>(undefined);
  const [sessionInitialMessage, setSessionInitialMessage] = useState('');
  const [sessionAutoLaunch, setSessionAutoLaunch] = useState(false);
  const [sessionMode, setSessionMode] = useState<ChatUIMode>('text');
  const [sessionOpenInApp, setSessionOpenInApp] = useState(false);
  const [chatDialogKey, setChatDialogKey] = useState(0);
  const [sessionInitialSession, setSessionInitialSession] = useState<SessionConversation | null>(
    null
  );
  const [sessionContext, setSessionContext] = useState<string | null>(null);
  const [sessionExampleTagFilter, setSessionExampleTagFilter] = useState<string | string[] | null>(
    null
  );
  const [runningTaskId, setRunningTaskId] = useState<string | null>(null);
  const [taskStatusOverrides, setTaskStatusOverrides] = useState<
    Record<string, 'active' | 'paused'>
  >({});
  const preferredUIMode = useProviderSettingsStore(state => state.preferredUIMode);
  const canUseWindowedOverlay = useMemo(() => {
    if (typeof window === 'undefined') {
      return false;
    }
    return Boolean((window as any).electronAPI?.avatarMode?.enable);
  }, []);

  const primaryAssistantId = useMemo(() => {
    const normalizedPrimaryAssistantId = normalizePrimaryAssistantAgentId(
      selectedWorkspace.primaryAssistantAgentId
    );
    const resolvedRemotePrimaryAssistantId = normalizePrimaryAssistantAgentId(
      remoteResolvedContext?.resolvedAgentId
    );
    if (!isDefaultSelectedWorkspace) {
      return normalizedPrimaryAssistantId || resolvedRemotePrimaryAssistantId || ROOT_AGENT_ID;
    }
    if (isRemoteScopedLocation()) {
      return normalizedPrimaryAssistantId || resolvedRemotePrimaryAssistantId || ROOT_AGENT_ID;
    }
    return normalizedPrimaryAssistantId || ROOT_AGENT_ID;
  }, [isDefaultSelectedWorkspace, remoteResolvedContext?.resolvedAgentId, selectedWorkspace]);
  const personalizationReferenceId = isDefaultSelectedWorkspace ? null : selectedWorkspace.id;
  const personalizationAgentId = primaryAssistantId || ROOT_AGENT_ID;
  const personalizationEnabled = !isRemoteScopedLocation() && isDefaultSelectedWorkspace;
  const { personalization: homePersonalization, setPersonalization: setHomePersonalization } =
    useHomePersonalization(personalizationReferenceId, {
      enabled: personalizationEnabled,
    });
  const theme = isDefaultSelectedWorkspace ? homePersonalization?.theme : undefined;
  const workspaceBranding = useWorkspaceBranding(selectedWorkspace);
  const workspaceThemeStyle = useWorkspaceThemeStyle(selectedWorkspace);
  const pageSurfaceStyle = useMemo<CSSProperties | undefined>(() => {
    const baseFontFamily = workspaceBranding.fontFamily || theme?.bodyFontFamily;
    const workspaceBackgroundLayer = workspaceBranding.backgroundLayer;
    if (!baseFontFamily && !workspaceBackgroundLayer) {
      return undefined;
    }
    return {
      ...(baseFontFamily ? { fontFamily: baseFontFamily } : {}),
      ...(workspaceBackgroundLayer
        ? {
            backgroundImage: workspaceBackgroundLayer,
            backgroundAttachment: 'fixed',
            backgroundPosition: 'center',
            backgroundSize: 'cover',
          }
        : {}),
    };
  }, [theme?.bodyFontFamily, workspaceBranding.backgroundLayer, workspaceBranding.fontFamily]);

  const scopedAgents = useMemo(() => {
    const scopedWorkspaceAgents = agents.filter(agent =>
      matchesWorkspaceAgent(agent, selectedWorkspace, {
        referencesBySlug,
      })
    );
    const managedNonLegacyNames = new Set(
      scopedWorkspaceAgents
        .filter(agent => {
          const managedResourceId = resolveManagedAgentSource(agent, {
            referencesBySlug,
          })?.resourceId?.trim();
          return Boolean(managedResourceId) && !hasImportedPrefix(agent.name);
        })
        .map(agent => stripImportedPrefix(agent.name).toLowerCase())
    );

    return scopedWorkspaceAgents.filter(agent => {
      const importSourceUrl =
        typeof (agent as { importSource?: { sourceUrl?: string } }).importSource?.sourceUrl ===
        'string'
          ? (agent as { importSource?: { sourceUrl?: string } }).importSource?.sourceUrl?.trim() ||
            ''
          : '';
      const isLegacyPackageImported =
        hasImportedPrefix(agent.name) && /^package:@aglit-ai\/[a-z0-9-_.]+$/i.test(importSourceUrl);
      if (!isLegacyPackageImported) {
        return true;
      }
      const normalizedName = stripImportedPrefix(agent.name).toLowerCase();
      return !managedNonLegacyNames.has(normalizedName);
    });
  }, [agents, referencesBySlug, selectedWorkspace]);

  const scopedTasks = useMemo(
    () =>
      tasks
        .filter(task => {
          if (!isDefaultSelectedWorkspace) {
            return true;
          }
          return matchesWorkspace(resolveManagedTaskSource(task), selectedWorkspace);
        })
        .filter(task => isHomeTaskVisible(task as Record<string, unknown>)),
    [isDefaultSelectedWorkspace, selectedWorkspace, tasks]
  );
  const missingWorkspaceAgentsRefreshRef = useRef<string | null>(null);

  useEffect(() => {
    if (isDefaultSelectedWorkspace) {
      missingWorkspaceAgentsRefreshRef.current = null;
      return;
    }
    if (scopedAgents.length > 0) {
      missingWorkspaceAgentsRefreshRef.current = null;
      return;
    }
    if (missingWorkspaceAgentsRefreshRef.current === selectedWorkspace.id) {
      return;
    }
    missingWorkspaceAgentsRefreshRef.current = selectedWorkspace.id;
    void refreshAgents().catch(error => {
      console.warn('[DashboardPage] Failed to refresh missing workspace agents:', error);
    });
  }, [isDefaultSelectedWorkspace, refreshAgents, scopedAgents.length, selectedWorkspace.id]);

  useEffect(() => {
    if (isRemoteScopedLocation() || !isDefaultSelectedWorkspace) {
      return;
    }
    void ensurePersonalizationRefreshTask({ agentId: ROOT_AGENT_ID }).catch(error => {
      console.error('[DashboardPage] Failed to ensure personalization refresh task:', error);
    });
  }, [isDefaultSelectedWorkspace]);

  const handleWorkspaceChange = useCallback(
    (workspaceId: string) => {
      setSelectedWorkspaceId(workspaceId);
    },
    [setSelectedWorkspaceId]
  );

  const applyRootAgentContext = useCallback(
    (
      contextId?: RootAgentContextId | null,
      fallbackMessage?: string,
      additionalContext?: string | null
    ) => {
      const { examplePhraseTagFilter, defaultInitialMessage } = resolveRootAgentContext(
        contextId ?? null,
        additionalContext ?? null
      );
      setSessionExampleTagFilter(examplePhraseTagFilter ?? null);
      return defaultInitialMessage ?? fallbackMessage ?? '';
    },
    []
  );

  const enableWindowedOverlay = useCallback(
    (
      agentId: string,
      sessionId: string | null,
      mode: ChatUIMode,
      options?: {
        agentName?: string;
        introductionPhrases?: string[];
        examplePhraseTagFilter?: string | string[] | null;
        sessionContext?: string | null;
        skipMinimize?: boolean;
        agentConfig?: AgentConfig;
      }
    ) => {
      const electronAPI = (
        window as {
          electronAPI?: {
            avatarMode?: {
              enable: (
                agent: string,
                session: string | null,
                mode: ChatUIMode,
                options?: {
                  agentName?: string;
                  introductionPhrases?: string[];
                  examplePhrases?: string[];
                  examplePhraseTagFilter?: string | string[];
                  sessionContext?: string | null;
                  skipMinimize?: boolean;
                  agentConfig?: AgentConfig;
                }
              ) => Promise<{ success: boolean }>;
            };
          };
        }
      ).electronAPI;
      if (!electronAPI?.avatarMode?.enable) {
        return false;
      }
      void electronAPI.avatarMode.enable(agentId, sessionId, mode, {
        agentName: options?.agentName,
        introductionPhrases: options?.introductionPhrases,
        examplePhraseTagFilter: options?.examplePhraseTagFilter ?? undefined,
        sessionContext: options?.sessionContext ?? null,
        skipMinimize: options?.skipMinimize,
        agentConfig: options?.agentConfig,
      });
      return true;
    },
    []
  );

  const openRootContextDialog = useCallback(
    (contextId: RootAgentContextId, fallbackMessage: string) => {
      const contextPayload = resolveRootAgentContext(contextId, fallbackMessage);
      const opened = enableWindowedOverlay(AGLIT_ASSISTANT_ID, null, 'text', {
        examplePhraseTagFilter: contextPayload.examplePhraseTagFilter,
        sessionContext: contextPayload.sessionContext,
        skipMinimize: true,
      });
      if (opened) {
        return;
      }

      const initialMessage = applyRootAgentContext(
        contextId,
        fallbackMessage,
        contextPayload.sessionContext
      );
      setSessionAgentId(AGLIT_ASSISTANT_ID);
      setSessionInitialSession(null);
      setSessionInitialMessage(initialMessage);
      setSessionAutoLaunch(Boolean(initialMessage));
      setSessionMode('text');
      setSessionContext(contextPayload.sessionContext ?? null);
      setChatDialogKey(prev => prev + 1);
      setShowChatDialog(true);
    },
    [AGLIT_ASSISTANT_ID, applyRootAgentContext, enableWindowedOverlay]
  );

  const openBuildAgentDialog = useCallback(() => {
    openRootContextDialog(ROOT_AGENT_CONTEXT_IDS.agentBuilder, agentBuilderDefaultPhrase);
  }, [agentBuilderDefaultPhrase, openRootContextDialog]);

  const openBuildTaskDialog = useCallback(() => {
    openRootContextDialog(ROOT_AGENT_CONTEXT_IDS.taskBuilder, taskBuilderDefaultPhrase);
  }, [openRootContextDialog, taskBuilderDefaultPhrase]);

  const openBuildToolDialog = useCallback(() => {
    openRootContextDialog(ROOT_AGENT_CONTEXT_IDS.toolBuilder, toolBuilderDefaultPhrase);
  }, [openRootContextDialog, toolBuilderDefaultPhrase]);

  // Check remote configuration status for all agents using individual status endpoints
  // Use deferred execution to not block initial render
  useEffect(() => {
    if (isScopedRemoteWorkspace || agents.length === 0) return;

    let remoteStatusCheckInFlight = false;
    let lastDeferredCheckAt = 0;
    let pendingResumeCheck: ReturnType<typeof scheduleForegroundResume> | null = null;

    // Use setTimeout to defer the status checks after the initial render
    const deferredCheck = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      if (!isPageActiveForPolling()) {
        return;
      }
      const now = Date.now();
      if (remoteStatusCheckInFlight || now - lastDeferredCheckAt < 2000) {
        return;
      }
      lastDeferredCheckAt = now;

      const checkRemoteStatus = async () => {
        remoteStatusCheckInFlight = true;
        try {
          const result = await executeTool({
            toolName: 'p1_agent',
            args: { action: 'statuses' },
            x_aglit_ai_tool_reason: 'UI: Load agent statuses',
          });
          if (!result.success || !result.data) {
            throw new Error(result.error || 'Failed to load agent statuses');
          }

          const agentStatuses = result.data.agentStatuses ?? {};
          const statusMap: Record<string, boolean> = {};
          agents.forEach(agent => {
            statusMap[agent.id] = agentStatuses[agent.id]?.remoteAccessEnabled ?? false;
          });

          setRemoteConfigStatus(statusMap);
        } catch (error) {
          console.error(
            'Failed to check remote status (falling back to individual checks):',
            error
          );

          try {
            const statusMap: Record<string, boolean> = {};
            await Promise.all(
              scopedAgents.map(async agent => {
                try {
                  const result = await executeTool({
                    toolName: 'p1_agent',
                    args: { action: 'status', agentId: agent.id },
                    x_aglit_ai_tool_reason: `UI: Load agent status ${agent.id}`,
                  });
                  if (!result.success || !result.data) {
                    throw new Error(result.error || 'Failed to load agent status');
                  }
                  statusMap[agent.id] = result.data.agentStatus?.remoteAccessEnabled ?? false;
                } catch (error) {
                  console.error(`Failed to get status for agent ${agent.id}:`, error);
                  statusMap[agent.id] = false;
                }
              })
            );
            setRemoteConfigStatus(statusMap);
          } catch (fallbackError) {
            console.error('Failed fallback remote status check:', fallbackError);
          }
        } finally {
          remoteStatusCheckInFlight = false;
        }
      };

      void checkRemoteStatus();
    };

    // Run the first check after the render is complete
    const initialCheckTimer = setTimeout(deferredCheck, 0);

    // Set up recurring checks every 30 seconds
    const interval = setInterval(deferredCheck, 30000);

    const handlePageResume = () => {
      pendingResumeCheck?.cancel();
      pendingResumeCheck = scheduleForegroundResume(() => {
        deferredCheck();
      });
    };

    if (!isElectronDesktopShell()) {
      window.addEventListener('focus', handlePageResume);
      document.addEventListener('visibilitychange', handlePageResume);
    }

    return () => {
      pendingResumeCheck?.cancel();
      clearTimeout(initialCheckTimer);
      clearInterval(interval);
      if (!isElectronDesktopShell()) {
        window.removeEventListener('focus', handlePageResume);
        document.removeEventListener('visibilitychange', handlePageResume);
      }
    };
  }, [agents.length, isScopedRemoteWorkspace, scopedAgents]);

  const featuredAgents = useMemo(() => {
    const normalizedPrimaryAssistantId = normalizePrimaryAssistantAgentId(
      primaryAssistantId || ROOT_AGENT_ID
    );
    const fallbackPrimaryAssistant = normalizedPrimaryAssistantId
      ? ({
          id: normalizedPrimaryAssistantId,
          name:
            selectedWorkspace.primaryAssistantName?.trim() ||
            (normalizedPrimaryAssistantId === AGLIT_ASSISTANT_ID ? 'Lucas' : 'Assistant'),
          ...(selectedWorkspace.primaryAssistantShortDescription?.trim()
            ? {
                shortDescription: selectedWorkspace.primaryAssistantShortDescription.trim(),
                description: selectedWorkspace.primaryAssistantShortDescription.trim(),
              }
            : {}),
        } satisfies WorkspaceDashboardAgent)
      : null;

    const orderedWorkspaceAgents: WorkspaceDashboardAgent[] = (() => {
      const sortedAgents = [...scopedAgents].sort((left, right) => {
        const leftSystemRank = isSystemAgent(left) ? 0 : 1;
        const rightSystemRank = isSystemAgent(right) ? 0 : 1;
        if (leftSystemRank !== rightSystemRank) {
          return leftSystemRank - rightSystemRank;
        }
        const leftIsPrimary = matchesPrimaryAssistantAgentId(
          normalizedPrimaryAssistantId || '',
          left
        );
        const rightIsPrimary = matchesPrimaryAssistantAgentId(
          normalizedPrimaryAssistantId || '',
          right
        );
        if (leftIsPrimary !== rightIsPrimary) {
          return leftIsPrimary ? -1 : 1;
        }
        return (left.name || left.id).localeCompare(right.name || right.id);
      });
      if (
        normalizedPrimaryAssistantId &&
        !sortedAgents.some(agent =>
          matchesPrimaryAssistantAgentId(normalizedPrimaryAssistantId, agent)
        )
      ) {
        const globalPrimaryAgent =
          agents.find(agent =>
            matchesPrimaryAssistantAgentId(normalizedPrimaryAssistantId, agent)
          ) || null;
        if (globalPrimaryAgent) {
          return [globalPrimaryAgent, ...sortedAgents];
        }
      }
      return sortedAgents;
    })();
    if (orderedWorkspaceAgents.length === 0 && fallbackPrimaryAssistant) {
      orderedWorkspaceAgents.push(fallbackPrimaryAssistant);
    }

    const seen = new Set<string>();
    return orderedWorkspaceAgents.filter(agent => {
      if (!agent?.id || seen.has(agent.id)) {
        return false;
      }
      seen.add(agent.id);
      return true;
    });
  }, [
    AGLIT_ASSISTANT_ID,
    agents,
    primaryAssistantId,
    referencesBySlug,
    scopedAgents,
    isDefaultSelectedWorkspace,
    selectedWorkspace.primaryAssistantName,
    selectedWorkspace.primaryAssistantShortDescription,
  ]);
  const homeTasks = useMemo(() => {
    const statusRank: Record<string, number> = { active: 0, draft: 1, paused: 2 };
    return [...scopedTasks].sort((a, b) => {
      const rankDiff = (statusRank[a.status] ?? 99) - (statusRank[b.status] ?? 99);
      if (rankDiff !== 0) {
        return rankDiff;
      }
      return (a.name || '').localeCompare(b.name || '');
    });
  }, [scopedTasks]);
  const homeTaskEntries = useMemo(
    () =>
      homeTasks.map(task => {
        const preview = extractTaskPreviewMetadata(task as Record<string, unknown>);
        return {
          id: task.id,
          runTaskId: task.id,
          task,
          taskName: preview.title || task.name?.trim() || t('home.tasks.untitledTask'),
          taskSubtitle: preview.subtitle || task.description?.trim() || '',
          triggerSummary: formatTaskTriggerSummary(task as Record<string, unknown>),
          previewImageUrl: preview.imageUrl
            ? (resolveSessionAssetSrc([preview.imageUrl]) ??
              (preview.imageUrl.startsWith('/') ? `file://${preview.imageUrl}` : preview.imageUrl))
            : null,
        };
      }),
    [homeTasks, t]
  );
  useEffect(() => {
    if (process.env.NODE_ENV === 'production') {
      return;
    }
    console.log('[desktop dashboard tasks] final task rail', {
      workspaceId: isDefaultSelectedWorkspace ? selectedWorkspace.id : canonicalSelectedWorkspaceId,
      workspaceKind: isDefaultSelectedWorkspace ? 'default' : 'reference',
      rawTaskIds: tasks.map(task => task.id),
      homeTaskIds: homeTasks.map(task => task.id),
      homeTaskEntries: homeTaskEntries.map(task => ({
        id: task.id,
        taskName: task.taskName,
        runTaskId: task.runTaskId,
      })),
    });
  }, [
    canonicalSelectedWorkspaceId,
    homeTaskEntries,
    homeTasks,
    isDefaultSelectedWorkspace,
    selectedWorkspace,
    tasks,
  ]);
  const homeTasksRowRef = useRef<HTMLDivElement | null>(null);
  const homeAgentsRowRef = useRef<HTMLDivElement | null>(null);
  const homeBuildRowRef = useRef<HTMLDivElement | null>(null);
  const shouldShowBuildSection = !hideRemoteHomeExtras || !isElectronDesktopShell();

  const getWheelScrollDelta = useCallback((event: WheelEvent<HTMLDivElement>): number => {
    if (event.shiftKey) {
      return event.deltaY;
    }

    const absDeltaX = Math.abs(event.deltaX);
    const absDeltaY = Math.abs(event.deltaY);
    if (absDeltaX > 1.2 && absDeltaX >= absDeltaY * 1.2) {
      return event.deltaX;
    }
    return event.deltaY;
  }, []);
  const hasHorizontalWheelIntent = useCallback((event: WheelEvent<HTMLDivElement>): boolean => {
    const absDeltaX = Math.abs(event.deltaX);
    const absDeltaY = Math.abs(event.deltaY);

    return event.shiftKey || absDeltaX > 1.2 || (absDeltaY > 0 && absDeltaY >= absDeltaX / 1.2);
  }, []);
  const handleHorizontalWheel = useCallback(
    (event: WheelEvent<HTMLDivElement>, rowRef: RefObject<HTMLDivElement | null>) => {
      const container = rowRef.current;
      if (!container) {
        return;
      }

      const maxScrollLeft = container.scrollWidth - container.clientWidth;
      if (maxScrollLeft <= 0) {
        return;
      }

      const hasHorizontalIntent = hasHorizontalWheelIntent(event);
      if (!hasHorizontalIntent) {
        return;
      }

      const scrollDelta = getWheelScrollDelta(event);
      if (scrollDelta === 0) {
        return;
      }

      const normalizedDelta =
        event.deltaMode === 1
          ? scrollDelta * 40
          : event.deltaMode === 2
            ? scrollDelta * 400
            : scrollDelta;

      if (normalizedDelta === 0) {
        return;
      }

      const nextScrollLeft = container.scrollLeft + normalizedDelta;
      container.scrollLeft = Math.min(Math.max(nextScrollLeft, 0), maxScrollLeft);
      event.preventDefault();
      event.stopPropagation();
    },
    [getWheelScrollDelta, hasHorizontalWheelIntent]
  );
  const attachNativeHorizontalWheelInterceptors = useCallback(() => {
    const containers = [homeTasksRowRef.current, homeAgentsRowRef.current, homeBuildRowRef.current];
    const detachHandlers: Array<() => void> = [];

    const attachHandler = (container: HTMLDivElement | null) => {
      if (!container) {
        return;
      }

      const listener = (event: globalThis.WheelEvent) => {
        handleHorizontalWheel(event as unknown as WheelEvent<HTMLDivElement>, {
          current: container,
        });
      };

      container.addEventListener('wheel', listener, { passive: false });
      detachHandlers.push(() => {
        container.removeEventListener('wheel', listener);
      });
    };

    containers.forEach(attachHandler);

    return () => {
      for (const detach of detachHandlers) {
        detach();
      }
    };
  }, [handleHorizontalWheel]);

  useEffect(() => {
    const detach = attachNativeHorizontalWheelInterceptors();
    return detach;
  }, [
    attachNativeHorizontalWheelInterceptors,
    homeTaskEntries.length,
    featuredAgents.length,
    isScopedRemoteWorkspace,
  ]);

  useEffect(() => {
    if (isScopedRemoteWorkspace) {
      return;
    }
    void refreshAgents();
  }, [isScopedRemoteWorkspace, refreshAgents, selectedWorkspace.id]);

  const selectedWorkspaceBrandingScope = useMemo<ChatDialogWorkspaceBrandingScope>(
    () =>
      isDefaultSelectedWorkspace
        ? { kind: 'default' }
        : {
            kind: 'reference',
            workspaceId: selectedWorkspace.id,
            websiteBranding: selectedWorkspace.websiteBranding,
            companyId: selectedWorkspace.companyId,
            companyName: selectedWorkspace.companyName,
            companyLogoUrl: selectedWorkspace.companyLogoUrl,
            slug: selectedWorkspace.slug,
          },
    [isDefaultSelectedWorkspace, selectedWorkspace]
  );

  useEffect(() => {
    // Defer the provider fetch to not block initial render
    const providerFetchTimer = setTimeout(() => {
      void fetchPreferredProvider();
    }, 0);

    return () => {
      clearTimeout(providerFetchTimer);
    };
  }, [fetchPreferredProvider, setSessionProvider]);

  const handleLaunchAgent = useCallback(
    async (
      agentId: string,
      examplePhrase?: AgentExamplePhrase | string,
      options?: LaunchOptions,
      mode?: ChatUIMode
    ) => {
      // Use preferred mode from settings if no explicit mode is provided
      const effectiveMode = mode ?? preferredUIMode;
      const phraseObject = normalizeExamplePhrase(examplePhrase);
      const starterMessage = phraseObject?.phrase || '';
      const shouldAutoLaunch = Boolean(starterMessage);

      const selectedAgent = agents.find(agent => agent.id === agentId);
      const nextExampleTagFilter =
        options && 'examplePhraseTagFilter' in options
          ? (options.examplePhraseTagFilter ?? null)
          : agentId !== AGLIT_ASSISTANT_ID
            ? null
            : sessionExampleTagFilter;

      setSessionExampleTagFilter(nextExampleTagFilter ?? null);

      try {
        // Fetch provider BEFORE opening dialog to ensure correct provider is used
        const { provider, model } = await fetchPreferredProvider();
        setSessionProvider(provider);
        setSessionModel(model);
        setSessionMode(effectiveMode);

        analyticsService.trackEvent('agent_launched', {
          agent_id: agentId,
          source: 'home_page',
          timestamp: Date.now(),
          mode: 'session_dialog',
        });

        if (isScopedRemoteWorkspace && !canUseWindowedOverlay) {
          await runtimeAPI.checkAuth();
          const launchResult = await runtimeAPI.initSession({
            agentId,
            workspaceId: forcedReferenceId ?? undefined,
            userInitiated: true,
            focus: false,
          });
          const resolvedSessionId =
            getChatLaunchSessionId(launchResult) ??
            (await resolveLatestChatSessionId(agentId)) ??
            '';
          if (!resolvedSessionId) {
            throw new Error(
              getChatLaunchError(launchResult, 'Failed to initialize scoped remote chat')
            );
          }
          navigateToRemoteScopedChatSession(resolvedSessionId, { mode: effectiveMode });
          if (shouldAutoLaunch) {
            void (async () => {
              try {
                await runtimeAPI.checkAuth(resolvedSessionId);
                const sendResult = await runtimeAPI.sendMessage(
                  starterMessage,
                  agentId,
                  resolvedSessionId
                );
                if (!sendResult?.success) {
                  throw new Error(sendResult?.error || 'Failed to send message');
                }
              } catch (error) {
                console.error(
                  '[DashboardPage] Failed to send scoped remote launch message:',
                  error
                );
                toast.error(`Failed to send ${selectedAgent?.name || 'assistant'} prompt`);
              }
            })();
          }
          return;
        }

        if (effectiveMode === 'voice') {
          const opened = enableWindowedOverlay(agentId, null, 'voice', {
            agentName: selectedAgent?.name,
            introductionPhrases: selectedAgent?.introductionPhrases,
            examplePhraseTagFilter: nextExampleTagFilter,
            skipMinimize: true,
            agentConfig: selectedAgent,
          });
          if (!opened) {
            setShowChatDialog(true);
          }
        } else {
          const opened = enableWindowedOverlay(agentId, null, 'text', {
            agentName: selectedAgent?.name,
            introductionPhrases: selectedAgent?.introductionPhrases,
            examplePhraseTagFilter: nextExampleTagFilter,
            skipMinimize: true,
            agentConfig: selectedAgent,
          });
          if (!opened) {
            setShowChatDialog(true);
          }
        }

        if (agentId !== AGLIT_ASSISTANT_ID) {
          applyRootAgentContext(null);
        }

        setSessionAgentId(agentId);
        setSessionInitialSession(null);
        setSessionInitialMessage(starterMessage);
        setSessionAutoLaunch(shouldAutoLaunch);
        setSessionContext(null);
        setChatDialogKey(prev => prev + 1); // Force remount with new key
      } catch (error) {
        console.error('❌ [DashboardPage] Failed to open session dialog:', error);
        // Fallback: use current provider ref if fetch fails
        setSessionProvider(preferredProviderRef.current);
        setSessionModel(preferredModelRef.current);
        setSessionMode(effectiveMode);
        if (agentId !== AGLIT_ASSISTANT_ID) {
          applyRootAgentContext(null);
        }
        setSessionAgentId(agentId);
        setSessionInitialSession(null);
        setSessionInitialMessage(starterMessage);
        setSessionAutoLaunch(shouldAutoLaunch);
        setSessionContext(null);
        setChatDialogKey(prev => prev + 1);
        setShowChatDialog(true);
      }
    },
    [
      AGLIT_ASSISTANT_ID,
      agents,
      applyRootAgentContext,
      canUseWindowedOverlay,
      enableWindowedOverlay,
      fetchPreferredProvider,
      forcedReferenceId,
      isScopedRemoteWorkspace,
      loadRecentConversations,
      preferredUIMode,
      sessionExampleTagFilter,
      setCurrentView,
    ]
  );

  const handleNavigateToAgent = useCallback(
    (agentId: string) => {
      setCurrentAgent(agentId);
      onNavigateToAgents?.();
    },
    [setCurrentAgent, onNavigateToAgents]
  );

  const openTaskSession = useCallback(
    (
      sessionId?: string,
      options?: { mode?: ChatUIMode; agentId?: string; forceInApp?: boolean; title?: string }
    ) => {
      const trimmedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
      const mode = options?.mode === 'voice' ? 'voice' : 'text';
      const targetAgentId =
        typeof options?.agentId === 'string' && options.agentId.trim().length > 0
          ? options.agentId.trim()
          : null;
      const targetAgentName =
        typeof options?.title === 'string' && options.title.trim().length > 0
          ? options.title.trim()
          : targetAgentId;
      const shouldForceInApp = options?.forceInApp === true;
      const shouldUseRemoteRoute =
        isScopedRemoteWorkspace ||
        (typeof window !== 'undefined' && matchRemoteRoute(window.location.pathname).matched);

      if (trimmedSessionId) {
        if (shouldUseRemoteRoute) {
          navigateToRemoteScopedChatSession(trimmedSessionId, {
            mode,
            agentId: targetAgentId ?? undefined,
          });
          return;
        }

        if (canUseWindowedOverlay && !shouldForceInApp) {
          const opened = enableWindowedOverlay(
            targetAgentId ?? AGLIT_ASSISTANT_ID,
            trimmedSessionId,
            mode,
            {
              agentName: targetAgentName ?? undefined,
              skipMinimize: true,
            }
          );
          if (opened) {
            setSessionOpenInApp(false);
            setShowChatDialog(false);
            return;
          }
          console.warn(
            '[DashboardPage] Failed to open task session overlay, falling back to dialog'
          );
        }

        const resolvedAgentId = targetAgentId ?? AGLIT_ASSISTANT_ID;
        const provider = preferredProviderRef.current;
        const model = preferredModelRef.current;
        const sessionTitle = targetAgentName ?? resolvedAgentId;
        const syntheticSession: SessionConversation = {
          id: trimmedSessionId,
          agentId: resolvedAgentId,
          agentName: sessionTitle,
          sessionPath: '',
          startTime: new Date(),
          lastActivity: new Date(),
          title: sessionTitle,
          messages: [],
          toolExecutions: [],
          sessionContext: {
            providerSettings: {
              chatProvider: provider,
              chatModel: model,
              visionProvider: provider,
              visionModel: model,
            },
            autoApproveTools: false,
          },
        };

        setSessionAgentId(resolvedAgentId);
        setSessionMode(mode);
        setSessionInitialSession(syntheticSession);
        setSessionInitialMessage('');
        setSessionAutoLaunch(false);
        setSessionContext(null);
        setSessionOpenInApp(true);
        setChatDialogKey(prev => prev + 1);
        setShowChatDialog(true);

        if (typeof window !== 'undefined') {
          try {
            const nextUrl = new URL(
              `/chats/${encodeURIComponent(trimmedSessionId)}`,
              window.location.origin
            );
            nextUrl.searchParams.set('mode', mode === 'voice' ? 'voice' : 'chat');
            window.history.replaceState({}, '', nextUrl);
            window.dispatchEvent(
              new CustomEvent('aglit:remote-url-changed', {
                detail: {
                  href: window.location.href,
                  replace: true,
                },
              })
            );
          } catch (error) {
            console.warn('[DashboardPage] Failed to update URL while opening task chat:', error);
          }
        }
        return;
      }
      setSessionOpenInApp(false);
      setShowChatDialog(false);
    },
    [
      AGLIT_ASSISTANT_ID,
      canUseWindowedOverlay,
      enableWindowedOverlay,
      isScopedRemoteWorkspace,
      preferredModelRef,
      preferredProviderRef,
      setCurrentView,
    ]
  );

  const handleLaunchTask = useCallback(
    async (taskEntry: { id: string; runTaskId: string | null; taskName: string }) => {
      if (runTaskMutation.isPending) {
        return;
      }
      setRunningTaskId(taskEntry.id);
      try {
        const resolvedTaskId = taskEntry.runTaskId;
        if (!resolvedTaskId) {
          throw new Error(`Workspace task is unavailable: ${taskEntry.id}`);
        }
        const runResult = await runTaskMutation.mutateAsync({
          taskId: resolvedTaskId,
          triggerSource: 'manual',
          agentId: selectedWorkspace.primaryAssistantAgentId || ROOT_AGENT_ID,
          ...(resolveWorkspaceReferenceId(selectedWorkspace)
            ? {
                workspaceId: selectedWorkspace.id,
                defaultWorkspaceId: selectedWorkspace.id,
              }
            : {}),
          ...(isScopedRemoteWorkspace
            ? {
                executionContext: {
                  suppressDesktopFocus: true,
                },
              }
            : {}),
        });
        const taskAgentId = selectedWorkspace.primaryAssistantAgentId || ROOT_AGENT_ID;
        const taskSessionId = getTaskRunSessionIdFromRunResponse(runResult);

        if (isScopedRemoteWorkspace) {
          if (taskSessionId) {
            markOptimisticRemoteSessionActive(taskSessionId, taskAgentId, taskEntry.taskName);
            openTaskSession(taskSessionId, {
              mode: 'text',
              agentId: taskAgentId,
              title: taskEntry.taskName,
            });
          } else {
            console.warn('[DashboardPage] Task launch did not return a sessionId', {
              taskId: resolvedTaskId,
              runId: runResult.runId,
            });
          }
          return;
        }

        if (taskSessionId) {
          openTaskSession(taskSessionId, {
            mode: 'text',
            agentId: taskAgentId,
            title: taskEntry.taskName,
          });
        } else {
          console.warn('[DashboardPage] Task launch did not return a sessionId', {
            taskId: resolvedTaskId,
            runId: runResult.runId,
          });
        }
      } catch (error) {
        toast.error(t('home.tasks.launchFailedToast', { name: taskEntry.taskName }));
        console.error('[DashboardPage] Failed to launch task:', error);
      } finally {
        setRunningTaskId(current => (current === taskEntry.id ? null : current));
      }
    },
    [isScopedRemoteWorkspace, openTaskSession, runTaskMutation, selectedWorkspace, t, toast]
  );

  const handleOpenTaskSettings = useCallback((taskId: string) => {
    setActiveTaskSettingsTaskId(taskId);
  }, []);
  const handleToggleTaskStatus = useCallback(
    async (taskId: string, nextStatus: 'active' | 'paused', taskName: string) => {
      setTaskStatusOverrides(current => ({
        ...current,
        [taskId]: nextStatus,
      }));
      try {
        await updateTaskMutation.mutateAsync({
          taskId,
          updates: {
            status: nextStatus,
          },
        });
        toast.success(nextStatus === 'active' ? `Activated ${taskName}` : `Paused ${taskName}`);
      } catch (error) {
        setTaskStatusOverrides(current => {
          const next = { ...current };
          delete next[taskId];
          return next;
        });
        console.error('[DashboardPage] Failed to update task status:', error);
        toast.error(`Failed to update ${taskName}`);
      }
    },
    [toast, updateTaskMutation]
  );
  const handleDeleteTask = useCallback(
    async (taskId: string, taskName: string) => {
      try {
        await deleteTaskMutation.mutateAsync(taskId);
        toast.success(`Deleted ${taskName}`);
      } catch (error) {
        console.error('[DashboardPage] Failed to delete task:', error);
        toast.error(`Failed to delete ${taskName}`);
      }
    },
    [deleteTaskMutation, toast]
  );

  const activeTaskSettingsTask = useMemo(
    () => tasks.find(task => task.id === activeTaskSettingsTaskId) ?? null,
    [activeTaskSettingsTaskId, tasks]
  );

  useEffect(() => {
    if (Object.keys(taskStatusOverrides).length === 0) {
      return;
    }
    setTaskStatusOverrides(current => {
      const next = { ...current };
      let changed = false;
      for (const task of tasks) {
        const override = current[task.id];
        if (override && override === task.status) {
          delete next[task.id];
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [taskStatusOverrides, tasks]);

  return (
    <div
      className="app-cosmos-base relative flex h-full min-h-full flex-col overflow-x-hidden overflow-y-auto text-slate-100"
      style={
        {
          WebkitAppRegion: 'no-drag',
          backgroundColor: '#020617',
          ...workspaceThemeStyle,
          ...pageSurfaceStyle,
        } as CSSProperties
      }
    >
      <HomePersonalizationPanel
        agentId={personalizationAgentId}
        onPersonalizationChange={setHomePersonalization}
        personalization={homePersonalization}
        renderBackgroundMedia={false}
      />
      <div className="app-cosmos-grid pointer-events-none fixed inset-0" />
      <div className="app-cosmos-stars pointer-events-none fixed inset-0" />
      <div className="app-cosmos-planets pointer-events-none fixed inset-0" />

      {/* Content Container - centered vertically */}
      <div className="relative z-10 mx-auto flex w-full max-w-[980px] flex-1 flex-col px-6 pb-4 pt-2 sm:px-10 sm:pb-6 sm:pt-3 lg:px-12">
        <div className="my-auto w-full">
          {remoteHeaderSelectedDeviceId ||
          remoteHeaderWorkspaces.length > 0 ||
          (hasRoutedWorkspaceScope && (selectedWorkspace || remoteHeaderSelectedDeviceId)) ||
          canShowWorkspaceSelector ? (
            <div className="mb-3 mt-1 flex items-center justify-end gap-3">
              {((remoteHeaderSelectedDeviceId && remoteHeaderDevices.length > 0) ||
                remoteHeaderWorkspaces.length > 0) &&
              remoteHeaderSelectedDeviceId ? (
                <RemoteWorkspaceDeviceSelector
                  devices={remoteHeaderDevices}
                  selectedDeviceId={remoteHeaderSelectedDeviceId}
                  onSelectDevice={deviceId => {
                    onSelectRemoteHeaderDevice?.(deviceId);
                  }}
                  onDeleteDevice={deviceId => {
                    void onDeleteRemoteHeaderDevice?.(deviceId);
                  }}
                  workspaces={remoteHeaderWorkspaces}
                  selectedWorkspaceId={selectedRemoteHeaderWorkspaceId}
                  onSelectWorkspace={workspaceId => {
                    const nextWorkspace = remoteHeaderWorkspaces.find(
                      workspace => workspace.id === workspaceId
                    );
                    if (
                      hasRoutedWorkspaceScope &&
                      nextWorkspace?.id &&
                      onSelectRemoteHeaderWorkspace
                    ) {
                      onSelectRemoteHeaderWorkspace(nextWorkspace.id);
                      return;
                    }
                    handleWorkspaceChange(workspaceId);
                  }}
                  onRefresh={refreshWorkspaces}
                  refreshing={refreshingWorkspaces}
                />
              ) : canShowWorkspaceSelector ? (
                <WorkspaceSelector
                  workspaces={workspaces}
                  selectedId={selectedWorkspace.id}
                  onChange={handleWorkspaceChange}
                  onRefresh={refreshWorkspaces}
                  refreshing={refreshingWorkspaces}
                />
              ) : null}
            </div>
          ) : null}

          <section className="mb-3 sm:mb-4">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                <CalendarClock className="aglit-accent-icon h-3.5 w-3.5 sm:h-4 sm:w-4" />
                <div>
                  <h2 className="dashboard-title text-[15px] font-semibold text-slate-50 sm:text-[17px]">
                    {t('home.tasks.title')}
                  </h2>
                  <p className="text-[11px] text-slate-400">{t('mobileApp.tasks.subtitle')}</p>
                </div>
              </div>
                <button
                  type="button"
                  onClick={openBuildTaskDialog}
                  className="aglit-accent-chip inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[10px] font-semibold transition sm:px-2.5 sm:text-[11px]"
                >
                  <span>{t('home.build')}</span>
                  <ChevronRight className="h-3 w-3" />
                </button>
              </div>
              {homeTaskEntries.length > 0 ? (
                <div
                  ref={homeTasksRowRef}
                  className="flex flex-nowrap gap-2 overflow-x-auto overflow-y-hidden overscroll-contain px-1 pb-1"
                  data-home-scroll-row="tasks"
                >
                  <article className="aglit-accent-card group relative w-[15rem] shrink-0 rounded-lg border bg-slate-950/70 transition hover:bg-slate-900/80 sm:w-[16rem]">
                    <button
                      type="button"
                      onClick={openBuildTaskDialog}
                      className="flex min-h-[4.25rem] w-full items-center gap-2 px-2 py-2 pr-2 text-left sm:min-h-[4.5rem] sm:px-2.5"
                      aria-label="Create task"
                      title="Create task"
                    >
                      <span
                        aria-hidden="true"
                        className="inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md border sm:h-6 sm:w-6"
                        style={
                          {
                            borderColor: 'rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.34)',
                            background:
                              'linear-gradient(135deg, rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.18), rgb(var(--aglit-theme-secondary-rgb, 59 130 246) / 0.08))',
                            color: 'rgb(var(--aglit-theme-primary-rgb, 224 242 254) / 0.94)',
                          } as CSSProperties
                        }
                      >
                        <Plus size={12} />
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-xs text-slate-200">Create Task</span>
                        <span className="line-clamp-1 text-[11px] text-slate-400">
                          Add a new task for this workspace
                        </span>
                      </span>
                    </button>
                  </article>
                  {homeTaskEntries.map(taskEntry => {
                    const isRunning = runningTaskId === taskEntry.id && runTaskMutation.isPending;
                    const effectiveTask =
                      taskEntry.task && taskStatusOverrides[taskEntry.task.id]
                        ? { ...taskEntry.task, status: taskStatusOverrides[taskEntry.task.id] }
                        : taskEntry.task;
                    const isMutatingTask =
                      Boolean(effectiveTask) &&
                      (updateTaskMutation.isPending || deleteTaskMutation.isPending);
                    return (
                      <HomeTaskCard
                        key={taskEntry.id}
                        task={effectiveTask}
                        taskId={taskEntry.id}
                        taskName={taskEntry.taskName}
                        taskSubtitle={taskEntry.taskSubtitle}
                        triggerSummary={taskEntry.triggerSummary}
                        previewImageUrl={taskEntry.previewImageUrl}
                        isRunning={isRunning}
                        isMutatingTask={isMutatingTask}
                        launchLabel={t('home.tasks.launchTask', { name: taskEntry.taskName })}
                        launchTitle={
                          isRunning
                            ? t('home.tasks.launching')
                            : t('home.tasks.launchTask', { name: taskEntry.taskName })
                        }
                        onLaunchTask={() => void handleLaunchTask(taskEntry)}
                        onOpenTaskSettings={handleOpenTaskSettings}
                        onToggleTaskStatus={(taskId, nextStatus, name) =>
                          void handleToggleTaskStatus(taskId, nextStatus, name)
                        }
                        onDeleteTask={(taskId, name) => void handleDeleteTask(taskId, name)}
                      />
                    );
                  })}
                </div>
              ) : (
                <div className="rounded-xl border border-slate-800/60 bg-slate-900/65 px-3 py-2.5 text-[11px] text-slate-400">
                  No tasks yet. Use Build to create your first task.
                </div>
              )}
            </section>

          {/* Your Agents Section */}
          <section>
            <div className="mb-4 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="aglit-accent-icon h-3.5 w-3.5 sm:h-4 sm:w-4" />
                <div>
                  <h2 className="dashboard-title text-base font-semibold text-slate-50 sm:text-lg">
                    {t('home.agentsSection.title')}
                  </h2>
                  <p className="text-xs text-slate-400">{t('home.agentsSection.subtitle')}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={openBuildAgentDialog}
                className="aglit-accent-chip inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[10px] font-semibold transition sm:px-2.5 sm:text-[11px]"
              >
                <span>{t('home.build')}</span>
                <ChevronRight className="h-3 w-3" />
              </button>
            </div>
            <div
              ref={homeAgentsRowRef}
              className="overflow-x-auto overflow-y-hidden overscroll-contain pb-1 pl-0 pr-1"
              data-home-scroll-row="agents"
            >
              <div className="inline-flex min-w-max gap-2.5 sm:gap-3">
                  <div className="min-w-[14.5rem] shrink-0 basis-[14.5rem] max-w-[14.5rem] sm:min-w-[16rem] sm:basis-[16rem] sm:max-w-[16rem]">
                    <button
                      type="button"
                      onClick={openBuildAgentDialog}
                      className="aglit-accent-card group flex h-full min-h-[184px] w-full flex-col rounded-xl border bg-slate-950/70 p-3 text-left transition hover:bg-slate-950/85 focus-visible:outline-none sm:p-3.5"
                    >
                      <div className="mb-2 flex items-center gap-2">
                        <span
                          aria-hidden="true"
                          className="inline-flex h-6 w-6 items-center justify-center rounded-md border"
                          style={
                            {
                              borderColor: 'rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.34)',
                              background:
                                'linear-gradient(135deg, rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.18), rgb(var(--aglit-theme-secondary-rgb, 59 130 246) / 0.08))',
                              color: 'rgb(var(--aglit-theme-primary-rgb, 224 242 254) / 0.94)',
                            } as CSSProperties
                          }
                        >
                          <Plus size={12} />
                        </span>
                        <span className="text-xs font-semibold text-slate-50">Create Agent</span>
                      </div>
                      <p className="mb-2 line-clamp-2 text-[11px] text-slate-400">
                        Build a new agent for this workspace
                      </p>
                      <div className="aglit-accent-chip mt-auto inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[10px] font-semibold transition sm:px-2.5 sm:text-[11px]">
                        <span>{t('home.build')}</span>
                        <ChevronRight className="h-3 w-3 transition group-hover:translate-x-0.5" />
                      </div>
                    </button>
                  </div>
                  {featuredAgents.length === 0 ? (
                    <div className="aglit-accent-card flex min-h-[184px] min-w-[14.5rem] shrink-0 basis-[14.5rem] items-center justify-center rounded-xl border bg-slate-950/70 p-4 text-center text-xs text-slate-400 sm:min-w-[16rem] sm:basis-[16rem]">
                      <div className="space-y-1.5">
                        <p>{t('home.emptyAgents.title')}</p>
                        <p className="text-[11px] text-slate-500">
                          {t('home.emptyAgents.description')}
                        </p>
                      </div>
                    </div>
                  ) : null}
                  {featuredAgents.map(agent => {
                    return (
                      <div
                        key={agent.id}
                        className="min-w-[14.5rem] shrink-0 basis-[14.5rem] max-w-[14.5rem] sm:min-w-[16rem] sm:basis-[16rem] sm:max-w-[16rem]"
                      >
                        <HomeAgentCard
                          agent={agent}
                          developerModeEnabled={developerModeEnabled}
                          onLaunchAgent={handleLaunchAgent}
                          onNavigateToAgent={handleNavigateToAgent}
                          examplePhraseTagFilter={
                            agent.id === AGLIT_ASSISTANT_ID ? 'hero' : undefined
                          }
                          defaultDescription={t('home.defaultAgentDescription')}
                        />
                      </div>
                      );
                  })}
              </div>
            </div>
          </section>

          {/* Build Something New Section */}
          {shouldShowBuildSection ? (
            <section className="mb-6 pt-2 sm:mb-8 sm:pt-3">
              <div className="flex items-center gap-2 mb-4">
                <Sparkles className="aglit-accent-icon h-3.5 w-3.5 sm:h-4 sm:w-4" />
                <div>
                  <h2 className="dashboard-title text-base font-semibold text-slate-50 sm:text-lg">
                    {t('home.buildSection.title')}
                  </h2>
                  <p className="text-xs text-slate-400">{t('home.buildSection.subtitle')}</p>
                </div>
              </div>
              <div
                ref={homeBuildRowRef}
                className="overflow-x-auto overflow-y-hidden overscroll-contain pb-1"
                data-home-scroll-row="build"
              >
                <div className="inline-flex min-w-max gap-3">
                  {/* Build Agents Card */}
                  <button
                    type="button"
                    onClick={openBuildAgentDialog}
                    className="aglit-accent-card group flex w-[14.75rem] shrink-0 flex-col rounded-xl border bg-slate-950/70 p-2.5 text-left transition hover:bg-slate-950/85 focus-visible:outline-none sm:w-[15.5rem] sm:p-3"
                  >
                    <div className="flex items-center gap-2 mb-1.5">
                      <Bot className="h-3.5 w-3.5 text-slate-50" />
                      <span className="text-[11px] font-semibold text-slate-50 sm:text-xs">
                        {t('builder.agents.title')}
                      </span>
                    </div>
                    <p className="mb-2 text-[10px] text-slate-400 line-clamp-2 sm:text-[11px]">
                      {t('builder.agents.description')}
                    </p>
                    <div className="aglit-accent-chip mt-auto inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[10px] font-semibold transition sm:px-2.5 sm:text-[11px]">
                      <span>{t('home.build')}</span>
                      <ChevronRight className="h-3 w-3 transition group-hover:translate-x-0.5" />
                    </div>
                  </button>

                  {/* Build Tools Card */}
                  <button
                    type="button"
                    onClick={openBuildToolDialog}
                    className="aglit-accent-card group flex w-[14.75rem] shrink-0 flex-col rounded-xl border bg-slate-950/70 p-2.5 text-left transition hover:bg-slate-950/85 focus-visible:outline-none sm:w-[15.5rem] sm:p-3"
                  >
                    <div className="flex items-center gap-2 mb-1.5">
                      <Wrench className="h-3.5 w-3.5 text-slate-50" />
                      <span className="text-[11px] font-semibold text-slate-50 sm:text-xs">
                        {t('builder.tools.title')}
                      </span>
                    </div>
                    <p className="mb-2 text-[10px] text-slate-400 line-clamp-2 sm:text-[11px]">
                      {t('builder.tools.description')}
                    </p>
                    <div className="aglit-accent-chip mt-auto inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[10px] font-semibold transition sm:px-2.5 sm:text-[11px]">
                      <span>{t('home.build')}</span>
                      <ChevronRight className="h-3 w-3 transition group-hover:translate-x-0.5" />
                    </div>
                  </button>

                  {/* Build Tasks Card */}
                  <button
                    type="button"
                    onClick={openBuildTaskDialog}
                    className="aglit-accent-card group flex w-[14.75rem] shrink-0 flex-col rounded-xl border bg-slate-950/70 p-2.5 text-left transition hover:bg-slate-950/85 focus-visible:outline-none sm:w-[15.5rem] sm:p-3"
                  >
                    <div className="flex items-center gap-2 mb-1.5">
                      <CalendarClock className="h-3.5 w-3.5 text-slate-50" />
                      <span className="text-[11px] font-semibold text-slate-50 sm:text-xs">
                        {t('builder.tasks.title')}
                      </span>
                    </div>
                    <p className="mb-2 text-[10px] text-slate-400 line-clamp-2 sm:text-[11px]">
                      {t('builder.tasks.description')}
                    </p>
                    <div className="aglit-accent-chip mt-auto inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[10px] font-semibold transition sm:px-2.5 sm:text-[11px]">
                      <span>{t('home.build')}</span>
                      <ChevronRight className="h-3 w-3 transition group-hover:translate-x-0.5" />
                    </div>
                  </button>
                </div>
              </div>
            </section>
          ) : null}

          {/* Anywhere Access Banner */}
          {!hideRemoteHomeExtras ? (
            <section className="mt-6 sm:mt-8">
              <button
                type="button"
                onClick={() => openSettings('account', 'account-anywhere-access')}
                className="aglit-accent-card flex w-full items-center gap-3 rounded-xl border bg-gradient-to-r from-slate-900/80 via-slate-900/60 to-slate-900/80 px-3 py-2.5 text-left transition hover:bg-slate-900/90 cursor-pointer sm:gap-4 sm:px-4 sm:py-3"
              >
                <div className="aglit-accent-chip flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full sm:h-10 sm:w-10">
                  <Globe className="aglit-accent-icon h-[18px] w-[18px] sm:h-5 sm:w-5" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs text-slate-200 leading-relaxed sm:text-sm">
                    {t('home.anywhereAccess.enablePrompt')}
                  </p>
                  <p className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400 sm:text-xs">
                    <Smartphone className="h-2.5 w-2.5 sm:h-3 sm:w-3" />
                    <a
                      href="https://apps.apple.com/us/app/aglit-ai/id6754395814"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="aglit-accent-link underline underline-offset-2"
                      onClick={e => e.stopPropagation()}
                    >
                      {t('home.anywhereAccess.downloadApp')}
                    </a>
                    <span>{t('home.anywhereAccess.or')}</span>
                    <a
                      href="https://play.google.com/store/apps/details?id=ai.aglit.mobile"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="aglit-accent-link underline underline-offset-2"
                      onClick={e => e.stopPropagation()}
                    >
                      {t('home.anywhereAccess.downloadAndroidApp')}
                    </a>{' '}
                    {t('home.anywhereAccess.bestExperience')}
                  </p>
                </div>
              </button>
            </section>
          ) : null}
        </div>
      </div>

      <HomeTaskSettingsDialog
        task={activeTaskSettingsTask}
        isOpen={activeTaskSettingsTask !== null}
        onClose={() => setActiveTaskSettingsTaskId(null)}
      />

      {showChatDialog && (sessionOpenInApp || !canUseWindowedOverlay) && sessionAgentId ? (
        <div className="fixed inset-0 z-50 bg-slate-950">
          <ChatDialog
            key={`home-session-${chatDialogKey}`}
            isOpen={showChatDialog}
            onClose={() => {
              setSessionOpenInApp(false);
              setShowChatDialog(false);
            }}
            agentId={sessionAgentId}
            mode={sessionMode}
            initialMessage={sessionInitialMessage}
            autoLaunch={sessionAutoLaunch}
            onAutoLaunchComplete={() => setSessionAutoLaunch(false)}
            initialSession={sessionInitialSession}
            workspaceBrandingScope={selectedWorkspaceBrandingScope}
            allowSessionActions={true}
            useOverlayChrome={false}
            useCardChrome={false}
            containerClassName="flex h-full min-h-0 bg-slate-950"
            layout="public"
            allowAgentNavigation={false}
            headerVariant="publicChat"
            sessionContext={sessionContext}
            examplePhraseTagFilter={sessionExampleTagFilter}
            sessionApiConfig={sessionApiConfig}
            voiceInputModeOverride="voice"
            allowAppCapture={true}
          />
        </div>
      ) : null}
    </div>
  );
}
