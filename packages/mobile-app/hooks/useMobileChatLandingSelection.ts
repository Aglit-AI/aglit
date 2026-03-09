import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useMobilePhotoSuggestionLibrary } from '../components/home/useMobilePhotoSuggestionLibrary';
import { useMobileChatLandingFeed } from './useMobileChatLandingFeed';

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
    getChatLandingAglitSectionKey,
    getPreferredChatLandingAglitId,
    getChatLandingBadgeTitle,
    getChatLandingBadgeSubtitle,
    matchesAgentId,
    resolveMobileManagedAgentSource,
    referenceMatchesManagedSource,
    firstNonEmptyString,
  } = props;
  const shouldPrewarmPersistentChat = false;

  const chatLandingAglitOptions = useMemo(() => {
    const byId = new Map<string, any>();
    byId.set(defaultChatLandingAglitId, {
      id: defaultChatLandingAglitId,
      label: 'Default',
      kind: 'default',
      primaryAssistantAgentId: rootChatLandingAssistant.id || rootAgentId,
      primaryAssistantName:
        firstNonEmptyString(rootChatLandingAssistant.name, rootAgentName) ?? rootAgentName,
      primaryAssistantShortDescription:
        firstNonEmptyString(
          rootChatLandingAssistant.shortDescription,
          rootChatLandingAssistant.description,
          rootAgentTagline
        ) ?? rootAgentTagline,
    });

    for (const reference of availableHomeReferences) {
      if (!reference.id || byId.has(reference.id)) {
        continue;
      }

      const explicitAssistantId = firstNonEmptyString(reference.primaryAssistantAgentId);
      const explicitAssistant = explicitAssistantId
        ? (agents.find((agent: any) => matchesAgentId(explicitAssistantId, agent.id)) ?? null)
        : null;
      const scopedAssistant =
        explicitAssistant ??
        agents.find((agent: any) => {
          const source = resolveMobileManagedAgentSource(agent);
          if (!referenceMatchesManagedSource(reference, source)) {
            return false;
          }
          const agentRecord = agent as Record<string, unknown>;
          return agentRecord.hidden !== true && agentRecord.disabled !== true;
        }) ??
        agents.find((agent: any) =>
          referenceMatchesManagedSource(reference, resolveMobileManagedAgentSource(agent))
        ) ??
        null;
      const resolvedAssistant = scopedAssistant ?? rootChatLandingAssistant;
      const resolvedAssistantId =
        explicitAssistant?.id ??
        resolvedAssistant.id ??
        explicitAssistantId ??
        rootChatLandingAssistant.id ??
        rootAgentId;

      byId.set(reference.id, {
        id: reference.id,
        label:
          firstNonEmptyString(
            reference.displayName,
            reference.companyName,
            reference.organizationName,
            reference.teamName,
            reference.slug,
            reference.id
          ) ?? reference.id,
        kind: 'reference',
        scopeType: reference.scopeType,
        companyId: reference.companyId,
        organizationId: reference.organizationId,
        teamId: reference.teamId,
        companyName: reference.companyName,
        organizationName: reference.organizationName,
        teamName: reference.teamName,
        companyLogoUrl: reference.companyLogoUrl,
        primaryAssistantAgentId: resolvedAssistantId,
        primaryAssistantName:
          firstNonEmptyString(
            reference.primaryAssistantName,
            explicitAssistant?.name,
            resolvedAssistant.name,
            rootAgentName
          ) ?? rootAgentName,
        primaryAssistantShortDescription:
          firstNonEmptyString(
            explicitAssistant?.shortDescription,
            explicitAssistant?.description,
            reference.primaryAssistantShortDescription,
            resolvedAssistant.shortDescription,
            resolvedAssistant.description,
            rootAgentTagline
          ) ?? rootAgentTagline,
        ...(Array.isArray(reference.primaryAssistantExamplePhrases) &&
        reference.primaryAssistantExamplePhrases.length > 0
          ? {
              primaryAssistantExamplePhrases: reference.primaryAssistantExamplePhrases.slice(0, 8),
            }
          : {}),
      });
    }

    return Array.from(byId.values()).sort((left, right) => {
      if (left.id === defaultChatLandingAglitId) {
        return -1;
      }
      if (right.id === defaultChatLandingAglitId) {
        return 1;
      }

      const sectionRank = ['user', 'team', 'organization', 'company'];
      const sectionDiff =
        sectionRank.indexOf(getChatLandingAglitSectionKey(left)) -
        sectionRank.indexOf(getChatLandingAglitSectionKey(right));
      if (sectionDiff !== 0) {
        return sectionDiff;
      }

      const companyDiff = (left.companyName || left.companyId || '').localeCompare(
        right.companyName || right.companyId || ''
      );
      if (companyDiff !== 0) {
        return companyDiff;
      }

      const organizationDiff = (left.organizationName || left.organizationId || '').localeCompare(
        right.organizationName || right.organizationId || ''
      );
      if (organizationDiff !== 0) {
        return organizationDiff;
      }

      const teamDiff = (left.teamName || left.teamId || '').localeCompare(
        right.teamName || right.teamId || ''
      );
      if (teamDiff !== 0) {
        return teamDiff;
      }

      return left.label.localeCompare(right.label);
    });
  }, [
    agents,
    availableHomeReferences,
    defaultChatLandingAglitId,
    firstNonEmptyString,
    getChatLandingAglitSectionKey,
    matchesAgentId,
    referenceMatchesManagedSource,
    resolveMobileManagedAgentSource,
    rootAgentId,
    rootAgentName,
    rootAgentTagline,
    rootChatLandingAssistant,
  ]);

  const chatLandingAglitSections = useMemo(() => {
    const definitions = [
      { key: 'user', label: 'User' },
      { key: 'team', label: 'Team' },
      { key: 'organization', label: 'Organization' },
      { key: 'company', label: 'Company' },
    ];

    return definitions
      .map(definition => ({
        ...definition,
        options: chatLandingAglitOptions.filter(
          (option: any) => getChatLandingAglitSectionKey(option) === definition.key
        ),
      }))
      .filter(section => section.options.length > 0);
  }, [chatLandingAglitOptions, getChatLandingAglitSectionKey]);

  const preferredChatLandingAglitId = useMemo(
    () => getPreferredChatLandingAglitId(chatLandingAglitOptions),
    [chatLandingAglitOptions, getPreferredChatLandingAglitId]
  );

  const selectedChatLandingAglit = useMemo(
    () =>
      chatLandingAglitOptions.find((option: any) => option.id === selectedChatLandingAglitId) ??
      chatLandingAglitOptions.find((option: any) => option.id === preferredChatLandingAglitId) ??
      chatLandingAglitOptions[0] ?? {
        id: defaultChatLandingAglitId,
        label: 'Default',
        kind: 'default',
        primaryAssistantAgentId: rootChatLandingAssistant.id || rootAgentId,
        primaryAssistantName: rootAgentName,
        primaryAssistantShortDescription: rootAgentTagline,
      },
    [
      chatLandingAglitOptions,
      defaultChatLandingAglitId,
      preferredChatLandingAglitId,
      rootAgentId,
      rootAgentName,
      rootAgentTagline,
      rootChatLandingAssistant.id,
      selectedChatLandingAglitId,
    ]
  );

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

  const chatLandingBadgeTitle = useMemo(
    () => getChatLandingBadgeTitle(selectedChatLandingAglit),
    [getChatLandingBadgeTitle, selectedChatLandingAglit]
  );

  const chatLandingBadgeSubtitle = useMemo(
    () => getChatLandingBadgeSubtitle(selectedChatLandingAglit),
    [getChatLandingBadgeSubtitle, selectedChatLandingAglit]
  );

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
    if (!hasSession || !rootAgentId) {
      setDefaultChatLandingBackgroundPersonalization(null);
      return;
    }

    let cancelled = false;
    const loadDefaultBackgroundPersonalization = async () => {
      const filePath = `/session-assets/${encodeURIComponent(
        rootAgentId
      )}/${encodeURIComponent(homePersonalizationSessionId)}/home-personalization.json`;
      try {
        const result = await executeFileTool(
          {
            action: 'view',
            file_path: filePath,
          },
          `UI: Load default mobile background personalization for ${rootAgentId}`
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
  ]);

  return {
    chatLandingAglitOptions,
    chatLandingAglitSections,
    preferredChatLandingAglitId,
    selectedChatLandingAglit,
    selectedChatLandingAgentId,
    selectedChatLandingAgentName,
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
