import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  type ExamplePhraseWithTags,
  examplePhrasesToStrings,
  filterExamplePhrasesByTags,
  normalizeExamplePhraseList,
} from '@aglit-ai/types';
import type { AgentSummary, HomeTrackedReference, MobileManagedSource } from '../types/mobileApp';
import { parseCompositeAgentId } from '../lib/mobileAppHelpers';

import { useMobilePhotoSuggestionLibrary } from '../components/home/useMobilePhotoSuggestionLibrary';
import { useMobileChatLandingFeed } from './useMobileChatLandingFeed';
import { useMobileChatLandingWorkspaceSelector } from './useMobileChatLandingWorkspaceSelector';

const firstNonEmptyString = (...candidates: unknown[]): string | null => {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') {
      continue;
    }
    const trimmed = candidate.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return null;
};

const toTrimmedString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const parsePackageSlug = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  const match = trimmed.match(/^package:@aglit-ai\/([a-z0-9-_.]+)$/i);
  return match?.[1]?.toLowerCase() ?? null;
};

const readManagedString = (
  record: Record<string, unknown> | null,
  key: string
): string | undefined => {
  if (!record) {
    return undefined;
  }
  return toTrimmedString(record[key]);
};

const parseManagedSourceUrl = (value: unknown): MobileManagedSource | null => {
  if (typeof value !== 'string') {
    return null;
  }
  try {
    const url = new URL(value);
    const read = (key: string): string | undefined => {
      const raw = url.searchParams.get(key);
      return toTrimmedString(raw ?? undefined);
    };
    return {
      slug: read('slug'),
      companyId: read('companyId'),
      organizationId: read('organizationId'),
      teamId: read('teamId'),
    };
  } catch {
    return null;
  }
};

const buildManagedScopeIdentity = (parts: {
  slug?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
}): string | null => {
  const slug = (parts.slug ?? '').trim().toLowerCase();
  const companyId = (parts.companyId ?? '').trim().toLowerCase();
  const organizationId = (parts.organizationId ?? '').trim().toLowerCase();
  const teamId = (parts.teamId ?? '').trim().toLowerCase();

  if (!slug && !companyId && !organizationId && !teamId) {
    return null;
  }

  return `slug=${slug}|company=${companyId}|organization=${organizationId}|team=${teamId}`;
};

const resolveMobileManagedAgentSource = (agent: AgentSummary): MobileManagedSource | null => {
  const agentRecord = agent as Record<string, unknown>;
  const managedSource =
    agentRecord.managedSource && typeof agentRecord.managedSource === 'object'
      ? (agentRecord.managedSource as Record<string, unknown>)
      : null;
  const importSource =
    agentRecord.importSource && typeof agentRecord.importSource === 'object'
      ? (agentRecord.importSource as Record<string, unknown>)
      : null;
  const sourceUrl =
    readManagedString(managedSource, 'sourceUrl') || readManagedString(importSource, 'sourceUrl');
  const parsedSourceUrl = parseManagedSourceUrl(sourceUrl);
  const slug =
    readManagedString(managedSource, 'slug') ||
    parsedSourceUrl?.slug ||
    parsePackageSlug(sourceUrl) ||
    undefined;

  if (
    !slug &&
    !readManagedString(managedSource, 'companyId') &&
    !parsedSourceUrl?.companyId &&
    !readManagedString(managedSource, 'organizationId') &&
    !parsedSourceUrl?.organizationId &&
    !readManagedString(managedSource, 'teamId') &&
    !parsedSourceUrl?.teamId
  ) {
    return null;
  }

  return {
    slug,
    companyId: readManagedString(managedSource, 'companyId') || parsedSourceUrl?.companyId,
    organizationId:
      readManagedString(managedSource, 'organizationId') || parsedSourceUrl?.organizationId,
    teamId: readManagedString(managedSource, 'teamId') || parsedSourceUrl?.teamId,
  };
};

const referenceMatchesManagedSource = (
  reference: HomeTrackedReference,
  source: MobileManagedSource | null
): boolean => {
  if (!source) {
    return false;
  }

  const referenceScope = buildManagedScopeIdentity(reference);
  const sourceScope = buildManagedScopeIdentity(source);
  return Boolean(referenceScope && sourceScope && referenceScope === sourceScope);
};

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

const matchesAgentId = (agentId: string, candidateId: string): boolean => {
  const normalizedAgentId = agentId.trim();
  const normalizedCandidateId = candidateId.trim();
  if (!normalizedAgentId || !normalizedCandidateId) {
    return false;
  }

  if (normalizedAgentId === normalizedCandidateId) {
    return true;
  }

  return parseCompositeAgentId(normalizedCandidateId).agentId === normalizedAgentId;
};

export function useMobileChatLandingSelection(props: any) {
  const {
    agents,
    availableHomeReferences,
    activeRemoteDeviceShared,
    accessibleCompanyRoles,
    rootAgentId,
    rootAgentName,
    defaultWorkspaceId,
    selectedWorkspaceId,
    hasUserSelectedWorkspaceRef,
    hasSession,
    remoteAuthBootstrapReady,
    hasActiveRemoteSessionContext,
    workspaceContextReady = true,
    resolveAgentTarget,
    activeRemoteDeviceId,
    activeRemoteDeviceIdRef,
    activeChat,
    warmingChatTarget,
    mountedChatTarget,
    setMountedChatTarget,
    setWarmingChatTarget,
    selectedChatLandingAgentIdRef,
    selectedWorkspaceIdRef,
    chatLandingFeedRequestIdRef,
    appendRemoteAccessDeviceId,
    remoteAccessApiUrl,
    fetchWithRetry,
    buildAuthHeaders,
    prepareRemoteSessionRequest,
    refreshAccessTokenSafely,
    repairRemoteSessionAuth,
    handleAccountDeleted,
    decryptResponseData,
    parseRemoteJsonResponse,
    mobileMyraPersonalizationAgentId,
    getRemoteSessionErrorReason,
    isEncryptionKeyMismatchError,
    remoteCredentialResetReasons,
    resetRemoteAccessCredentials,
  } = props;
  const shouldPrewarmPersistentChat = true;
  const rootChatLandingAssistant = useMemo(
    () =>
      agents.find((agent: AgentSummary) => agent.id === rootAgentId) ??
      ({
        id: rootAgentId,
        name: rootAgentName,
      } as AgentSummary),
    [agents, rootAgentId, rootAgentName]
  );

  const {
    chatLandingAglitOptions,
    chatLandingAglitSections,
    preferredWorkspaceId,
    selectedChatLandingAglit,
    chatLandingBadgeTitle,
    chatLandingBadgeSubtitle,
  } = useMobileChatLandingWorkspaceSelector({
    agents,
    availableHomeReferences,
    activeRemoteDeviceShared,
    accessibleCompanyRoles,
    rootChatLandingAssistant,
    rootAgentId,
    rootAgentName,
    defaultWorkspaceId,
    selectedWorkspaceId,
    hasUserSelectedWorkspaceRef,
    workspaceContextReady,
  });

  const workspacePrimaryAssistantId =
    firstNonEmptyString(
      selectedChatLandingAglit.primaryAssistantAgentId,
      rootChatLandingAssistant.id
    ) ?? rootAgentId;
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
  const firstWorkspaceAgentId =
    firstNonEmptyString(workspaceAgents[0]?.id, workspacePrimaryAssistantId) ?? rootAgentId;
  const [selectedWorkspaceAgentId, setSelectedWorkspaceAgentId] = useState(firstWorkspaceAgentId);

  useEffect(() => {
    setSelectedWorkspaceAgentId(firstWorkspaceAgentId);
  }, [firstWorkspaceAgentId, selectedChatLandingAglit.id]);

  useEffect(() => {
    if (workspaceAgents.some((agent: any) => matchesAgentId(selectedWorkspaceAgentId, agent.id))) {
      return;
    }
    setSelectedWorkspaceAgentId(firstWorkspaceAgentId);
  }, [firstWorkspaceAgentId, matchesAgentId, selectedWorkspaceAgentId, workspaceAgents]);

  const selectedChatLandingAgentSummary = useMemo(
    () =>
      agents.find((agent: any) => matchesAgentId(selectedWorkspaceAgentId, agent.id)) ??
      workspaceAgents[0] ??
      agents.find((agent: any) => matchesAgentId(workspacePrimaryAssistantId, agent.id)) ??
      rootChatLandingAssistant,
    [
      agents,
      matchesAgentId,
      rootChatLandingAssistant,
      selectedWorkspaceAgentId,
      workspaceAgents,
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
    selectedWorkspaceIdRef.current = selectedChatLandingAglit.id;
  }, [
    selectedChatLandingAgentId,
    selectedChatLandingAgentIdRef,
    selectedChatLandingAglit.id,
    selectedWorkspaceIdRef,
  ]);

  const { loadChatLandingFeed } = useMobileChatLandingFeed({
    hasSession,
    remoteAuthBootstrapReady,
    hasActiveRemoteSessionContext,
    chatLandingFeedRequestIdRef,
    selectedChatLandingAgentIdRef,
    selectedWorkspaceIdRef,
    chatLandingLastResolvedFeedKeyRef,
    setChatLandingPersonalization,
    setChatLandingFeedTaskItems,
    setChatLandingUseWorkspaceTaskRailOnly,
    resolveAgentTarget,
    activeRemoteDeviceIdRef,
    appendRemoteAccessDeviceId,
    remoteAccessApiUrl,
    fetchWithRetry,
    buildAuthHeaders,
    prepareRemoteSessionRequest,
    refreshAccessTokenSafely,
    repairRemoteSessionAuth,
    handleAccountDeleted,
    decryptResponseData,
    parseRemoteJsonResponse,
    defaultWorkspaceId,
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
    (agentId?: string | null, workspaceId?: string | null) =>
      loadChatLandingFeedRef.current(agentId, workspaceId),
    []
  );

  const selectedChatLandingAgentName = useMemo(() => {
    const isPrimaryAssistant = matchesAgentId(
      selectedChatLandingAgentId,
      workspacePrimaryAssistantId
    );
    return (
      firstNonEmptyString(
        isPrimaryAssistant ? selectedChatLandingAglit.primaryAssistantName : undefined,
        selectedChatLandingAgentSummary?.name,
        selectedChatLandingAglit.primaryAssistantName,
        rootAgentName
      ) ?? rootAgentName
    );
  }, [
    firstNonEmptyString,
    matchesAgentId,
    rootAgentName,
    selectedChatLandingAgentId,
    selectedChatLandingAgentSummary,
    selectedChatLandingAglit.primaryAssistantName,
    workspacePrimaryAssistantId,
  ]);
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
    if (!hasSession || !activeRemoteDeviceId) {
      return null;
    }
    const resolvedAgent = resolveAgentTarget(selectedChatLandingAgentId, activeRemoteDeviceId);
    return {
      agentId: resolvedAgent.agentId,
      title: selectedChatLandingAgentName,
      deviceId: activeRemoteDeviceId,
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
    setWarmingChatTarget({
      ...landingPrewarmChatTarget,
      surface: 'chat',
      prewarmOnly: true,
    });
  }, [
    activeChat,
    landingPrewarmChatTarget,
    mountedChatTarget,
    setWarmingChatTarget,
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
        selectedChatLandingAglit.primaryAssistantShortDescription
      ) ?? '',
    [
      firstNonEmptyString,
      selectedChatLandingAgentSummary,
      selectedChatLandingAglit.primaryAssistantShortDescription,
    ]
  );
  const selectedWorkspaceAgentIndex = useMemo(
    () =>
      workspaceAgents.findIndex((agent: any) =>
        matchesAgentId(selectedChatLandingAgentId, agent.id)
      ),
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
      chatLandingLastResolvedFeedKeyRef.current = null;
      return;
    }
    setChatLandingPersonalization(null);
    setChatLandingFeedTaskItems([]);
    setChatLandingUseWorkspaceTaskRailOnly(false);
    chatLandingLastResolvedFeedKeyRef.current = null;
    if (
      selectedChatLandingAglit.kind === 'reference' &&
      workspaceAgents.length === 0 &&
      matchesAgentId(selectedChatLandingAgentId, rootAgentId)
    ) {
      return;
    }
    void loadChatLandingFeedStable(selectedChatLandingAgentId, selectedChatLandingAglit.id);
  }, [
    activeRemoteDeviceId,
    hasSession,
    loadChatLandingFeedStable,
    matchesAgentId,
    rootAgentId,
    selectedChatLandingAgentId,
    selectedChatLandingAglit.id,
    selectedChatLandingAglit.kind,
    workspaceAgents.length,
  ]);

  return {
    chatLandingAglitOptions,
    chatLandingAglitSections,
    preferredWorkspaceId,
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
