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

  const workspacePrimaryAssistantId =
    firstNonEmptyString(selectedChatLandingAglit.primaryAssistantAgentId, rootChatLandingAssistant.id) ??
    rootAgentId;
  const isSystemChatLandingAgent = useCallback(
    (agent: any): boolean =>
      matchesAgentId(agent?.id, rootAgentId) ||
      matchesAgentId(agent?.id, mobileMyraPersonalizationAgentId) ||
      (Array.isArray(agent?.categories) &&
        agent.categories.some((category: unknown) => category === 'System')),
    [matchesAgentId, mobileMyraPersonalizationAgentId, rootAgentId]
  );
  const workspaceAgents = useMemo(() => {
    const scopedAgents = agents.filter((agent: any) => {
      const source = resolveMobileManagedAgentSource(agent);
      if (!source) {
        return selectedChatLandingAglit.kind === 'default';
      }
      if (selectedChatLandingAglit.kind === 'default') {
        return false;
      }
      return referenceMatchesManagedSource(selectedChatLandingAglit, source);
    });
    const sortedAgents = [...scopedAgents].sort((left: any, right: any) => {
      const leftSystemRank = isSystemChatLandingAgent(left) ? 0 : 1;
      const rightSystemRank = isSystemChatLandingAgent(right) ? 0 : 1;
      if (leftSystemRank !== rightSystemRank) {
        return leftSystemRank - rightSystemRank;
      }
      return (left.name || left.id || '').localeCompare(right.name || right.id || '');
    });
    const primaryAssistant =
      agents.find((agent: any) => matchesAgentId(workspacePrimaryAssistantId, agent.id)) ?? null;
    const orderedAgents = primaryAssistant
      ? [
          primaryAssistant,
          ...sortedAgents.filter((agent: any) => !matchesAgentId(primaryAssistant.id, agent.id)),
        ]
      : sortedAgents;
    const seen = new Set<string>();
    return orderedAgents.filter((agent: any) => {
      const agentId = firstNonEmptyString(agent?.id);
      if (!agentId || seen.has(agentId)) {
        return false;
      }
      seen.add(agentId);
      return true;
    });
  }, [
    agents,
    firstNonEmptyString,
    isSystemChatLandingAgent,
    matchesAgentId,
    referenceMatchesManagedSource,
    resolveMobileManagedAgentSource,
    selectedChatLandingAglit,
    workspacePrimaryAssistantId,
  ]);
  const [selectedWorkspaceAgentId, setSelectedWorkspaceAgentId] = useState(workspacePrimaryAssistantId);

  useEffect(() => {
    setSelectedWorkspaceAgentId(workspacePrimaryAssistantId);
  }, [selectedChatLandingAglit.id, workspacePrimaryAssistantId]);

  useEffect(() => {
    if (
      workspaceAgents.some((agent: any) => matchesAgentId(selectedWorkspaceAgentId, agent.id))
    ) {
      return;
    }
    setSelectedWorkspaceAgentId(
      firstNonEmptyString(workspaceAgents[0]?.id, workspacePrimaryAssistantId) ?? rootAgentId
    );
  }, [
    firstNonEmptyString,
    matchesAgentId,
    rootAgentId,
    selectedWorkspaceAgentId,
    workspaceAgents,
    workspacePrimaryAssistantId,
  ]);

  const selectedChatLandingAgentSummary = useMemo(
    () =>
      agents.find((agent: any) => matchesAgentId(selectedWorkspaceAgentId, agent.id)) ??
      agents.find((agent: any) => matchesAgentId(workspacePrimaryAssistantId, agent.id)) ??
      rootChatLandingAssistant,
    [
      agents,
      matchesAgentId,
      rootChatLandingAssistant,
      selectedWorkspaceAgentId,
      workspacePrimaryAssistantId,
    ]
  );

  const selectedChatLandingAgentId =
    firstNonEmptyString(
      selectedChatLandingAgentSummary.id,
      selectedWorkspaceAgentId,
      workspacePrimaryAssistantId,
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
        selectedChatLandingAgentSummary?.name,
        selectedChatLandingAglit.primaryAssistantName,
        rootAgentName
      ) ?? rootAgentName,
    [
      firstNonEmptyString,
      rootAgentName,
      selectedChatLandingAgentSummary,
      selectedChatLandingAglit.primaryAssistantName,
    ]
  );
  const fallbackWorkspaceExamplePhrases = useMemo(
    () =>
      matchesAgentId(selectedChatLandingAgentId, workspacePrimaryAssistantId)
        ? selectedChatLandingAglit.primaryAssistantExamplePhrases
        : undefined,
    [
      matchesAgentId,
      selectedChatLandingAgentId,
      selectedChatLandingAglit.primaryAssistantExamplePhrases,
      workspacePrimaryAssistantId,
    ]
  );
  const selectedChatLandingAgentExamplePhrases = useMemo(
    () =>
      matchesAgentId(selectedChatLandingAgentId, rootAgentId)
        ? collectExamplePhraseStrings(
            undefined,
            selectedChatLandingAgentSummary?.examplePhrases,
            fallbackWorkspaceExamplePhrases
          )
        : collectExamplePhraseStrings(
            undefined,
            selectedChatLandingAgentSummary?.examplePhrases,
            fallbackWorkspaceExamplePhrases
          ),
    [
      fallbackWorkspaceExamplePhrases,
      matchesAgentId,
      rootAgentId,
      selectedChatLandingAgentId,
      selectedChatLandingAgentSummary?.examplePhrases,
    ]
  );
  const selectedChatLandingAgentRotationExamplePhrases = useMemo(
    () =>
      matchesAgentId(selectedChatLandingAgentId, rootAgentId)
        ? collectExamplePhraseStrings(
            { tagFilter: 'hero' },
            selectedChatLandingAgentSummary?.examplePhrases,
            fallbackWorkspaceExamplePhrases
          )
        : selectedChatLandingAgentExamplePhrases,
    [
      fallbackWorkspaceExamplePhrases,
      matchesAgentId,
      rootAgentId,
      selectedChatLandingAgentExamplePhrases,
      selectedChatLandingAgentId,
      selectedChatLandingAgentSummary?.examplePhrases,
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
        selectedChatLandingAgentSummary?.shortDescription,
        selectedChatLandingAgentSummary?.description,
        selectedChatLandingAglit.primaryAssistantShortDescription,
        rootAgentTagline
      ) ?? rootAgentTagline,
    [
      firstNonEmptyString,
      rootAgentTagline,
      selectedChatLandingAgentSummary,
      selectedChatLandingAglit.primaryAssistantShortDescription,
    ]
  );
  const selectedWorkspaceAgentIndex = useMemo(
    () => workspaceAgents.findIndex((agent: any) => matchesAgentId(selectedChatLandingAgentId, agent.id)),
    [matchesAgentId, selectedChatLandingAgentId, workspaceAgents]
  );
  const canCycleWorkspaceAgents = workspaceAgents.length > 1;
  const cycleWorkspaceAgent = useCallback(
    (direction: -1 | 1) => {
      if (workspaceAgents.length <= 1) {
        return;
      }
      const currentIndex = selectedWorkspaceAgentIndex >= 0 ? selectedWorkspaceAgentIndex : 0;
      const nextIndex =
        (currentIndex + direction + workspaceAgents.length) % workspaceAgents.length;
      const nextAgentId = firstNonEmptyString(workspaceAgents[nextIndex]?.id);
      if (nextAgentId) {
        setSelectedWorkspaceAgentId(nextAgentId);
      }
    },
    [firstNonEmptyString, selectedWorkspaceAgentIndex, workspaceAgents]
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
    canCycleWorkspaceAgents,
    cycleWorkspaceAgent,
  };
}
