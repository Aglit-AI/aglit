import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  type ExamplePhraseWithTags,
  buildHomePersonalizationScopeId,
  examplePhrasesToStrings,
  filterExamplePhrasesByTags,
  normalizeExamplePhraseList,
} from '@aglit-ai/types';

import { useMobilePhotoSuggestionLibrary } from '../components/home/useMobilePhotoSuggestionLibrary';
import { useMobileChatLandingFeed } from './useMobileChatLandingFeed';
import { useMobileChatLandingWorkspaceSelector } from './useMobileChatLandingWorkspaceSelector';

const collectExamplePhraseStrings = (
  options?: { tagFilter?: string | string[] | null },
  ...sources: unknown[]
): string[] => {
  const phraseEntries: Array<string | ExamplePhraseWithTags> = [];

  for (const source of sources) {
    if (!Array.isArray(source)) {
      continue;
    }
    for (const entry of source) {
      if (typeof entry === 'string') {
        phraseEntries.push(entry);
        continue;
      }
      if (
        entry &&
        typeof entry === 'object' &&
        'phrase' in entry &&
        typeof (entry as { phrase?: unknown }).phrase === 'string'
      ) {
        const typedEntry = entry as { phrase: string; tags?: unknown };
        phraseEntries.push({
          phrase: typedEntry.phrase,
          ...(Array.isArray(typedEntry.tags)
            ? {
                tags: typedEntry.tags.filter((tag): tag is string => typeof tag === 'string'),
              }
            : {}),
        });
      }
    }
  }

  const normalized = normalizeExamplePhraseList(phraseEntries);
  const filtered =
    options?.tagFilter != null
      ? filterExamplePhrasesByTags(normalized, options.tagFilter)
      : normalized;
  return examplePhrasesToStrings(filtered);
};

export function useMobileChatLandingSelection(props: any) {
  const {
    agents,
    availableHomeReferences,
    rootChatLandingAssistant,
    rootAgentId,
    rootAgentName,
    rootAgentTagline,
    defaultChatLandingAglitId,
    selectedChatLandingAglitId,
    hasSession,
    resolveAgentTarget,
    activeRemoteDeviceId,
    activeRemoteDeviceIdRef,
    activeChat,
    warmingChatTarget,
    mountedChatTarget,
    setMountedChatTarget,
    selectedChatLandingAgentIdRef,
    selectedChatLandingAglitIdRef,
    chatLandingFeedRequestIdRef,
    executeFileTool,
    appendRemoteAccessDeviceId,
    remoteAccessApiUrl,
    fetchWithRetry,
    buildAuthHeaders,
    refreshAccessTokenSafely,
    handleAccountDeleted,
    decryptResponseData,
    mergeHomePersonalizations,
    parseHomePersonalizationPayload,
    parseHomePersonalizationText,
    mobileMyraPersonalizationAgentId,
    homePersonalizationSessionId,
    getRemoteSessionErrorReason,
    isEncryptionKeyMismatchError,
    remoteCredentialResetReasons,
    resetRemoteAccessCredentials,
    matchesAgentId,
    resolveMobileManagedAgentSource,
    referenceMatchesManagedSource,
    firstNonEmptyString,
  } = props;
  const shouldPrewarmPersistentChat = false;

  const {
    chatLandingAglitOptions,
    chatLandingAglitSections,
    preferredChatLandingAglitId,
    selectedChatLandingAglit,
    chatLandingBadgeTitle,
    chatLandingBadgeSubtitle,
  } = useMobileChatLandingWorkspaceSelector({
    agents,
    availableHomeReferences,
    rootChatLandingAssistant,
    rootAgentId,
    rootAgentName,
    rootAgentTagline,
    defaultChatLandingAglitId,
    selectedChatLandingAglitId,
    firstNonEmptyString,
    matchesAgentId,
    referenceMatchesManagedSource,
    resolveMobileManagedAgentSource,
  });

  const selectedChatLandingAgentSummary = useMemo(
    () =>
      agents.find((agent: any) =>
        matchesAgentId(selectedChatLandingAglit.primaryAssistantAgentId, agent.id)
      ) ?? rootChatLandingAssistant,
    [
      agents,
      matchesAgentId,
      rootChatLandingAssistant,
      selectedChatLandingAglit.primaryAssistantAgentId,
    ]
  );

  const selectedChatLandingAgentId =
    firstNonEmptyString(
      selectedChatLandingAglit.primaryAssistantAgentId,
      selectedChatLandingAgentSummary.id,
      rootAgentId
    ) ?? rootAgentId;

  const [chatLandingPersonalization, setChatLandingPersonalization] = useState<any | null>(null);
  const [
    defaultChatLandingBackgroundPersonalization,
    setDefaultChatLandingBackgroundPersonalization,
  ] = useState<any | null>(null);
  const [chatLandingFeedTaskItems, setChatLandingFeedTaskItems] = useState<any[]>([]);
  const [chatLandingUseWorkspaceTaskRailOnly, setChatLandingUseWorkspaceTaskRailOnly] =
    useState(false);
  const [chatLandingPersonalizeDialogOpen, setChatLandingPersonalizeDialogOpen] = useState(false);
  const [chatLandingRefreshingSuggestions, setChatLandingRefreshingSuggestions] = useState(false);
  const chatLandingPersonalizationWasRunningRef = useRef(false);
  const chatLandingLastResolvedFeedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    selectedChatLandingAgentIdRef.current = selectedChatLandingAgentId;
    selectedChatLandingAglitIdRef.current = selectedChatLandingAglit.id;
  }, [
    selectedChatLandingAgentId,
    selectedChatLandingAgentIdRef,
    selectedChatLandingAglit.id,
    selectedChatLandingAglitIdRef,
  ]);

  const { loadChatLandingFeed } = useMobileChatLandingFeed({
    hasSession,
    chatLandingFeedRequestIdRef,
    selectedChatLandingAgentIdRef,
    selectedChatLandingAglitIdRef,
    chatLandingLastResolvedFeedKeyRef,
    setChatLandingPersonalization,
    setChatLandingFeedTaskItems,
    setChatLandingUseWorkspaceTaskRailOnly,
    resolveAgentTarget,
    activeRemoteDeviceIdRef,
    executeFileTool,
    appendRemoteAccessDeviceId,
    remoteAccessApiUrl,
    fetchWithRetry,
    buildAuthHeaders,
    refreshAccessTokenSafely,
    handleAccountDeleted,
    decryptResponseData,
    mergeHomePersonalizations,
    parseHomePersonalizationPayload,
    parseHomePersonalizationText,
    mobileMyraPersonalizationAgentId,
    homePersonalizationSessionId,
    defaultChatLandingAglitId,
    getRemoteSessionErrorReason,
    isEncryptionKeyMismatchError,
    remoteCredentialResetReasons,
    resetRemoteAccessCredentials,
  });
  const loadChatLandingFeedRef = useRef(loadChatLandingFeed);

  useEffect(() => {
    loadChatLandingFeedRef.current = loadChatLandingFeed;
  }, [loadChatLandingFeed]);

  const loadChatLandingFeedStable = useCallback(
    (agentId?: string | null, referenceId?: string | null) =>
      loadChatLandingFeedRef.current(agentId, referenceId),
    []
  );

  const selectedChatLandingAgentName = useMemo(
    () =>
      firstNonEmptyString(
        selectedChatLandingAglit.primaryAssistantName,
        selectedChatLandingAgentSummary?.name,
        rootAgentName
      ) ?? rootAgentName,
    [
      firstNonEmptyString,
      rootAgentName,
      selectedChatLandingAgentSummary,
      selectedChatLandingAglit.primaryAssistantName,
    ]
  );
  const selectedChatLandingAgentExamplePhrases = useMemo(
    () =>
      matchesAgentId(selectedChatLandingAgentId, rootAgentId)
        ? collectExamplePhraseStrings(
            undefined,
            selectedChatLandingAgentSummary?.examplePhrases,
            selectedChatLandingAglit.primaryAssistantExamplePhrases
          )
        : collectExamplePhraseStrings(
            undefined,
            selectedChatLandingAglit.primaryAssistantExamplePhrases,
            selectedChatLandingAgentSummary?.examplePhrases
          ),
    [
      matchesAgentId,
      rootAgentId,
      selectedChatLandingAgentId,
      selectedChatLandingAgentSummary?.examplePhrases,
      selectedChatLandingAglit.primaryAssistantExamplePhrases,
    ]
  );
  const selectedChatLandingAgentRotationExamplePhrases = useMemo(
    () =>
      matchesAgentId(selectedChatLandingAgentId, rootAgentId)
        ? collectExamplePhraseStrings(
            { tagFilter: 'hero' },
            selectedChatLandingAglit.primaryAssistantExamplePhrases,
            selectedChatLandingAgentSummary?.examplePhrases
          )
        : selectedChatLandingAgentExamplePhrases,
    [
      matchesAgentId,
      rootAgentId,
      selectedChatLandingAgentExamplePhrases,
      selectedChatLandingAgentId,
      selectedChatLandingAgentSummary?.examplePhrases,
      selectedChatLandingAglit.primaryAssistantExamplePhrases,
    ]
  );

  const landingPrewarmChatTarget = useMemo(() => {
    if (!hasSession) {
      return null;
    }
    const resolvedAgent = resolveAgentTarget(selectedChatLandingAgentId, activeRemoteDeviceId);
    return {
      agentId: resolvedAgent.agentId,
      title: selectedChatLandingAgentName,
    };
  }, [
    activeRemoteDeviceId,
    hasSession,
    resolveAgentTarget,
    selectedChatLandingAgentId,
    selectedChatLandingAgentName,
  ]);

  useEffect(() => {
    if (
      !shouldPrewarmPersistentChat ||
      activeChat ||
      warmingChatTarget ||
      mountedChatTarget ||
      !landingPrewarmChatTarget
    ) {
      return;
    }
    console.log('[chat] prewarming persistent WebView target', {
      agentId: landingPrewarmChatTarget.agentId,
      title: landingPrewarmChatTarget.title,
    });
    setMountedChatTarget(landingPrewarmChatTarget);
  }, [
    activeChat,
    landingPrewarmChatTarget,
    mountedChatTarget,
    setMountedChatTarget,
    shouldPrewarmPersistentChat,
    warmingChatTarget,
  ]);

  const chatLandingTitleLabel = useMemo(
    () => selectedChatLandingAgentName,
    [selectedChatLandingAgentName]
  );

  const { photos: chatLandingMobilePhotos, loadMorePhotos: loadMoreChatLandingMobilePhotos } =
    useMobilePhotoSuggestionLibrary({
      enabled: hasSession && !chatLandingUseWorkspaceTaskRailOnly,
    });

  const chatLandingDescription = useMemo(
    () =>
      firstNonEmptyString(
        selectedChatLandingAglit.primaryAssistantShortDescription,
        selectedChatLandingAgentSummary?.shortDescription,
        selectedChatLandingAgentSummary?.description,
        rootAgentTagline
      ) ?? rootAgentTagline,
    [
      firstNonEmptyString,
      rootAgentTagline,
      selectedChatLandingAgentSummary,
      selectedChatLandingAglit.primaryAssistantShortDescription,
    ]
  );

  useEffect(() => {
    if (!hasSession || !selectedChatLandingAgentId) {
      setChatLandingPersonalization(null);
      setDefaultChatLandingBackgroundPersonalization(null);
      setChatLandingFeedTaskItems([]);
      setChatLandingUseWorkspaceTaskRailOnly(false);
      return;
    }
    void loadChatLandingFeedStable(
      selectedChatLandingAgentId,
      selectedChatLandingAglit.kind === 'reference' ? selectedChatLandingAglit.id : null
    );
  }, [
    hasSession,
    loadChatLandingFeedStable,
    selectedChatLandingAgentId,
    selectedChatLandingAglit.id,
    selectedChatLandingAglit.kind,
  ]);

  useEffect(() => {
    if (!hasSession || !rootAgentId || selectedChatLandingAglit.kind !== 'default') {
      setDefaultChatLandingBackgroundPersonalization(null);
      return;
    }

    let cancelled = false;
    const loadDefaultBackgroundPersonalization = async () => {
      const personalizationScopeId = buildHomePersonalizationScopeId(null);
      const filePath = `/session-assets/${encodeURIComponent(
        personalizationScopeId
      )}/${encodeURIComponent(homePersonalizationSessionId)}/home-personalization.json`;
      try {
        const result = await executeFileTool(
          {
            action: 'view',
            file_path: filePath,
          },
          `UI: Load default mobile background personalization for ${personalizationScopeId}`
        );
        if (cancelled) {
          return;
        }
        const contentArray = Array.isArray(result.content)
          ? (result.content as Array<Record<string, unknown>>)
          : [];
        const firstText = contentArray.find(
          item => item?.type === 'text' && typeof item.text === 'string'
        ) as { text?: string } | undefined;
        const parsed =
          parseHomePersonalizationPayload(result) ??
          (firstText?.text ? parseHomePersonalizationText(firstText.text) : null);
        if (cancelled) {
          return;
        }
        setDefaultChatLandingBackgroundPersonalization(parsed);
      } catch (error) {
        if (!cancelled) {
          console.warn(
            '[mobile chat landing] failed to load default background personalization',
            error
          );
          setDefaultChatLandingBackgroundPersonalization(null);
        }
      }
    };

    void loadDefaultBackgroundPersonalization();
    return () => {
      cancelled = true;
    };
  }, [
    executeFileTool,
    hasSession,
    homePersonalizationSessionId,
    parseHomePersonalizationPayload,
    parseHomePersonalizationText,
    rootAgentId,
    selectedChatLandingAglit.kind,
  ]);

  return {
    chatLandingAglitOptions,
    chatLandingAglitSections,
    preferredChatLandingAglitId,
    selectedChatLandingAglit,
    selectedChatLandingAgentId,
    selectedChatLandingAgentName,
    selectedChatLandingAgentExamplePhrases,
    selectedChatLandingAgentRotationExamplePhrases,
    chatLandingPersonalization,
    defaultChatLandingBackgroundPersonalization,
    chatLandingFeedTaskItems,
    chatLandingUseWorkspaceTaskRailOnly,
    chatLandingPersonalizeDialogOpen,
    setChatLandingPersonalizeDialogOpen,
    chatLandingRefreshingSuggestions,
    setChatLandingRefreshingSuggestions,
    chatLandingPersonalizationWasRunningRef,
    loadChatLandingFeed: loadChatLandingFeedStable,
    chatLandingTitleLabel,
    chatLandingMobilePhotos,
    loadMoreChatLandingMobilePhotos,
    chatLandingBadgeTitle,
    chatLandingBadgeSubtitle,
    chatLandingDescription,
  };
}
