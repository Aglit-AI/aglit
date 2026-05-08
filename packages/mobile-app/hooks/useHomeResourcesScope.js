import { useEffect, useMemo } from 'react';

import {
  hasManagedScopeIdentity,
  matchesChatLandingAglitScope,
  normalizeScopeToken,
  parseCompositeAgentId,
  toManagedScopeSource,
  toTrimmedString,
} from '../lib/mobileAppHelpers';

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
}) {
  const selectedWorkspaceScopeValue = useMemo(
    () => buildHomeScopeValueForChatLandingAglit(selectedChatLandingAglit),
    [buildHomeScopeValueForChatLandingAglit, selectedChatLandingAglit]
  );
  const selectedHomeScopeIsCurrentWorkspace =
    selectedChatLandingAglit.kind === 'reference' &&
    selectedWorkspaceScopeValue === selectedHomeScopeValue;
  const companyScopedHomeReferences = useMemo(
    () =>
      availableHomeReferences.filter(
        reference =>
          typeof reference.companyId === 'string' && reference.companyId.trim().length > 0
      ),
    [availableHomeReferences]
  );
  const teamHomeScopeOptions = useMemo(() => {
    const byTeam = new Map();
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
  const organizationHomeScopeOptions = useMemo(() => {
    const byOrganization = new Map();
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
  const companyHomeScopeOptions = useMemo(() => {
    const byCompany = new Map();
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
  const homeScopeOptions = useMemo(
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
  const selectedHomeScope = useMemo(() => {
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
  const scopeMatchesManagedSource = source => {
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
  const displayedAgents = useMemo(() => {
    if (selectedHomeScope.kind === 'all') {
      return agents;
    }
    return agents.filter(agent => {
      const record = agent;
      const managedSource = toManagedScopeSource(record.managedSource);
      if (!hasManagedScopeIdentity(managedSource)) {
        return true;
      }
      return scopeMatchesManagedSource(managedSource);
    });
  }, [agents, selectedHomeScope.kind]);
  const scopedTasks = useMemo(() => {
    if (selectedHomeScope.kind === 'all') {
      return tasks;
    }
    const shouldApplyWorkspaceTaskFallback = selectedHomeScopeIsCurrentWorkspace;
    return tasks.filter(task => {
      const record = task;
      const managedSource = toManagedScopeSource(record.managedSource);
      if (scopeMatchesManagedSource(managedSource)) {
        return true;
      }
      if (!shouldApplyWorkspaceTaskFallback) {
        return false;
      }
      if (managedSource?.workspaceId && managedSource.workspaceId === selectedChatLandingAglit.id) {
        return true;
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
  const scopedHomeWidgets = useMemo(() => {
    if (selectedHomeScope.kind === 'all') {
      return homeWidgets;
    }
    return homeWidgets.filter(widget =>
      scopeMatchesManagedSource(toManagedScopeSource(widget.managedSource))
    );
  }, [homeWidgets, selectedHomeScope.kind]);
  const homeTasks = useMemo(() => {
    const statusRank = { active: 0, draft: 1, paused: 2 };
    return [...scopedTasks].sort((a, b) => {
      const aRank = statusRank[a.status ?? ''] ?? 99;
      const bRank = statusRank[b.status ?? ''] ?? 99;
      if (aRank !== bRank) {
        return aRank - bRank;
      }
      return (a.name ?? '').localeCompare(b.name ?? '');
    });
  }, [scopedTasks]);
  const chatLandingScopedTasks = useMemo(() => {
    return tasks.filter(task => {
      const record = task;
      const managedSource = toManagedScopeSource(record.managedSource);
      const taskAgentId = toTrimmedString(record.agentId);
      if (selectedChatLandingAglit.kind === 'default') {
        if (hasManagedScopeIdentity(managedSource)) {
          return false;
        }
        if (!taskAgentId) {
          return matchesChatLandingAglitScope(managedSource, selectedChatLandingAglit);
        }
        return (
          matchesAgentId(rootAgentId, taskAgentId) ||
          matchesAgentId(selectedChatLandingAgentId, taskAgentId)
        );
      }
      if (matchesChatLandingAglitScope(managedSource, selectedChatLandingAglit)) {
        return true;
      }
      return Boolean(taskAgentId && matchesAgentId(selectedChatLandingAgentId, taskAgentId));
    });
  }, [matchesAgentId, rootAgentId, selectedChatLandingAgentId, selectedChatLandingAglit, tasks]);
  const chatLandingSortedTasks = useMemo(() => {
    const statusRank = { active: 0, draft: 1, paused: 2 };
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
