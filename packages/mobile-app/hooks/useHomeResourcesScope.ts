import { useEffect, useMemo } from 'react';

import type { MobileHomeWidgetItem } from '../components/home/MobileHomeWidgetsSection';
import {
  hasManagedScopeIdentity,
  matchesChatLandingAglitScope,
  normalizeScopeToken,
  parseCompositeAgentId,
  toManagedScopeSource,
  toTrimmedString,
} from '../lib/mobileAppHelpers';
import type {
  AgentSummary,
  ChatLandingAglitOption,
  HomeScopeOption,
  ManagedScopeSource,
  TaskSummary,
  HomeTrackedReference,
} from '../types/mobileApp';

type UseHomeResourcesScopeProps = {
  availableHomeReferences: HomeTrackedReference[];
  selectedHomeScopeValue: string;
  setSelectedHomeScopeValue: (value: string) => void;
  agents: AgentSummary[];
  tasks: TaskSummary[];
  homeWidgets: MobileHomeWidgetItem[];
  selectedChatLandingAglit: ChatLandingAglitOption;
  selectedChatLandingAgentId: string;
  buildHomeScopeValueForChatLandingAglit: (option: ChatLandingAglitOption) => string;
  rootAgentId: string;
  allScopeValue: string;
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

export function useHomeResourcesScope({
  availableHomeReferences,
  selectedHomeScopeValue,
  setSelectedHomeScopeValue,
  agents,
  tasks,
  homeWidgets,
  selectedChatLandingAglit,
  selectedChatLandingAgentId,
  buildHomeScopeValueForChatLandingAglit,
  rootAgentId,
  allScopeValue,
}: UseHomeResourcesScopeProps): {
  displayedAgents: AgentSummary[];
  homeTasks: TaskSummary[];
  scopedHomeWidgets: MobileHomeWidgetItem[];
  chatLandingSortedTasks: TaskSummary[];
} {
  const normalizedSelectedChatLandingAglit = useMemo<ChatLandingAglitOption>(() => {
    if (
      selectedChatLandingAglit &&
      typeof selectedChatLandingAglit === 'object' &&
      typeof selectedChatLandingAglit.id === 'string' &&
      typeof selectedChatLandingAglit.kind === 'string'
    ) {
      return selectedChatLandingAglit;
    }
    return {
      id: 'default',
      label: 'Personal workspace',
      kind: 'default',
      primaryAssistantAgentId: '',
      primaryAssistantName: '',
      primaryAssistantShortDescription: '',
    };
  }, [selectedChatLandingAglit]);

  const selectedWorkspaceScopeValue = useMemo(
    () => buildHomeScopeValueForChatLandingAglit(normalizedSelectedChatLandingAglit),
    [buildHomeScopeValueForChatLandingAglit, normalizedSelectedChatLandingAglit]
  );
  const selectedHomeScopeIsCurrentWorkspace =
    normalizedSelectedChatLandingAglit.kind === 'reference' &&
    selectedWorkspaceScopeValue === selectedHomeScopeValue;

  const companyScopedHomeReferences = useMemo(
    () =>
      availableHomeReferences.filter(
        reference =>
          typeof reference.companyId === 'string' && reference.companyId.trim().length > 0
      ),
    [availableHomeReferences]
  );

  const teamHomeScopeOptions = useMemo<HomeScopeOption[]>(() => {
    const byTeam = new Map<string, HomeScopeOption>();
    for (const reference of companyScopedHomeReferences) {
      const teamId = toTrimmedString(reference.teamId);
      if (!teamId || byTeam.has(teamId)) {
        continue;
      }
      byTeam.set(teamId, {
        value: `team:${teamId}`,
        label: toTrimmedString(reference.teamName) || teamId,
        kind: 'team',
        scopeId: teamId,
      });
    }
    return Array.from(byTeam.values()).sort((left, right) => left.label.localeCompare(right.label));
  }, [companyScopedHomeReferences]);

  const organizationHomeScopeOptions = useMemo<HomeScopeOption[]>(() => {
    const byOrganization = new Map<string, HomeScopeOption>();
    for (const reference of companyScopedHomeReferences) {
      const organizationId = toTrimmedString(reference.organizationId);
      if (!organizationId || byOrganization.has(organizationId)) {
        continue;
      }
      byOrganization.set(organizationId, {
        value: `organization:${organizationId}`,
        label: toTrimmedString(reference.organizationName) || organizationId,
        kind: 'organization',
        scopeId: organizationId,
      });
    }
    return Array.from(byOrganization.values()).sort((left, right) =>
      left.label.localeCompare(right.label)
    );
  }, [companyScopedHomeReferences]);

  const companyHomeScopeOptions = useMemo<HomeScopeOption[]>(() => {
    const byCompany = new Map<string, HomeScopeOption>();
    for (const reference of companyScopedHomeReferences) {
      const companyId = toTrimmedString(reference.companyId);
      if (!companyId || byCompany.has(companyId)) {
        continue;
      }
      byCompany.set(companyId, {
        value: `company:${companyId}`,
        label: toTrimmedString(reference.companyName) || companyId,
        kind: 'company',
        scopeId: companyId,
      });
    }
    return Array.from(byCompany.values()).sort((left, right) =>
      left.label.localeCompare(right.label)
    );
  }, [companyScopedHomeReferences]);

  const homeScopeOptions = useMemo<HomeScopeOption[]>(
    () => [
      {
        value: allScopeValue,
        label: 'View All',
        kind: 'all',
      },
      ...teamHomeScopeOptions,
      ...organizationHomeScopeOptions,
      ...companyHomeScopeOptions,
    ],
    [allScopeValue, companyHomeScopeOptions, organizationHomeScopeOptions, teamHomeScopeOptions]
  );

  useEffect(() => {
    if (selectedHomeScopeIsCurrentWorkspace) {
      return;
    }
    if (homeScopeOptions.some(option => option.value === selectedHomeScopeValue)) {
      return;
    }
    setSelectedHomeScopeValue(allScopeValue);
  }, [
    allScopeValue,
    homeScopeOptions,
    selectedHomeScopeIsCurrentWorkspace,
    selectedHomeScopeValue,
    setSelectedHomeScopeValue,
  ]);

  const selectedHomeScope = useMemo<HomeScopeOption>(() => {
    const found = homeScopeOptions.find(option => option.value === selectedHomeScopeValue);
    if (found) {
      return found;
    }
    return {
      value: allScopeValue,
      label: 'View All',
      kind: 'all',
    };
  }, [allScopeValue, homeScopeOptions, selectedHomeScopeValue]);

  const scopeMatchesManagedSource = (source: ManagedScopeSource | null | undefined): boolean => {
    if (selectedHomeScope.kind === 'all') {
      return true;
    }
    if (!source) {
      return false;
    }
    if (selectedHomeScope.kind === 'team') {
      return normalizeScopeToken(source.teamId) === normalizeScopeToken(selectedHomeScope.scopeId);
    }
    if (selectedHomeScope.kind === 'organization') {
      return (
        normalizeScopeToken(source.organizationId) ===
        normalizeScopeToken(selectedHomeScope.scopeId)
      );
    }
    return normalizeScopeToken(source.companyId) === normalizeScopeToken(selectedHomeScope.scopeId);
  };

  const displayedAgents = useMemo<AgentSummary[]>(() => {
    if (selectedHomeScope.kind === 'all') {
      return agents;
    }
    return agents.filter(agent => {
      const record = agent as unknown as Record<string, unknown>;
      const managedSource = toManagedScopeSource(record.managedSource);
      if (!hasManagedScopeIdentity(managedSource)) {
        return true;
      }
      return scopeMatchesManagedSource(managedSource);
    });
  }, [agents, selectedHomeScope.kind]);

  const scopedTasks = useMemo<TaskSummary[]>(() => {
    if (selectedHomeScope.kind === 'all') {
      return tasks;
    }

    const shouldApplyWorkspaceTaskFallback = selectedHomeScopeIsCurrentWorkspace;

    return tasks.filter(task => {
      const record = task as unknown as Record<string, unknown>;
      const managedSource = toManagedScopeSource(record.managedSource);
      if (scopeMatchesManagedSource(managedSource)) {
        return true;
      }
      if (!shouldApplyWorkspaceTaskFallback) {
        return false;
      }

      const taskAgentId = toTrimmedString(record.agentId);
      return Boolean(taskAgentId && matchesAgentId(selectedChatLandingAgentId, taskAgentId));
    });
  }, [
    matchesAgentId,
    selectedChatLandingAgentId,
    selectedChatLandingAglit,
    selectedHomeScopeIsCurrentWorkspace,
    selectedHomeScope.kind,
    selectedHomeScopeValue,
    tasks,
  ]);

  const scopedHomeWidgets = useMemo<MobileHomeWidgetItem[]>(() => {
    if (selectedHomeScope.kind === 'all') {
      return homeWidgets;
    }
    return homeWidgets.filter(widget =>
      scopeMatchesManagedSource(toManagedScopeSource(widget.managedSource))
    );
  }, [homeWidgets, selectedHomeScope.kind]);

  const homeTasks = useMemo(() => {
    const statusRank: Record<string, number> = { active: 0, draft: 1, paused: 2 };
    return [...scopedTasks].sort((a, b) => {
      const aRank = statusRank[a.status ?? ''] ?? 99;
      const bRank = statusRank[b.status ?? ''] ?? 99;
      if (aRank !== bRank) {
        return aRank - bRank;
      }
      return (a.name ?? '').localeCompare(b.name ?? '');
    });
  }, [scopedTasks]);

  const chatLandingScopedTasks = useMemo<TaskSummary[]>(() => {
    return tasks.filter(task => {
      const record = task as unknown as Record<string, unknown>;
      const managedSource = toManagedScopeSource(record.managedSource);
      const taskAgentId = toTrimmedString(record.agentId);

      if (normalizedSelectedChatLandingAglit.kind === 'default') {
        if (hasManagedScopeIdentity(managedSource)) {
          return false;
        }
        if (!taskAgentId) {
          return matchesChatLandingAglitScope(managedSource, normalizedSelectedChatLandingAglit);
        }
        return (
          matchesAgentId(rootAgentId, taskAgentId) ||
          matchesAgentId(selectedChatLandingAgentId, taskAgentId)
        );
      }

      if (matchesChatLandingAglitScope(managedSource, normalizedSelectedChatLandingAglit)) {
        return true;
      }

      return Boolean(taskAgentId && matchesAgentId(selectedChatLandingAgentId, taskAgentId));
    });
  }, [
    matchesAgentId,
    normalizedSelectedChatLandingAglit,
    rootAgentId,
    selectedChatLandingAgentId,
    tasks,
  ]);

  const chatLandingSortedTasks = useMemo(() => {
    const statusRank: Record<string, number> = { active: 0, draft: 1, paused: 2 };
    return [...chatLandingScopedTasks].sort((a, b) => {
      const aRank = statusRank[a.status ?? ''] ?? 99;
      const bRank = statusRank[b.status ?? ''] ?? 99;
      if (aRank !== bRank) {
        return aRank - bRank;
      }
      return (a.name ?? '').localeCompare(b.name ?? '');
    });
  }, [chatLandingScopedTasks]);

  return {
    displayedAgents,
    homeTasks,
    scopedHomeWidgets,
    chatLandingSortedTasks,
  };
}
