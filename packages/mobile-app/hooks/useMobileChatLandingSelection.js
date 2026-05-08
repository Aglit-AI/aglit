import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  buildHomePersonalizationScopeId,
  examplePhrasesToStrings,
  filterExamplePhrasesByTags,
  normalizeExamplePhraseList,
} from '@aglit-ai/types';

import { normalizeHomePersonalizationSources } from '../components/home/homePersonalizationSourceDisplay';
import { useMobilePhotoSuggestionLibrary } from '../components/home/useMobilePhotoSuggestionLibrary';
import { parseCompositeAgentId } from '../lib/mobileAppHelpers';
import { useMobileChatLandingFeed } from './useMobileChatLandingFeed';
import { useMobileChatLandingWorkspaceSelector } from './useMobileChatLandingWorkspaceSelector';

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
  return null;
};
const toTrimmedString = value => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};
const parsePackageSlug = value => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  const match = trimmed.match(/^package:@aglit-ai\/([a-z0-9-_.]+)$/i);
  return match?.[1]?.toLowerCase() ?? null;
};
const readManagedString = (record, key) => {
  if (!record) {
    return undefined;
  }
  return toTrimmedString(record[key]);
};
const parseManagedSourceUrl = value => {
  if (typeof value !== 'string') {
    return null;
  }
  try {
    const url = new URL(value);
    const read = key => {
      const raw = url.searchParams.get(key);
      return toTrimmedString(raw ?? undefined);
    };
    return {
      workspaceId: read('workspaceId'),
      slug: read('slug'),
      companyId: read('companyId'),
      organizationId: read('organizationId'),
      teamId: read('teamId'),
    };
  } catch {
    return null;
  }
};
const buildManagedScopeIdentity = parts => {
  const slug = (parts.slug ?? '').trim().toLowerCase();
  const companyId = (parts.companyId ?? '').trim().toLowerCase();
  const organizationId = (parts.organizationId ?? '').trim().toLowerCase();
  const teamId = (parts.teamId ?? '').trim().toLowerCase();
  if (!slug && !companyId && !organizationId && !teamId) {
    return null;
  }
  return `slug=${slug}|company=${companyId}|organization=${organizationId}|team=${teamId}`;
};
const resolveMobileManagedAgentSource = agent => {
  const agentRecord = agent;
  const managedSource =
    agentRecord.managedSource && typeof agentRecord.managedSource === 'object'
      ? agentRecord.managedSource
      : null;
  const importSource =
    agentRecord.importSource && typeof agentRecord.importSource === 'object'
      ? agentRecord.importSource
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
    !readManagedString(managedSource, 'workspaceId') &&
    !parsedSourceUrl?.workspaceId &&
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
    workspaceId: readManagedString(managedSource, 'workspaceId') || parsedSourceUrl?.workspaceId,
    slug,
    companyId: readManagedString(managedSource, 'companyId') || parsedSourceUrl?.companyId,
    organizationId:
      readManagedString(managedSource, 'organizationId') || parsedSourceUrl?.organizationId,
    teamId: readManagedString(managedSource, 'teamId') || parsedSourceUrl?.teamId,
  };
};
const referenceMatchesManagedSource = (reference, source) => {
  if (!source) {
    return false;
  }
  const workspaceId = (reference.id ?? '').trim().toLowerCase();
  const sourceReferenceId = (source.workspaceId ?? '').trim().toLowerCase();
  if (workspaceId && sourceReferenceId && workspaceId === sourceReferenceId) {
    return true;
  }
  const referenceScope = buildManagedScopeIdentity(reference);
  const sourceScope = buildManagedScopeIdentity(source);
  return Boolean(referenceScope && sourceScope && referenceScope === sourceScope);
};
const collectExamplePhraseStrings = (options, ...sources) => {
  const phraseEntries = [];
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
        typeof entry.phrase === 'string'
      ) {
        const typedEntry = entry;
        phraseEntries.push({
          phrase: typedEntry.phrase,
          ...(Array.isArray(typedEntry.tags)
            ? {
                tags: typedEntry.tags.filter(tag => typeof tag === 'string'),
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
const matchesAgentId = (agentId, candidateId) => {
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
const parseHomePersonalizationPayload = value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const candidate = value;
  const updatedAt =
    typeof candidate.updatedAt === 'string' && candidate.updatedAt.trim().length > 0
      ? candidate.updatedAt
      : null;
  const version =
    typeof candidate.version === 'number'
      ? candidate.version
      : typeof candidate.version === 'string' && candidate.version.trim().length > 0
        ? Number(candidate.version)
        : null;
  if (updatedAt === null && version === null && !Array.isArray(candidate.backgrounds)) {
    return null;
  }
  return normalizeHomePersonalizationSources(candidate);
};
const parseHomePersonalizationText = text => {
  const trimmed = text.trim();
  if (!trimmed) {
    return null;
  }
  try {
    return parseHomePersonalizationPayload(JSON.parse(trimmed));
  } catch {
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace < 0 || lastBrace <= firstBrace) {
      return null;
    }
    try {
      return parseHomePersonalizationPayload(JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)));
    } catch {
      return null;
    }
  }
};
const isMissingRemoteWorkerIdentityConfigError = error => {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return message.includes('AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY is not configured');
};
export function useMobileChatLandingSelection(props) {
  const {
    agents,
    availableHomeReferences,
    activeRemoteDeviceShared,
    accessibleCompanyRoles,
    rootAgentId,
    rootAgentName,
    defaultWorkspaceId,
    selectedWorkspaceId,
    hasSession,
    hasActiveRemoteSessionContext,
    resolveAgentTarget,
    activeRemoteDeviceId,
    activeRemoteDeviceIdRef,
    activeChat,
    warmingChatTarget,
    mountedChatTarget,
    setMountedChatTarget,
    selectedChatLandingAgentIdRef,
    selectedWorkspaceIdRef,
    chatLandingFeedRequestIdRef,
    executeFileTool,
    appendRemoteAccessDeviceId,
    remoteAccessApiUrl,
    fetchWithRetry,
    buildAuthHeaders,
    refreshAccessTokenSafely,
    handleAccountDeleted,
    decryptResponseData,
    parseRemoteJsonResponse,
    mobileMyraPersonalizationAgentId,
    homePersonalizationSessionId,
    getRemoteSessionErrorReason,
    isEncryptionKeyMismatchError,
    remoteCredentialResetReasons,
    resetRemoteAccessCredentials,
  } = props;
  const shouldPrewarmPersistentChat = false;
  const rootChatLandingAssistant = useMemo(
    () =>
      agents.find(agent => agent.id === rootAgentId) ?? {
        id: rootAgentId,
        name: rootAgentName,
      },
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
  });
  const workspacePrimaryAssistantId =
    firstNonEmptyString(
      selectedChatLandingAglit.primaryAssistantAgentId,
      rootChatLandingAssistant.id
    ) ?? rootAgentId;
  const isSystemChatLandingAgent = useCallback(
    agent =>
      matchesAgentId(agent?.id, rootAgentId) ||
      matchesAgentId(agent?.id, mobileMyraPersonalizationAgentId) ||
      (Array.isArray(agent?.categories) &&
        agent.categories.some(category => category === 'System')),
    [matchesAgentId, mobileMyraPersonalizationAgentId, rootAgentId]
  );
  const workspaceAgents = useMemo(() => {
    const scopedAgents = agents.filter(agent => {
      const source = resolveMobileManagedAgentSource(agent);
      if (!source) {
        return selectedChatLandingAglit.kind === 'default';
      }
      if (selectedChatLandingAglit.kind === 'default') {
        return false;
      }
      return referenceMatchesManagedSource(selectedChatLandingAglit, source);
    });
    const sortedAgents = [...scopedAgents].sort((left, right) => {
      const leftSystemRank = isSystemChatLandingAgent(left) ? 0 : 1;
      const rightSystemRank = isSystemChatLandingAgent(right) ? 0 : 1;
      if (leftSystemRank !== rightSystemRank) {
        return leftSystemRank - rightSystemRank;
      }
      return (left.name || left.id || '').localeCompare(right.name || right.id || '');
    });
    const primaryAssistant =
      agents.find(agent => matchesAgentId(workspacePrimaryAssistantId, agent.id)) ?? null;
    const orderedAgents = primaryAssistant
      ? [
          primaryAssistant,
          ...sortedAgents.filter(agent => !matchesAgentId(primaryAssistant.id, agent.id)),
        ]
      : sortedAgents;
    const seen = new Set();
    return orderedAgents.filter(agent => {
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
  const [selectedWorkspaceAgentId, setSelectedWorkspaceAgentId] = useState(
    workspacePrimaryAssistantId
  );
  useEffect(() => {
    setSelectedWorkspaceAgentId(workspacePrimaryAssistantId);
  }, [selectedChatLandingAglit.id, workspacePrimaryAssistantId]);
  useEffect(() => {
    if (workspaceAgents.some(agent => matchesAgentId(selectedWorkspaceAgentId, agent.id))) {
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
      agents.find(agent => matchesAgentId(selectedWorkspaceAgentId, agent.id)) ??
      agents.find(agent => matchesAgentId(workspacePrimaryAssistantId, agent.id)) ??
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
  const [chatLandingPersonalization, setChatLandingPersonalization] = useState(null);
  const [
    defaultChatLandingBackgroundPersonalization,
    setDefaultChatLandingBackgroundPersonalization,
  ] = useState(null);
  const [chatLandingFeedTaskItems, setChatLandingFeedTaskItems] = useState([]);
  const [chatLandingUseWorkspaceTaskRailOnly, setChatLandingUseWorkspaceTaskRailOnly] =
    useState(false);
  const [chatLandingPersonalizeDialogOpen, setChatLandingPersonalizeDialogOpen] = useState(false);
  const [chatLandingRefreshingSuggestions, setChatLandingRefreshingSuggestions] = useState(false);
  const chatLandingPersonalizationWasRunningRef = useRef(false);
  const chatLandingLastResolvedFeedKeyRef = useRef(null);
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
    executeFileTool,
    appendRemoteAccessDeviceId,
    remoteAccessApiUrl,
    fetchWithRetry,
    buildAuthHeaders,
    refreshAccessTokenSafely,
    handleAccountDeleted,
    decryptResponseData,
    parseRemoteJsonResponse,
    homePersonalizationSessionId,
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
    (agentId, workspaceId) => loadChatLandingFeedRef.current(agentId, workspaceId),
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
    // Keep the target derivation warm, but do not mount the WebView until the
    // user explicitly opens chat. Mounting here makes the loading shell visible
    // over the home screen when device/auth bootstrap is still settling.
  }, [
    activeChat,
    landingPrewarmChatTarget,
    mountedChatTarget,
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
    () => workspaceAgents.findIndex(agent => matchesAgentId(selectedChatLandingAgentId, agent.id)),
    [matchesAgentId, selectedChatLandingAgentId, workspaceAgents]
  );
  const canCycleWorkspaceAgents = workspaceAgents.length > 1;
  const cycleWorkspaceAgent = useCallback(
    direction => {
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
    if (activeRemoteDeviceIdRef.current && !hasActiveRemoteSessionContext) {
      setDefaultChatLandingBackgroundPersonalization(null);
      return;
    }
    let cancelled = false;
    const loadDefaultBackgroundPersonalization = async () => {
      const personalizationScopeId = buildHomePersonalizationScopeId(null);
      const filePath = `/session-assets/${encodeURIComponent(personalizationScopeId)}/${encodeURIComponent(homePersonalizationSessionId)}/home-personalization.json`;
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
        const contentArray = Array.isArray(result.content) ? result.content : [];
        const firstText = contentArray.find(
          item => item?.type === 'text' && typeof item.text === 'string'
        );
        const parsed =
          parseHomePersonalizationPayload(result) ??
          (firstText?.text ? parseHomePersonalizationText(firstText.text) : null);
        if (cancelled) {
          return;
        }
        setDefaultChatLandingBackgroundPersonalization(parsed);
      } catch (error) {
        if (!cancelled) {
          if (__DEV__ && !isMissingRemoteWorkerIdentityConfigError(error)) {
            console.warn(
              '[mobile chat landing] failed to load default background personalization',
              error
            );
          }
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
    hasActiveRemoteSessionContext,
    homePersonalizationSessionId,
    rootAgentId,
    activeRemoteDeviceIdRef,
    selectedChatLandingAglit.kind,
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
