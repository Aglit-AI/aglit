import analyticsService from '@/analytics';
import { ChatDialog } from '@/components/chat/dialog/ChatDialog';
import { ROOT_AGENT_ID } from '@/components/chat/dialog/types';
import type { ChatUIMode } from '@/components/chat/dialog/types';
import { HomeAglitWidgetsRow } from '@/components/home/HomeAglitWidgetsRow';
import { VoiceBarsIcon } from '@/components/icons/VoiceBarsIcon';
import { useRunTask, useTasks } from '@/hooks/useTasks';
import { useToast } from '@/hooks/useToast';
import { executeTool } from '@/hooks/useToolsAPI';
import { useTypedTranslation } from '@/i18n';
import type { Agent } from '@/stores/agentStore';
import { useAgentStore } from '@/stores/agentStore';
import type { ActiveAglitAccess } from '@/stores/aglitAccessStore';
import { useAglitAccessStore } from '@/stores/aglitAccessStore';
import { useProviderSettingsStore } from '@/stores/providerSettingsStore';
import { useSessionNavigationStore } from '@/stores/sessionNavigationStore';
import { useSettingsStore } from '@/stores/settingsStore';
import type { ApiAgent } from '@/types/api';
import { usePerformanceMonitor } from '@/utils/performanceMonitor';
import { fetchProviderSettings } from '@/utils/providerSettings';
import { ROOT_AGENT_CONTEXT_IDS, resolveRootAgentContext } from '@/utils/rootAgentContext';
import { useWhyDidYouUpdate } from '@/utils/useWhyDidYouUpdate';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { normalizeExamplePhrase } from '@aglit-ai/types';
import type {
  AgentExamplePhrase,
  Provider,
  RootAgentContextId,
  SessionConversation,
} from '@aglit-ai/types';
import {
  Bot,
  CalendarClock,
  ChevronRight,
  Globe,
  MessageSquare,
  PlayCircle,
  Smartphone,
  Sparkles,
  Wrench,
} from 'lucide-react';

type AgentConfig = Agent | ApiAgent;

const AGLIT_ASSISTANT_ID = ROOT_AGENT_ID;

type ManagedSource = {
  referenceId?: string;
  slug?: string;
  resourceType?: 'agent' | 'task' | 'skill' | 'custom_tool';
  resourceId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  sourceUrl?: string;
};

type HomeTrackedReference = {
  id: string;
  slug: string;
  displayName?: string;
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
};

type HomeReferencesResponse = {
  success: boolean;
  references?: HomeTrackedReference[];
};

const HOME_AGLIT_SCOPE_ALL_VALUE = '__all_resources__';
const HOME_RESOURCE_SCOPE_STORAGE_KEY = 'home:resource-scope';

type HomeScopeKind = 'all' | 'reference' | 'team' | 'company' | 'organization';

type HomeScopeOption = {
  value: string;
  label: string;
  kind: HomeScopeKind;
  scopeId?: string;
};

const normalizeScopeToken = (value: string | undefined | null): string =>
  typeof value === 'string' ? value.trim().toLowerCase() : '';

const parsePackageSlug = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  const match = trimmed.match(/^package:@aglit-ai\/([a-z0-9-_.]+)$/i);
  if (!match || !match[1]) {
    return null;
  }
  return match[1].toLowerCase();
};

const resolveManagedSource = (
  agent: Agent,
  activeAccess?: ActiveAglitAccess | null
): ManagedSource | null => {
  const managedSourceRaw = (agent as any)?.managedSource;
  const importSourceRaw = (agent as any)?.importSource;
  const managedSource =
    managedSourceRaw && typeof managedSourceRaw === 'object'
      ? (managedSourceRaw as Record<string, unknown>)
      : null;
  const importSource =
    importSourceRaw && typeof importSourceRaw === 'object'
      ? (importSourceRaw as Record<string, unknown>)
      : null;
  const sourceUrl =
    (typeof managedSource?.sourceUrl === 'string' && managedSource.sourceUrl.trim()) ||
    (typeof importSource?.sourceUrl === 'string' && importSource.sourceUrl.trim()) ||
    undefined;
  const referenceId =
    (typeof managedSource?.referenceId === 'string' && managedSource.referenceId.trim()) ||
    undefined;
  const resourceId =
    (typeof managedSource?.resourceId === 'string' && managedSource.resourceId.trim()) || undefined;
  const resourceTypeRaw =
    typeof managedSource?.resourceType === 'string' ? managedSource.resourceType.trim() : '';
  const resourceType =
    resourceTypeRaw === 'agent' ||
    resourceTypeRaw === 'task' ||
    resourceTypeRaw === 'skill' ||
    resourceTypeRaw === 'custom_tool'
      ? resourceTypeRaw
      : 'agent';

  if (referenceId || sourceUrl?.startsWith('aglit-ai://aglits')) {
    return {
      referenceId,
      slug:
        (typeof managedSource?.slug === 'string' && managedSource.slug.trim()) ||
        parsePackageSlug(sourceUrl) ||
        undefined,
      resourceType,
      resourceId,
      companyId:
        (typeof managedSource?.companyId === 'string' && managedSource.companyId.trim()) ||
        undefined,
      organizationId:
        (typeof managedSource?.organizationId === 'string' &&
          managedSource.organizationId.trim()) ||
        undefined,
      teamId:
        (typeof managedSource?.teamId === 'string' && managedSource.teamId.trim()) || undefined,
      companyName:
        (typeof managedSource?.companyName === 'string' && managedSource.companyName.trim()) ||
        undefined,
      organizationName:
        (typeof managedSource?.organizationName === 'string' &&
          managedSource.organizationName.trim()) ||
        undefined,
      teamName:
        (typeof managedSource?.teamName === 'string' && managedSource.teamName.trim()) || undefined,
      companyLogoUrl:
        (typeof managedSource?.companyLogoUrl === 'string' &&
          managedSource.companyLogoUrl.trim()) ||
        undefined,
      sourceUrl,
    };
  }

  const packageSlug = parsePackageSlug(importSource?.sourceUrl);
  if (!activeAccess || !packageSlug || packageSlug !== activeAccess.slug.toLowerCase()) {
    return null;
  }

  return {
    referenceId: activeAccess.referenceId,
    slug: activeAccess.slug,
    resourceType: 'agent',
    resourceId: agent.id,
    companyId: activeAccess.companyId,
    organizationId: activeAccess.organizationId,
    teamId: activeAccess.teamId,
    companyName: activeAccess.companyName,
    organizationName: activeAccess.organizationName,
    teamName: activeAccess.teamName,
    companyLogoUrl: activeAccess.companyLogoUrl,
    sourceUrl: importSource?.sourceUrl as string,
  };
};

const hasImportedPrefix = (name: string | undefined): boolean =>
  /^\[imported\]\s*/i.test((name || '').trim());

const stripImportedPrefix = (name: string | undefined): string =>
  (name || '')
    .trim()
    .replace(/^\[imported\]\s*/i, '')
    .trim();

const getManagedTaskSource = (task: unknown): ManagedSource | null => {
  if (!task || typeof task !== 'object') {
    return null;
  }
  const taskRecord = task as Record<string, unknown>;
  const source = taskRecord.managedSource;
  const sourceRecord =
    source && typeof source === 'object' ? (source as Record<string, unknown>) : null;
  const managedSourceUrl =
    typeof taskRecord.managedSourceUrl === 'string' && taskRecord.managedSourceUrl.trim().length > 0
      ? taskRecord.managedSourceUrl.trim()
      : undefined;
  const referenceId =
    typeof sourceRecord?.referenceId === 'string' && sourceRecord.referenceId.trim().length > 0
      ? sourceRecord.referenceId.trim()
      : undefined;

  if (!referenceId && !managedSourceUrl) {
    return null;
  }

  return {
    referenceId,
    slug:
      (typeof sourceRecord?.slug === 'string' && sourceRecord.slug.trim().length > 0
        ? sourceRecord.slug.trim()
        : undefined) ||
      parsePackageSlug(managedSourceUrl) ||
      undefined,
    resourceType: 'task',
    resourceId:
      typeof taskRecord.id === 'string' && taskRecord.id.trim().length > 0
        ? taskRecord.id.trim()
        : undefined,
    companyId:
      typeof sourceRecord?.companyId === 'string' && sourceRecord.companyId.trim().length > 0
        ? sourceRecord.companyId.trim()
        : undefined,
    organizationId:
      typeof sourceRecord?.organizationId === 'string' &&
      sourceRecord.organizationId.trim().length > 0
        ? sourceRecord.organizationId.trim()
        : undefined,
    teamId:
      typeof sourceRecord?.teamId === 'string' && sourceRecord.teamId.trim().length > 0
        ? sourceRecord.teamId.trim()
        : undefined,
    companyName:
      typeof sourceRecord?.companyName === 'string' && sourceRecord.companyName.trim().length > 0
        ? sourceRecord.companyName.trim()
        : undefined,
    organizationName:
      typeof sourceRecord?.organizationName === 'string' &&
      sourceRecord.organizationName.trim().length > 0
        ? sourceRecord.organizationName.trim()
        : undefined,
    teamName:
      typeof sourceRecord?.teamName === 'string' && sourceRecord.teamName.trim().length > 0
        ? sourceRecord.teamName.trim()
        : undefined,
    companyLogoUrl:
      typeof sourceRecord?.companyLogoUrl === 'string' &&
      sourceRecord.companyLogoUrl.trim().length > 0
        ? sourceRecord.companyLogoUrl.trim()
        : undefined,
    sourceUrl: managedSourceUrl,
  };
};

interface HomePageProps {
  onNavigateToAgents?: () => void;
}

type LaunchOptions = {
  examplePhraseTagFilter?: string | string[] | null;
};

// Memoized agent card to prevent unnecessary re-renders during scroll
// Matches the web/mobile app design: no icon, description, no example phrases
const AgentCard = memo(function AgentCard({
  agent,
  onLaunchAgent,
  onNavigateToAgent,
  examplePhraseTagFilter,
  defaultDescription,
}: {
  agent: Agent;
  onLaunchAgent: (
    agentId: string,
    examplePhrase?: AgentExamplePhrase | string,
    options?: LaunchOptions,
    mode?: ChatUIMode
  ) => void;
  onNavigateToAgent: (agentId: string) => void;
  examplePhraseTagFilter?: string | string[] | null;
  defaultDescription: string;
}) {
  const { t } = useTypedTranslation();
  const trimmedDescription = agent.shortDescription?.trim() || agent.description?.trim();
  const displayDescription = trimmedDescription
    ? `${trimmedDescription.slice(0, 160)}${trimmedDescription.length > 160 ? '…' : ''}`
    : defaultDescription;

  const launchOptions = useMemo<LaunchOptions | undefined>(() => {
    if (typeof examplePhraseTagFilter === 'undefined') {
      return undefined;
    }
    return { examplePhraseTagFilter };
  }, [examplePhraseTagFilter]);

  return (
    <article
      key={agent.id}
      className="flex h-full flex-col justify-between rounded-xl border border-sky-400/25 bg-slate-950/70 p-3.5 transition hover:border-sky-400/45 hover:bg-slate-950/85 sm:rounded-2xl sm:p-4"
    >
      <div className="space-y-2.5">
        <button
          type="button"
          onClick={() => onNavigateToAgent(agent.id)}
          className="text-[15px] font-semibold text-slate-50 line-clamp-2 text-left transition-colors hover:text-sky-200 cursor-pointer focus:outline-none sm:text-base"
        >
          {agent.name}
        </button>
        <p className="text-xs text-slate-300 line-clamp-3 sm:text-sm">{displayDescription}</p>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-1.5 sm:mt-5 sm:gap-2">
        <button
          type="button"
          onClick={() => onLaunchAgent(agent.id, undefined, launchOptions, 'text')}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-blue-400/40 bg-gradient-to-r from-sky-500 via-blue-500 to-indigo-500 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-[0_10px_25px_-12px_rgba(37,99,235,0.7)] transition hover:border-blue-300/60 hover:shadow-[0_14px_28px_-14px_rgba(37,99,235,0.8)] sm:rounded-xl sm:px-3 sm:py-2 sm:text-xs"
        >
          <MessageSquare size={13} />
          {t('toolRequest.chat')}
        </button>
        <button
          type="button"
          onClick={() => onLaunchAgent(agent.id, undefined, launchOptions, 'voice')}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-600/60 bg-slate-900/80 px-2.5 py-1.5 text-[11px] font-semibold text-slate-100 shadow-[0_8px_18px_-10px_rgba(15,23,42,0.8)] transition hover:border-slate-500/70 hover:bg-slate-900 sm:rounded-xl sm:px-3 sm:py-2 sm:text-xs"
        >
          <VoiceBarsIcon className="h-3 w-3 sm:h-3.5 sm:w-3.5" />
          {t('webApp.appPortal.speak')}
        </button>
      </div>
    </article>
  );
});

export function HomePage({ onNavigateToAgents }: HomePageProps) {
  const { t } = useTypedTranslation();
  usePerformanceMonitor('HomePage');
  useWhyDidYouUpdate('HomePage', { onNavigateToAgents });
  const toast = useToast();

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
  const { data: tasks = [] } = useTasks();
  const activeAglitAccess = useAglitAccessStore(state => state.activeAccess);
  const forcedReferenceId = useMemo(() => {
    if (typeof window === 'undefined') {
      return null;
    }

    const chatMode = (window as any).__CHAT_MODE__;
    const isRemoteSurface =
      chatMode === 'public' ||
      chatMode === 'user' ||
      window.location.pathname.includes('/remote-access');
    if (!isRemoteSurface) {
      return null;
    }

    const queryValue = new URLSearchParams(window.location.search).get('aglitReferenceId');
    if (typeof queryValue === 'string' && queryValue.trim().length > 0) {
      return queryValue.trim();
    }

    const activeReferenceId = activeAglitAccess?.referenceId?.trim();
    return activeReferenceId && activeReferenceId.length > 0 ? activeReferenceId : null;
  }, [activeAglitAccess?.referenceId]);
  const [availableAglitReferences, setAvailableAglitReferences] = useState<HomeTrackedReference[]>(
    []
  );
  const [selectedScopeValue, setSelectedScopeValue] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      try {
        const stored = window.localStorage.getItem(HOME_RESOURCE_SCOPE_STORAGE_KEY);
        if (typeof stored === 'string' && stored.trim().length > 0) {
          return stored.trim();
        }
      } catch {
        // Ignore storage read failures.
      }
    }
    return HOME_AGLIT_SCOPE_ALL_VALUE;
  });
  const runTaskMutation = useRunTask();
  const setCurrentAgent = useAgentStore(state => state.setCurrentAgent);
  const openSettings = useSettingsStore(state => state.openSettings);
  const [_remoteConfigStatus, setRemoteConfigStatus] = useState<Record<string, boolean>>({});
  const fetchPreferredProvider = useCallback(async (): Promise<{
    provider: Provider;
    model?: string;
  }> => {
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
      console.error('❌ [HomePage] Failed to resolve preferred provider:', error);
      return {
        provider: preferredProviderRef.current,
        model: preferredModelRef.current,
      };
    }
  }, []);
  const [showChatDialog, setShowChatDialog] = useState(false);
  const [sessionAgentId, setSessionAgentId] = useState('');
  const [, setSessionProvider] = useState<Provider>('codex');
  const [, setSessionModel] = useState<string | undefined>(undefined);
  const preferredProviderRef = useRef<Provider>('codex');
  const preferredModelRef = useRef<string | undefined>(undefined);
  const [sessionInitialMessage, setSessionInitialMessage] = useState('');
  const [sessionAutoLaunch, setSessionAutoLaunch] = useState(false);
  const [sessionMode, setSessionMode] = useState<ChatUIMode>('text');
  const [chatDialogKey, setChatDialogKey] = useState(0);
  const [sessionInitialSession, setSessionInitialSession] = useState<SessionConversation | null>(
    null
  );
  const [sessionContext, setSessionContext] = useState<string | null>(null);
  const [sessionExampleTagFilter, setSessionExampleTagFilter] = useState<string | string[] | null>(
    null
  );
  const [runningTaskId, setRunningTaskId] = useState<string | null>(null);
  const pendingNavigation = useSessionNavigationStore(state => state.pendingRequest);
  const consumeNavigation = useSessionNavigationStore(state => state.consumeNavigation);
  const preferredUIMode = useProviderSettingsStore(state => state.preferredUIMode);
  const canUseWindowedOverlay = useMemo(() => {
    if (typeof window === 'undefined') {
      return false;
    }
    return Boolean((window as any).electronAPI?.avatarMode?.enable);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const loadAglitReferences = async () => {
      try {
        const toolResult = await executeTool({
          toolName: 'p1_aglit',
          args: {
            action: 'list_references',
          },
          x_aglit_ai_tool_reason: 'UI: Load Aglit references for Home widgets',
          userHidden: true,
          hiddenFromConversation: true,
        });
        const response = toolResult.success
          ? (toolResult.data as unknown as HomeReferencesResponse)
          : null;
        if (!response?.success || !Array.isArray(response.references)) {
          if (!cancelled) {
            setAvailableAglitReferences([]);
          }
          return;
        }
        const normalized = response.references
          .map(reference => {
            const id = typeof reference?.id === 'string' ? reference.id.trim() : '';
            const slug = typeof reference?.slug === 'string' ? reference.slug.trim() : '';
            const displayName =
              typeof reference?.displayName === 'string' && reference.displayName.trim().length > 0
                ? reference.displayName.trim()
                : undefined;
            const scopeType =
              reference?.scopeType === 'company' ||
              reference?.scopeType === 'organization' ||
              reference?.scopeType === 'team'
                ? reference.scopeType
                : undefined;
            const scopeId =
              typeof reference?.scopeId === 'string' && reference.scopeId.trim().length > 0
                ? reference.scopeId.trim()
                : undefined;
            const companyId =
              (typeof reference?.companyId === 'string' && reference.companyId.trim()) ||
              (scopeType === 'company' ? scopeId : undefined);
            const companyName =
              (typeof reference?.companyName === 'string' && reference.companyName.trim()) ||
              displayName ||
              undefined;

            return {
              ...reference,
              id,
              slug,
              displayName,
              scopeType,
              scopeId,
              companyId,
              companyName,
              organizationId:
                typeof reference?.organizationId === 'string' &&
                reference.organizationId.trim().length > 0
                  ? reference.organizationId.trim()
                  : undefined,
              teamId:
                typeof reference?.teamId === 'string' && reference.teamId.trim().length > 0
                  ? reference.teamId.trim()
                  : undefined,
              organizationName:
                typeof reference?.organizationName === 'string' &&
                reference.organizationName.trim().length > 0
                  ? reference.organizationName.trim()
                  : undefined,
              teamName:
                typeof reference?.teamName === 'string' && reference.teamName.trim().length > 0
                  ? reference.teamName.trim()
                  : undefined,
            };
          })
          .filter(
            reference =>
              reference.id.length > 0 && reference.slug.length > 0 && !!reference.companyId
          )
          .sort((left, right) =>
            (left.displayName || left.slug || left.id).localeCompare(
              right.displayName || right.slug || right.id
            )
          );
        if (!cancelled) {
          setAvailableAglitReferences(normalized);
        }
      } catch {
        if (!cancelled) {
          setAvailableAglitReferences([]);
        }
      }
    };

    void loadAglitReferences();
    return () => {
      cancelled = true;
    };
  }, []);

  const companyScopedReferences = useMemo(
    () =>
      availableAglitReferences.filter(
        reference =>
          typeof reference.companyId === 'string' && reference.companyId.trim().length > 0
      ),
    [availableAglitReferences]
  );

  const teamScopeOptions = useMemo<HomeScopeOption[]>(() => {
    const byTeam = new Map<string, HomeScopeOption>();
    for (const reference of companyScopedReferences) {
      const teamId = reference.teamId?.trim();
      if (!teamId || byTeam.has(teamId)) {
        continue;
      }
      byTeam.set(teamId, {
        value: `team:${teamId}`,
        label: reference.teamName || teamId,
        kind: 'team',
        scopeId: teamId,
      });
    }
    return Array.from(byTeam.values()).sort((left, right) => left.label.localeCompare(right.label));
  }, [companyScopedReferences]);

  const companyScopeOptions = useMemo<HomeScopeOption[]>(() => {
    const byCompany = new Map<string, HomeScopeOption>();
    for (const reference of companyScopedReferences) {
      const companyId = reference.companyId?.trim();
      if (!companyId || byCompany.has(companyId)) {
        continue;
      }
      byCompany.set(companyId, {
        value: `company:${companyId}`,
        label: reference.companyName || companyId,
        kind: 'company',
        scopeId: companyId,
      });
    }
    return Array.from(byCompany.values()).sort((left, right) =>
      left.label.localeCompare(right.label)
    );
  }, [companyScopedReferences]);

  const organizationScopeOptions = useMemo<HomeScopeOption[]>(() => {
    const byOrg = new Map<string, HomeScopeOption>();
    for (const reference of companyScopedReferences) {
      const organizationId = reference.organizationId?.trim();
      if (!organizationId || byOrg.has(organizationId)) {
        continue;
      }
      byOrg.set(organizationId, {
        value: `organization:${organizationId}`,
        label: reference.organizationName || organizationId,
        kind: 'organization',
        scopeId: organizationId,
      });
    }
    return Array.from(byOrg.values()).sort((left, right) => left.label.localeCompare(right.label));
  }, [companyScopedReferences]);

  const forcedReferenceScopeOption = useMemo<HomeScopeOption | null>(() => {
    if (!forcedReferenceId) {
      return null;
    }

    const label =
      activeAglitAccess?.displayName?.trim() ||
      activeAglitAccess?.companyName?.trim() ||
      activeAglitAccess?.slug?.trim() ||
      forcedReferenceId;

    return {
      value: `reference:${forcedReferenceId}`,
      label,
      kind: 'reference',
      scopeId: forcedReferenceId,
    };
  }, [
    activeAglitAccess?.companyName,
    activeAglitAccess?.displayName,
    activeAglitAccess?.slug,
    forcedReferenceId,
  ]);

  const allScopeOptions = useMemo<HomeScopeOption[]>(
    () =>
      forcedReferenceScopeOption
        ? [forcedReferenceScopeOption]
        : [
            {
              value: HOME_AGLIT_SCOPE_ALL_VALUE,
              label: 'View All',
              kind: 'all',
            },
            ...teamScopeOptions,
            ...organizationScopeOptions,
            ...companyScopeOptions,
          ],
    [companyScopeOptions, forcedReferenceScopeOption, organizationScopeOptions, teamScopeOptions]
  );

  useEffect(() => {
    if (forcedReferenceScopeOption) {
      return;
    }
    try {
      window.localStorage.setItem(HOME_RESOURCE_SCOPE_STORAGE_KEY, selectedScopeValue);
    } catch {
      // Ignore storage write failures.
    }
  }, [forcedReferenceScopeOption, selectedScopeValue]);

  useEffect(() => {
    if (!forcedReferenceScopeOption) {
      return;
    }
    if (selectedScopeValue === forcedReferenceScopeOption.value) {
      return;
    }
    setSelectedScopeValue(forcedReferenceScopeOption.value);
  }, [forcedReferenceScopeOption, selectedScopeValue]);

  useEffect(() => {
    if (allScopeOptions.some(option => option.value === selectedScopeValue)) {
      return;
    }
    setSelectedScopeValue(forcedReferenceScopeOption?.value ?? HOME_AGLIT_SCOPE_ALL_VALUE);
  }, [allScopeOptions, forcedReferenceScopeOption?.value, selectedScopeValue]);

  const selectedScope = useMemo<HomeScopeOption>(() => {
    if (forcedReferenceScopeOption) {
      return forcedReferenceScopeOption;
    }
    const found = allScopeOptions.find(option => option.value === selectedScopeValue);
    if (found) {
      return found;
    }
    return {
      value: HOME_AGLIT_SCOPE_ALL_VALUE,
      label: 'View All',
      kind: 'all',
    };
  }, [allScopeOptions, forcedReferenceScopeOption, selectedScopeValue]);

  const homeWidgetScopeFilter = useMemo<
    | {
        kind: HomeScopeKind;
        scopeId?: string;
      }
    | undefined
  >(() => {
    if (selectedScope.kind === 'all') {
      return { kind: 'all' };
    }
    return {
      kind: selectedScope.kind,
      scopeId: selectedScope.scopeId,
    };
  }, [selectedScope]);

  const scopeMatchesManagedSource = useCallback(
    (source: ManagedSource | null | undefined): boolean => {
      if (selectedScope.kind === 'all') {
        return true;
      }
      if (!source) {
        return false;
      }

      if (selectedScope.kind === 'team') {
        return normalizeScopeToken(source.teamId) === normalizeScopeToken(selectedScope.scopeId);
      }
      if (selectedScope.kind === 'reference') {
        return (
          normalizeScopeToken(source.referenceId) === normalizeScopeToken(selectedScope.scopeId)
        );
      }
      if (selectedScope.kind === 'company') {
        return normalizeScopeToken(source.companyId) === normalizeScopeToken(selectedScope.scopeId);
      }
      if (selectedScope.kind === 'organization') {
        return (
          normalizeScopeToken(source.organizationId) === normalizeScopeToken(selectedScope.scopeId)
        );
      }
      return false;
    },
    [selectedScope]
  );

  const scopedAgents = useMemo(() => {
    const baseAgents = (() => {
      if (selectedScope.kind === 'all') {
        return agents;
      }
      const matched = agents.filter(agent => {
        const managed = resolveManagedSource(agent, activeAglitAccess);
        return scopeMatchesManagedSource(managed);
      });
      if (matched.length > 0) {
        return matched;
      }
      return [];
    })();
    const managedNonLegacyNames = new Set(
      baseAgents
        .filter(agent => {
          const managed = resolveManagedSource(agent);
          return Boolean(managed) && !hasImportedPrefix(agent.name);
        })
        .map(agent => stripImportedPrefix(agent.name).toLowerCase())
    );

    return baseAgents.filter(agent => {
      const importSourceUrl =
        typeof (agent as any)?.importSource?.sourceUrl === 'string'
          ? (agent as any).importSource.sourceUrl.trim()
          : '';
      const isLegacyPackageImported =
        hasImportedPrefix(agent.name) && /^package:@aglit-ai\/[a-z0-9-_.]+$/i.test(importSourceUrl);
      if (!isLegacyPackageImported) {
        return true;
      }
      const normalizedName = stripImportedPrefix(agent.name).toLowerCase();
      return !managedNonLegacyNames.has(normalizedName);
    });
  }, [activeAglitAccess, agents, scopeMatchesManagedSource, selectedScope.kind]);

  const scopedTasks = useMemo(() => {
    if (selectedScope.kind === 'all') {
      return tasks;
    }
    const matched = tasks.filter(task => scopeMatchesManagedSource(getManagedTaskSource(task)));
    if (matched.length > 0) {
      return matched;
    }
    return [];
  }, [scopeMatchesManagedSource, selectedScope.kind, tasks]);

  const handleAglitScopeChange = useCallback(
    (value: string) => {
      if (!allScopeOptions.some(option => option.value === value)) {
        return;
      }
      setSelectedScopeValue(value);
    },
    [allScopeOptions]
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
    if (agents.length === 0) return;

    // Use setTimeout to defer the status checks after the initial render
    const deferredCheck = () => {
      const checkRemoteStatus = async () => {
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
        }
      };

      checkRemoteStatus();
    };

    // Run the first check after the render is complete
    const initialCheckTimer = setTimeout(deferredCheck, 0);

    // Set up recurring checks every 30 seconds
    const interval = setInterval(deferredCheck, 30000);

    return () => {
      clearTimeout(initialCheckTimer);
      clearInterval(interval);
    };
  }, [scopedAgents]);

  const featuredAgents = useMemo(
    () =>
      scopedAgents.filter(
        agent =>
          agent.id === AGLIT_ASSISTANT_ID ||
          !agent?.categories?.includes('System') ||
          Boolean(resolveManagedSource(agent, activeAglitAccess))
      ),
    [AGLIT_ASSISTANT_ID, activeAglitAccess, scopedAgents]
  );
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

  useEffect(() => {
    void refreshAgents();
  }, [activeAglitAccess?.referenceId, refreshAgents]);

  useEffect(() => {
    // Defer the provider fetch to not block initial render
    const providerFetchTimer = setTimeout(() => {
      void fetchPreferredProvider();
    }, 0);

    return () => {
      clearTimeout(providerFetchTimer);
    };
  }, [fetchPreferredProvider, setSessionProvider]);

  useEffect(() => {
    if (!pendingNavigation) {
      return;
    }

    applyRootAgentContext(null);
    setSessionAgentId(pendingNavigation.agentId);
    setSessionProvider(pendingNavigation.provider);
    preferredProviderRef.current = pendingNavigation.provider;
    setSessionModel(preferredModelRef.current);
    setSessionInitialSession(pendingNavigation.session);
    setSessionInitialMessage('');
    setSessionAutoLaunch(false);
    setSessionMode('text');
    setSessionContext(null);
    setChatDialogKey(prev => prev + 1);
    setShowChatDialog(true);
    consumeNavigation();
  }, [applyRootAgentContext, consumeNavigation, pendingNavigation]);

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
        console.error('❌ [HomePage] Failed to open session dialog:', error);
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
      enableWindowedOverlay,
      fetchPreferredProvider,
      preferredUIMode,
      sessionExampleTagFilter,
    ]
  );

  const handleNavigateToAgent = useCallback(
    (agentId: string) => {
      setCurrentAgent(agentId);
      onNavigateToAgents?.();
    },
    [setCurrentAgent, onNavigateToAgents]
  );

  const handleLaunchTask = useCallback(
    async (taskId: string, taskName: string) => {
      if (runTaskMutation.isPending) {
        return;
      }
      setRunningTaskId(taskId);
      try {
        await runTaskMutation.mutateAsync({ taskId, triggerSource: 'manual' });
        toast.success(t('home.tasks.launchedToast', { name: taskName }));
      } catch (error) {
        toast.error(t('home.tasks.launchFailedToast', { name: taskName }));
        console.error('[HomePage] Failed to launch task:', error);
      } finally {
        setRunningTaskId(current => (current === taskId ? null : current));
      }
    },
    [runTaskMutation, t, toast]
  );

  return (
    <div className="relative flex h-full min-h-full flex-col overflow-x-hidden overflow-y-auto bg-gradient-to-br from-slate-950 via-slate-900/90 to-slate-950 text-slate-100">
      {/* Grid overlay */}
      <div className="pointer-events-none fixed inset-0 bg-[linear-gradient(rgba(56,189,248,0.03)_1px,transparent_1px),linear-gradient(90deg,rgba(56,189,248,0.03)_1px,transparent_1px)] bg-[size:100px_100px] [mask-image:radial-gradient(ellipse_80%_50%_at_50%_50%,#000_70%,transparent_110%)]" />

      {/* Floating particles */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        {[...Array(12)].map((_, i) => (
          <div
            key={i}
            className="absolute rounded-full animate-pulse"
            style={{
              width: `${2 + Math.random() * 3}px`,
              height: `${2 + Math.random() * 3}px`,
              background:
                i % 3 === 0
                  ? 'rgba(56, 189, 248, 0.4)'
                  : i % 3 === 1
                    ? 'rgba(37, 99, 235, 0.4)'
                    : 'rgba(147, 197, 253, 0.3)',
              left: `${10 + ((i * 7) % 80)}%`,
              top: `${5 + ((i * 11) % 40)}%`,
              animationDelay: `${i * 0.3}s`,
              animationDuration: `${2 + (i % 3)}s`,
            }}
          />
        ))}
      </div>

      {/* Content Container - centered vertically */}
      <div className="relative z-10 mx-auto flex w-full max-w-4xl flex-1 flex-col px-3 pb-4 pt-3 sm:px-5 sm:pb-6 sm:pt-5">
        <div className="my-auto w-full">
          {allScopeOptions.length > 1 && !forcedReferenceScopeOption ? (
            <div className="mb-3 flex items-center justify-end">
              <select
                value={selectedScope.value}
                onChange={event => handleAglitScopeChange(event.target.value)}
                className="max-w-[14rem] rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-medium text-slate-100 outline-none transition hover:border-slate-600 focus:border-sky-400/70 sm:max-w-[18rem] sm:text-xs"
              >
                <option value={HOME_AGLIT_SCOPE_ALL_VALUE}>View All</option>
                {teamScopeOptions.length > 0 ? (
                  <optgroup label="Teams">
                    {teamScopeOptions.map(option => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
                {organizationScopeOptions.length > 0 ? (
                  <optgroup label="Organizations">
                    {organizationScopeOptions.map(option => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
                {companyScopeOptions.length > 0 ? (
                  <optgroup label="Companies">
                    {companyScopeOptions.map(option => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
              </select>
            </div>
          ) : null}

          <HomeAglitWidgetsRow scopeFilter={homeWidgetScopeFilter} />

          {homeTasks.length > 0 && (
            <section className="mb-4 sm:mb-5">
              <div className="mb-4 flex items-center gap-2">
                <CalendarClock className="h-3.5 w-3.5 text-sky-400 sm:h-4 sm:w-4" />
                <div>
                  <h2 className="text-sm font-semibold text-slate-50 sm:text-base">
                    {t('home.tasks.title')}
                  </h2>
                  <p className="text-xs text-slate-400">{t('mobileApp.tasks.subtitle')}</p>
                </div>
              </div>
              <div className="flex flex-nowrap gap-2 overflow-x-auto px-1 pb-1">
                {homeTasks.map(task => {
                  const taskName = task.name?.trim() || t('home.tasks.untitledTask');
                  const isRunning = runningTaskId === task.id && runTaskMutation.isPending;
                  return (
                    <button
                      key={task.id}
                      type="button"
                      onClick={() => void handleLaunchTask(task.id, taskName)}
                      disabled={runTaskMutation.isPending}
                      className="flex w-[14.5rem] shrink-0 items-center gap-2 rounded-lg border border-sky-400/25 bg-slate-950/70 px-2 py-1.5 text-left transition hover:border-sky-300/45 hover:bg-slate-900/80 disabled:cursor-not-allowed disabled:opacity-60 sm:w-[15.5rem] sm:px-2.5"
                      aria-label={t('home.tasks.launchTask', { name: taskName })}
                      title={
                        isRunning
                          ? t('home.tasks.launching')
                          : t('home.tasks.launchTask', { name: taskName })
                      }
                    >
                      <span className="flex-1 truncate text-xs text-slate-200" title={taskName}>
                        {taskName}
                      </span>
                      <span
                        aria-hidden="true"
                        className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-md border border-sky-400/40 bg-sky-500/10 text-sky-300 sm:h-6 sm:w-6"
                      >
                        <PlayCircle size={12} />
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* Your Agents Section */}
          <section>
            <div className="flex items-center gap-2 mb-4">
              <Sparkles className="h-3.5 w-3.5 text-sky-400 sm:h-4 sm:w-4" />
              <div>
                <h2 className="text-sm font-semibold text-slate-50 sm:text-base">
                  {t('home.agentsSection.title')}
                </h2>
                <p className="text-xs text-slate-400">{t('home.agentsSection.subtitle')}</p>
              </div>
            </div>
            {featuredAgents.length === 0 ? (
              <div className="flex min-h-[160px] w-full items-center justify-center rounded-xl border border-slate-800/60 bg-slate-900/70 p-5 text-center text-xs text-slate-400">
                <div className="space-y-2 max-w-sm">
                  <p>{t('home.emptyAgents.title')}</p>
                  <p className="text-[11px] text-slate-500">{t('home.emptyAgents.description')}</p>
                  <button
                    type="button"
                    onClick={onNavigateToAgents}
                    className="inline-flex items-center gap-2 rounded-md bg-blue-600/20 px-3 py-1.5 text-xs font-medium text-blue-100 shadow-sm transition hover:bg-blue-600/30"
                  >
                    {t('home.emptyAgents.buildFirst')}
                    <span aria-hidden>→</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="overflow-x-auto pb-1 pl-0 pr-1">
                <div className="inline-flex min-w-max gap-2.5 sm:gap-3">
                  {featuredAgents.map(agent => {
                    return (
                      <div
                        key={agent.id}
                        className="min-w-[14.5rem] shrink-0 basis-[14.5rem] max-w-[14.5rem] sm:min-w-[16rem] sm:basis-[16rem] sm:max-w-[16rem]"
                      >
                        <AgentCard
                          agent={agent}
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
            )}
          </section>

          {/* Build Something New Section */}
          <section className="mb-6 pt-2 sm:mb-8 sm:pt-3">
            <div className="flex items-center gap-2 mb-4">
              <Sparkles className="h-3.5 w-3.5 text-sky-400 sm:h-4 sm:w-4" />
              <div>
                <h2 className="text-sm font-semibold text-slate-50 sm:text-base">
                  {t('home.buildSection.title')}
                </h2>
                <p className="text-xs text-slate-400">{t('home.buildSection.subtitle')}</p>
              </div>
            </div>
            <div className="grid max-w-2xl gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {/* Build Agents Card */}
              <button
                type="button"
                onClick={openBuildAgentDialog}
                className="group flex flex-1 flex-col rounded-xl border border-sky-400/25 bg-slate-950/70 p-2.5 text-left transition hover:border-sky-400/45 hover:bg-slate-950/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60 sm:p-3"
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
                <div className="mt-auto inline-flex items-center gap-1 rounded-lg border border-sky-400/30 bg-sky-500/10 px-2 py-1 text-[10px] font-semibold text-sky-200 transition group-hover:border-sky-400/50 group-hover:bg-sky-500/20 group-hover:text-sky-100 sm:px-2.5 sm:text-[11px]">
                  <span>{t('home.build')}</span>
                  <ChevronRight className="h-3 w-3 transition group-hover:translate-x-0.5" />
                </div>
              </button>

              {/* Build Tools Card */}
              <button
                type="button"
                onClick={openBuildToolDialog}
                className="group flex flex-1 flex-col rounded-xl border border-sky-400/25 bg-slate-950/70 p-2.5 text-left transition hover:border-sky-400/45 hover:bg-slate-950/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60 sm:p-3"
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
                <div className="mt-auto inline-flex items-center gap-1 rounded-lg border border-sky-400/30 bg-sky-500/10 px-2 py-1 text-[10px] font-semibold text-sky-200 transition group-hover:border-sky-400/50 group-hover:bg-sky-500/20 group-hover:text-sky-100 sm:px-2.5 sm:text-[11px]">
                  <span>{t('home.build')}</span>
                  <ChevronRight className="h-3 w-3 transition group-hover:translate-x-0.5" />
                </div>
              </button>

              {/* Build Tasks Card */}
              <button
                type="button"
                onClick={openBuildTaskDialog}
                className="group flex flex-1 flex-col rounded-xl border border-sky-400/25 bg-slate-950/70 p-2.5 text-left transition hover:border-sky-400/45 hover:bg-slate-950/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60 sm:p-3"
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
                <div className="mt-auto inline-flex items-center gap-1 rounded-lg border border-sky-400/30 bg-sky-500/10 px-2 py-1 text-[10px] font-semibold text-sky-200 transition group-hover:border-sky-400/50 group-hover:bg-sky-500/20 group-hover:text-sky-100 sm:px-2.5 sm:text-[11px]">
                  <span>{t('home.build')}</span>
                  <ChevronRight className="h-3 w-3 transition group-hover:translate-x-0.5" />
                </div>
              </button>
            </div>
          </section>

          {/* Anywhere Access Banner */}
          <section className="mt-6 sm:mt-8">
            <button
              type="button"
              onClick={() => openSettings()}
              className="flex w-full items-center gap-3 rounded-xl border border-sky-400/20 bg-gradient-to-r from-slate-900/80 via-slate-900/60 to-slate-900/80 px-3 py-2.5 text-left transition hover:border-sky-400/40 hover:bg-slate-900/90 cursor-pointer sm:gap-4 sm:px-4 sm:py-3"
            >
              <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full border border-sky-400/30 bg-sky-500/20 sm:h-10 sm:w-10">
                <Globe className="h-[18px] w-[18px] text-sky-400 sm:h-5 sm:w-5" />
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
                    className="text-sky-400 hover:text-sky-300 underline underline-offset-2"
                    onClick={e => e.stopPropagation()}
                  >
                    {t('home.anywhereAccess.downloadApp')}
                  </a>
                  <span>{t('home.anywhereAccess.or')}</span>
                  <a
                    href="https://play.google.com/store/apps/details?id=ai.aglit.mobile"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-sky-400 hover:text-sky-300 underline underline-offset-2"
                    onClick={e => e.stopPropagation()}
                  >
                    {t('home.anywhereAccess.downloadAndroidApp')}
                  </a>{' '}
                  {t('home.anywhereAccess.bestExperience')}
                </p>
              </div>
            </button>
          </section>
        </div>
      </div>

      {showChatDialog && !canUseWindowedOverlay && sessionAgentId ? (
        <div className="fixed inset-0 z-50 bg-slate-950">
          <ChatDialog
            key={`home-session-${chatDialogKey}`}
            isOpen={showChatDialog}
            onClose={() => setShowChatDialog(false)}
            agentId={sessionAgentId}
            mode={sessionMode}
            initialMessage={sessionInitialMessage}
            autoLaunch={sessionAutoLaunch}
            onAutoLaunchComplete={() => setSessionAutoLaunch(false)}
            initialSession={sessionInitialSession}
            allowSessionActions={true}
            useOverlayChrome={false}
            useCardChrome={false}
            containerClassName="flex h-full min-h-0 bg-slate-950"
            layout="public"
            allowAgentNavigation={false}
            headerVariant="publicChat"
            sessionContext={sessionContext}
            examplePhraseTagFilter={sessionExampleTagFilter}
            voiceInputModeOverride="voice"
            allowAppCapture={true}
          />
        </div>
      ) : null}
    </div>
  );
}
