import { useMemo } from 'react';

const DEFAULT_WORKSPACE_LABEL = 'User (Default)';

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

const getPreferredWorkspaceId = (
  options: readonly any[],
  firstNonEmptyString: (...values: Array<string | null | undefined>) => string | undefined
): string => {
  const preferredMeridianOrganizationOption = options.find(option => {
    if (option.kind !== 'reference') {
      return false;
    }
    const companyLabel = firstNonEmptyString(option.companyName, option.companyId)?.toLowerCase();
    const hasOrganizationScope = Boolean(
      option.organizationName || option.organizationId || option.scopeType === 'organization'
    );
    const hasTeamScope = Boolean(option.teamName || option.teamId || option.scopeType === 'team');
    return companyLabel === 'meridian ai' && hasOrganizationScope && !hasTeamScope;
  });
  const preferredTeamOption = options.find(
    option =>
      option.kind === 'reference' &&
      (option.teamName || option.teamId || option.scopeType === 'team')
  );
  const preferredCompanyOption = options.find(
    option =>
      option.kind === 'reference' &&
      !(
        option.teamName ||
        option.teamId ||
        option.scopeType === 'team' ||
        option.organizationName ||
        option.organizationId ||
        option.scopeType === 'organization'
      )
  );
  const preferredReferenceOption = options.find(option => option.kind === 'reference');

  return (
    preferredMeridianOrganizationOption?.id ||
    preferredTeamOption?.id ||
    preferredCompanyOption?.id ||
    preferredReferenceOption?.id ||
    options[0]?.id ||
    'default'
  );
};

export function useMobileChatLandingWorkspaceSelector(props: any) {
  const {
    agents,
    availableHomeReferences,
    rootChatLandingAssistant,
    rootAgentId,
    rootAgentName,
    rootAgentTagline,
    defaultChatLandingAglitId,
    selectedChatLandingAglitId,
    matchesAgentId,
    resolveMobileManagedAgentSource,
    referenceMatchesManagedSource,
    firstNonEmptyString,
  } = props;

  const chatLandingAglitOptions = useMemo(() => {
    const byId = new Map<string, any>();
    byId.set(defaultChatLandingAglitId, {
      id: defaultChatLandingAglitId,
      label: DEFAULT_WORKSPACE_LABEL,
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
      const resolvedAssistantName =
        firstNonEmptyString(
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
        primaryAssistantAgentId: resolvedAssistantId,
        primaryAssistantName: stripAssistantCompanySuffix(resolvedAssistantName, reference),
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
      };

      byId.set(reference.id, {
        ...option,
        primaryLabel: getWorkspacePrimaryLabel(option),
        scopeLabel: getWorkspaceScopeLine(option) ?? getWorkspaceScopeFallback(option),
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
    availableHomeReferences,
    defaultChatLandingAglitId,
    firstNonEmptyString,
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
          (option: any) => getWorkspaceSectionKey(option) === definition.key
        ),
      }))
      .filter(section => section.options.length > 0);
  }, [chatLandingAglitOptions]);

  const preferredChatLandingAglitId = useMemo(
    () => getPreferredWorkspaceId(chatLandingAglitOptions, firstNonEmptyString),
    [chatLandingAglitOptions, firstNonEmptyString]
  );

  const selectedChatLandingAglit = useMemo(
    () =>
      chatLandingAglitOptions.find((option: any) => option.id === selectedChatLandingAglitId) ??
      chatLandingAglitOptions.find((option: any) => option.id === preferredChatLandingAglitId) ??
      chatLandingAglitOptions[0] ?? {
        id: defaultChatLandingAglitId,
        label: DEFAULT_WORKSPACE_LABEL,
        primaryLabel: DEFAULT_WORKSPACE_LABEL,
        scopeLabel: 'Personal',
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

  const chatLandingBadgeTitle = selectedChatLandingAglit.scopeLabel ?? 'Personal';
  const chatLandingBadgeSubtitle =
    selectedChatLandingAglit.primaryLabel ?? selectedChatLandingAglit.label;

  return {
    chatLandingAglitOptions,
    chatLandingAglitSections,
    preferredChatLandingAglitId,
    selectedChatLandingAglit,
    chatLandingBadgeTitle,
    chatLandingBadgeSubtitle,
  };
}
