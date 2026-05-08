import { useCallback, useMemo } from 'react';
import { Alert } from 'react-native';

import { buildWorkspaceReferenceAssetPath } from '@aglit-ai/types';
import { ClipboardCheck, MessageSquare, Terminal } from 'lucide-react-native';

import {
  MOBILE_MYRA_PERSONALIZATION_AGENT_ID,
  runMobilePersonalizationRefresh,
} from '../components/home/mobilePersonalizationRefresh';
import { useChatLandingSuggestions } from '../components/home/useChatLandingSuggestions';
import { REMOTE_ACCESS_API_URL } from '../config/mobileRuntimeConfig';
import { useMobileActiveSessionsStore } from '../stores/mobile-active-sessions-store';
import { useMobileTaskRunnerStore } from '../stores/mobile-task-runner-store';
import { useMobileChatLandingBackgroundSelection } from './useMobileChatLandingBackgroundSelection';
import { useMobileChatLandingMediaAssets } from './useMobileChatLandingMediaAssets';
import { useMobileChatLandingPickerEffects } from './useMobileChatLandingPickerEffects';

const truncatePhrase = (phrase, maxChars) => {
  const normalized = phrase.trim();
  if (normalized.length <= maxChars) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(0, maxChars - 3)).trimEnd()}...`;
};
const buildTryPhraseLabel = (prefix, phrase, maxPhraseChars) =>
  `${prefix} "${truncatePhrase(phrase, maxPhraseChars).replace(/"/g, "'")}"`;
const resolveProviderOverrideFromPhrase = phrase => {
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
const firstNonEmptyString = (...candidates) => {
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
const readTaskPreviewString = (record, key) => {
  const value = record?.[key];
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};
const extractTaskPreviewMetadata = task => {
  const sequence = task.sequence && typeof task.sequence === 'object' ? task.sequence : null;
  const tool = sequence?.tool && typeof sequence.tool === 'object' ? sequence.tool : null;
  const config = tool?.config && typeof tool.config === 'object' ? tool.config : null;
  const metadata = config?.metadata && typeof config.metadata === 'object' ? config.metadata : null;
  const preview =
    metadata?.uiPreview && typeof metadata.uiPreview === 'object' ? metadata.uiPreview : null;
  return {
    title: readTaskPreviewString(preview, 'title'),
    subtitle:
      readTaskPreviewString(preview, 'subtitle') || readTaskPreviewString(preview, 'source'),
    imageUrl: readTaskPreviewString(preview, 'imageUrl'),
  };
};
const toObjectRecord = value =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : null;
const normalizeWorkspaceBrandingAssetPath = value => {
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
const buildMobileWorkspaceBrandingAssetUrl = (workspaceId, assetPath) => {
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
  selectedChatLandingAglit,
  existingPersonalization
) => {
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
    Boolean(firstNonEmptyString((toObjectRecord(backgroundItem) ?? {}).assetUrl))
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
export function useNewChatPage(props) {
  const chatLandingFeedTaskItems = props.chatLandingFeedTaskItems ?? [];
  const chatLandingSortedTasks = props.chatLandingSortedTasks ?? [];
  const resolveChatLandingRenderableAssetUrl = props.resolveChatLandingRenderableAssetUrl;
  const runTaskFromHome = props.runTaskFromHome;
  const t = props.t;
  const chatLandingPersonalization = props.chatLandingPersonalization ?? null;
  const defaultChatLandingBackgroundPersonalization =
    props.defaultChatLandingBackgroundPersonalization;
  const selectedChatLandingAglit = props.selectedChatLandingAglit ?? {};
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
  const handleSubmitChatLanding = props.handleSubmitChatLanding;
  const selectedChatLandingAgentExamplePhrases = props.selectedChatLandingAgentExamplePhrases ?? [];
  const selectedChatLandingAgentId = props.selectedChatLandingAgentId ?? '';
  const maxAgentExamplePhraseRailItems = props.maxAgentExamplePhraseRailItems ?? 0;
  const maxRailExamplePhraseChars = props.maxRailExamplePhraseChars ?? 0;
  const chatLandingMobilePhotos = props.chatLandingMobilePhotos ?? [];
  const chatLandingUseWorkspaceTaskRailOnly = props.chatLandingUseWorkspaceTaskRailOnly ?? false;
  const loadMoreChatLandingMobilePhotos = props.loadMoreChatLandingMobilePhotos;
  const hasSession = props.hasSession ?? false;
  const mobileHomeBackgroundRotateIntervalMs = props.mobileHomeBackgroundRotateIntervalMs ?? 0;
  const chatLandingPreviewImageHeaders = props.chatLandingPreviewImageHeaders;
  const fetchChatPreviewDataUrl = props.fetchChatPreviewDataUrl;
  const resolveChatLandingProtectedAssetCacheKey = props.resolveChatLandingProtectedAssetCacheKey;
  const isProtectedSessionAssetUrl = props.isProtectedSessionAssetUrl;
  const activeSessions = useMobileActiveSessionsStore(state => state.activeSessions);
  const chatLandingRefreshingSuggestions = props.chatLandingRefreshingSuggestions ?? false;
  const setChatLandingRefreshingSuggestions = props.setChatLandingRefreshingSuggestions;
  const setChatLandingPersonalizeDialogOpen = props.setChatLandingPersonalizeDialogOpen;
  const executeTaskTool = props.executeTaskTool;
  const hasLoadedChatLandingWorkspacePreferenceRef =
    props.hasLoadedChatLandingWorkspacePreferenceRef;
  const chatLandingAglitOptions = props.chatLandingAglitOptions ?? [];
  const selectedWorkspaceId = props.selectedWorkspaceId ?? '';
  const preferredWorkspaceId = props.preferredWorkspaceId ?? null;
  const hasUserSelectedWorkspaceRef = props.hasUserSelectedWorkspaceRef;
  const setSelectedWorkspaceId = props.setSelectedWorkspaceId;
  const setSelectedHomeScopeValue = props.setSelectedHomeScopeValue;
  const buildHomeScopeValueForChatLandingAglit = props.buildHomeScopeValueForChatLandingAglit;
  const chatLandingPersonalizationWasRunningRef = props.chatLandingPersonalizationWasRunningRef;
  const loadChatLandingFeed = props.loadChatLandingFeed;
  const launchTaskFromSuggestion = useCallback(
    (task, source) => {
      let launchResult;
      try {
        const latestRunTask = useMobileTaskRunnerStore.getState().runTask ?? null;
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
    const itemsById = new Map();
    for (const task of chatLandingFeedTaskItems) {
      const matchedTask = chatLandingSortedTasks.find(candidate => candidate.id === task.id);
      const matchedTaskRecord = matchedTask ? matchedTask : null;
      const matchedPreview = matchedTaskRecord ? extractTaskPreviewMetadata(matchedTaskRecord) : {};
      const previewImageUrl = firstNonEmptyString(
        typeof task.imageUrl === 'string' ? task.imageUrl : null,
        matchedPreview.imageUrl,
        typeof matchedTaskRecord?.imageUrl === 'string' ? matchedTaskRecord.imageUrl : null,
        selectedWorkspaceLogoUrl
      );
      itemsById.set(`task-${task.id}`, {
        id: `task-${task.id}`,
        title:
          typeof task.title === 'string' && task.title.trim().length > 0
            ? task.title.trim()
            : t('mobileApp.tasks.untitledTask'),
        description: task.description,
        icon: ClipboardCheck,
        imageUrl: resolveChatLandingRenderableAssetUrl(previewImageUrl),
        thumbUrl: resolveChatLandingRenderableAssetUrl(previewImageUrl),
        isPersonalized: task.isPersonalized === true,
        onPress: () => {
          launchTaskFromSuggestion(matchedTask ?? task, 'workspace-feed');
        },
      });
    }
    for (const task of chatLandingSortedTasks) {
      if (itemsById.has(`task-${task.id}`)) {
        continue;
      }
      const taskRecord = task;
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
        description: preview.subtitle || task.description,
        icon: ClipboardCheck,
        imageUrl: resolveChatLandingRenderableAssetUrl(previewImageUrl),
        thumbUrl: resolveChatLandingRenderableAssetUrl(previewImageUrl),
        isPersonalized: false,
        onPress: () => {
          launchTaskFromSuggestion(task, 'task-list');
        },
      });
    }
    return Array.from(itemsById.values());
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
    message => {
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
        variant: 'compact',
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
    personalization: resolvedChatLandingPersonalization,
    photos: chatLandingMobilePhotos,
    taskItems: chatLandingTaskItems,
    useWorkspaceTaskRailOnly: shouldUseWorkspaceTaskRail,
    onSelectMessage: handleSelectChatLandingSuggestionMessage,
    onRequestMorePhotos: loadMoreChatLandingMobilePhotos,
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
    personalization: resolvedChatLandingBackgroundPersonalization,
    devicePhotos: chatLandingMobilePhotos,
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
    preferredWorkspaceId,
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
    handleShuffleChatLandingSuggestions,
    handlePersonalizeChatLandingSuggestions,
  };
}
