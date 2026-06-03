import { useCallback, useMemo } from 'react';
import { Alert } from 'react-native';

import { ClipboardCheck, MessageSquare, Terminal } from 'lucide-react-native';

import { buildWorkspaceReferenceAssetPath } from '@aglit-ai/types';

import { REMOTE_ACCESS_API_URL } from '../config/mobileRuntimeConfig';
import {
  MOBILE_MYRA_PERSONALIZATION_AGENT_ID,
  runMobilePersonalizationRefresh,
} from '../components/home/mobilePersonalizationRefresh';
import { useChatLandingSuggestions } from '../components/home/useChatLandingSuggestions';
import { useMobileActiveSessionsStore } from '../stores/mobile-active-sessions-store';
import { useMobileTaskRunnerStore } from '../stores/mobile-task-runner-store';
import { formatMobileTaskTriggerHint } from '../utils/taskTriggerHint';
import { useMobileChatLandingBackgroundSelection } from './useMobileChatLandingBackgroundSelection';
import { useMobileChatLandingMediaAssets } from './useMobileChatLandingMediaAssets';
import { useMobileChatLandingPickerEffects } from './useMobileChatLandingPickerEffects';
import type { MobileToolExecutor } from './useMobileToolExecutors';

type TaskRecord = {
  id: string;
  title?: string;
  name?: string;
  description?: string;
  imageUrl?: string;
  isPersonalized?: boolean;
  [key: string]: unknown;
};

const truncatePhrase = (phrase: string, maxChars: number): string => {
  const normalized = phrase.trim();
  if (normalized.length <= maxChars) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(0, maxChars - 3)).trimEnd()}...`;
};

const buildTryPhraseLabel = (
  prefix: 'Try asking' | 'Try saying',
  phrase: string,
  maxPhraseChars: number
): string => `${prefix} "${truncatePhrase(phrase, maxPhraseChars).replace(/"/g, "'")}"`;

const resolveProviderOverrideFromPhrase = (
  phrase: string
): 'codex' | 'claude' | 'gemini' | null => {
  const normalized = phrase.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  if (normalized.includes('use codex')) {
    return 'codex';
  }
  if (normalized.includes('use claude')) {
    return 'claude';
  }
  if (normalized.includes('use gemini')) {
    return 'gemini';
  }
  return null;
};

const firstNonEmptyString = (
  ...candidates: Array<string | null | undefined>
): string | undefined => {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') {
      continue;
    }
    const trimmed = candidate.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return undefined;
};

const readTaskPreviewString = (
  record: Record<string, unknown> | null | undefined,
  key: string
): string | undefined => {
  const value = record?.[key];
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const extractTaskPreviewMetadata = (
  task: Record<string, unknown>
): { title?: string; subtitle?: string; imageUrl?: string } => {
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
    metadata?.uiPreview && typeof metadata.uiPreview === 'object'
      ? (metadata.uiPreview as Record<string, unknown>)
      : null;

  return {
    title: readTaskPreviewString(preview, 'title'),
    subtitle:
      readTaskPreviewString(preview, 'subtitle') || readTaskPreviewString(preview, 'source'),
    imageUrl: readTaskPreviewString(preview, 'imageUrl'),
  };
};

const isEmailTriggeredTask = (task: Record<string, unknown>): boolean => {
  const id = typeof task.id === 'string' ? task.id.trim() : '';
  if (id.endsWith('-email-trigger')) {
    return true;
  }
  const systemTaskKey = typeof task.systemTaskKey === 'string' ? task.systemTaskKey : '';
  if (systemTaskKey.includes('email-trigger')) {
    return true;
  }
  const triggers = Array.isArray(task.trigger) ? task.trigger : [];
  return triggers.some(
    trigger =>
      trigger &&
      typeof trigger === 'object' &&
      (trigger as Record<string, unknown>).type === 'email'
  );
};

const toObjectRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const normalizeWorkspaceBrandingAssetPath = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value
    .trim()
    .replace(/^\/+/, '')
    .replace(/^assets[/\\]+/i, '')
    .trim();
  return normalized.length > 0 ? normalized : null;
};

const buildMobileWorkspaceBrandingAssetUrl = (
  workspaceId: unknown,
  assetPath: unknown
): string | null => {
  const normalizedWorkspaceId = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  const normalizedAssetPath = normalizeWorkspaceBrandingAssetPath(assetPath);
  if (!normalizedWorkspaceId || !normalizedAssetPath) {
    return null;
  }
  try {
    return new URL(
      buildWorkspaceReferenceAssetPath(normalizedWorkspaceId, normalizedAssetPath),
      REMOTE_ACCESS_API_URL
    ).toString();
  } catch {
    return null;
  }
};

const buildMobileWorkspaceBrandingPersonalization = (
  selectedChatLandingAglit: Record<string, unknown>,
  existingPersonalization: Record<string, unknown> | null
): Record<string, unknown> | null => {
  const websiteBranding = toObjectRecord(selectedChatLandingAglit.websiteBranding);
  const background = toObjectRecord(websiteBranding?.background);
  const assetUrl = buildMobileWorkspaceBrandingAssetUrl(
    selectedChatLandingAglit.id,
    background?.path
  );
  if (!assetUrl) {
    return existingPersonalization;
  }

  const existingBackgrounds = Array.isArray(existingPersonalization?.backgrounds)
    ? existingPersonalization.backgrounds
    : [];
  const hasExistingBackgrounds = existingBackgrounds.some(backgroundItem =>
    Boolean(firstNonEmptyString((toObjectRecord(backgroundItem) ?? {}).assetUrl as string))
  );
  if (hasExistingBackgrounds) {
    return existingPersonalization;
  }

  return {
    version: 1,
    updatedAt:
      firstNonEmptyString(
        typeof websiteBranding?.capturedAt === 'string' ? websiteBranding.capturedAt : undefined,
        typeof existingPersonalization?.updatedAt === 'string'
          ? existingPersonalization.updatedAt
          : undefined
      ) ?? new Date(0).toISOString(),
    ...(existingPersonalization ?? {}),
    backgrounds: [
      {
        mediaType: 'image',
        assetUrl,
        thumbnailAssetUrl: assetUrl,
        provider: 'workspace-branding',
        imageGenProvider: 'workspace-branding',
        source: 'generated',
        toolName: 'workspace_branding',
      },
    ],
  };
};

export function useNewChatPage(props: Record<string, unknown>) {
  const chatLandingFeedTaskItems = (props.chatLandingFeedTaskItems as TaskRecord[]) ?? [];
  const chatLandingSortedTasks = (props.chatLandingSortedTasks as TaskRecord[]) ?? [];
  const resolveChatLandingRenderableAssetUrl = props.resolveChatLandingRenderableAssetUrl as (
    value: unknown
  ) => string | null | undefined;
  const runTaskFromHome = props.runTaskFromHome as (task: TaskRecord) => Promise<void> | void;
  const t = props.t as (key: string, options?: Record<string, unknown>) => string;
  const chatLandingPersonalization = (props.chatLandingPersonalization ?? null) as Record<
    string,
    unknown
  > | null;
  const defaultChatLandingBackgroundPersonalization =
    props.defaultChatLandingBackgroundPersonalization;
  const selectedChatLandingAglit = (props.selectedChatLandingAglit ?? {}) as Record<
    string,
    unknown
  >;
  const selectedWorkspaceLogoUrl =
    typeof selectedChatLandingAglit.companyLogoUrl === 'string' &&
    selectedChatLandingAglit.companyLogoUrl.trim().length > 0
      ? selectedChatLandingAglit.companyLogoUrl.trim()
      : null;
  const effectiveChatLandingPersonalization = useMemo(
    () =>
      buildMobileWorkspaceBrandingPersonalization(
        selectedChatLandingAglit,
        chatLandingPersonalization
      ),
    [chatLandingPersonalization, selectedChatLandingAglit]
  );
  const handleSubmitChatLanding = props.handleSubmitChatLanding as (
    message?: string,
    options?: { provider?: unknown }
  ) => Promise<void> | void;
  const selectedChatLandingAgentExamplePhrases =
    (props.selectedChatLandingAgentExamplePhrases as string[]) ?? [];
  const selectedChatLandingAgentId = (props.selectedChatLandingAgentId as string) ?? '';
  const maxAgentExamplePhraseRailItems = (props.maxAgentExamplePhraseRailItems as number) ?? 0;
  const maxRailExamplePhraseChars = (props.maxRailExamplePhraseChars as number) ?? 0;
  const chatLandingMobilePhotos = (props.chatLandingMobilePhotos as unknown[]) ?? [];
  const chatLandingUseWorkspaceTaskRailOnly =
    (props.chatLandingUseWorkspaceTaskRailOnly as boolean) ?? false;
  const loadMoreChatLandingMobilePhotos =
    props.loadMoreChatLandingMobilePhotos as () => Promise<unknown>;
  const hasSession = (props.hasSession as boolean) ?? false;
  const mobileHomeBackgroundRotateIntervalMs =
    (props.mobileHomeBackgroundRotateIntervalMs as number) ?? 0;
  const chatLandingPreviewImageHeaders = props.chatLandingPreviewImageHeaders as
    | Record<string, string>
    | undefined;
  const fetchChatPreviewDataUrl = props.fetchChatPreviewDataUrl as (
    value: string
  ) => Promise<string | null>;
  const resolveChatLandingProtectedAssetCacheKey =
    props.resolveChatLandingProtectedAssetCacheKey as (value: string) => string | null;
  const isProtectedSessionAssetUrl = props.isProtectedSessionAssetUrl as (
    value?: string | null
  ) => boolean;
  const activeSessions = useMobileActiveSessionsStore(state => state.activeSessions);
  const chatLandingRefreshingSuggestions =
    (props.chatLandingRefreshingSuggestions as boolean) ?? false;
  const setChatLandingRefreshingSuggestions = props.setChatLandingRefreshingSuggestions as (
    value: boolean
  ) => void;
  const setChatLandingPersonalizeDialogOpen = props.setChatLandingPersonalizeDialogOpen as (
    value: boolean
  ) => void;
  const executeTaskTool = props.executeTaskTool as MobileToolExecutor<'p1_task'>;
  const hasLoadedChatLandingWorkspacePreferenceRef =
    props.hasLoadedChatLandingWorkspacePreferenceRef as { current: boolean };
  const chatLandingAglitOptions = (props.chatLandingAglitOptions as unknown[]) ?? [];
  const selectedWorkspaceId = (props.selectedWorkspaceId as string) ?? '';
  const hasUserSelectedWorkspaceRef = props.hasUserSelectedWorkspaceRef as {
    current: boolean;
  };
  const setSelectedWorkspaceId = props.setSelectedWorkspaceId as (value: string) => void;
  const setSelectedHomeScopeValue = props.setSelectedHomeScopeValue as (value: string) => void;
  const buildHomeScopeValueForChatLandingAglit = props.buildHomeScopeValueForChatLandingAglit as (
    option: unknown
  ) => string;
  const chatLandingPersonalizationWasRunningRef = props.chatLandingPersonalizationWasRunningRef as {
    current: boolean;
  };
  const loadChatLandingFeed = props.loadChatLandingFeed as (
    agentId?: string | null,
    workspaceId?: string | null
  ) => Promise<void> | void;

  const launchTaskFromSuggestion = useCallback(
    (task: TaskRecord, source: 'workspace-feed' | 'task-list') => {
      let launchResult: Promise<void> | void;
      try {
        const latestRunTask =
          (useMobileTaskRunnerStore.getState().runTask as
            | ((task: TaskRecord) => Promise<void>)
            | null) ?? null;
        const taskRunner = latestRunTask ?? runTaskFromHome;
        if (typeof taskRunner !== 'function') {
          throw new Error('Task runner unavailable');
        }
        launchResult = taskRunner(task);
      } catch (error) {
        console.error('Task suggestion handler failed to start', error);
        return;
      }
      void Promise.resolve(launchResult).catch(error => {
        console.error('Task suggestion handler failed', error);
      });
    },
    [runTaskFromHome]
  );

  const chatLandingTaskItems = useMemo(() => {
    const itemsById = new Map<string, Record<string, unknown>>();

    for (const task of chatLandingFeedTaskItems) {
      if (isEmailTriggeredTask(task as Record<string, unknown>)) {
        continue;
      }
      const matchedTask = chatLandingSortedTasks.find(candidate => candidate.id === task.id);
      const matchedTaskRecord = matchedTask ? (matchedTask as Record<string, unknown>) : null;
      const matchedPreview = matchedTaskRecord ? extractTaskPreviewMetadata(matchedTaskRecord) : {};
      const previewImageUrl = firstNonEmptyString(
        typeof task.imageUrl === 'string' ? task.imageUrl : null,
        matchedPreview.imageUrl,
        typeof matchedTaskRecord?.imageUrl === 'string'
          ? (matchedTaskRecord.imageUrl as string)
          : null,
        selectedWorkspaceLogoUrl
      );
      itemsById.set(`task-${task.id}`, {
        id: `task-${task.id}`,
        title:
          typeof task.title === 'string' && task.title.trim().length > 0
            ? task.title.trim()
            : t('mobileApp.tasks.untitledTask'),
        description: matchedTask
          ? formatMobileTaskTriggerHint(matchedTask as never)
          : 'Runs when you tap this card.',
        icon: ClipboardCheck,
        imageUrl: resolveChatLandingRenderableAssetUrl(previewImageUrl),
        thumbUrl: resolveChatLandingRenderableAssetUrl(previewImageUrl),
        isPersonalized: task.isPersonalized === true,
        onPress: () => {
          launchTaskFromSuggestion((matchedTask ?? task) as TaskRecord, 'workspace-feed');
        },
      });
    }

    for (const task of chatLandingSortedTasks) {
      if (isEmailTriggeredTask(task as Record<string, unknown>)) {
        continue;
      }
      if (itemsById.has(`task-${task.id}`)) {
        continue;
      }
      const taskRecord = task as Record<string, unknown>;
      const preview = extractTaskPreviewMetadata(taskRecord);
      const taskName =
        typeof task.name === 'string' && task.name.trim().length > 0
          ? task.name.trim()
          : preview.title || t('mobileApp.tasks.untitledTask');
      const previewImageUrl = firstNonEmptyString(
        preview.imageUrl,
        typeof taskRecord.imageUrl === 'string' ? taskRecord.imageUrl : null,
        selectedWorkspaceLogoUrl
      );
      itemsById.set(`task-${task.id}`, {
        id: `task-${task.id}`,
        title: taskName,
        description: formatMobileTaskTriggerHint(task as never),
        icon: ClipboardCheck,
        imageUrl: resolveChatLandingRenderableAssetUrl(previewImageUrl),
        thumbUrl: resolveChatLandingRenderableAssetUrl(previewImageUrl),
        isPersonalized: false,
        onPress: () => {
          launchTaskFromSuggestion(task, 'task-list');
        },
      });
    }

    const nextItems = Array.from(itemsById.values());
    if (__DEV__) {
      console.log('[mobile new chat page] task rail', {
        workspaceId:
          typeof selectedChatLandingAglit.id === 'string' ? selectedChatLandingAglit.id : null,
        workspaceKind:
          typeof selectedChatLandingAglit.kind === 'string' ? selectedChatLandingAglit.kind : null,
        feedTaskCount: chatLandingFeedTaskItems.length,
        sortedTaskCount: chatLandingSortedTasks.length,
        renderedTaskCount: nextItems.length,
        sampleRenderedTasks: nextItems.slice(0, 5).map(item => ({
          id: typeof item.id === 'string' ? item.id : null,
          title: typeof item.title === 'string' ? item.title : null,
          imageUrl: typeof item.imageUrl === 'string' ? item.imageUrl : null,
        })),
        brandingBackgroundPath:
          typeof (selectedChatLandingAglit.websiteBranding as Record<string, unknown> | undefined)
            ?.background === 'object' && selectedChatLandingAglit.websiteBranding
            ? normalizeWorkspaceBrandingAssetPath(
                ((
                  (selectedChatLandingAglit.websiteBranding as Record<string, unknown>)
                    ?.background as Record<string, unknown> | undefined
                )?.path ?? null) as unknown
              )
            : null,
      });
    }

    return nextItems;
  }, [
    chatLandingFeedTaskItems,
    chatLandingSortedTasks,
    launchTaskFromSuggestion,
    resolveChatLandingRenderableAssetUrl,
    selectedWorkspaceLogoUrl,
    t,
  ]);

  const resolvedChatLandingPersonalization = useMemo(() => {
    if (!effectiveChatLandingPersonalization) {
      return null;
    }

    const backgrounds = Array.isArray(effectiveChatLandingPersonalization.backgrounds)
      ? effectiveChatLandingPersonalization.backgrounds
      : [];
    const music = Array.isArray(effectiveChatLandingPersonalization.music)
      ? effectiveChatLandingPersonalization.music
      : [];

    return {
      ...effectiveChatLandingPersonalization,
      backgrounds: backgrounds
        .map(background => {
          const record = toObjectRecord(background) ?? {};
          return {
            ...record,
            assetUrl: resolveChatLandingRenderableAssetUrl(record.assetUrl) ?? '',
            thumbnailAssetUrl: resolveChatLandingRenderableAssetUrl(record.thumbnailAssetUrl),
            originalPhotoAssetUrl: resolveChatLandingRenderableAssetUrl(
              record.originalPhotoAssetUrl
            ),
          };
        })
        .filter(
          background =>
            typeof background.assetUrl === 'string' && background.assetUrl.trim().length > 0
        ),
      music: music.map(track => {
        const record = toObjectRecord(track) ?? {};
        const filePath = record.filePath;
        const originalAudioFilePath = record.originalAudioFilePath;
        return {
          ...record,
          assetUrl: resolveChatLandingRenderableAssetUrl(record.assetUrl),
          filePath:
            resolveChatLandingRenderableAssetUrl(filePath) ??
            (typeof filePath === 'string' ? filePath : null),
          albumArtAssetUrl: resolveChatLandingRenderableAssetUrl(record.albumArtAssetUrl),
          albumArtUrl: resolveChatLandingRenderableAssetUrl(record.albumArtUrl),
          originalAudioAssetUrl: resolveChatLandingRenderableAssetUrl(record.originalAudioAssetUrl),
          originalAudioFilePath:
            resolveChatLandingRenderableAssetUrl(originalAudioFilePath) ??
            (typeof originalAudioFilePath === 'string' ? originalAudioFilePath : null),
        };
      }),
    };
  }, [effectiveChatLandingPersonalization, resolveChatLandingRenderableAssetUrl]);

  const resolvedChatLandingBackgroundPersonalization = useMobileChatLandingBackgroundSelection({
    chatLandingPersonalization: effectiveChatLandingPersonalization,
    defaultChatLandingBackgroundPersonalization,
    selectedChatLandingAglitKind: selectedChatLandingAglit.kind,
    resolveChatLandingRenderableAssetUrl,
  });

  const handleSelectChatLandingSuggestionMessage = useCallback(
    (message: string) => {
      const providerOverride = resolveProviderOverrideFromPhrase(message);
      void handleSubmitChatLanding(
        message,
        providerOverride ? { provider: providerOverride } : undefined
      );
    },
    [handleSubmitChatLanding, resolveProviderOverrideFromPhrase]
  );

  const chatLandingExamplePhraseSuggestionItems = useMemo(() => {
    const basePhrases = selectedChatLandingAgentExamplePhrases.slice(
      0,
      maxAgentExamplePhraseRailItems
    );
    const seen = new Set(basePhrases.map(phrase => phrase.trim().toLowerCase()));
    const extraProviderPhrases = selectedChatLandingAgentExamplePhrases
      .slice(maxAgentExamplePhraseRailItems)
      .filter(phrase => {
        const normalized = phrase.trim().toLowerCase();
        if (!normalized || seen.has(normalized)) {
          return false;
        }
        if (!resolveProviderOverrideFromPhrase(phrase)) {
          return false;
        }
        seen.add(normalized);
        return true;
      });
    const phrases = [...basePhrases, ...extraProviderPhrases];
    return phrases.map((phrase, index) => {
      const providerOverride = resolveProviderOverrideFromPhrase(phrase);
      return {
        id: `chat-landing-example-phrase-${selectedChatLandingAgentId}-${index}`,
        title: buildTryPhraseLabel('Try saying', phrase, maxRailExamplePhraseChars),
        icon: providerOverride ? Terminal : MessageSquare,
        compact: true,
        variant: 'compact' as const,
        onPress: () => {
          handleSelectChatLandingSuggestionMessage(phrase);
        },
      };
    });
  }, [
    handleSelectChatLandingSuggestionMessage,
    maxAgentExamplePhraseRailItems,
    maxRailExamplePhraseChars,
    selectedChatLandingAgentExamplePhrases,
    selectedChatLandingAgentId,
  ]);
  const shouldUseWorkspaceTaskRail =
    chatLandingUseWorkspaceTaskRailOnly ||
    (selectedChatLandingAglit.kind === 'reference' && chatLandingTaskItems.length > 0);

  const {
    suggestionItems: chatLandingSuggestionItems,
    appendSuggestionBatch: appendChatLandingSuggestionBatch,
    refreshSuggestions: refreshChatLandingSuggestions,
  } = useChatLandingSuggestions({
    personalization: resolvedChatLandingPersonalization as never,
    photos: chatLandingMobilePhotos as never,
    taskItems: chatLandingTaskItems as never,
    useWorkspaceTaskRailOnly: shouldUseWorkspaceTaskRail,
    onSelectMessage: handleSelectChatLandingSuggestionMessage,
    onRequestMorePhotos: loadMoreChatLandingMobilePhotos as () => Promise<never[]>,
  });

  const {
    pageBackgroundSource: chatLandingPageBackgroundSource,
    pageBackgroundKey: chatLandingPageBackgroundKey,
    pageBackgroundMediaType: chatLandingPageBackgroundMediaType,
    pageBackgroundVideoUri: chatLandingPageBackgroundVideoUri,
    isPageBackgroundLoading: chatLandingPageBackgroundLoading,
    activeBackgroundDetails: chatLandingActiveBackgroundDetails,
    primaryMusicPreview: chatLandingPrimaryMusicPreview,
    musicPreviews: chatLandingMusicPreviews,
    renderableSuggestionItems: renderableChatLandingSuggestionItems,
  } = useMobileChatLandingMediaAssets({
    personalization: resolvedChatLandingBackgroundPersonalization as never,
    devicePhotos: chatLandingMobilePhotos as never,
    suggestionItems: chatLandingSuggestionItems,
    hasSession,
    rotateIntervalMs: mobileHomeBackgroundRotateIntervalMs,
    previewImageHeaders: chatLandingPreviewImageHeaders,
    fetchChatPreviewDataUrl,
    resolveProtectedAssetCacheKey: resolveChatLandingProtectedAssetCacheKey,
    isProtectedSessionAssetUrl,
    firstNonEmptyString,
  });

  const chatLandingDisplayedSuggestionItems = useMemo(() => {
    if (chatLandingExamplePhraseSuggestionItems.length === 0) {
      return renderableChatLandingSuggestionItems;
    }
    return [...renderableChatLandingSuggestionItems, ...chatLandingExamplePhraseSuggestionItems];
  }, [chatLandingExamplePhraseSuggestionItems, renderableChatLandingSuggestionItems]);

  const hasActiveChatLandingPersonalizationRun = useMemo(
    () =>
      Array.from(activeSessions.values()).some(
        session => session.agentId === MOBILE_MYRA_PERSONALIZATION_AGENT_ID
      ),
    [activeSessions]
  );
  const hasActiveChatLandingAgentSession = useMemo(
    () =>
      Array.from(activeSessions.values()).some(
        session =>
          session.agentId === selectedChatLandingAgentId &&
          session.status !== 'ended' &&
          session.status !== 'stopped' &&
          (session.awaitingUserMessage !== true || session.hasPendingApproval === true)
      ),
    [activeSessions, selectedChatLandingAgentId]
  );

  const handleShuffleChatLandingSuggestions = useCallback(() => {
    if (chatLandingRefreshingSuggestions || shouldUseWorkspaceTaskRail) {
      return;
    }
    setChatLandingRefreshingSuggestions(true);
    requestAnimationFrame(() => {
      try {
        refreshChatLandingSuggestions();
      } finally {
        setChatLandingRefreshingSuggestions(false);
      }
    });
  }, [
    chatLandingRefreshingSuggestions,
    refreshChatLandingSuggestions,
    setChatLandingRefreshingSuggestions,
    shouldUseWorkspaceTaskRail,
  ]);

  const handlePersonalizeChatLandingSuggestions = useCallback(async () => {
    if (chatLandingRefreshingSuggestions || hasActiveChatLandingPersonalizationRun) {
      return;
    }
    setChatLandingPersonalizeDialogOpen(false);
    setChatLandingRefreshingSuggestions(true);
    try {
      await runMobilePersonalizationRefresh(executeTaskTool, selectedChatLandingAgentId);
      Alert.alert('Personalization started', 'Refreshing personalized backgrounds and music now.');
    } catch (error) {
      console.warn('Failed to start mobile personalization refresh', error);
      Alert.alert(
        'Unable to personalize suggestions',
        error instanceof Error ? error.message : t('mobileApp.errors.pleaseTryAgain')
      );
    } finally {
      setChatLandingRefreshingSuggestions(false);
    }
  }, [
    chatLandingRefreshingSuggestions,
    executeTaskTool,
    hasActiveChatLandingPersonalizationRun,
    selectedChatLandingAgentId,
    setChatLandingPersonalizeDialogOpen,
    setChatLandingRefreshingSuggestions,
    t,
  ]);

  useMobileChatLandingPickerEffects({
    hasLoadedChatLandingWorkspacePreferenceRef,
    chatLandingAglitOptions,
    selectedWorkspaceId,
    hasUserSelectedWorkspaceRef,
    setSelectedWorkspaceId,
    setSelectedHomeScopeValue,
    buildHomeScopeValueForChatLandingAglit,
    hasSession,
    hasActiveChatLandingPersonalizationRun,
    chatLandingPersonalizationWasRunningRef,
    loadChatLandingFeed,
    selectedChatLandingAgentId,
    selectedChatLandingAglit,
  });

  return {
    chatLandingDisplayedSuggestionItems,
    appendChatLandingSuggestionBatch,
    chatLandingPageBackgroundSource,
    chatLandingPageBackgroundKey,
    chatLandingPageBackgroundMediaType,
    chatLandingPageBackgroundVideoUri,
    chatLandingPageBackgroundLoading,
    chatLandingActiveBackgroundDetails,
    chatLandingPrimaryMusicPreview,
    chatLandingMusicPreviews,
    hasActiveChatLandingPersonalizationRun,
    hasActiveChatLandingAgentSession,
    handleShuffleChatLandingSuggestions,
    handlePersonalizeChatLandingSuggestions,
  };
}
