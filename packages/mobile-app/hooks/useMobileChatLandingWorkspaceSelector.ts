import { useEffect, useMemo, useRef } from 'react';
import type {
  AgentSummary,
  CompanyRoleRecord,
  HomeTrackedReference,
  MobileManagedSource,
} from '../types/mobileApp';
import { parseCompositeAgentId } from '../lib/mobileAppHelpers';
import { useMobileRemoteSelectionStore } from '../stores/mobile-remote-selection-store';

const DEFAULT_WORKSPACE_LABEL = 'Personal workspace';

const isDefaultScopePlaceholder = (value?: string | null): boolean => {
  const normalized = value?.trim().toLowerCase() || '';
  return (
    normalized === 'default' ||
    normalized === 'default team' ||
    normalized === 'default org' ||
    normalized === 'default organization' ||
    normalized === 'default-team' ||
    normalized === 'default-org' ||
    normalized === 'default-organization'
  );
};

const firstLocalNonEmptyString = (
  ...values: Array<string | null | undefined>
): string | undefined => {
  for (const value of values) {
    if (typeof value !== 'string') {
      continue;
    }
    const normalized = value.trim();
    if (normalized) {
      return normalized;
    }
  }
  return undefined;
};

const TRAILING_PARENTHETICAL_SUFFIX_REGEX = /^(.*?)(?:\s*\(([^()]+)\))\s*$/;

const toComparisonToken = (value?: string | null): string =>
  (value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const shouldStripAssistantSuffix = (suffix: string, reference: any): boolean => {
  const normalizedSuffix = toComparisonToken(suffix);
  if (!normalizedSuffix) {
    return false;
  }

  const candidates = [
    reference.companyName,
    reference.companyId,
    reference.organizationName,
    reference.organizationId,
    reference.teamName,
    reference.teamId,
    reference.displayName,
    reference.slug,
  ]
    .map(toComparisonToken)
    .filter(Boolean);

  for (const candidate of candidates) {
    if (candidate === normalizedSuffix) {
      return true;
    }
    if (candidate.length >= 3 && normalizedSuffix.includes(candidate)) {
      return true;
    }
    if (normalizedSuffix.length >= 3 && candidate.includes(normalizedSuffix)) {
      return true;
    }
  }

  return false;
};

const stripAssistantCompanySuffix = (name: string, reference: any): string => {
  const match = name.match(TRAILING_PARENTHETICAL_SUFFIX_REGEX);
  if (!match) {
    return name.trim();
  }

  const baseName = match[1]?.trim();
  const suffix = match[2]?.trim();
  if (!baseName || !suffix) {
    return name.trim();
  }

  return shouldStripAssistantSuffix(suffix, reference) ? baseName : name.trim();
};

const toMeaningfulScopeValue = (
  ...values: Array<string | null | undefined>
): string | undefined => {
  for (const value of values) {
    const normalized = firstLocalNonEmptyString(value);
    if (normalized && !isDefaultScopePlaceholder(normalized)) {
      return normalized;
    }
  }
  return undefined;
};

const buildWorkspaceHierarchyLabel = (reference: any): string => {
  const parts = [
    toMeaningfulScopeValue(reference.companyName, reference.companyId),
    toMeaningfulScopeValue(reference.organizationName, reference.organizationId),
    toMeaningfulScopeValue(reference.teamName, reference.teamId),
  ].filter((value): value is string => typeof value === 'string' && value.trim().length > 0);

  if (parts.length > 0) {
    return parts.join(' > ');
  }

  return (
    firstLocalNonEmptyString(reference.displayName, reference.slug) ||
    reference.slug ||
    reference.displayName ||
    'Aglit'
  );
};

const getWorkspaceSectionKey = (workspace: any): 'user' | 'team' | 'organization' | 'company' => {
  if (workspace.kind === 'default') {
    return 'user';
  }
  if (workspace.teamName || workspace.teamId || workspace.scopeType === 'team') {
    return 'team';
  }
  if (
    workspace.organizationName ||
    workspace.organizationId ||
    workspace.scopeType === 'organization'
  ) {
    return 'organization';
  }
  return 'company';
};

const getWorkspacePrimaryLabel = (workspace: any): string => workspace.label;

const getWorkspaceScopeLine = (workspace: any): string | null => {
  if (workspace.kind === 'default') {
    return 'Personal';
  }

  const parts = [
    toMeaningfulScopeValue(workspace.companyName, workspace.companyId),
    toMeaningfulScopeValue(workspace.organizationName, workspace.organizationId),
    toMeaningfulScopeValue(workspace.teamName, workspace.teamId),
  ].filter((value): value is string => typeof value === 'string' && value.trim().length > 0);

  if (parts.length === 0) {
    return null;
  }

  const scopeLine = parts.join(' > ');
  return scopeLine !== getWorkspacePrimaryLabel(workspace) ? scopeLine : null;
};

const getWorkspaceScopeFallback = (workspace: any): string => {
  if (workspace.kind === 'default') {
    return 'Personal';
  }

  return (
    toMeaningfulScopeValue(
      workspace.companyName,
      workspace.companyId,
      workspace.organizationName,
      workspace.organizationId,
      workspace.label
    ) || 'Managed workspace'
  );
};

const getPreferredWorkspaceId = (options: readonly any[], defaultWorkspaceId: string): string => {
  const firstManagedWorkspace = options.find(
    option => option.id !== defaultWorkspaceId && option.kind === 'reference'
  );
  if (firstManagedWorkspace?.id) {
    return firstManagedWorkspace.id;
  }

  return (
    options.find(option => option.id === defaultWorkspaceId)?.id || options[0]?.id || 'default'
  );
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

const referenceMatchesManagedSource = (
  reference: HomeTrackedReference,
  source: MobileManagedSource | null
): boolean => {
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

const matchesAccessibleCompanyRole = (
  reference: HomeTrackedReference,
  role: CompanyRoleRecord
): boolean => {
  const scopeType = firstLocalNonEmptyString(role.scopeType);
  if (scopeType === 'team') {
    return (
      Boolean(role.teamId && reference.teamId) &&
      toComparisonToken(role.teamId) === toComparisonToken(reference.teamId)
    );
  }

  if (scopeType === 'organization') {
    return (
      Boolean(role.organizationId && reference.organizationId) &&
      toComparisonToken(role.organizationId) === toComparisonToken(reference.organizationId)
    );
  }

  return (
    Boolean(role.companyId && reference.companyId) &&
    toComparisonToken(role.companyId) === toComparisonToken(reference.companyId)
  );
};

export function useMobileChatLandingWorkspaceSelector(props: any) {
  const {
    agents,
    availableHomeReferences,
    activeRemoteDeviceShared,
    accessibleCompanyRoles,
    rootChatLandingAssistant,
    rootAgentId,
    rootAgentName,
    defaultWorkspaceId,
    selectedWorkspaceId,
  } = props;
  const setSelectedWorkspaceId = useMobileRemoteSelectionStore(state => state.setSelectedWorkspaceId);
  const lastValidVisibleHomeReferencesRef = useRef<HomeTrackedReference[]>([]);
  const visibleHomeReferences = useMemo(() => {
    const shouldApplyManagedWorkspaceFiltering =
      activeRemoteDeviceShared && accessibleCompanyRoles.length > 0;
    const managedReferences = shouldApplyManagedWorkspaceFiltering
      ? availableHomeReferences.filter((reference: HomeTrackedReference) =>
          Boolean(
            firstLocalNonEmptyString(
              reference.scopeType,
              reference.scopeId,
              reference.companyId,
              reference.organizationId,
              reference.teamId
            )
          )
        )
      : availableHomeReferences;

    if (!shouldApplyManagedWorkspaceFiltering) {
      return managedReferences;
    }

    if (accessibleCompanyRoles.length === 0) {
      return managedReferences;
    }

    const matchingReferences = managedReferences.filter((reference: HomeTrackedReference) =>
      Boolean(
        accessibleCompanyRoles.some((role: CompanyRoleRecord) =>
          matchesAccessibleCompanyRole(reference, role)
        )
      )
    );

    console.log('[mobile workspace filter]', {
      activeRemoteDeviceShared,
      roleCount: accessibleCompanyRoles.length,
      managedReferenceCount: managedReferences.length,
      matchingReferenceCount: matchingReferences.length,
      sampleManagedScopes: managedReferences.slice(0, 5).map((reference: HomeTrackedReference) => ({
        id: reference.id,
        companyId: reference.companyId ?? null,
        organizationId: reference.organizationId ?? null,
        teamId: reference.teamId ?? null,
        scopeType: reference.scopeType ?? null,
        scopeId: reference.scopeId ?? null,
      })),
      sampleRoles: accessibleCompanyRoles.slice(0, 5).map((role: CompanyRoleRecord) => ({
        companyId: role.companyId ?? null,
        organizationId: role.organizationId ?? null,
        teamId: role.teamId ?? null,
        scopeType: role.scopeType ?? null,
        scopeId: role.scopeId ?? null,
        role: role.role ?? null,
      })),
    });

    return matchingReferences.length > 0 ? matchingReferences : managedReferences;
  }, [accessibleCompanyRoles, activeRemoteDeviceShared, availableHomeReferences]);
  const stableVisibleHomeReferences = useMemo(() => {
    const shouldApplyManagedWorkspaceFiltering =
      activeRemoteDeviceShared && accessibleCompanyRoles.length > 0;
    if (!shouldApplyManagedWorkspaceFiltering) {
      return visibleHomeReferences;
    }
    if (visibleHomeReferences.length > 0) {
      return visibleHomeReferences;
    }
    return lastValidVisibleHomeReferencesRef.current;
  }, [accessibleCompanyRoles.length, activeRemoteDeviceShared, visibleHomeReferences]);
  useEffect(() => {
    if (visibleHomeReferences.length > 0) {
      lastValidVisibleHomeReferencesRef.current = visibleHomeReferences;
    }
  }, [visibleHomeReferences]);
  const chatLandingAglitOptions = useMemo(() => {
    const byId = new Map<string, any>();
    byId.set(defaultWorkspaceId, {
      id: defaultWorkspaceId,
      label: DEFAULT_WORKSPACE_LABEL,
      primaryLabel: DEFAULT_WORKSPACE_LABEL,
      scopeLabel: 'Personal',
      kind: 'default',
      primaryAssistantAgentId: rootChatLandingAssistant.id || rootAgentId,
      primaryAssistantName:
        firstLocalNonEmptyString(rootChatLandingAssistant.name, rootAgentName) ?? rootAgentName,
      primaryAssistantShortDescription:
        firstLocalNonEmptyString(
          rootChatLandingAssistant.shortDescription,
          rootChatLandingAssistant.description
        ) ?? '',
    });

    for (const reference of stableVisibleHomeReferences) {
      if (!reference.id || byId.has(reference.id)) {
        continue;
      }

      const explicitAssistantId = firstLocalNonEmptyString(reference.primaryAssistantAgentId);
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
        explicitAssistantId ??
        resolvedAssistant.id ??
        rootChatLandingAssistant.id ??
        rootAgentId;
      const resolvedAssistantName =
        firstLocalNonEmptyString(
          reference.primaryAssistantName,
          explicitAssistant?.name,
          resolvedAssistant.name,
          rootAgentName
        ) ?? rootAgentName;

      const option = {
        id: reference.id,
        label: buildWorkspaceHierarchyLabel(reference),
        kind: 'reference' as const,
        scopeType: reference.scopeType,
        companyId: reference.companyId,
        organizationId: reference.organizationId,
        teamId: reference.teamId,
        companyName: reference.companyName,
        organizationName: reference.organizationName,
        teamName: reference.teamName,
        companyLogoUrl: reference.companyLogoUrl,
        websiteBranding: reference.websiteBranding,
        primaryAssistantAgentId: resolvedAssistantId,
        primaryAssistantName: stripAssistantCompanySuffix(resolvedAssistantName, reference),
        primaryAssistantShortDescription:
          firstLocalNonEmptyString(
            explicitAssistant?.shortDescription,
            explicitAssistant?.description,
            reference.primaryAssistantShortDescription,
            resolvedAssistant.shortDescription,
            resolvedAssistant.description
          ) ?? '',
        ...(Array.isArray(reference.primaryAssistantExamplePhrases) &&
        reference.primaryAssistantExamplePhrases.length > 0
          ? {
              primaryAssistantExamplePhrases: reference.primaryAssistantExamplePhrases.slice(0, 8),
            }
          : {}),
      };

      byId.set(reference.id, {
        ...option,
        primaryLabel: getWorkspacePrimaryLabel(option),
        scopeLabel: getWorkspaceScopeLine(option) ?? getWorkspaceScopeFallback(option),
      });
    }

    return Array.from(byId.values()).sort((left, right) => {
      if (left.id === defaultWorkspaceId) {
        return -1;
      }
      if (right.id === defaultWorkspaceId) {
        return 1;
      }

      const sectionRank = ['user', 'team', 'organization', 'company'];
      const sectionDiff =
        sectionRank.indexOf(getWorkspaceSectionKey(left)) -
        sectionRank.indexOf(getWorkspaceSectionKey(right));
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
    defaultWorkspaceId,
    rootAgentId,
    rootAgentName,
    rootChatLandingAssistant,
    stableVisibleHomeReferences,
  ]);

  const chatLandingAglitSections = useMemo(() => {
    const definitions = [
      { key: 'user', label: 'Personal' },
      { key: 'team', label: 'Team' },
      { key: 'organization', label: 'Organization' },
      { key: 'company', label: 'Company' },
    ];

    return definitions
      .map(definition => ({
        ...definition,
        options: chatLandingAglitOptions.filter(
          (option: any) => getWorkspaceSectionKey(option) === definition.key
        ),
      }))
      .filter(section => section.options.length > 0);
  }, [chatLandingAglitOptions]);

  const resolvedSelectedWorkspaceId = useMemo(() => {
    const normalizedSelectedWorkspaceId =
      typeof selectedWorkspaceId === 'string' ? selectedWorkspaceId.trim() : '';
    const matchingOption = chatLandingAglitOptions.find(
      (option: any) => option.id === normalizedSelectedWorkspaceId
    );
    if (matchingOption?.id) {
      return matchingOption.id;
    }

    return (
      getPreferredWorkspaceId(chatLandingAglitOptions, defaultWorkspaceId) ??
      chatLandingAglitOptions[0]?.id ??
      defaultWorkspaceId
    );
  }, [chatLandingAglitOptions, defaultWorkspaceId, selectedWorkspaceId]);

  useEffect(() => {
    const normalizedSelectedWorkspaceId =
      typeof selectedWorkspaceId === 'string' ? selectedWorkspaceId.trim() : '';
    if (!resolvedSelectedWorkspaceId || normalizedSelectedWorkspaceId === resolvedSelectedWorkspaceId) {
      return;
    }
    setSelectedWorkspaceId(resolvedSelectedWorkspaceId);
  }, [resolvedSelectedWorkspaceId, selectedWorkspaceId, setSelectedWorkspaceId]);

  const selectedChatLandingAglit = useMemo(
    () =>
      chatLandingAglitOptions.find((option: any) => option.id === resolvedSelectedWorkspaceId) ??
      chatLandingAglitOptions[0] ?? {
        id: defaultWorkspaceId,
        label: DEFAULT_WORKSPACE_LABEL,
        primaryLabel: DEFAULT_WORKSPACE_LABEL,
        scopeLabel: 'Personal',
        kind: 'default',
        primaryAssistantAgentId: rootChatLandingAssistant.id || rootAgentId,
        primaryAssistantName: rootAgentName,
        primaryAssistantShortDescription:
          firstLocalNonEmptyString(
            rootChatLandingAssistant.shortDescription,
            rootChatLandingAssistant.description
          ) ?? '',
      },
    [
      chatLandingAglitOptions,
      defaultWorkspaceId,
      rootAgentId,
      rootAgentName,
      rootChatLandingAssistant.id,
      resolvedSelectedWorkspaceId,
    ]
  );

  const chatLandingBadgeTitle = selectedChatLandingAglit.scopeLabel ?? 'Personal';
  const chatLandingBadgeSubtitle =
    selectedChatLandingAglit.primaryLabel ?? selectedChatLandingAglit.label;

  useEffect(() => {
    if (!__DEV__) {
      return;
    }
    console.log('[mobile workspace selector]', {
      referenceCount: availableHomeReferences.length,
      visibleReferenceCount: stableVisibleHomeReferences.length,
      optionCount: chatLandingAglitOptions.length,
      selectedWorkspaceId,
      resolvedSelectedWorkspaceId,
      optionIds: chatLandingAglitOptions.map(option => ({
        id: option.id,
        kind: option.kind,
        scopeLabel: option.scopeLabel ?? null,
        primaryLabel: option.primaryLabel ?? null,
      })),
    });
  }, [
    availableHomeReferences.length,
    chatLandingAglitOptions,
    resolvedSelectedWorkspaceId,
    selectedWorkspaceId,
    stableVisibleHomeReferences.length,
  ]);

  return {
    chatLandingAglitOptions,
    chatLandingAglitSections,
    selectedChatLandingAglit,
    chatLandingBadgeTitle,
    chatLandingBadgeSubtitle,
  };
}
