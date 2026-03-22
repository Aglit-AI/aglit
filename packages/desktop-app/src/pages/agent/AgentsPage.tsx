/* eslint-disable max-lines */
import { AGENT_INTERFACE_REFERENCE } from '@/generated/agent-interface-reference';
import { useTypedTranslation } from '@/i18n';
import { usePerformanceMonitor } from '@/utils/performanceMonitor';
import { ROOT_AGENT_CONTEXT_IDS, resolveRootAgentContext } from '@/utils/rootAgentContext';
import { useWhyDidYouUpdate } from '@/utils/useWhyDidYouUpdate';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  DEFAULT_AVATAR_ACTIONS,
  DEFAULT_AVATAR_EMOTIONS,
  Provider,
  filterExamplePhrasesByTags,
  normalizeExamplePhrase,
  normalizeExamplePhraseList,
  normalizeProviderInput,
} from '@aglit-ai/types';
import { useQueryClient } from '@tanstack/react-query';
import {
  Bot,
  Brain,
  Copy,
  KeyRound,
  MessageSquare,
  Plus,
  Settings,
  Share2,
  Sparkles,
  Trash2,
  Wrench,
} from 'lucide-react';

import { typedApi } from '../../api/desktop-api';
import { CopyableCodeSnippet } from '../../components/CopyableCodeSnippet';
import { Dialog } from '../../components/Dialog';
import { DocsButton } from '../../components/DocsButton';
import { makeScopeBadge, parseScopeBadge } from '../../components/ScopeBadge';
import { ChatDialog } from '../../components/chat/dialog/ChatDialog';
import type { ChatUIMode } from '../../components/chat/dialog/types';
import { DocsExamples } from '../../components/docs/DocsExamples';
import { VoiceBarsIcon } from '../../components/icons/VoiceBarsIcon';
import {
  ActionConfig,
  BaseListItem,
  DetailView,
  FilterPill,
  FooterAction,
  SearchList,
  SearchListLayout,
  TabConfig,
} from '../../components/layouts';
import { EVALUATION_TOOL_IDS } from '../../constants/evaluation-tools';
import { p1_agentTools } from '../../generated/tool-client';
import {
  agentKeys,
  deleteAgentMemories as deleteAgentMemoriesApi,
  fetchAgentMemories as fetchAgentMemoriesApi,
  updateAgentMemories as updateAgentMemoriesApi,
  useAgents,
  useCreateAgent,
  useDeleteAgent,
  useGetAgent,
  useUpdateAgent,
  useUpdateAgentTools,
} from '../../hooks/useAgents';
import type { AgentMemoriesResponse } from '../../hooks/useAgents';
import { useRemoteChatPublish } from '../../hooks/useRemoteChatPublish';
import { Task, useTasks } from '../../hooks/useTasks';
import { useToast } from '../../hooks/useToast';
import { executeTool } from '../../hooks/useToolsAPI';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { useAllTools } from '../../hooks/useUser';
import { useAgentStatusStore } from '../../stores/agentStatusStore';
import type {
  Agent,
  AgentToolContext,
  AvatarTraitItem,
  AvatarTraitSource,
} from '../../stores/agentStore';
import { useAgentStore } from '../../stores/agentStore';
import { usePageStore } from '../../stores/pageStore';
import { useSessionNavigationStore } from '../../stores/sessionNavigationStore';
import { useWorkspaceAccessStore } from '../../stores/workspaceAccessStore';
import type { ApiAgent, ApiUpdateAgentRequest } from '../../types/api';
import { MCPTool } from '../../types/toolTypes';
import { generateDefaultAgentName } from '../../utils/agentName';
import { fetchProviderSettings } from '../../utils/providerSettings';
import { ToolTestModal } from '../tools/ToolTestModal';
import { AgentImportDialog } from './components/shared/AgentImportDialog';
import { PublishConfiguratorDialog } from './components/shared/PublishConfiguratorDialog';
import { PublishModal } from './components/shared/PublishModal';
import { AgentEvaluation } from './components/tabs/AgentEvaluationTab';
import { DetailsTab } from './components/tabs/DetailsTab';
import { MemoriesTab } from './components/tabs/MemoriesTab';
import { PublishingTab } from './components/tabs/PublishingTab';
import { SecurityTab } from './components/tabs/SecurityTab';
import { AgentSkillOption, SkillsTab } from './components/tabs/SkillsTab';
import { ToolsTab } from './components/tabs/ToolsTab';

type AgentCategoryTab =
  | 'all'
  | 'Default'
  | 'Development'
  | 'Research'
  | 'Productivity'
  | 'System'
  | 'Uncategorized';

const ROOT_AGENT_ID = 'root-agent';

type ManagedSourceShape = {
  referenceId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  sourceUrl?: string;
};

type PackageReferenceScope = {
  importPrefix: string;
  slug?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
};

const getManagedSource = (
  agent: ApiAgent | Agent | null | undefined
): ManagedSourceShape | null => {
  if (!agent || typeof agent !== 'object') {
    return null;
  }

  const managedSourceCandidate = (agent as any).managedSource;
  const managedSource =
    managedSourceCandidate && typeof managedSourceCandidate === 'object'
      ? (managedSourceCandidate as Record<string, unknown>)
      : null;

  const importSourceCandidate = (agent as any).importSource;
  const importSource =
    importSourceCandidate && typeof importSourceCandidate === 'object'
      ? (importSourceCandidate as Record<string, unknown>)
      : null;

  const sourceUrl =
    (typeof managedSource?.sourceUrl === 'string' && managedSource.sourceUrl.trim()) ||
    (typeof importSource?.sourceUrl === 'string' && importSource.sourceUrl.trim()) ||
    undefined;

  const referenceId =
    (typeof managedSource?.referenceId === 'string' && managedSource.referenceId.trim()) ||
    undefined;

  const companyId =
    (typeof managedSource?.companyId === 'string' && managedSource.companyId.trim()) || undefined;
  const organizationId =
    (typeof managedSource?.organizationId === 'string' && managedSource.organizationId.trim()) ||
    undefined;
  const teamId =
    (typeof managedSource?.teamId === 'string' && managedSource.teamId.trim()) || undefined;
  const companyName =
    (typeof managedSource?.companyName === 'string' && managedSource.companyName.trim()) ||
    undefined;
  const organizationName =
    (typeof managedSource?.organizationName === 'string' &&
      managedSource.organizationName.trim()) ||
    undefined;
  const teamName =
    (typeof managedSource?.teamName === 'string' && managedSource.teamName.trim()) || undefined;
  const companyLogoUrl =
    (typeof managedSource?.companyLogoUrl === 'string' && managedSource.companyLogoUrl.trim()) ||
    undefined;

  if (
    !referenceId &&
    !companyId &&
    !organizationId &&
    !teamId &&
    !sourceUrl?.startsWith('aglit-ai://aglits')
  ) {
    return null;
  }

  return {
    referenceId,
    companyId,
    organizationId,
    teamId,
    companyName,
    organizationName,
    teamName,
    companyLogoUrl,
    sourceUrl,
  };
};

const parseManagedScopeFromSourceUrl = (
  sourceUrl: string | undefined
): Partial<ManagedSourceShape> => {
  if (!sourceUrl) {
    return {};
  }

  const extract = (params: URLSearchParams) => {
    const read = (key: string) => {
      const value = params.get(key)?.trim();
      return value ? value : undefined;
    };
    return {
      referenceId: read('referenceId'),
      companyId: read('companyId'),
      organizationId: read('organizationId'),
      teamId: read('teamId'),
      companyName: read('companyName'),
      organizationName: read('organizationName'),
      teamName: read('teamName'),
      companyLogoUrl: read('companyLogoUrl'),
    };
  };

  try {
    return extract(new URL(sourceUrl).searchParams);
  } catch {
    const queryIndex = sourceUrl.indexOf('?');
    if (queryIndex < 0) {
      return {};
    }
    return extract(new URLSearchParams(sourceUrl.slice(queryIndex + 1)));
  }
};

const resolveManagedSource = (
  agent: ApiAgent | Agent | null | undefined
): ManagedSourceShape | null => {
  const base = getManagedSource(agent);
  if (!base) {
    return null;
  }

  const urlScope = parseManagedScopeFromSourceUrl(base.sourceUrl);
  const resolved: ManagedSourceShape = {
    ...base,
    referenceId: base.referenceId || urlScope.referenceId,
    companyId: base.companyId || urlScope.companyId,
    organizationId: base.organizationId || urlScope.organizationId,
    teamId: base.teamId || urlScope.teamId,
    companyName: base.companyName || urlScope.companyName,
    organizationName: base.organizationName || urlScope.organizationName,
    teamName: base.teamName || urlScope.teamName,
    companyLogoUrl: base.companyLogoUrl || urlScope.companyLogoUrl,
  };

  if (
    !resolved.referenceId &&
    !resolved.companyId &&
    !resolved.organizationId &&
    !resolved.teamId &&
    !resolved.companyName &&
    !resolved.organizationName &&
    !resolved.teamName
  ) {
    return null;
  }

  return resolved;
};

const stripImportedPrefix = (name: string | undefined): string => {
  const normalized = (name || '').trim();
  if (!normalized) {
    return '';
  }
  return normalized.replace(/^\[imported\]\s*/i, '').trim();
};

const hasImportedPrefix = (name: string | undefined): boolean =>
  /^\[imported\]\s*/i.test((name || '').trim());

const getManagedScopeBadges = (source: ManagedSourceShape | null | undefined): string[] => {
  if (!source) {
    return [];
  }
  const labels: string[] = [];
  if (source.companyName || source.companyId) {
    labels.push(makeScopeBadge('company', source.companyName || source.companyId || ''));
  }
  if (source.organizationName || source.organizationId) {
    labels.push(makeScopeBadge('org', source.organizationName || source.organizationId || ''));
  }
  if (source.teamName || source.teamId) {
    labels.push(makeScopeBadge('team', source.teamName || source.teamId || ''));
  }
  return labels.filter(Boolean);
};

const getManagedScopeLabel = (source: ManagedSourceShape | null | undefined): string | null => {
  const labels = getManagedScopeBadges(source);
  if (labels.length === 0) {
    return null;
  }
  const formatted = labels
    .map(label => parseScopeBadge(label).label)
    .filter(Boolean)
    .join(', ');
  return formatted ? `Managed by ${formatted}` : null;
};

const isStoreImportedAgent = (agent: ApiAgent): boolean => {
  const importSource = (agent as any)?.importSource;
  const sourceUrl =
    typeof importSource?.sourceUrl === 'string' ? importSource.sourceUrl.trim() : '';
  if (!sourceUrl) {
    return false;
  }
  try {
    const parsed = new URL(sourceUrl);
    return parsed.host.toLowerCase() === 'store.aglit.ai';
  } catch {
    return sourceUrl.toLowerCase().includes('store.aglit.ai/');
  }
};

const isLegacyPackageImportSource = (sourceUrl: string): boolean =>
  /^package:@aglit-ai\/[a-z0-9-_.]+$/i.test(sourceUrl.trim());

const normalizeToolNames = (toolIds?: readonly string[]): string[] =>
  (toolIds ?? []).filter(id => typeof id === 'string' && id.trim().length > 0);

type AgentExamplePhrase = NonNullable<ApiAgent['examplePhrases']>[number];
type AgentAsset = NonNullable<ApiAgent['assets']>[number];
type AgentSecurityConfig = NonNullable<ApiAgent['securityConfig']>;
type ApiAgentExamplePhrase = NonNullable<ApiUpdateAgentRequest['examplePhrases']>[number];
type ApiAgentAsset = NonNullable<ApiUpdateAgentRequest['assets']>[number];
type SkillKind = 'website' | 'app' | 'general';

interface GlobalSkillApiRecord extends AgentSkillOption {
  description: string;
  kind: SkillKind;
  tags: string[];
  content: string;
  actions: Array<{
    id: string;
    name: string;
    description: string;
    content: string;
    tags: string[];
  }>;
  agentIds: string[];
  createdAt: string;
  updatedAt: string;
}

const DEFAULT_EXAMPLE_PHRASES: AgentExamplePhrase[] = [
  { phrase: 'Help me analyze this data', tags: ['create'] },
  { phrase: 'Create a summary of recent changes', tags: ['create'] },
  { phrase: 'What should I focus on today?', tags: ['create'] },
];

const SYSTEM_AVATAR_EMOTIONS = DEFAULT_AVATAR_EMOTIONS;
const SYSTEM_AVATAR_ACTIONS = DEFAULT_AVATAR_ACTIONS;
const SYSTEM_AVATAR_SOURCE: AvatarTraitSource = 'system';
const CUSTOM_AVATAR_SOURCE: AvatarTraitSource = 'custom';

const buildDefaultAvatarTraits = (systemDefaults: readonly string[]): AvatarTraitItem[] => {
  return systemDefaults.map(name => ({
    name,
    enabled: true,
    source: SYSTEM_AVATAR_SOURCE,
  }));
};

const normalizeAvatarTraitItems = (
  value: unknown,
  systemDefaults: readonly string[]
): AvatarTraitItem[] => {
  const defaultLookup = new Map(systemDefaults.map(name => [name.toLowerCase(), name]));
  const systemItems = new Map<string, AvatarTraitItem>();
  const customItems: AvatarTraitItem[] = [];
  const customSeen = new Set<string>();

  if (Array.isArray(value)) {
    for (const entry of value) {
      if (!entry || typeof entry !== 'object') {
        continue;
      }
      const rawName = typeof entry.name === 'string' ? entry.name.trim() : '';
      if (!rawName) {
        continue;
      }

      const key = rawName.toLowerCase();
      const isSystemDefault = defaultLookup.has(key);
      const enabled = typeof entry.enabled === 'boolean' ? entry.enabled : true;

      if (isSystemDefault) {
        const canonicalName = defaultLookup.get(key) as string;
        systemItems.set(canonicalName, {
          name: canonicalName,
          enabled,
          source: SYSTEM_AVATAR_SOURCE,
        });
      } else if (!customSeen.has(key)) {
        customSeen.add(key);
        customItems.push({
          name: rawName,
          enabled,
          source: CUSTOM_AVATAR_SOURCE,
        });
      }
    }
  }

  const orderedSystemItems = systemDefaults.map<AvatarTraitItem>(name => {
    return (
      systemItems.get(name) ?? {
        name,
        enabled: true,
        source: SYSTEM_AVATAR_SOURCE,
      }
    );
  });

  customItems.sort((a, b) => a.name.localeCompare(b.name));

  return [...orderedSystemItems, ...customItems];
};

const isEvaluationToolId = (toolId: string): toolId is (typeof EVALUATION_TOOL_IDS)[number] =>
  (EVALUATION_TOOL_IDS as readonly string[]).includes(toolId);

const toExamplePhrase = (input?: string | AgentExamplePhrase | null): AgentExamplePhrase | null =>
  normalizeExamplePhrase(input);

const sanitizeExamplePhrases = (
  phrases: Array<string | AgentExamplePhrase | ApiAgentExamplePhrase>
): AgentExamplePhrase[] =>
  normalizeExamplePhraseList(phrases as Array<string | AgentExamplePhrase>);

const getTaskAgentIds = (_task: Task): string[] => [];

const sanitizeAgentAssets = (
  assets: Array<AgentAsset | ApiAgentAsset> | undefined | null
): AgentAsset[] => {
  if (!Array.isArray(assets)) {
    return [];
  }

  const seen = new Set<string>();
  const normalized: AgentAsset[] = [];

  for (const entry of assets) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }

    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    const label = typeof entry.label === 'string' ? entry.label.trim() : '';
    const uri = typeof entry.uri === 'string' ? entry.uri.trim() : '';
    const type = entry.type === 'url' ? 'url' : entry.type === 'file' ? 'file' : null;

    if (!id || !label || !uri || !type) {
      continue;
    }

    if (seen.has(id)) {
      continue;
    }
    seen.add(id);

    const description =
      typeof entry.description === 'string' ? entry.description.trim() : undefined;

    normalized.push({
      id,
      label,
      type,
      uri,
      ...(description ? { description } : {}),
    });
  }

  return normalized;
};

// Helper to check if a value is "empty" for comparison purposes
const isEmptyValue = (val: unknown): boolean => {
  if (val === undefined || val === null || val === '') return true;
  if (Array.isArray(val) && val.length === 0) return true;
  if (typeof val === 'object' && val !== null && Object.keys(val).length === 0) return true;
  return false;
};

const serializeSecurityConfig = (config: AgentSecurityConfig | null | undefined) => {
  if (!config) {
    return 'null';
  }

  const normalized = { ...config } as Record<string, unknown>;
  Object.keys(normalized).forEach(key => {
    // Remove undefined, null, empty strings, empty arrays, and empty objects
    if (isEmptyValue(normalized[key])) {
      delete normalized[key];
    }
  });

  // If all values were empty, treat as null
  if (Object.keys(normalized).length === 0) {
    return 'null';
  }

  return JSON.stringify(
    Object.keys(normalized)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        acc[key] = normalized[key];
        return acc;
      }, {})
  );
};

const normalizeSecurityConfig = (
  config: AgentSecurityConfig | null | undefined
): AgentSecurityConfig | null => {
  if (!config) {
    return null;
  }

  const normalized = { ...config } as Record<string, unknown>;
  Object.keys(normalized).forEach(key => {
    // Remove undefined, null, empty strings, empty arrays, and empty objects
    if (isEmptyValue(normalized[key])) {
      delete normalized[key];
    }
  });

  return Object.keys(normalized).length === 0 ? null : (normalized as AgentSecurityConfig);
};

// Extend Agent shape with list metadata expected by the sidebar renderer
type AgentListItem = Omit<Agent, 'tags'> &
  BaseListItem & {
    description: string; // shortDescription mapped to description
    isActive: boolean;
    tags: NonNullable<BaseListItem['tags']>;
  };

type AgentDetailsFormData = {
  name: string;
  systemPrompt: string;
  shortDescription: string;
  picture: string;
  categories: string[];
  startDirectory: string;
  examplePhrases: AgentExamplePhrase[];
  introductionPhrases: string[];
  fillerPhrases: string[];
  wakeWords: string[];
  avatarEmotions: AvatarTraitItem[];
  avatarActions: AvatarTraitItem[];
  assets: AgentAsset[];
  chatProvider: Provider | 'system';
  chatModel: string;
  visionProvider: Provider | 'system';
  visionModel: string;
  avatarPath: string;
};

type AgentDetailsFormField = keyof AgentDetailsFormData;
type AgentDetailsFormValue =
  | string
  | string[]
  | AgentExamplePhrase[]
  | AgentAsset[]
  | AvatarTraitItem[];
type AgentDetailsChangeHandler = (
  field: AgentDetailsFormField,
  value: AgentDetailsFormValue
) => void;

interface DetailsTabContentProps {
  item: Agent;
  formData: AgentDetailsFormData;
  onFormChange: AgentDetailsChangeHandler;
  onSave: () => void;
  onRevert: () => void;
  saveStatus: 'idle' | 'saving' | 'saved';
  onSystemPromptChange: (systemPrompt: string) => void;
  systemChatProvider: Provider;
  systemVisionProvider: Provider;
  systemAvatarEmotions: readonly string[];
  systemAvatarActions: readonly string[];
}

const DetailsTabContent = ({
  item,
  formData,
  onFormChange,
  onSave,
  onRevert,
  saveStatus,
  onSystemPromptChange,
  systemChatProvider,
  systemVisionProvider,
  systemAvatarEmotions,
  systemAvatarActions,
}: DetailsTabContentProps) => (
  <DetailsTab
    item={item}
    formData={formData}
    onFormChange={(field, value) =>
      onFormChange(field as AgentDetailsFormField, value as AgentDetailsFormValue)
    }
    onSave={onSave}
    onRevert={onRevert}
    saveStatus={saveStatus}
    onSystemPromptChange={onSystemPromptChange}
    systemChatProvider={systemChatProvider}
    systemVisionProvider={systemVisionProvider}
    systemAvatarEmotions={systemAvatarEmotions}
    systemAvatarActions={systemAvatarActions}
  />
);

interface SecurityTabContentProps {
  item: Agent;
  onSecurityConfigChange: (config: AgentSecurityConfig) => void;
  onSecuritySave: () => void;
  onSecurityRevert: () => void;
  securitySaveStatus: 'idle' | 'saving' | 'saved';
  securityConfigOverride?: AgentSecurityConfig | null;
}

const SecurityTabContent = ({
  item,
  onSecurityConfigChange,
  onSecuritySave,
  onSecurityRevert,
  securitySaveStatus,
  securityConfigOverride,
}: SecurityTabContentProps) => (
  <SecurityTab
    item={item}
    onSecurityConfigChange={onSecurityConfigChange}
    onSave={onSecuritySave}
    onRevert={onSecurityRevert}
    saveStatus={securitySaveStatus}
    securityConfigOverride={securityConfigOverride}
  />
);

interface ToolsTabContentProps {
  item: Agent;
  allTools: MCPTool[];
  toolsLoading: boolean;
  toolsError: Error | null;
  selectedTools: Record<string, boolean>;
  toolIdToAgentSpecificToolContext: Partial<Record<string, AgentToolContext>>;
  onToggleTool: (toolId: string) => void;
  onToolContextChange: (toolId: string, context: Partial<AgentToolContext>) => void;
  onTestTool: (tool: MCPTool) => Promise<unknown>;
  onSave: () => void;
  onRevert: () => void;
  saveStatus: 'idle' | 'saving' | 'saved';
  availableDelegationAgents: Array<{ id: string; name: string }>;
  requireApproval: boolean;
  requireReason: boolean;
  onRequireApprovalChange: (value: boolean) => void;
  onRequireReasonChange: (value: boolean) => void;
  toolTimeoutSeconds: number | null;
  onToolTimeoutChange: (value: number | null) => void;
}

const ToolsTabContent = ({
  item,
  allTools,
  toolsLoading,
  toolsError,
  selectedTools,
  toolIdToAgentSpecificToolContext,
  onToggleTool,
  onToolContextChange,
  onTestTool,
  onSave,
  onRevert,
  saveStatus,
  availableDelegationAgents,
  requireApproval,
  requireReason,
  onRequireApprovalChange,
  onRequireReasonChange,
  toolTimeoutSeconds,
  onToolTimeoutChange,
}: ToolsTabContentProps) => (
  <ToolsTab
    item={item}
    allTools={allTools}
    toolsLoading={toolsLoading}
    toolsError={toolsError}
    selectedTools={selectedTools}
    toolIdToAgentSpecificToolContext={toolIdToAgentSpecificToolContext}
    onToggleTool={onToggleTool}
    onToolContextChange={onToolContextChange}
    onTestTool={onTestTool}
    onSave={onSave}
    onRevert={onRevert}
    saveStatus={saveStatus}
    availableDelegationAgents={availableDelegationAgents}
    requireApproval={requireApproval}
    requireReason={requireReason}
    onRequireApprovalChange={onRequireApprovalChange}
    onRequireReasonChange={onRequireReasonChange}
    toolTimeoutSeconds={toolTimeoutSeconds}
    onToolTimeoutChange={onToolTimeoutChange}
  />
);

interface MemoriesTabContentProps {
  item: Agent;
  memoryEnabled: boolean;
  onMemoryEnabledChange: (value: boolean) => void;
  agentMemoriesText: string;
  onAgentMemoriesTextChange: (text: string) => void;
  agentMemoriesLoading: boolean;
  agentMemoriesSaving: boolean;
  agentMemoriesUpdatedAt: string | null;
  agentMemoriesSize: number;
  agentMemoriesByteLimit: number | null;
  onSaveAgentMemories: () => void;
  onDeleteAgentMemories: () => void;
  agentMemoriesDeleting: boolean;
  agentMemoriesError: string | null;
}

const MemoriesTabContent = ({
  item,
  memoryEnabled,
  onMemoryEnabledChange,
  agentMemoriesText,
  onAgentMemoriesTextChange,
  agentMemoriesLoading,
  agentMemoriesSaving,
  agentMemoriesUpdatedAt,
  agentMemoriesSize,
  agentMemoriesByteLimit,
  onSaveAgentMemories,
  onDeleteAgentMemories,
  agentMemoriesDeleting,
  agentMemoriesError,
}: MemoriesTabContentProps) => (
  <MemoriesTab
    item={item}
    memoryEnabled={memoryEnabled}
    onMemoryEnabledChange={onMemoryEnabledChange}
    agentMemoriesText={agentMemoriesText}
    onAgentMemoriesTextChange={onAgentMemoriesTextChange}
    agentMemoriesLoading={agentMemoriesLoading}
    agentMemoriesSaving={agentMemoriesSaving}
    agentMemoriesUpdatedAt={agentMemoriesUpdatedAt}
    agentMemoriesSize={agentMemoriesSize}
    agentMemoriesByteLimit={agentMemoriesByteLimit}
    onSaveAgentMemories={onSaveAgentMemories}
    onDeleteAgentMemories={onDeleteAgentMemories}
    agentMemoriesDeleting={agentMemoriesDeleting}
    agentMemoriesError={agentMemoriesError}
  />
);

interface SkillsTabContentProps {
  item: Agent;
  skills: AgentSkillOption[];
  linkedSkillIds: string[];
  savedSkillIds: string[];
  skillsLoading: boolean;
  skillsSaving: boolean;
  skillsError: string | null;
  onToggleSkill: (skillId: string) => void;
  onSaveSkills: () => void;
}

const SkillsTabContent = ({
  item,
  skills,
  linkedSkillIds,
  savedSkillIds,
  skillsLoading,
  skillsSaving,
  skillsError,
  onToggleSkill,
  onSaveSkills,
}: SkillsTabContentProps) => (
  <SkillsTab
    item={item}
    skills={skills}
    linkedSkillIds={linkedSkillIds}
    savedSkillIds={savedSkillIds}
    loading={skillsLoading}
    saving={skillsSaving}
    error={skillsError}
    onToggleSkill={onToggleSkill}
    onSave={onSaveSkills}
  />
);

interface ToolsAndSkillsTabContentProps extends ToolsTabContentProps, SkillsTabContentProps {}

const ToolsAndSkillsTabContent = (props: ToolsAndSkillsTabContentProps) => (
  <div className="space-y-6">
    <ToolsTabContent {...props} />
    <SkillsTabContent {...props} />
  </div>
);

interface EvaluationTabContentProps {
  item: Agent;
  evaluationToolsEnabled: boolean;
  onEvaluationToolsToggle: (enabled: boolean) => void;
  evaluationToggleDisabled: boolean;
}

const EvaluationTabContent = ({
  item,
  evaluationToolsEnabled,
  onEvaluationToolsToggle,
  evaluationToggleDisabled,
}: EvaluationTabContentProps) => (
  <AgentEvaluation
    agent={item}
    evaluationToolsEnabled={evaluationToolsEnabled}
    onEvaluationToolsToggle={onEvaluationToolsToggle}
    evaluationToggleDisabled={evaluationToggleDisabled}
  />
);

const DEFAULT_TOOL_TIMEOUT_SECONDS: number | null = null;
const MIN_TOOL_TIMEOUT_SECONDS = 5;

const shouldHideAgent = (_agent: Agent | ApiAgent | undefined | null): boolean => {
  // No filtering - show all agents
  return false;
};

const MAX_TOOL_TIMEOUT_SECONDS = 1800;

interface PublishingTabContentProps {
  onOpenPublishDialog: () => void;
  onPublishLocalAgent: () => void;
  onUnpublishLocalAgent: () => void;
  localPublishLoading: boolean;
  localUnpublishLoading: boolean;
  canPublishLocal: boolean;
  isPublicChatPublished?: boolean;
  publicChatUrl?: string;
  onCopyPublicChatUrl: (url?: string) => void;
  onOpenPublicChatUrl: (url?: string) => void;
  copiedPublicChatUrl: boolean;
  agentId?: string | null;
  // Local publish state with URLs and public agent ID
  localPublishState?: { shareUrl?: string; pageUrl?: string; publicAgentId?: string } | null;
  // Connectors props
  item: Agent;
  onLaunchAgent: (agentId: string, message?: string, mode?: ChatUIMode, windowed?: boolean) => void;
}

const PublishingTabContent = ({
  onOpenPublishDialog,
  onPublishLocalAgent,
  onUnpublishLocalAgent,
  localPublishLoading,
  localUnpublishLoading,
  canPublishLocal,
  isPublicChatPublished,
  publicChatUrl,
  onCopyPublicChatUrl,
  onOpenPublicChatUrl,
  copiedPublicChatUrl,
  localPublishState,
  item,
  onLaunchAgent,
}: PublishingTabContentProps) => (
  <PublishingTab
    onOpenPublishDialog={onOpenPublishDialog}
    onPublishLocalAgent={onPublishLocalAgent}
    onUnpublishLocalAgent={onUnpublishLocalAgent}
    localPublishLoading={localPublishLoading}
    localUnpublishLoading={localUnpublishLoading}
    canPublishLocal={canPublishLocal}
    isPublicChatPublished={isPublicChatPublished}
    publicChatUrl={publicChatUrl}
    onCopyPublicChatUrl={onCopyPublicChatUrl}
    onOpenPublicChatUrl={onOpenPublicChatUrl}
    copiedPublicChatUrl={copiedPublicChatUrl}
    localPublishState={localPublishState}
    agent={item}
    onLaunchAgent={onLaunchAgent}
  />
);

type ExecutableTool = Pick<MCPTool, 'name'> & Partial<MCPTool>;

// For the frontend, we'll use a different approach - let the shell handle path expansion
// The AGLIT_AI_PATH environment variable will be set by the backend/Electron app
// and the shell will expand it when the user runs the command

// Note: System agents are immutable; non-system defaults can be edited or deleted

// Company configuration for Local Test modal
// Memoized Agent Card Component for performance

export function AgentsPage() {
  const { t } = useTypedTranslation();
  const toast = useToast();
  usePerformanceMonitor('AgentsPage');
  const queryClient = useQueryClient();
  const {
    agents,
    currentAgentId,
    upsertAgentFromConfig,
    renameAgent,
    setCurrentAgent,
    setAgentTools,
    setAgentToolContext,
  } = useAgentStore();
  const activeWorkspaceAccess = useWorkspaceAccessStore(state => state.activeAccess);

  // Agent category tab state
  const [activeCategory, setActiveCategory] = useState<AgentCategoryTab>('all');

  // Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [managedScopeLabelsByImportPrefix, setManagedScopeLabelsByImportPrefix] = useState<
    Record<string, string[]>
  >({});
  const [managedScopeLabelsByPackageSlug, setManagedScopeLabelsByPackageSlug] = useState<
    Record<string, string[]>
  >({});

  // Agent data fetching and creation
  const {
    data: backendAgents,
    isLoading: agentsLoading,
    error: agentsError,
    refetch: refetchAgents,
  } = useAgents();
  const { data: tasks = [] } = useTasks();
  const createAgentMutation = useCreateAgent();
  const deleteAgentMutation = useDeleteAgent();
  const updateAgentMutation = useUpdateAgent();
  const handleCreateAgent = useCallback(() => {
    const defaultName = generateDefaultAgentName();
    createAgentMutation.mutate(
      {
        name: defaultName,
        systemPrompt: 'You are a helpful AI assistant.',
        toolIds: [],
      },
      {
        onSuccess: newAgent => {
          upsertAgentFromConfig(newAgent);
          setCurrentAgent(newAgent.id);
        },
      }
    );
  }, [createAgentMutation, setCurrentAgent, upsertAgentFromConfig]);

  const filteredBackendAgents: ApiAgent[] = useMemo(
    () =>
      (backendAgents || []).filter(agent => {
        if (shouldHideAgent(agent)) {
          return false;
        }
        if (!activeWorkspaceAccess?.referenceId) {
          return true;
        }
        const managedSource = getManagedSource(agent);
        return managedSource?.referenceId === activeWorkspaceAccess.referenceId;
      }),
    [activeWorkspaceAccess?.referenceId, backendAgents]
  );
  const current: ApiAgent | null =
    filteredBackendAgents.find(agent => agent.id === currentAgentId) ?? null;

  const tasksUsingCurrentAgent = useMemo(() => {
    if (!current) {
      return [];
    }
    return tasks.filter(
      task => task.isSystemTask !== true && getTaskAgentIds(task).includes(current.id)
    );
  }, [current, tasks]);

  // Evaluation data state

  // Get additional methods from the store
  const setAgentDescription = useAgentStore(state => state.setAgentDescription);
  const setAgentShortDescription = useAgentStore(state => state.setAgentShortDescription);
  const setAgentPicture = useAgentStore(state => state.setAgentPicture);
  const setAgentCategories = useAgentStore(state => state.setAgentCategories);
  const setAgentWakeWords = useAgentStore(state => state.setAgentWakeWords);
  const setAgentExamplePhrases = useAgentStore(state => state.setAgentExamplePhrases);
  const setAgentStartDirectory = useAgentStore(state => state.setAgentStartDirectory);
  const setAgentSecurityConfig = useAgentStore(state => state.setAgentSecurityConfig);
  const setAgentAssets = useAgentStore(state => state.setAgentAssets);

  // Pending agent import from deep link
  const pendingAgentImport = usePageStore(state => state.pendingAgentImport);
  const setPendingAgentImport = usePageStore(state => state.setPendingAgentImport);

  // Count agents by category
  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {};

    const agentsToCount = filteredBackendAgents;
    agentsToCount.forEach(agent => {
      const category = Array.isArray(agent.categories)
        ? agent.categories[0] || 'Uncategorized'
        : 'Uncategorized';
      counts[category] = (counts[category] || 0) + 1;
    });

    return counts;
  }, [filteredBackendAgents]);

  // Define agent category filters with counts (FilterPill format)
  const categoryFilters: FilterPill[] = useMemo(() => {
    const allCount = filteredBackendAgents.length;
    const categories = Object.keys(categoryCounts).sort((a, b) => {
      // Sort: System first, then Default, then alphabetical
      const order = ['System', 'Default'];
      const aIndex = order.indexOf(a);
      const bIndex = order.indexOf(b);
      if (aIndex !== -1 && bIndex !== -1) return aIndex - bIndex;
      if (aIndex !== -1) return -1;
      if (bIndex !== -1) return 1;
      return a.localeCompare(b);
    });

    return [
      { id: 'all', label: 'All', count: allCount },
      ...categories.map(category => ({
        id: category,
        label: category,
        count: categoryCounts[category],
      })),
    ];
  }, [filteredBackendAgents, categoryCounts]);

  // Transform agents to AgentListItem format
  const transformedAgents = useMemo((): AgentListItem[] => {
    const start = performance.now();
    const mappedWithMeta = filteredBackendAgents.map(agent => {
      const toolIds = normalizeToolNames(agent.toolIds);
      const categoryTags: Array<{ id: string; name: string; color?: string }> = (
        Array.isArray(agent.categories) ? agent.categories : []
      )
        .filter(category => category !== 'Default') // Don't show Default as a badge
        .map(category => ({
          id: category,
          name: category,
        }));

      const managedSource = resolveManagedSource(agent);
      const managedBadgesFromSource = getManagedScopeBadges(managedSource);
      const importPrefixMatch =
        typeof agent.id === 'string' ? agent.id.match(/^(import[a-f0-9]+_)/i) : null;
      const managedBadgesFromImportPrefix = importPrefixMatch
        ? managedScopeLabelsByImportPrefix[importPrefixMatch[1]] || []
        : [];
      const importSourceUrl =
        typeof (agent as any)?.importSource?.sourceUrl === 'string'
          ? (agent as any).importSource.sourceUrl.trim()
          : '';
      const packageSlugMatch = importSourceUrl.match(/^package:@aglit-ai\/([a-z0-9-_.]+)$/i);
      const managedBadgesFromPackageSlug = packageSlugMatch
        ? managedScopeLabelsByPackageSlug[packageSlugMatch[1]] || []
        : [];
      const managedBadges =
        managedBadgesFromSource.length > 0
          ? managedBadgesFromSource
          : managedBadgesFromImportPrefix.length > 0
            ? managedBadgesFromImportPrefix
            : managedBadgesFromPackageSlug;
      const isStoreImported = isStoreImportedAgent(agent);
      const isLegacyCandidate =
        hasImportedPrefix(agent.name) &&
        !isStoreImported &&
        managedBadges.length === 0 &&
        isLegacyPackageImportSource(importSourceUrl);
      if (managedBadges.length > 0) {
        categoryTags.unshift(
          ...managedBadges.map((badgeLabel, index) => ({
            id: `managed-${agent.id}-${index}`,
            name: badgeLabel,
            color: 'bg-cyan-900/30 text-cyan-200 dark:bg-cyan-900/40 dark:text-cyan-200',
          }))
        );
      } else if (isStoreImported) {
        categoryTags.unshift({
          id: 'imported',
          name: 'Imported',
          color: 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300',
        });
      }

      const normalizedName = isStoreImported
        ? (agent.name ?? agent.id)
        : stripImportedPrefix(agent.name ?? agent.id) || agent.id;
      return {
        item: {
          ...agent,
          id: agent.id,
          name: normalizedName,
          toolIds,
          description: agent.shortDescription || agent.systemPrompt || 'No description available',
          createdAt: agent.createdAt || new Date().toISOString(),
          isActive: Boolean(agent.remoteMcpEnabled || agent.remotePublicChatEnabled),
          tags: categoryTags,
          icon:
            agent.id === ROOT_AGENT_ID ? (
              <Sparkles size={16} className="text-sky-400" />
            ) : (
              <Bot size={16} className="text-slate-400" />
            ),
        },
        isManaged: managedBadges.length > 0,
        isLegacyCandidate,
        dedupeKey: normalizedName.toLowerCase(),
      };
    });
    const managedKeys = new Set(
      mappedWithMeta.filter(entry => entry.isManaged).map(entry => entry.dedupeKey)
    );
    const mapped = mappedWithMeta
      .filter(entry => !(entry.isLegacyCandidate && managedKeys.has(entry.dedupeKey)))
      .map(entry => entry.item);
    if (import.meta.env.DEV) {
      const duration = performance.now() - start;
      console.debug(
        `[AgentsPage] transformedAgents computed in ${duration.toFixed(2)}ms (count: ${mapped.length})`
      );
    }
    return mapped;
  }, [filteredBackendAgents, managedScopeLabelsByImportPrefix, managedScopeLabelsByPackageSlug]);

  const delegationAgents = useMemo(
    () =>
      filteredBackendAgents.map(agent => ({
        id: agent.id,
        name: agent.name || agent.id,
      })),
    [filteredBackendAgents]
  );

  // Group agents by category

  // Filter agents based on active category and search query
  const filteredAgents = useMemo((): AgentListItem[] => {
    const start = performance.now();
    const agentsToFilter = transformedAgents;

    // For "all" category, include all agents, otherwise filter by category
    let filtered =
      activeCategory === 'all'
        ? agentsToFilter
        : agentsToFilter.filter(agent => {
            const agentCategory = Array.isArray(agent.categories)
              ? agent.categories[0] || 'Uncategorized'
              : 'Uncategorized';
            return agentCategory === activeCategory;
          });

    // Apply search filter
    if (searchQuery.trim()) {
      const query = searchQuery.toLowerCase().trim();
      filtered = filtered.filter(agent => {
        // Search in name
        if (agent.name.toLowerCase().includes(query)) return true;

        // Search in systemPrompt
        if (agent.systemPrompt?.toLowerCase().includes(query)) return true;

        // Search in categories
        if (
          Array.isArray(agent.categories) &&
          agent.categories.some(category => category.toLowerCase().includes(query))
        ) {
          return true;
        }

        return false;
      });
    }

    if (import.meta.env.DEV) {
      const duration = performance.now() - start;
      console.debug(
        `[AgentsPage] filteredAgents computed in ${duration.toFixed(2)}ms (count: ${filtered.length})`
      );
    }
    return filtered;
  }, [transformedAgents, activeCategory, searchQuery]);

  // Create filtered grouped agents for display
  const filteredGroupedAgents = useMemo(() => {
    const start = performance.now();
    const groups: Record<string, AgentListItem[]> = {};

    filteredAgents.forEach(agent => {
      const category = Array.isArray(agent.categories)
        ? agent.categories[0] || 'Uncategorized'
        : 'Uncategorized';
      if (!groups[category]) {
        groups[category] = [];
      }
      groups[category].push(agent);
    });

    // Sort categories: prioritize System first, then Default, then alphabetical
    const categoryOrder = ['System', 'Default'];
    const sortedCategories = Object.keys(groups).sort((a, b) => {
      const aIndex = categoryOrder.indexOf(a);
      const bIndex = categoryOrder.indexOf(b);
      if (aIndex !== -1 && bIndex !== -1) return aIndex - bIndex;
      if (aIndex !== -1) return -1;
      if (bIndex !== -1) return 1;
      return a.localeCompare(b);
    });

    const result = { groups, sortedCategories };
    if (import.meta.env.DEV) {
      const duration = performance.now() - start;
      console.debug(
        `[AgentsPage] groupedAgents computed in ${duration.toFixed(2)}ms (categories: ${sortedCategories.length})`
      );
    }
    return result;
  }, [filteredAgents]);
  const agentSections = useMemo(
    () =>
      filteredGroupedAgents.sortedCategories.map(category => ({
        id: category,
        label: category,
        items: filteredGroupedAgents.groups[category] ?? [],
      })),
    [filteredGroupedAgents]
  );
  const agentsErrorMessage = useMemo(() => {
    if (!agentsError) {
      return null;
    }
    if (agentsError instanceof Error) {
      return agentsError.message;
    }
    if (typeof agentsError === 'string') {
      return agentsError;
    }
    return 'Failed to load agents.';
  }, [agentsError]);

  // All categories are accessible (no permission restrictions for categories)

  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [evaluationToolsEnabled, setEvaluationToolsEnabled] = useState<boolean>(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await typedApi.call<{
          success: boolean;
          references?: PackageReferenceScope[];
        }>({
          method: 'GET',
          path: '/system/package-resources/references',
        });
        if (cancelled || !response?.success || !Array.isArray(response.references)) {
          return;
        }

        const map: Record<string, string[]> = {};
        const packageSlugMap: Record<string, string[]> = {};
        response.references.forEach(reference => {
          const prefix =
            typeof reference.importPrefix === 'string' ? reference.importPrefix.trim() : '';
          if (!prefix) {
            return;
          }
          const labels: string[] = [];
          if (reference.companyName || reference.companyId) {
            labels.push(
              makeScopeBadge('company', reference.companyName || reference.companyId || '')
            );
          }
          if (reference.organizationName || reference.organizationId) {
            labels.push(
              makeScopeBadge('org', reference.organizationName || reference.organizationId || '')
            );
          }
          if (reference.teamName || reference.teamId) {
            labels.push(makeScopeBadge('team', reference.teamName || reference.teamId || ''));
          }
          if (labels.length > 0) {
            map[prefix] = labels;
            if (typeof reference.slug === 'string' && reference.slug.trim().length > 0) {
              packageSlugMap[reference.slug.trim()] = labels;
            }
          }
        });

        setManagedScopeLabelsByImportPrefix(map);
        setManagedScopeLabelsByPackageSlug(packageSlugMap);
      } catch {
        // Ignore scope fallback loading failures.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  // Clear selection if the selected agent no longer exists
  useEffect(() => {
    if (currentAgentId && filteredBackendAgents.length > 0) {
      const stillExists = filteredBackendAgents.some(agent => agent.id === currentAgentId);
      if (!stillExists) {
        setCurrentAgent(null);
      }
    }
  }, [filteredBackendAgents, currentAgentId, setCurrentAgent]);
  const agentSessionContext = useMemo(() => {
    if (!current) {
      return null;
    }
    try {
      const serialized = JSON.stringify(current, null, 2);
      return [
        'Session context: this is the current agent configuration the user is editing. Use it as the source of truth when proposing changes.',
        serialized,
      ].join('\n\n');
    } catch {
      return null;
    }
  }, [current]);
  const resolveAgentBuilderContext = useCallback(
    () => resolveRootAgentContext(ROOT_AGENT_CONTEXT_IDS.agentBuilder, agentSessionContext),
    [agentSessionContext]
  );
  const currentManagedSource = useMemo(
    () => resolveManagedSource(current as ApiAgent | null),
    [current]
  );
  const currentManagedLabel = useMemo(() => {
    const fromSource = getManagedScopeLabel(currentManagedSource);
    if (fromSource) {
      return fromSource;
    }
    const importPrefixMatch =
      typeof current?.id === 'string' ? current.id.match(/^(import[a-f0-9]+_)/i) : null;
    if (!importPrefixMatch) {
      const importSourceUrl =
        typeof (current as any)?.importSource?.sourceUrl === 'string'
          ? (current as any).importSource.sourceUrl.trim()
          : '';
      const packageSlugMatch = importSourceUrl.match(/^package:@aglit-ai\/([a-z0-9-_.]+)$/i);
      if (!packageSlugMatch) {
        return null;
      }
      const packageLabels = managedScopeLabelsByPackageSlug[packageSlugMatch[1]] || [];
      if (packageLabels.length === 0) {
        return null;
      }
      return `Managed by ${packageLabels
        .map(label => parseScopeBadge(label).label)
        .filter(Boolean)
        .join(', ')}`;
    }
    const labels = managedScopeLabelsByImportPrefix[importPrefixMatch[1]] || [];
    if (labels.length === 0) {
      return null;
    }
    return `Managed by ${labels
      .map(label => parseScopeBadge(label).label)
      .filter(Boolean)
      .join(', ')}`;
  }, [
    current,
    current?.id,
    currentManagedSource,
    managedScopeLabelsByImportPrefix,
    managedScopeLabelsByPackageSlug,
  ]);
  const currentIsStoreImported = useMemo(
    () => (current ? isStoreImportedAgent(current) : false),
    [current]
  );
  const isManagedAgent = Boolean(currentManagedLabel);
  const isSystemAgent =
    current && Array.isArray(current.categories) ? current.categories.includes('System') : false;
  const currentAgentStatus = useAgentStatusStore(state =>
    currentAgentId ? state.getAgentStatus(currentAgentId) : null
  );
  const connectorsOnline = Boolean(
    currentAgentStatus?.remoteMcpEnabled &&
    (currentAgentStatus?.tunnelUrl || currentAgentStatus?.remotePublicChatDomain)
  );
  const renderTabOnlineIndicator = useCallback(
    () => (
      <span className="relative ml-1 inline-flex h-2.5 w-2.5 flex-shrink-0 items-center justify-center">
        <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-60 animate-ping" />
        <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-500" />
      </span>
    ),
    []
  );

  // Refresh status when current agent changes
  useEffect(() => {
    if (currentAgentId) {
      useAgentStatusStore.getState().refreshAgent(currentAgentId);
    }
  }, [currentAgentId]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const handleAgentsUpdated = () => {
      setTimeout(() => {
        void refetchAgents();
      }, 250);
    };

    const handleNavigateAgent = (event: Event) => {
      const customEvent = event as CustomEvent<{ agentId: string }>;
      const { agentId } = customEvent.detail;
      if (agentId) {
        setCurrentAgent(agentId);
      }
    };

    window.addEventListener('builder:agents-updated', handleAgentsUpdated);
    window.addEventListener('chat-dialog:navigate-agent', handleNavigateAgent);
    return () => {
      window.removeEventListener('builder:agents-updated', handleAgentsUpdated);
      window.removeEventListener('chat-dialog:navigate-agent', handleNavigateAgent);
    };
  }, [refetchAgents, setCurrentAgent]);
  const [toolIdToAgentSpecificToolContext, settoolIdToAgentSpecificToolContext] = useState<
    Partial<Record<string, AgentToolContext>>
  >({});
  const [isFormInitialized, setIsFormInitialized] = useState(false);
  const [toolApprovalRequired, setToolApprovalRequired] = useState<boolean>(true);
  const [toolReasonRequired, setToolReasonRequired] = useState<boolean>(true);
  const [toolTimeoutSeconds, setToolTimeoutSeconds] = useState<number | null>(
    DEFAULT_TOOL_TIMEOUT_SECONDS
  );
  const [memoryEnabled, setMemoryEnabled] = useState<boolean>(true);
  const [memoryDialogLoading, setMemoryDialogLoading] = useState(false);
  const [memoryDialogSaving, setMemoryDialogSaving] = useState(false);
  const [memoryDialogDeleting, setMemoryDialogDeleting] = useState(false);
  const [memoryDialogText, setMemoryDialogText] = useState('');
  const [memoryDialogError, setMemoryDialogError] = useState<string | null>(null);
  const [memoryDialogUpdatedAt, setMemoryDialogUpdatedAt] = useState<string | null>(null);
  const [memoryDialogSize, setMemoryDialogSize] = useState(0);
  const [memoryDialogByteLimit, setMemoryDialogByteLimit] = useState<number | null>(null);
  const applyMemoriesResponse = useCallback((data: AgentMemoriesResponse | null) => {
    setMemoryDialogText(data?.text ?? '');
    setMemoryDialogUpdatedAt(data?.updatedAt ?? null);
    setMemoryDialogSize(data?.sizeBytes ?? 0);
    setMemoryDialogByteLimit(data?.byteLimit ?? null);
  }, []);
  const loadAgentMemories = useCallback(async () => {
    if (!current?.id) {
      return;
    }
    setMemoryDialogLoading(true);
    setMemoryDialogError(null);
    try {
      const response = await fetchAgentMemoriesApi(current.id);
      applyMemoriesResponse(response);
    } catch (error) {
      const message = error instanceof Error ? error.message : t('agents.memories.loadFailed');
      setMemoryDialogError(message);
    } finally {
      setMemoryDialogLoading(false);
    }
  }, [applyMemoriesResponse, current?.id, t]);
  const handleSaveMemories = useCallback(async () => {
    if (!current?.id) {
      return;
    }
    if (isManagedAgent) {
      toast.error(t('agents.messages.managedReadOnly'));
      return;
    }
    setMemoryDialogSaving(true);
    setMemoryDialogError(null);
    try {
      const response = await updateAgentMemoriesApi(current.id, memoryDialogText);
      applyMemoriesResponse(response);
      toast.success(t('agents.memories.updated'));
    } catch (error) {
      const message = error instanceof Error ? error.message : t('agents.memories.updateFailed');
      setMemoryDialogError(message);
      toast.error(t('agents.memories.updateFailed'));
    } finally {
      setMemoryDialogSaving(false);
    }
  }, [applyMemoriesResponse, current?.id, isManagedAgent, memoryDialogText, toast, t]);
  const handleDeleteMemories = useCallback(async () => {
    if (!current?.id) {
      return;
    }
    if (isManagedAgent) {
      toast.error(t('agents.messages.managedReadOnly'));
      return;
    }
    setMemoryDialogDeleting(true);
    setMemoryDialogError(null);
    try {
      const response = await deleteAgentMemoriesApi(current.id);
      applyMemoriesResponse(response);
      toast.success(t('agents.memories.cleared'));
    } catch (error) {
      const message = error instanceof Error ? error.message : t('agents.memories.clearFailed');
      setMemoryDialogError(message);
      toast.error(t('agents.memories.clearFailed'));
    } finally {
      setMemoryDialogDeleting(false);
    }
  }, [applyMemoriesResponse, current?.id, isManagedAgent, toast, t]);

  const [skillsCatalog, setSkillsCatalog] = useState<GlobalSkillApiRecord[]>([]);
  const [linkedSkillIdsDraft, setLinkedSkillIdsDraft] = useState<string[]>([]);
  const [linkedSkillIdsSaved, setLinkedSkillIdsSaved] = useState<string[]>([]);
  const [agentSkillsLoading, setAgentSkillsLoading] = useState(false);
  const [agentSkillsSaving, setAgentSkillsSaving] = useState(false);
  const [agentSkillsError, setAgentSkillsError] = useState<string | null>(null);

  const normalizeSkillIds = useCallback((ids: string[]): string[] => {
    const seen = new Set<string>();
    return ids
      .map(id => (typeof id === 'string' ? id.trim() : ''))
      .filter(Boolean)
      .filter(id => {
        if (seen.has(id)) {
          return false;
        }
        seen.add(id);
        return true;
      })
      .sort();
  }, []);

  const loadAgentSkills = useCallback(async () => {
    if (!current?.id) {
      return;
    }
    setAgentSkillsLoading(true);
    setAgentSkillsError(null);
    try {
      const [catalogResponse, linkedResponse] = await Promise.all([
        typedApi.call<{ success: boolean; skills: GlobalSkillApiRecord[] }>({
          method: 'GET',
          path: '/skills',
        }),
        typedApi.call<{ success: boolean; skills: GlobalSkillApiRecord[] }>({
          method: 'GET',
          path: `/skills/agent/${encodeURIComponent(current.id)}`,
        }),
      ]);
      const catalog = Array.isArray(catalogResponse.skills) ? catalogResponse.skills : [];
      const linked = Array.isArray(linkedResponse.skills) ? linkedResponse.skills : [];
      const linkedIds = normalizeSkillIds(linked.map(skill => skill.id));
      setSkillsCatalog(catalog);
      setLinkedSkillIdsSaved(linkedIds);
      setLinkedSkillIdsDraft(linkedIds);
    } catch (error) {
      const message = error instanceof Error ? error.message : t('agents.skills.loadFailed');
      setAgentSkillsError(message);
    } finally {
      setAgentSkillsLoading(false);
    }
  }, [current?.id, normalizeSkillIds, t]);

  const handleToggleLinkedSkill = useCallback((skillId: string) => {
    setLinkedSkillIdsDraft(prev =>
      prev.includes(skillId) ? prev.filter(id => id !== skillId) : [...prev, skillId]
    );
  }, []);

  const handleSaveAgentSkills = useCallback(async () => {
    if (!current?.id) {
      return;
    }
    if (isManagedAgent) {
      toast.error(t('agents.messages.managedReadOnly'));
      return;
    }
    setAgentSkillsSaving(true);
    setAgentSkillsError(null);
    try {
      const nextSkillIds = normalizeSkillIds(linkedSkillIdsDraft);
      await typedApi.call<{ success: boolean; skills: GlobalSkillApiRecord[] }>({
        method: 'PUT',
        path: `/skills/agent/${encodeURIComponent(current.id)}`,
        body: { skillIds: nextSkillIds },
      });
      setLinkedSkillIdsSaved(nextSkillIds);
      setLinkedSkillIdsDraft(nextSkillIds);
      setSkillsCatalog(prev =>
        prev.map(skill => {
          const shouldInclude = nextSkillIds.includes(skill.id);
          const hasAgent = skill.agentIds.includes(current.id);
          if (shouldInclude === hasAgent) {
            return skill;
          }
          const nextAgentIds = shouldInclude
            ? [...skill.agentIds, current.id]
            : skill.agentIds.filter(agentId => agentId !== current.id);
          return { ...skill, agentIds: nextAgentIds };
        })
      );
      toast.success(t('agents.messages.skillsUpdated'));
    } catch (error) {
      const message = error instanceof Error ? error.message : t('agents.skills.saveFailed');
      setAgentSkillsError(message);
      toast.error(t('agents.messages.skillsUpdateFailed'));
    } finally {
      setAgentSkillsSaving(false);
    }
  }, [current?.id, isManagedAgent, linkedSkillIdsDraft, normalizeSkillIds, t, toast]);
  const prevApprovalStateRef = useRef<boolean | null>(null);
  const prevReasonStateRef = useRef<boolean | null>(null);
  const prevAgentIdForRefsRef = useRef<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');

  // Derived state for save-related variables
  const saveLoading = saveStatus === 'saving';

  const { updateAgentTools } = useUpdateAgentTools();
  const {
    data: agentConfig,
    isLoading: agentLoading,
    refetch: refetchApiAgent,
  } = useGetAgent(currentAgentId || '');

  const [securitySaveStatus, setSecuritySaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [securityConfigDraft, setSecurityConfigDraft] = useState<AgentSecurityConfig | null>(null);

  // Check if tools selection has changed from saved state
  const hasToolsChanges = useMemo(() => {
    if (!agentConfig || !isFormInitialized) return false;

    const currentSelectedTools = Object.entries(selected)
      .filter(([, isSelected]) => Boolean(isSelected))
      .map(([toolId]) => toolId)
      .sort();

    const savedTools = [...(agentConfig.toolIds || [])].sort();

    const toolsChanged = JSON.stringify(currentSelectedTools) !== JSON.stringify(savedTools);

    const savedEvaluationEnabled = EVALUATION_TOOL_IDS.every(toolId =>
      (agentConfig.toolIds || []).includes(toolId)
    );
    const evaluationToggleChanged = savedEvaluationEnabled !== evaluationToolsEnabled;

    const savedTimeoutSeconds =
      agentConfig.toolTimeoutSeconds === undefined
        ? DEFAULT_TOOL_TIMEOUT_SECONDS
        : (agentConfig.toolTimeoutSeconds ?? null);
    const timeoutChanged = toolTimeoutSeconds !== savedTimeoutSeconds;
    const savedMemoryEnabled = agentConfig.memoryEnabled !== false;
    const memoryChanged = memoryEnabled !== savedMemoryEnabled;

    return toolsChanged || evaluationToggleChanged || timeoutChanged || memoryChanged;
  }, [
    selected,
    agentConfig,
    evaluationToolsEnabled,
    toolTimeoutSeconds,
    memoryEnabled,
    isFormInitialized,
  ]);

  // Check if tool contexts have changed
  const hasToolContextChanges = useMemo(() => {
    if (!agentConfig || !isFormInitialized) return false;
    const savedContexts = agentConfig.toolIdToAgentSpecificToolContext || {};
    const currentContexts = toolIdToAgentSpecificToolContext;

    // Helper to check if a value is "empty" (null, undefined, empty string, empty array, empty object)
    const isEmpty = (val: unknown): boolean => {
      if (val === undefined || val === null || val === '') return true;
      if (Array.isArray(val) && val.length === 0) return true;
      if (typeof val === 'object' && val !== null && Object.keys(val).length === 0) return true;
      return false;
    };

    // Normalize for comparison: sort keys and handle undefined/empty values
    const normalizeContext = (ctx: Partial<Record<string, AgentToolContext>>) => {
      const sorted: Record<string, AgentToolContext> = {};
      const keys = Object.keys(ctx).sort();
      for (const key of keys) {
        const value = ctx[key];
        if (value && typeof value === 'object' && Object.keys(value).length > 0) {
          // Sort inner keys too for consistent comparison
          const innerSorted: AgentToolContext = {};
          const innerKeys = Object.keys(value).sort();
          for (const innerKey of innerKeys) {
            const innerValue = (value as Record<string, unknown>)[innerKey];
            // Skip empty values (null, undefined, '', [], {})
            if (!isEmpty(innerValue)) {
              // Recursively normalize nested objects (like fixedInputs)
              if (
                typeof innerValue === 'object' &&
                innerValue !== null &&
                !Array.isArray(innerValue)
              ) {
                const nestedSorted: Record<string, unknown> = {};
                const nestedKeys = Object.keys(innerValue).sort();
                let hasNonEmptyNested = false;
                for (const nestedKey of nestedKeys) {
                  const nestedVal = (innerValue as Record<string, unknown>)[nestedKey];
                  if (!isEmpty(nestedVal)) {
                    nestedSorted[nestedKey] = nestedVal;
                    hasNonEmptyNested = true;
                  }
                }
                if (hasNonEmptyNested) {
                  (innerSorted as Record<string, unknown>)[innerKey] = nestedSorted;
                }
              } else {
                (innerSorted as Record<string, unknown>)[innerKey] = innerValue;
              }
            }
          }
          if (Object.keys(innerSorted).length > 0) {
            sorted[key] = innerSorted;
          }
        }
      }
      return sorted;
    };

    const normalizedSaved = normalizeContext(savedContexts);
    const normalizedCurrent = normalizeContext(currentContexts);

    return JSON.stringify(normalizedSaved) !== JSON.stringify(normalizedCurrent);
  }, [toolIdToAgentSpecificToolContext, agentConfig, isFormInitialized]);

  const hasUnsavedChanges = hasToolsChanges || hasToolContextChanges;

  const [detailsSaveStatus, setDetailsSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const detailsSeededAgentIdRef = useRef<string | null>(null);
  const [detailsFormData, setDetailsFormData] = useState<AgentDetailsFormData>({
    name: '',
    systemPrompt: '',
    shortDescription: '',
    picture: '',
    categories: [] as string[],
    startDirectory: '',
    examplePhrases: [] as AgentExamplePhrase[],
    introductionPhrases: [] as string[],
    fillerPhrases: [] as string[],
    wakeWords: [] as string[],
    avatarEmotions: buildDefaultAvatarTraits(SYSTEM_AVATAR_EMOTIONS),
    avatarActions: buildDefaultAvatarTraits(SYSTEM_AVATAR_ACTIONS),
    assets: [] as AgentAsset[],
    chatProvider: 'system',
    chatModel: '',
    visionProvider: 'system',
    visionModel: '',
    avatarPath: '',
  });

  const resolvedExamplePhrases = useMemo(() => {
    const fromConfig = sanitizeExamplePhrases(agentConfig?.examplePhrases || []);
    if (fromConfig.length > 0) {
      return fromConfig;
    }

    const fromCurrent = sanitizeExamplePhrases(current?.examplePhrases || []);
    if (fromCurrent.length > 0) {
      return fromCurrent;
    }

    const isDefaultAgent = agentConfig?.isDefault ?? current?.isDefault ?? false;
    return isDefaultAgent ? DEFAULT_EXAMPLE_PHRASES : [];
  }, [
    agentConfig?.examplePhrases,
    agentConfig?.isDefault,
    current?.examplePhrases,
    current?.isDefault,
  ]);

  const detailsComparisonSource = agentConfig ?? current;

  const hasDetailsChanges = useMemo(() => {
    if (!detailsComparisonSource || !isFormInitialized) return false;

    const sanitizedCurrentExamplePhrases = sanitizeExamplePhrases(
      detailsFormData.examplePhrases || []
    );
    const sanitizedSavedExamplePhrases = sanitizeExamplePhrases(
      detailsComparisonSource.examplePhrases || []
    );
    const sanitizedResolvedExamplePhrases = sanitizeExamplePhrases(resolvedExamplePhrases || []);
    const sanitizedCurrentAssets = sanitizeAgentAssets(detailsFormData.assets);
    const sanitizedSavedAssets = sanitizeAgentAssets(detailsComparisonSource.assets);
    const sanitizedCurrentWakeWords = (detailsFormData.wakeWords || [])
      .map(p => (typeof p === 'string' ? p.trim() : ''))
      .filter(Boolean);
    const sanitizedSavedWakeWords = Array.isArray(detailsComparisonSource.wakeWords)
      ? detailsComparisonSource.wakeWords
          .filter((p): p is string => typeof p === 'string')
          .map(p => p.trim())
          .filter(Boolean)
      : [];
    const normalizedCurrentAvatarEmotions = normalizeAvatarTraitItems(
      detailsFormData.avatarEmotions,
      SYSTEM_AVATAR_EMOTIONS
    );
    const normalizedCurrentAvatarActions = normalizeAvatarTraitItems(
      detailsFormData.avatarActions,
      SYSTEM_AVATAR_ACTIONS
    );
    const normalizedSavedAvatarEmotions = normalizeAvatarTraitItems(
      detailsComparisonSource.avatarEmotions,
      SYSTEM_AVATAR_EMOTIONS
    );
    const normalizedSavedAvatarActions = normalizeAvatarTraitItems(
      detailsComparisonSource.avatarActions,
      SYSTEM_AVATAR_ACTIONS
    );

    const currentSnapshot = {
      name: detailsFormData.name || '',
      systemPrompt: detailsFormData.systemPrompt || '',
      shortDescription: detailsFormData.shortDescription || '',
      picture: detailsFormData.picture || '',
      categories: [...(detailsFormData.categories || [])].sort(),
      startDirectory: (detailsFormData.startDirectory || '').trim(),
      examplePhrases: sanitizedCurrentExamplePhrases,
      introductionPhrases: (detailsFormData.introductionPhrases || [])
        .map(p => (typeof p === 'string' ? p.trim() : ''))
        .filter(Boolean),
      fillerPhrases: (detailsFormData.fillerPhrases || [])
        .map(p => (typeof p === 'string' ? p.trim() : ''))
        .filter(Boolean),
      wakeWords: sanitizedCurrentWakeWords,
      avatarEmotions: normalizedCurrentAvatarEmotions,
      avatarActions: normalizedCurrentAvatarActions,
      assets: sanitizedCurrentAssets,
      chatProvider: detailsFormData.chatProvider || 'system',
      chatModel: (detailsFormData.chatModel || '').trim(),
      visionProvider: detailsFormData.visionProvider || 'system',
      visionModel: (detailsFormData.visionModel || '').trim(),
    };

    const savedChatProvider = normalizeProviderInput(
      detailsComparisonSource.providerSettings?.chatProvider
    );
    const savedVisionProvider = normalizeProviderInput(
      detailsComparisonSource.providerSettings?.visionProvider
    );

    const savedSnapshot = {
      name: detailsComparisonSource.name || '',
      systemPrompt: detailsComparisonSource.systemPrompt || '',
      shortDescription: detailsComparisonSource.shortDescription || '',
      picture: detailsComparisonSource.picture || '',
      categories: [...(detailsComparisonSource.categories || [])].sort(),
      startDirectory: detailsComparisonSource.startDirectory
        ? detailsComparisonSource.startDirectory.trim()
        : '',
      examplePhrases: sanitizedSavedExamplePhrases,
      introductionPhrases: Array.isArray(detailsComparisonSource.introductionPhrases)
        ? detailsComparisonSource.introductionPhrases
            .filter((p): p is string => typeof p === 'string')
            .map(p => p.trim())
            .filter(Boolean)
        : [],
      fillerPhrases: Array.isArray(detailsComparisonSource.fillerPhrases)
        ? detailsComparisonSource.fillerPhrases
            .filter((p): p is string => typeof p === 'string')
            .map(p => p.trim())
            .filter(Boolean)
        : [],
      wakeWords: sanitizedSavedWakeWords,
      avatarEmotions: normalizedSavedAvatarEmotions,
      avatarActions: normalizedSavedAvatarActions,
      assets: sanitizedSavedAssets,
      chatProvider: savedChatProvider || 'system',
      chatModel: (detailsComparisonSource.providerSettings?.chatModel || '').trim(),
      visionProvider: savedVisionProvider || 'system',
      visionModel: (detailsComparisonSource.providerSettings?.visionModel || '').trim(),
    };

    const usesDefaultExamplePhraseFallback =
      sanitizedSavedExamplePhrases.length === 0 &&
      sanitizedResolvedExamplePhrases.length > 0 &&
      JSON.stringify(sanitizedCurrentExamplePhrases) ===
        JSON.stringify(sanitizedResolvedExamplePhrases);

    if (usesDefaultExamplePhraseFallback) {
      currentSnapshot.examplePhrases = [];
      savedSnapshot.examplePhrases = [];
    }

    return JSON.stringify(currentSnapshot) !== JSON.stringify(savedSnapshot);
  }, [detailsComparisonSource, detailsFormData, resolvedExamplePhrases, isFormInitialized]);

  const hasSecurityChanges = useMemo(() => {
    if (!isFormInitialized) return false;
    const persistedConfig = normalizeSecurityConfig(agentConfig?.securityConfig);
    return (
      serializeSecurityConfig(securityConfigDraft) !== serializeSecurityConfig(persistedConfig)
    );
  }, [agentConfig?.securityConfig, securityConfigDraft, isFormInitialized]);

  const previousChangeFlagsRef = useRef({
    hasToolsChanges,
    hasToolContextChanges,
    hasDetailsChanges,
    hasSecurityChanges,
  });

  useEffect(() => {
    const prev = previousChangeFlagsRef.current;
    if (!isFormInitialized) {
      previousChangeFlagsRef.current = {
        hasToolsChanges,
        hasToolContextChanges,
        hasDetailsChanges,
        hasSecurityChanges,
      };
      return;
    }

    const agentId = current?.id ?? null;
    const formatLogMessage = (label: string, active: boolean) =>
      `[AgentsPage] ${label} ${active ? 'changes detected' : 'changes cleared'} (agentId=${
        agentId ?? 'unknown'
      })`;

    if (prev.hasToolsChanges !== hasToolsChanges) {
      console.log(formatLogMessage('Tools', hasToolsChanges));
    }
    if (prev.hasToolContextChanges !== hasToolContextChanges) {
      console.log(formatLogMessage('Tool context', hasToolContextChanges));
    }
    if (prev.hasDetailsChanges !== hasDetailsChanges) {
      console.log(formatLogMessage('Details form', hasDetailsChanges));
    }
    if (prev.hasSecurityChanges !== hasSecurityChanges) {
      console.log(formatLogMessage('Security', hasSecurityChanges));
    }

    previousChangeFlagsRef.current = {
      hasToolsChanges,
      hasToolContextChanges,
      hasDetailsChanges,
      hasSecurityChanges,
    };
  }, [
    hasToolsChanges,
    hasToolContextChanges,
    hasDetailsChanges,
    hasSecurityChanges,
    isFormInitialized,
    current?.id,
  ]);

  // Settings modal state
  const [_showSettingsModal, _setShowSettingsModal] = useState(false);
  const [_editingName, _setEditingName] = useState('');
  const [toolTestModalState, setToolTestModalState] = useState<{ isOpen: boolean; tool?: any }>({
    isOpen: false,
  });

  // Clone Agent Modal state
  const [showCloneModal, setShowCloneModal] = useState(false);
  const [showImportDialog, setShowImportDialog] = useState(false);
  const [showAgentDocs, setShowAgentDocs] = useState(false);
  const [docsTab, setDocsTab] = useState<'overview' | 'apis'>('overview');
  const [detailActiveTab, setDetailActiveTab] = useState<string | null>(null);
  const [importUrl, setImportUrl] = useState('');
  const [isLocalPublishLoading, setIsLocalPublishLoading] = useState(false);
  const [isLocalUnpublishLoading, setIsLocalUnpublishLoading] = useState(false);
  const [localPublishStates, setLocalPublishStates] = useState<
    Record<string, { shareUrl?: string; pageUrl?: string; publicAgentId?: string } | null>
  >({});

  // Get the agent store URL from environment
  const agentStoreUrl = import.meta.env.VITE_AGENT_STORE_URL || 'https://store.aglit.ai';

  // Handle pending agent import from deep link (aglit-ai://agents/{agentId})
  useEffect(() => {
    if (pendingAgentImport) {
      const { agentId } = pendingAgentImport;
      // Use configured store URL - no user ID prefix since agent IDs are UUIDs
      const importUrlValue = `${agentStoreUrl}/agents/${agentId}`;
      setImportUrl(importUrlValue);
      setShowImportDialog(true);
      setPendingAgentImport(null);
    }
  }, [pendingAgentImport, setPendingAgentImport, agentStoreUrl]);

  const serverPortHint = useMemo(() => {
    if (typeof window !== 'undefined') {
      const fromWindow = (window as any).AGLIT_SERVER_PORT;
      if (typeof fromWindow === 'string' && fromWindow.trim().length > 0) {
        return fromWindow.trim();
      }
      if (typeof fromWindow === 'number') {
        return String(fromWindow);
      }
    }
    if (typeof process !== 'undefined' && process?.env) {
      const envPort =
        (typeof process.env.SERVER_PORT === 'string' && process.env.SERVER_PORT.trim()) ||
        (typeof process.env.PORT === 'string' && process.env.PORT.trim());
      if (envPort) {
        return envPort;
      }
    }
    return '49117';
  }, []);

  const agentSchemaText = useMemo(() => AGENT_INTERFACE_REFERENCE.trim(), []);
  const agentApiBaseUrl = useMemo(() => `http://localhost:${serverPortHint}`, [serverPortHint]);
  const docTabConfig = useMemo(
    () => [
      { id: 'overview', label: t('agents.docs.tabs.overview') },
      { id: 'apis', label: t('agents.docs.tabs.apis') },
    ],
    [t]
  );
  const agentDocsOperationIds = useMemo(
    () => ({
      create: ['createAgent'],
      list: ['listAgents'],
      get: ['getAgent'],
      chat: ['executeTool'],
    }),
    []
  );

  // Publish Dialog state - using useRemoteChatPublish hook
  const publishHook = useRemoteChatPublish({ agent: current ?? null });
  const {
    subscriptionTier: publishSubscriptionTier,
    agent: publishAgent,
    isPublished: isRemoteChatPublished,
    domainStatus: publishDomainStatus,
    statusMessage: publishStatusMessage,
    progress: publishProgress,
    publishError,
    publicChatUrl,
    handlePublish: triggerPublishDialog,
    handleConfirmPublish,
    handleClosePublishDialog,
    handleCopyUrl,
    handleOpenUrl,
    copiedUrl,
    handleUnpublish,
    generatingApiKey,
    generatedApiKey,
    copiedGeneratedKey,
    generateError,
    handleGenerateApiKey,
    handleCopyGeneratedKey,
    chatPreferences,
    requireApiKey,
    authMode,
    allowedEmailPatterns,
    updatingEmailPatterns,
    updateAllowedEmailPatterns,
    handlePreferenceToggle,
    isPreferenceDisabled,
    chatConfigError,
    isPublishDialogOpen,
    confirmingPublish: isPublishConfirming,
  } = publishHook;

  const handleOpenPublishDialog = useCallback(() => {
    if (!current) {
      return;
    }
    triggerPublishDialog();
  }, [current, triggerPublishDialog]);

  const handleCloseImportDialog = useCallback(() => {
    setShowImportDialog(false);
    setImportUrl('');
  }, []);

  // Preview handler - fetches and parses agent without importing
  const handleFetchPreview = useCallback(
    async (url: string) => {
      const result = await executeTool({
        toolName: 'p1_agent',
        args: { action: 'preview', url },
        agentId: ROOT_AGENT_ID, // System tools must use root-agent
        x_aglit_ai_tool_reason: 'UI: Preview agent before import',
      });

      if (result.isError || !result.data?.success) {
        throw new Error(result.error || 'Failed to preview agent');
      }

      const data = result.data as {
        success: boolean;
        agents: ApiAgent[];
        profiles?: {
          browserProfiles: Record<string, any>;
          terminalProfiles: Record<string, any>;
          desktopAppProfiles: Record<string, any>;
        };
      };

      if (!data.agents || data.agents.length === 0) {
        throw new Error(t('agents.import.noAgentsFound'));
      }
      return {
        agents: data.agents,
        profiles: data.profiles ?? {
          browserProfiles: {},
          terminalProfiles: {},
          desktopAppProfiles: {},
        },
      };
    },
    [t]
  );

  // Import handler - actually imports the agent
  const handleImportAgent = useCallback(
    async (url: string): Promise<ApiAgent[]> => {
      const result = await executeTool({
        toolName: 'p1_agent',
        args: { action: 'import', importUrl: url },
        agentId: ROOT_AGENT_ID, // System tools must use root-agent
        x_aglit_ai_tool_reason: 'UI: Import agent from URL',
      });

      if (result.isError || !(result.data as any)?.success) {
        throw new Error(result.error || t('agents.import.failed'));
      }

      // Type assertion: the tool returns full ApiAgent objects but schema only defines minimal fields
      const data = result.data as unknown as { success: boolean; agents: ApiAgent[] };
      if (!data.agents) {
        throw new Error(t('agents.import.failed'));
      }
      return data.agents;
    },
    [t]
  );

  // Callback when import succeeds
  const handleImportSuccess = useCallback(
    async (importedAgents: ApiAgent[]) => {
      if (importedAgents.length > 0) {
        importedAgents.forEach(agent => {
          upsertAgentFromConfig(agent);
        });
        queryClient.setQueryData<ApiAgent[] | undefined>(agentKeys.lists(), oldList => {
          const existing = oldList ? [...oldList] : [];
          const byId = new Map(existing.map(agent => [agent.id, agent]));
          importedAgents.forEach(agent => {
            byId.set(agent.id, agent);
          });
          return Array.from(byId.values());
        });
        setCurrentAgent(importedAgents[0].id);
      }
      await refetchAgents();
      toast.success(
        importedAgents.length > 0
          ? t('agents.import.success', { count: importedAgents.length })
          : t('agents.import.complete')
      );
    },
    [queryClient, refetchAgents, setCurrentAgent, toast, upsertAgentFromConfig, t]
  );

  const handleOpenAgentDocs = useCallback(() => {
    setShowAgentDocs(true);
  }, []);

  const handleCloseAgentDocs = useCallback(() => {
    setShowAgentDocs(false);
  }, []);

  const handleOpenRootAgentTab = useCallback(
    (tabId: 'connectors' | 'publishing') => {
      setCurrentAgent(ROOT_AGENT_ID);
      setDetailActiveTab(tabId);
      setShowAgentDocs(false);
    },
    [setCurrentAgent]
  );

  const docsButton = useMemo(
    () => <DocsButton onClick={handleOpenAgentDocs} />,
    [handleOpenAgentDocs]
  );

  const headerPrimaryActions = useMemo(
    () => (
      <button
        type="button"
        onClick={handleCreateAgent}
        className="inline-flex items-center gap-2 rounded-lg border border-sky-400/30 bg-sky-500/20 px-4 py-2 text-sm font-semibold text-sky-100 transition hover:border-sky-400/50 hover:bg-sky-500/30 focus:outline-none focus:ring-2 focus:ring-sky-400/50"
      >
        <Plus size={16} /> Create
      </button>
    ),
    [handleCreateAgent]
  );

  const handleLocalAgentPublish = useCallback(async () => {
    if (!current) {
      toast.error(t('agents.publish.selectFirst'));
      return;
    }
    if (isSystemAgent) {
      toast.info(t('agents.publish.systemCannotPublish'));
      return;
    }
    const agentId = current.id;

    setIsLocalPublishLoading(true);
    try {
      const result = await executeTool({
        toolName: 'p1_agent',
        args: { action: 'publish', agentId },
        x_aglit_ai_tool_reason: 'UI: Publish local agent',
        agentId: ROOT_AGENT_ID, // System tools must use root-agent
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to publish agent');
      }

      const data = result.data as { shareUrl?: string; pageUrl?: string; publicAgentId?: string };
      const { shareUrl, pageUrl, publicAgentId } = data;
      toast.success(t('agents.publish.success'));
      if (agentId) {
        setLocalPublishStates(prev => ({
          ...prev,
          [agentId]: { shareUrl, pageUrl, publicAgentId },
        }));
      }
    } catch (error) {
      console.error('❌ [AgentsPage] Failed to publish agent:', error);
      const message =
        error instanceof Error
          ? error.message
          : 'Failed to publish agent archive. Please try again.';
      toast.error(message);
    } finally {
      setIsLocalPublishLoading(false);
    }
  }, [current, isSystemAgent, toast, setLocalPublishStates, t]);

  const handleLocalAgentUnpublish = useCallback(async () => {
    if (!current) {
      toast.error(t('agents.publish.unpublishSelectFirst'));
      return;
    }
    if (isSystemAgent) {
      toast.info(t('agents.publish.systemCannotUnpublish'));
      return;
    }
    const agentId = current.id;
    const publishState = localPublishStates[agentId];
    const publicAgentId = publishState?.publicAgentId;

    if (!publicAgentId) {
      toast.error(t('agents.publish.noPublishedAgent'));
      return;
    }

    setIsLocalUnpublishLoading(true);
    try {
      const result = await executeTool({
        toolName: 'p1_agent',
        args: { action: 'unpublish', agentId, publicAgentId },
        x_aglit_ai_tool_reason: 'UI: Unpublish local agent',
        agentId: ROOT_AGENT_ID, // System tools must use root-agent
      });

      if (!result.success) {
        throw new Error(result.error || 'Failed to unpublish agent');
      }

      toast.success(t('agents.publish.unpublishSuccess'));
      if (agentId) {
        setLocalPublishStates(prev => ({
          ...prev,
          [agentId]: null,
        }));
      }
    } catch (error) {
      console.error('❌ [AgentsPage] Failed to unpublish agent:', error);
      const message = error instanceof Error ? error.message : 'Failed to unpublish agent archive.';
      toast.error(message);
    } finally {
      setIsLocalUnpublishLoading(false);
    }
  }, [current, isSystemAgent, toast, setLocalPublishStates, localPublishStates, t]);

  const canPublishLocalAgent = Boolean(current && !isSystemAgent);
  const hasLocalAgentPublish = current?.id ? Boolean(localPublishStates[current.id]) : false;

  // Preferred provider cache for chat/session launches
  const preferredProviderRef = useRef<Provider>('claude');
  const preferredModelRef = useRef<string | undefined>(undefined);

  const [showLaunchChatDialog, setShowLaunchChatDialog] = useState(false);
  const [launchSessionAgentId, setLaunchSessionAgentId] = useState<string | null>(null);
  const [_launchProvider, setLaunchProvider] = useState<Provider>('claude');
  const [_launchSessionModel, setLaunchSessionModel] = useState<string | undefined>(undefined);
  const [launchSessionInitialMessage, setLaunchSessionInitialMessage] = useState('');
  const [launchSessionAutoLaunch, setLaunchSessionAutoLaunch] = useState(false);
  const [launchSessionMode, setLaunchSessionMode] = useState<ChatUIMode>('text');
  const [launchChatDialogKey, setLaunchChatDialogKey] = useState(0);
  const [launchSessionProviderArgs, _setLaunchSessionProviderArgs] = useState<string[]>([]);
  const [launchSessionTagFilter, setLaunchSessionTagFilter] = useState<string | string[] | null>(
    null
  );
  const [launchSessionWindowed, setLaunchSessionWindowed] = useState(false);
  const pendingNavigation = useSessionNavigationStore(state => state.pendingRequest);
  const consumeNavigation = useSessionNavigationStore(state => state.consumeNavigation);
  const [systemDefaultProvider, setSystemDefaultProvider] = useState<Provider>('claude');
  const [systemDefaultVisionProvider, setSystemDefaultVisionProvider] =
    useState<Provider>('gemini');

  const handleLaunchSessionClose = useCallback(() => {
    setShowLaunchChatDialog(false);
    setLaunchSessionAgentId(null);
    setLaunchSessionInitialMessage('');
    setLaunchSessionAutoLaunch(false);
    setLaunchSessionMode('text');
    setLaunchSessionTagFilter(null);
  }, []);

  const handleLaunchAutoLaunchComplete = useCallback(() => {
    setLaunchSessionAutoLaunch(false);
  }, []);

  const fetchPreferredProvider = useCallback(async (): Promise<{
    provider: Provider;
    model?: string;
  }> => {
    try {
      const {
        chatProvider: provider,
        chatModel: model,
        visionProvider,
      } = await fetchProviderSettings();
      const safeModel = model ?? undefined;

      if (preferredProviderRef.current !== provider) {
        preferredProviderRef.current = provider;
      }

      if (preferredModelRef.current !== safeModel) {
        preferredModelRef.current = safeModel;
      }

      setSystemDefaultProvider(provider);
      setSystemDefaultVisionProvider(visionProvider);

      return { provider, model: safeModel };
    } catch (error) {
      console.error('❌ [AgentsPage] Failed to resolve preferred provider:', error);
      setSystemDefaultProvider(preferredProviderRef.current);
      return {
        provider: preferredProviderRef.current,
        model: preferredModelRef.current,
      };
    }
  }, []);

  const openAgentBuilderOverlay = useCallback(
    (
      contextPayload: ReturnType<typeof resolveRootAgentContext>,
      sessionId: string | null = null
    ): boolean => {
      const electronAPI = (
        window as {
          electronAPI?: {
            avatarMode?: {
              enable: (
                agent: string,
                session: string | null,
                mode: 'text' | 'voice',
                options?: {
                  examplePhraseTagFilter?: string | string[];
                  sessionContext?: string | null;
                  skipMinimize?: boolean;
                }
              ) => Promise<{ success: boolean }>;
            };
          };
        }
      ).electronAPI;
      if (!electronAPI?.avatarMode?.enable) {
        return false;
      }
      void electronAPI.avatarMode.enable(ROOT_AGENT_ID, sessionId, 'text', {
        examplePhraseTagFilter: contextPayload.examplePhraseTagFilter ?? undefined,
        sessionContext: contextPayload.sessionContext ?? null,
        skipMinimize: true,
      });
      return true;
    },
    []
  );

  // Fetch system default provider on mount so it reflects actual user setting
  useEffect(() => {
    fetchPreferredProvider();
  }, [fetchPreferredProvider]);

  useEffect(() => {
    if (!pendingNavigation) {
      return;
    }

    const builderContext = resolveAgentBuilderContext();
    const opened = openAgentBuilderOverlay(builderContext, pendingNavigation.session?.id ?? null);
    if (!opened) {
      toast.error(t('agents.enhance.sessionFailed'));
    }
    if (pendingNavigation.agentId) {
      setCurrentAgent(pendingNavigation.agentId);
    }
    consumeNavigation();
  }, [
    consumeNavigation,
    openAgentBuilderOverlay,
    pendingNavigation,
    resolveAgentBuilderContext,
    setCurrentAgent,
    t,
    toast,
  ]);

  const handleDetailsFormChange = useCallback<AgentDetailsChangeHandler>((field, value) => {
    setDetailsFormData(prev => {
      if (field === 'chatProvider' || field === 'visionProvider') {
        const selection = (value as string) ?? 'system';
        if (selection === 'system') {
          return {
            ...prev,
            [field]: 'system',
          };
        }
        const normalized = normalizeProviderInput(selection) ?? prev[field];
        return {
          ...prev,
          [field]: normalized,
        };
      }
      return {
        ...prev,
        [field]: value as AgentDetailsFormData[AgentDetailsFormField],
      };
    });
  }, []);

  const handleDetailsSystemPromptChange = useCallback((systemPrompt: string) => {
    setDetailsFormData(prev => ({ ...prev, systemPrompt }));
  }, []);

  // Combined unsaved changes state (after all useState declarations)
  const hasAnyUnsavedChangesPlaceholder =
    hasUnsavedChanges || hasDetailsChanges || hasSecurityChanges;

  const hasAnyUnsavedChanges =
    hasAnyUnsavedChangesPlaceholder ||
    detailsSaveStatus === 'saving' ||
    securitySaveStatus === 'saving';

  // Debug: log which change flags are true
  useEffect(() => {
    if (hasAnyUnsavedChanges && isFormInitialized) {
      console.log('[AgentsPage] Unsaved changes detected:', {
        hasToolsChanges,
        hasToolContextChanges,
        hasDetailsChanges,
        hasSecurityChanges,
        isFormInitialized,
      });
      // Log detailed context comparison if that's the culprit
      if (hasToolContextChanges && agentConfig) {
        console.log('[AgentsPage] Tool context comparison:', {
          saved: agentConfig.toolIdToAgentSpecificToolContext,
          current: toolIdToAgentSpecificToolContext,
        });
      }
      if (hasSecurityChanges && agentConfig) {
        console.log('[AgentsPage] Security config comparison:', {
          saved: agentConfig.securityConfig,
          draft: securityConfigDraft,
        });
      }
    }
  }, [
    hasAnyUnsavedChanges,
    hasToolsChanges,
    hasToolContextChanges,
    hasDetailsChanges,
    hasSecurityChanges,
    isFormInitialized,
    agentConfig,
    toolIdToAgentSpecificToolContext,
    securityConfigDraft,
  ]);

  useUnsavedChangesGuard(
    'agents-page',
    hasAnyUnsavedChanges,
    'You have unsaved changes on the Agents page. Navigating away will discard them. Continue?'
  );

  useEffect(() => {
    if (!current) {
      setSecurityConfigDraft(null);
      return;
    }

    const savedConfig = normalizeSecurityConfig(agentConfig?.securityConfig);
    setSecurityConfigDraft(prev => {
      if (serializeSecurityConfig(prev) === serializeSecurityConfig(savedConfig)) {
        return prev;
      }
      return savedConfig ? { ...savedConfig } : null;
    });
  }, [agentConfig?.securityConfig, current?.id]);

  // Initialize form data when current agent changes
  React.useEffect(() => {
    const source = agentConfig ?? current;
    const sourceId = typeof source?.id === 'string' ? source.id : null;
    if (isFormInitialized && sourceId && sourceId === currentAgentId) {
      return;
    }
    if (source) {
      const chatProviderNormalized = normalizeProviderInput(
        typeof source.providerSettings?.chatProvider === 'string'
          ? source.providerSettings.chatProvider
          : undefined
      );
      const chatProviderSelection: Provider | 'system' = chatProviderNormalized ?? 'system';

      const visionProviderNormalized = normalizeProviderInput(
        typeof source.providerSettings?.visionProvider === 'string'
          ? source.providerSettings.visionProvider
          : undefined
      );
      const visionProviderSelection: Provider | 'system' = visionProviderNormalized ?? 'system';

      setDetailsFormData({
        name: typeof source.name === 'string' ? source.name : '',
        systemPrompt: typeof source.systemPrompt === 'string' ? source.systemPrompt : '',
        shortDescription:
          typeof source.shortDescription === 'string' ? source.shortDescription : '',
        picture: typeof source.picture === 'string' ? source.picture : '',
        categories: Array.isArray(source.categories) ? source.categories : [],
        startDirectory: typeof source.startDirectory === 'string' ? source.startDirectory : '',
        examplePhrases: resolvedExamplePhrases,
        introductionPhrases: Array.isArray(source.introductionPhrases)
          ? source.introductionPhrases.filter((p): p is string => typeof p === 'string')
          : [],
        fillerPhrases: Array.isArray(source.fillerPhrases)
          ? source.fillerPhrases.filter((p): p is string => typeof p === 'string')
          : [],
        wakeWords: Array.isArray(source.wakeWords)
          ? source.wakeWords.filter((p): p is string => typeof p === 'string')
          : [],
        avatarEmotions: normalizeAvatarTraitItems(source.avatarEmotions, SYSTEM_AVATAR_EMOTIONS),
        avatarActions: normalizeAvatarTraitItems(source.avatarActions, SYSTEM_AVATAR_ACTIONS),
        assets: sanitizeAgentAssets(source.assets as AgentAsset[] | undefined),
        chatProvider: chatProviderSelection,
        chatModel:
          typeof source.providerSettings?.chatModel === 'string'
            ? source.providerSettings.chatModel
            : '',
        visionProvider: visionProviderSelection,
        visionModel:
          typeof source.providerSettings?.visionModel === 'string'
            ? source.providerSettings.visionModel
            : '',
        avatarPath:
          typeof source.providerSettings?.avatarModel === 'string'
            ? source.providerSettings.avatarModel
            : '',
      });
      const nextTimeout =
        typeof source.toolTimeoutSeconds === 'number'
          ? source.toolTimeoutSeconds
          : source.toolTimeoutSeconds === null
            ? null
            : DEFAULT_TOOL_TIMEOUT_SECONDS;
      setToolTimeoutSeconds(nextTimeout);
    } else {
      setDetailsFormData(prev => ({
        ...prev,
        chatProvider: 'system',
        visionProvider: 'system',
      }));
    }
  }, [agentConfig, currentAgentId, current, resolvedExamplePhrases, isFormInitialized]);

  // Get all available tools from the tools endpoint for tool selection
  const {
    tools: allToolsRaw = [],
    loading: toolsLoading,
    error: toolsError,
    getAllTools,
  } = useAllTools();

  // Fetch tools on component mount and when agent changes
  useEffect(() => {
    getAllTools();
  }, [getAllTools, currentAgentId]);

  // Filter out system tools from the agents page - they shouldn't be configurable per agent
  const allTools = allToolsRaw.filter(tool => tool.providerId !== 'system');

  // Enhance allTools with schema data from agent's tool contexts if available
  const enhancedTools = useMemo(() => {
    if (!agentConfig?.toolIdToAgentSpecificToolContext) return allTools;

    return allTools.map(tool => {
      const toolContext = agentConfig.toolIdToAgentSpecificToolContext?.[tool.id] as
        | AgentToolContext
        | undefined;
      if (toolContext?.toolMetadata) {
        // Merge the enhanced schema data from agent's tool metadata
        return {
          ...tool,
          inputSchema: toolContext.toolMetadata.inputSchema || tool.inputSchema,
          outputSchema: toolContext.toolMetadata.outputSchema || tool.outputSchema,
          security: toolContext.toolMetadata.security || tool.security,
        };
      }
      return tool;
    });
  }, [allTools, agentConfig?.toolIdToAgentSpecificToolContext]);

  const toolsForSelection = enhancedTools;

  useWhyDidYouUpdate('AgentsPage', {
    currentAgentId,
    activeCategory,
    searchQuery,
    agentsCount: agents.length,
    filteredAgentsCount: filteredAgents.length,
    toolsLoading,
    evaluationToolsEnabled,
  });

  const selectedToolsForUI = useMemo(() => {
    const selection: Record<string, boolean> = {
      ...selected,
    };
    EVALUATION_TOOL_IDS.forEach(toolId => {
      selection[toolId] = evaluationToolsEnabled;
    });
    return selection satisfies Record<string, boolean>;
  }, [selected, evaluationToolsEnabled]);

  const activeToolIds = useMemo(() => {
    const ids = new Set<string>();
    Object.entries(selected).forEach(([toolId, isSelected]) => {
      if (isSelected) {
        ids.add(toolId);
      }
    });
    (agentConfig?.toolIds ?? []).forEach(id => {
      if (typeof id === 'string' && id.length > 0) {
        ids.add(id);
      }
    });
    return Array.from(ids);
  }, [selected, agentConfig?.toolIds]);

  // Reset refs when agent changes - this must be a separate effect to avoid
  // resetting refs when hasToolContextChanges changes
  useEffect(() => {
    if (agentConfig?.id !== prevAgentIdForRefsRef.current) {
      prevApprovalStateRef.current = null;
      prevReasonStateRef.current = null;
      prevAgentIdForRefsRef.current = agentConfig?.id ?? null;
    }
  }, [agentConfig?.id]);

  useEffect(() => {
    if (!agentConfig) {
      return;
    }

    const contexts = (agentConfig.toolIdToAgentSpecificToolContext || {}) as Partial<
      Record<string, AgentToolContext>
    >;
    const toolIds = agentConfig.toolIds || [];

    const hasAnyApprovalOverride = toolIds.some(
      toolId => contexts[toolId]?.requires_approval !== undefined
    );

    const approvalPersisted = hasAnyApprovalOverride
      ? toolIds.every(toolId => contexts[toolId]?.requires_approval !== false)
      : true;

    const toolReasonEnabled = toolIds.some(toolId => {
      const value = contexts[toolId]?.reason;
      if (typeof value === 'string') {
        return value.trim().length > 0;
      }
      return value === true;
    });

    const defaultReasonValue = (contexts.__default__ as AgentToolContext | undefined)?.reason;
    const defaultReasonState = (() => {
      if (defaultReasonValue === undefined) {
        return { required: false, explicit: false };
      }
      if (defaultReasonValue === true) {
        return { required: true, explicit: true };
      }
      if (typeof defaultReasonValue === 'string') {
        const trimmed = defaultReasonValue.trim();
        return trimmed.length > 0
          ? { required: true, explicit: true }
          : { required: false, explicit: true };
      }
      if (defaultReasonValue === false || defaultReasonValue === null) {
        return { required: false, explicit: true };
      }
      return { required: false, explicit: true };
    })();

    const reasonPersisted = toolReasonEnabled || defaultReasonState.required;
    const shouldDefaultReason =
      agentConfig.id === ROOT_AGENT_ID && !reasonPersisted && !defaultReasonState.explicit;

    if (!hasToolContextChanges) {
      setToolApprovalRequired(approvalPersisted);
      setToolReasonRequired(approvalPersisted && (reasonPersisted || shouldDefaultReason));
    }
    setMemoryEnabled(agentConfig.memoryEnabled !== false);
  }, [agentConfig, hasToolContextChanges]);

  const syncApprovalFlag = useCallback(
    (enabled: boolean) => {
      settoolIdToAgentSpecificToolContext(prev => {
        const targetIds = activeToolIds;
        if (targetIds.length === 0) {
          return prev;
        }

        let mutated = false;
        const next: Partial<Record<string, AgentToolContext>> = { ...prev };

        targetIds.forEach(toolId => {
          const existing = next[toolId] || {};
          if (enabled) {
            if (existing.requires_approval !== true) {
              next[toolId] = {
                ...existing,
                requires_approval: true,
              };
              mutated = true;
            }
          } else if (Object.prototype.hasOwnProperty.call(existing, 'requires_approval')) {
            const { requires_approval: _removed, ...rest } = existing;
            if (Object.keys(rest).length > 0) {
              next[toolId] = rest as AgentToolContext;
            } else {
              delete next[toolId];
            }
            mutated = true;
          }
        });

        return mutated ? next : prev;
      });
    },
    [activeToolIds]
  );

  const syncReasonFlag = useCallback(
    (enabled: boolean) => {
      settoolIdToAgentSpecificToolContext(prev => {
        const targetIds = activeToolIds;
        let mutated = false;
        const next: Partial<Record<string, AgentToolContext>> = { ...prev };

        if (targetIds.length > 0) {
          targetIds.forEach(toolId => {
            const existing = next[toolId] || {};
            const reasonValue = existing.reason;
            if (enabled) {
              if (reasonValue === undefined || reasonValue === false || reasonValue === null) {
                next[toolId] = {
                  ...existing,
                  reason: true,
                };
                mutated = true;
              }
            } else if (
              Object.prototype.hasOwnProperty.call(existing, 'reason') &&
              typeof reasonValue !== 'string'
            ) {
              const { reason: _removed, ...rest } = existing;
              if (Object.keys(rest).length > 0) {
                next[toolId] = rest as AgentToolContext;
              } else {
                delete next[toolId];
              }
              mutated = true;
            }
          });
        }

        const existingDefault =
          (next.__default__ as AgentToolContext | undefined) ??
          (prev.__default__ as AgentToolContext | undefined);
        if (enabled) {
          if (existingDefault?.reason !== true) {
            next.__default__ = {
              ...(existingDefault || {}),
              reason: true,
            };
            mutated = true;
          }
        } else {
          if (existingDefault?.reason !== false || !existingDefault) {
            next.__default__ = {
              ...(existingDefault || {}),
              reason: false,
            };
            mutated = true;
          }
        }

        return mutated ? next : prev;
      });
    },
    [activeToolIds]
  );

  const handleToolTimeoutChange = useCallback((value: number | null) => {
    if (value === null) {
      setToolTimeoutSeconds(null);
      return;
    }
    const clamped = Math.min(
      MAX_TOOL_TIMEOUT_SECONDS,
      Math.max(MIN_TOOL_TIMEOUT_SECONDS, Math.round(value))
    );
    setToolTimeoutSeconds(clamped);
  }, []);

  useEffect(() => {
    if (!toolApprovalRequired && toolReasonRequired) {
      setToolReasonRequired(false);
    }
  }, [toolApprovalRequired, toolReasonRequired]);

  useEffect(() => {
    if (!isFormInitialized) {
      prevApprovalStateRef.current = toolApprovalRequired;
      return;
    }

    if (prevApprovalStateRef.current === null) {
      prevApprovalStateRef.current = toolApprovalRequired;
      return;
    }

    if (prevApprovalStateRef.current === toolApprovalRequired) {
      return;
    }

    prevApprovalStateRef.current = toolApprovalRequired;
    syncApprovalFlag(toolApprovalRequired);
  }, [toolApprovalRequired, syncApprovalFlag, isFormInitialized]);

  useEffect(() => {
    if (!isFormInitialized) {
      prevReasonStateRef.current = toolReasonRequired;
      return;
    }

    if (prevReasonStateRef.current === null) {
      prevReasonStateRef.current = toolReasonRequired;
      return;
    }

    if (prevReasonStateRef.current === toolReasonRequired) {
      return;
    }

    prevReasonStateRef.current = toolReasonRequired;
    syncReasonFlag(toolApprovalRequired && toolReasonRequired);
  }, [toolReasonRequired, toolApprovalRequired, syncReasonFlag, isFormInitialized]);

  useEffect(() => {
    if (!currentAgentId) {
      detailsSeededAgentIdRef.current = null;
      setIsFormInitialized(false);
      return;
    }

    const isAgentSwitch = detailsSeededAgentIdRef.current !== currentAgentId;
    if (isAgentSwitch) {
      detailsSeededAgentIdRef.current = currentAgentId;
      setIsFormInitialized(false);
    } else if (isFormInitialized) {
      return;
    }

    if (!agentConfig || agentLoading) return;

    // Extract tool names from the agent config
    const toolIds = agentConfig.toolIds ?? [];

    // Set selected tools
    const map: Record<string, boolean> = {};
    toolIds.forEach(t => (map[t] = true));
    setSelected(map);
    const evaluationEnabled = EVALUATION_TOOL_IDS.every(toolId => toolIds.includes(toolId));
    setEvaluationToolsEnabled(evaluationEnabled);

    // Set agent-specific tool context from consolidated field
    settoolIdToAgentSpecificToolContext(
      (agentConfig.toolIdToAgentSpecificToolContext || {}) as Partial<
        Record<string, AgentToolContext>
      >
    );

    // Set memory enabled state
    setMemoryEnabled(agentConfig.memoryEnabled !== false);

    // Set tool timeout
    const timeoutFromConfig =
      agentConfig.toolTimeoutSeconds === undefined
        ? DEFAULT_TOOL_TIMEOUT_SECONDS
        : (agentConfig.toolTimeoutSeconds ?? null);
    setToolTimeoutSeconds(timeoutFromConfig);

    // Set details form data
    setDetailsFormData({
      name: agentConfig.name || '',
      systemPrompt: agentConfig.systemPrompt || '',
      shortDescription: agentConfig.shortDescription || '',
      picture: agentConfig.picture || '',
      categories: agentConfig.categories || [],
      startDirectory: agentConfig.startDirectory || '',
      examplePhrases: resolvedExamplePhrases,
      introductionPhrases: Array.isArray(agentConfig.introductionPhrases)
        ? agentConfig.introductionPhrases.filter((p): p is string => typeof p === 'string')
        : [],
      fillerPhrases: Array.isArray(agentConfig.fillerPhrases)
        ? agentConfig.fillerPhrases.filter((p): p is string => typeof p === 'string')
        : [],
      wakeWords: Array.isArray(agentConfig.wakeWords)
        ? agentConfig.wakeWords.filter((p): p is string => typeof p === 'string')
        : [],
      avatarEmotions: normalizeAvatarTraitItems(agentConfig.avatarEmotions, SYSTEM_AVATAR_EMOTIONS),
      avatarActions: normalizeAvatarTraitItems(agentConfig.avatarActions, SYSTEM_AVATAR_ACTIONS),
      assets: sanitizeAgentAssets(agentConfig.assets),
      chatProvider:
        normalizeProviderInput(
          typeof agentConfig.providerSettings?.chatProvider === 'string'
            ? agentConfig.providerSettings.chatProvider
            : undefined
        ) ?? 'system',
      chatModel:
        typeof agentConfig.providerSettings?.chatModel === 'string'
          ? agentConfig.providerSettings.chatModel
          : '',
      visionProvider:
        normalizeProviderInput(
          typeof agentConfig.providerSettings?.visionProvider === 'string'
            ? agentConfig.providerSettings.visionProvider
            : undefined
        ) ?? 'system',
      visionModel:
        typeof agentConfig.providerSettings?.visionModel === 'string'
          ? agentConfig.providerSettings.visionModel
          : '',
      avatarPath:
        typeof agentConfig.providerSettings?.avatarModel === 'string'
          ? agentConfig.providerSettings.avatarModel
          : '',
    });

    // Update the agent in the store with the loaded data
    setAgentTools(currentAgentId, normalizeToolNames(toolIds));

    // Update agent metadata if available from backend
    if (agentConfig.name) {
      renameAgent(currentAgentId, agentConfig.name);
    }
    if (agentConfig.systemPrompt) {
      setAgentDescription(currentAgentId, agentConfig.systemPrompt);
    }
    if (agentConfig.startDirectory !== undefined) {
      setAgentStartDirectory(currentAgentId, agentConfig.startDirectory);
    }

    // Mark form as initialized after all data is loaded
    // Use setTimeout to ensure state updates have been processed
    setTimeout(() => setIsFormInitialized(true), 0);
  }, [
    currentAgentId,
    agentConfig,
    agentLoading,
    enhancedTools.length,
    setAgentTools,
    renameAgent,
    setAgentDescription,
    setAgentStartDirectory,
    resolvedExamplePhrases,
    isFormInitialized,
  ]);

  const handleToggle = useCallback((name: string) => {
    setSelected(prev => {
      const nextValue = !prev[name];
      const next = { ...prev, [name]: nextValue };

      if (isEvaluationToolId(name)) {
        const shouldEnable = EVALUATION_TOOL_IDS.every(id =>
          id === name ? nextValue : Boolean(next[id])
        );
        setEvaluationToolsEnabled(shouldEnable);
      }

      return next;
    });
  }, []);

  const handleToolContextChange = useCallback(
    (toolId: string, context: Partial<AgentToolContext>) => {
      settoolIdToAgentSpecificToolContext(prev => ({
        ...prev,
        [toolId]: { ...prev[toolId], ...context },
      }));
    },
    []
  );

  const handleEvaluationToolsToggle = useCallback((enabled: boolean) => {
    setEvaluationToolsEnabled(enabled);
    setSelected(prev => {
      const next = { ...prev };
      EVALUATION_TOOL_IDS.forEach(toolId => {
        next[toolId] = enabled;
      });
      return next;
    });
  }, []);

  const handleRequireApprovalSettingChange = useCallback((value: boolean) => {
    setToolApprovalRequired(value);
    if (!value) {
      setToolReasonRequired(false);
    }
  }, []);

  const handleRequireReasonSettingChange = useCallback(
    (value: boolean) => {
      if (!toolApprovalRequired) {
        return;
      }
      setToolReasonRequired(value);
    },
    [toolApprovalRequired]
  );

  const handleSave = useCallback(async () => {
    if (!current) return;
    if (isManagedAgent) {
      toast.error(t('agents.messages.managedReadOnly'));
      return;
    }
    setSaveStatus('saving');
    const selectedToolIds = enhancedTools.filter(t => selected[t.id]).map(t => t.id);

    const namesSet = new Set<string>(selectedToolIds);

    if (evaluationToolsEnabled) {
      EVALUATION_TOOL_IDS.forEach(toolId => {
        namesSet.add(toolId);
      });
    } else {
      EVALUATION_TOOL_IDS.forEach(toolId => {
        namesSet.delete(toolId);
      });
    }

    const names = Array.from(namesSet);
    setAgentTools(current.id, selectedToolIds);

    try {
      selectedToolIds.forEach(toolId => {
        const context = toolIdToAgentSpecificToolContext[toolId];
        if (context) {
          setAgentToolContext(current.id, toolId, context);
        }
      });

      const contextToPersist: Partial<Record<string, AgentToolContext>> = {};

      selectedToolIds.forEach(toolId => {
        const context = toolIdToAgentSpecificToolContext[toolId];
        if (context) {
          contextToPersist[toolId] = {
            ...context,
          };
        }
      });

      const updatedAgent = await updateAgentTools(
        current.id,
        names,
        contextToPersist as Record<string, AgentToolContext>,
        {
          toolTimeoutSeconds,
          memoryEnabled,
        }
      );
      settoolIdToAgentSpecificToolContext(updatedAgent.toolIdToAgentSpecificToolContext || {});
      const updatedEvaluationEnabled = EVALUATION_TOOL_IDS.every(toolId =>
        (updatedAgent.toolIds || []).includes(toolId)
      );
      setEvaluationToolsEnabled(updatedEvaluationEnabled);
      const refreshedTimeout =
        typeof updatedAgent.toolTimeoutSeconds === 'number'
          ? updatedAgent.toolTimeoutSeconds
          : updatedAgent.toolTimeoutSeconds === null
            ? null
            : DEFAULT_TOOL_TIMEOUT_SECONDS;
      setMemoryEnabled(updatedAgent.memoryEnabled !== false);
      setToolTimeoutSeconds(refreshedTimeout);
      upsertAgentFromConfig(updatedAgent);
      await refetchApiAgent();
      setSaveStatus('saved');
      toast.success(t('agents.save.success'));
      setTimeout(() => setSaveStatus('idle'), 1500);
    } catch (e) {
      void e;
      setSaveStatus('idle');
    }
  }, [
    current,
    enhancedTools,
    selected,
    setAgentTools,
    toolIdToAgentSpecificToolContext,
    setAgentToolContext,
    updateAgentTools,
    settoolIdToAgentSpecificToolContext,
    refetchApiAgent,
    evaluationToolsEnabled,
    setEvaluationToolsEnabled,
    isManagedAgent,
    memoryEnabled,
    toast,
  ]);

  const handleRevert = useCallback(async () => {
    if (!current || !agentConfig) return;

    const sel: Record<string, boolean> = {};
    const toolIds = agentConfig.toolIds ?? [];
    toolIds.forEach(toolName => (sel[toolName] = true));
    setSelected(sel);

    settoolIdToAgentSpecificToolContext(
      (agentConfig.toolIdToAgentSpecificToolContext || {}) as Partial<
        Record<string, AgentToolContext>
      >
    );
    const evaluationEnabled = EVALUATION_TOOL_IDS.every(toolId => toolIds.includes(toolId));
    setEvaluationToolsEnabled(evaluationEnabled);
    const timeoutFromConfig =
      agentConfig.toolTimeoutSeconds === undefined
        ? DEFAULT_TOOL_TIMEOUT_SECONDS
        : (agentConfig.toolTimeoutSeconds ?? null);
    setToolTimeoutSeconds(timeoutFromConfig);
    setMemoryEnabled(agentConfig.memoryEnabled !== false);
    setSaveStatus('idle');
  }, [
    agentConfig,
    current,
    setSelected,
    settoolIdToAgentSpecificToolContext,
    setSaveStatus,
    setEvaluationToolsEnabled,
  ]);

  const handleDelete = async () => {
    if (!current) return;
    if (isManagedAgent) {
      toast.error(t('agents.messages.managedReadOnlyCannotDelete'));
      return;
    }
    if (tasksUsingCurrentAgent.length > 0) {
      const taskNames = tasksUsingCurrentAgent.map(task => task.name || task.id);
      const preview = taskNames.slice(0, 5).join(', ');
      const suffix =
        taskNames.length > 5
          ? t('agents.deleteBlockedByTasksSuffix', { count: taskNames.length - 5 })
          : '';
      alert(
        `${t('agents.deleteBlockedByTasks', {
          name: current.name || current.id,
          count: taskNames.length,
          preview,
          suffix,
        })} ${t('agents.deleteBlockedByTasksAction')}`
      );
      return;
    }
    if (confirm(t('agents.deleteConfirm'))) {
      try {
        await deleteAgentMutation.mutateAsync(current.id);

        // Update the Zustand store to remove the deleted agent
        useAgentStore.setState(state => ({
          agents: state.agents.filter(a => a.id !== current.id),
          currentAgentId: state.currentAgentId === current.id ? null : state.currentAgentId,
        }));
      } catch (e) {
        console.error('Failed to delete agent:', e);
      }
    }
  };

  const openToolTestModal = (tool: any) => {
    setToolTestModalState({ isOpen: true, tool });
  };

  const closeToolTestModal = () => {
    setToolTestModalState({ isOpen: false });
  };

  const handleCombinedSave = async () => {
    // Save details if there are changes
    if (hasDetailsChanges) {
      await handleDetailsSave();
    }

    // Save security settings if there are changes
    if (hasSecurityChanges) {
      await handleSecuritySave();
    }

    // Save tools if there are changes
    if (hasUnsavedChanges) {
      await handleSave();
    }
  };

  const handleCombinedRevert = async () => {
    // Revert details if there are changes
    if (hasDetailsChanges) {
      if (current) {
        setDetailsFormData({
          name: current.name || '',
          systemPrompt: current.systemPrompt || '',
          shortDescription: current.shortDescription || '',
          picture: current.picture || '',
          categories: current.categories || [],
          startDirectory: current.startDirectory || '',
          examplePhrases: current.examplePhrases || [],
          introductionPhrases: Array.isArray(current.introductionPhrases)
            ? current.introductionPhrases.filter((p): p is string => typeof p === 'string')
            : [],
          fillerPhrases: Array.isArray(current.fillerPhrases)
            ? current.fillerPhrases.filter((p): p is string => typeof p === 'string')
            : [],
          wakeWords: Array.isArray(current.wakeWords)
            ? current.wakeWords.filter((p): p is string => typeof p === 'string')
            : [],
          avatarEmotions: normalizeAvatarTraitItems(current.avatarEmotions, SYSTEM_AVATAR_EMOTIONS),
          avatarActions: normalizeAvatarTraitItems(current.avatarActions, SYSTEM_AVATAR_ACTIONS),
          assets: sanitizeAgentAssets(current.assets),
          chatProvider:
            normalizeProviderInput(
              typeof current.providerSettings?.chatProvider === 'string'
                ? current.providerSettings.chatProvider
                : undefined
            ) ?? 'system',
          chatModel:
            typeof current.providerSettings?.chatModel === 'string'
              ? current.providerSettings.chatModel
              : '',
          visionProvider:
            normalizeProviderInput(
              typeof current.providerSettings?.visionProvider === 'string'
                ? current.providerSettings.visionProvider
                : undefined
            ) ?? 'system',
          visionModel:
            typeof current.providerSettings?.visionModel === 'string'
              ? current.providerSettings.visionModel
              : '',
          avatarPath:
            typeof current.providerSettings?.avatarModel === 'string'
              ? current.providerSettings.avatarModel
              : '',
        });
      }
      setDetailsSaveStatus('idle');
    }

    if (hasSecurityChanges) {
      handleSecurityRevert();
    }

    // Revert tools if there are changes
    if (hasUnsavedChanges) {
      await handleRevert();
    }
  };

  const handleDetailsSave = useCallback(async () => {
    if (!current) return;
    if (isManagedAgent) {
      toast.error(t('agents.messages.managedReadOnly'));
      return;
    }
    setDetailsSaveStatus('saving');

    try {
      const isRootAgent = current.id === ROOT_AGENT_ID;
      const trimmedStartDirectory = detailsFormData.startDirectory.trim();
      const chatProviderSelection =
        detailsFormData.chatProvider === 'system' ? undefined : detailsFormData.chatProvider;
      const visionProviderSelection =
        detailsFormData.visionProvider === 'system' ? undefined : detailsFormData.visionProvider;
      const trimmedChatModel = detailsFormData.chatModel.trim();
      const trimmedVisionModel = detailsFormData.visionModel.trim();
      const sanitizedExamplePhrases = sanitizeExamplePhrases(detailsFormData.examplePhrases);
      const sanitizedIntroductionPhrases = (detailsFormData.introductionPhrases || [])
        .map(p => (typeof p === 'string' ? p.trim() : ''))
        .filter(Boolean);
      const sanitizedFillerPhrases = (detailsFormData.fillerPhrases || [])
        .map(p => (typeof p === 'string' ? p.trim() : ''))
        .filter(Boolean);
      const sanitizedWakeWords = (detailsFormData.wakeWords || [])
        .map(p => (typeof p === 'string' ? p.trim() : ''))
        .filter(Boolean);
      const sanitizedAvatarEmotions = normalizeAvatarTraitItems(
        detailsFormData.avatarEmotions,
        SYSTEM_AVATAR_EMOTIONS
      );
      const sanitizedAvatarActions = normalizeAvatarTraitItems(
        detailsFormData.avatarActions,
        SYSTEM_AVATAR_ACTIONS
      );
      const sanitizedAssets = sanitizeAgentAssets(detailsFormData.assets);
      const updates: ApiUpdateAgentRequest = isRootAgent
        ? {
            // Root-agent update API only accepts a restricted field set.
            examplePhrases: sanitizedExamplePhrases as ApiUpdateAgentRequest['examplePhrases'],
          }
        : {
            name: detailsFormData.name.trim() || current.name,
            systemPrompt: detailsFormData.systemPrompt,
            shortDescription: detailsFormData.shortDescription,
            picture: detailsFormData.picture,
            categories: detailsFormData.categories,
            startDirectory: trimmedStartDirectory || undefined,
            examplePhrases: sanitizedExamplePhrases as ApiUpdateAgentRequest['examplePhrases'],
            introductionPhrases: sanitizedIntroductionPhrases,
            fillerPhrases: sanitizedFillerPhrases,
            avatarEmotions: sanitizedAvatarEmotions,
            avatarActions: sanitizedAvatarActions,
            assets: sanitizedAssets as ApiUpdateAgentRequest['assets'],
            providerSettings: {
              chatProvider: chatProviderSelection,
              chatModel: trimmedChatModel || undefined,
              visionProvider: visionProviderSelection,
              visionModel: trimmedVisionModel || undefined,
            } as ApiUpdateAgentRequest['providerSettings'],
          };

      const updatedAgent = await updateAgentMutation.mutateAsync({
        agentId: current.id,
        updates,
      });

      // Sync local stores with the persisted agent
      renameAgent(current.id, updatedAgent.name || updates.name || '');
      setAgentDescription(current.id, updatedAgent.systemPrompt || updates.systemPrompt || '');
      setAgentShortDescription(
        current.id,
        updatedAgent.shortDescription || updates.shortDescription || ''
      );
      setAgentPicture(current.id, updatedAgent.picture || updates.picture || '');
      setAgentCategories(current.id, updatedAgent.categories || updates.categories || []);
      const persistedExamplePhrases = sanitizeExamplePhrases(
        updatedAgent.examplePhrases || updates.examplePhrases || []
      );
      const persistedWakeWords = Array.isArray(updatedAgent.wakeWords)
        ? updatedAgent.wakeWords.filter((p): p is string => typeof p === 'string')
        : sanitizedWakeWords;
      const persistedAvatarEmotions = normalizeAvatarTraitItems(
        updatedAgent.avatarEmotions || updates.avatarEmotions,
        SYSTEM_AVATAR_EMOTIONS
      );
      const persistedAvatarActions = normalizeAvatarTraitItems(
        updatedAgent.avatarActions || updates.avatarActions,
        SYSTEM_AVATAR_ACTIONS
      );
      const persistedAssets = sanitizeAgentAssets(updatedAgent.assets || updates.assets || []);
      setAgentExamplePhrases(current.id, persistedExamplePhrases);
      setAgentStartDirectory(current.id, updatedAgent.startDirectory ?? updates.startDirectory);
      setAgentAssets(current.id, persistedAssets);
      setAgentWakeWords(current.id, persistedWakeWords);

      const updatedChatProviderNormalized = normalizeProviderInput(
        typeof updatedAgent.providerSettings?.chatProvider === 'string'
          ? updatedAgent.providerSettings.chatProvider
          : undefined
      );

      const updatedVisionProviderNormalized = normalizeProviderInput(
        typeof updatedAgent.providerSettings?.visionProvider === 'string'
          ? updatedAgent.providerSettings.visionProvider
          : undefined
      );

      setDetailsFormData({
        name: updatedAgent.name || updates.name || '',
        systemPrompt: updatedAgent.systemPrompt || updates.systemPrompt || '',
        shortDescription: updatedAgent.shortDescription || updates.shortDescription || '',
        picture: updatedAgent.picture || updates.picture || '',
        categories: updatedAgent.categories || updates.categories || [],
        startDirectory: updatedAgent.startDirectory ?? updates.startDirectory ?? '',
        examplePhrases: persistedExamplePhrases,
        introductionPhrases: Array.isArray(updatedAgent.introductionPhrases)
          ? updatedAgent.introductionPhrases.filter((p): p is string => typeof p === 'string')
          : sanitizedIntroductionPhrases,
        fillerPhrases: Array.isArray(updatedAgent.fillerPhrases)
          ? updatedAgent.fillerPhrases.filter((p): p is string => typeof p === 'string')
          : sanitizedFillerPhrases,
        wakeWords: persistedWakeWords,
        avatarEmotions: persistedAvatarEmotions,
        avatarActions: persistedAvatarActions,
        assets: persistedAssets,
        chatProvider: updatedChatProviderNormalized ?? 'system',
        chatModel:
          typeof updatedAgent.providerSettings?.chatModel === 'string'
            ? updatedAgent.providerSettings.chatModel
            : trimmedChatModel || '',
        visionProvider: updatedVisionProviderNormalized ?? 'system',
        visionModel:
          typeof updatedAgent.providerSettings?.visionModel === 'string'
            ? updatedAgent.providerSettings.visionModel
            : '',
        avatarPath:
          typeof updatedAgent.providerSettings?.avatarModel === 'string'
            ? updatedAgent.providerSettings.avatarModel
            : '',
      });

      // Refresh cached agent data to keep derived state in sync
      await refetchApiAgent();

      setDetailsSaveStatus('saved');
      setTimeout(() => setDetailsSaveStatus('idle'), 1500);
    } catch (e) {
      console.error('Failed to save details:', e);
      setDetailsSaveStatus('idle');
    }
  }, [
    current,
    detailsFormData,
    renameAgent,
    setAgentDescription,
    setAgentShortDescription,
    setAgentPicture,
    setAgentCategories,
    setAgentExamplePhrases,
    setAgentStartDirectory,
    setAgentWakeWords,
    setAgentAssets,
    updateAgentMutation,
    refetchApiAgent,
    isManagedAgent,
    toast,
  ]);

  const handleDetailsRevert = useCallback(() => {
    if (!current || !agentConfig) return;
    setDetailsFormData({
      name: current.name || '',
      systemPrompt: agentConfig.systemPrompt || '',
      shortDescription: agentConfig.shortDescription || '',
      picture: agentConfig.picture || '',
      categories: agentConfig.categories || [],
      startDirectory: agentConfig.startDirectory || '',
      examplePhrases: resolvedExamplePhrases,
      introductionPhrases: Array.isArray(agentConfig.introductionPhrases)
        ? agentConfig.introductionPhrases.filter((p): p is string => typeof p === 'string')
        : [],
      fillerPhrases: Array.isArray(agentConfig.fillerPhrases)
        ? agentConfig.fillerPhrases.filter((p): p is string => typeof p === 'string')
        : [],
      wakeWords: Array.isArray(agentConfig.wakeWords)
        ? agentConfig.wakeWords.filter((p): p is string => typeof p === 'string')
        : [],
      avatarEmotions: normalizeAvatarTraitItems(agentConfig.avatarEmotions, SYSTEM_AVATAR_EMOTIONS),
      avatarActions: normalizeAvatarTraitItems(agentConfig.avatarActions, SYSTEM_AVATAR_ACTIONS),
      assets: sanitizeAgentAssets(agentConfig.assets),
      chatProvider:
        normalizeProviderInput(
          typeof agentConfig.providerSettings?.chatProvider === 'string'
            ? agentConfig.providerSettings.chatProvider
            : undefined
        ) ?? 'system',
      chatModel:
        typeof agentConfig.providerSettings?.chatModel === 'string'
          ? agentConfig.providerSettings.chatModel
          : '',
      visionProvider:
        normalizeProviderInput(
          typeof agentConfig.providerSettings?.visionProvider === 'string'
            ? agentConfig.providerSettings.visionProvider
            : undefined
        ) ?? 'system',
      visionModel:
        typeof agentConfig.providerSettings?.visionModel === 'string'
          ? agentConfig.providerSettings.visionModel
          : '',
      avatarPath:
        typeof agentConfig.providerSettings?.avatarModel === 'string'
          ? agentConfig.providerSettings.avatarModel
          : '',
    });
    setDetailsSaveStatus('idle');
  }, [current, agentConfig, resolvedExamplePhrases]);

  const handleSecuritySave = useCallback(async () => {
    if (!current) return;
    if (isManagedAgent) {
      toast.error(t('agents.messages.managedReadOnly'));
      return;
    }
    setSecuritySaveStatus('saving');

    try {
      const payloadConfig = securityConfigDraft ? { ...securityConfigDraft } : null;
      const updatedAgent = await updateAgentMutation.mutateAsync({
        agentId: current.id,
        updates: {
          securityConfig: payloadConfig ?? {},
        },
      });

      const persistedConfig = normalizeSecurityConfig(
        updatedAgent.securityConfig ?? payloadConfig ?? null
      );

      setSecurityConfigDraft(persistedConfig ? { ...persistedConfig } : null);
      setAgentSecurityConfig(current.id, persistedConfig ?? ({} as AgentSecurityConfig));

      await refetchApiAgent();

      setSecuritySaveStatus('saved');
      setTimeout(() => setSecuritySaveStatus('idle'), 1500);
    } catch (e) {
      console.error('Failed to save security configuration:', e);
      setSecuritySaveStatus('idle');
    }
  }, [
    current,
    refetchApiAgent,
    securityConfigDraft,
    setAgentSecurityConfig,
    setSecurityConfigDraft,
    updateAgentMutation,
    isManagedAgent,
    toast,
  ]);

  const handleSecurityRevert = useCallback(() => {
    if (!current) return;
    const savedConfig = normalizeSecurityConfig(agentConfig?.securityConfig);
    setSecurityConfigDraft(savedConfig ? { ...savedConfig } : null);
    setAgentSecurityConfig(current.id, savedConfig ?? ({} as AgentSecurityConfig));
    setSecuritySaveStatus('idle');
  }, [agentConfig?.securityConfig, current, setAgentSecurityConfig, setSecurityConfigDraft]);

  const onSecurityConfigChange = useCallback(
    (securityConfig: AgentSecurityConfig) => {
      if (!current) return;
      const normalizedConfig = normalizeSecurityConfig(securityConfig);
      setSecurityConfigDraft(normalizedConfig ? { ...normalizedConfig } : null);
      setAgentSecurityConfig(current.id, normalizedConfig ?? ({} as AgentSecurityConfig));
    },
    [current, setAgentSecurityConfig, setSecurityConfigDraft]
  );

  const handleLaunchAgent = useCallback(
    async (
      agentId: string,
      examplePhrase?: AgentExamplePhrase | string,
      mode: ChatUIMode = 'text',
      windowed = false
    ) => {
      const agent = agents.find(a => a.id === agentId);
      const agentProvider = normalizeProviderInput(agent?.providerSettings?.chatProvider);
      const agentModel =
        typeof agent?.providerSettings?.chatModel === 'string' &&
        agent.providerSettings.chatModel.trim().length > 0
          ? agent.providerSettings.chatModel.trim()
          : null;

      const phraseObject: AgentExamplePhrase | null =
        typeof examplePhrase === 'string'
          ? toExamplePhrase(examplePhrase)
          : toExamplePhrase(examplePhrase);

      const starterMessage = phraseObject?.phrase || '';
      const shouldAutoLaunch = Boolean(starterMessage);
      // Extract tags from example phrase for filtering other phrases
      const phraseTags = phraseObject?.tags ?? null;

      setLaunchSessionAgentId(agentId);
      setLaunchSessionInitialMessage(starterMessage);
      setLaunchSessionAutoLaunch(shouldAutoLaunch);
      setLaunchSessionMode(mode);
      setLaunchSessionTagFilter(phraseTags);
      setLaunchSessionWindowed(windowed);
      setLaunchChatDialogKey(prev => prev + 1);

      try {
        const { provider: preferredProvider, model } = await fetchPreferredProvider();
        const resolvedProvider = agentProvider ?? preferredProvider;
        const resolvedModel = agentModel ?? model;

        setLaunchProvider(resolvedProvider);
        setLaunchSessionModel(resolvedModel);
      } catch (error) {
        console.error('❌ [AgentsPage] Failed to open session dialog:', error);
        const fallbackProvider = agentProvider ?? preferredProviderRef.current;
        const fallbackModel = agentModel ?? preferredModelRef.current;

        setLaunchProvider(fallbackProvider);
        setLaunchSessionModel(fallbackModel);
      }

      setShowLaunchChatDialog(true);
    },
    [agents, fetchPreferredProvider]
  );

  const enableWindowedOverlay = useCallback(
    (
      agentId: string,
      mode: 'text' | 'voice',
      options?: {
        sessionId?: string | null;
        summonMessage?: string;
        examplePhraseTagFilter?: string | string[];
      }
    ): boolean => {
      const electronAPI = (
        window as {
          electronAPI?: {
            avatarMode?: {
              enable: (
                agent: string,
                session: string | null,
                launchMode: 'text' | 'voice',
                options?: {
                  skipMinimize?: boolean;
                  summonMessage?: string;
                  examplePhraseTagFilter?: string | string[];
                }
              ) => Promise<{ success: boolean }>;
            };
          };
        }
      ).electronAPI;
      if (!electronAPI?.avatarMode?.enable) {
        return false;
      }
      void electronAPI.avatarMode.enable(agentId, options?.sessionId ?? null, mode, {
        skipMinimize: true,
        summonMessage: options?.summonMessage,
        examplePhraseTagFilter: options?.examplePhraseTagFilter,
      });
      return true;
    },
    []
  );

  const handleEnhanceAgent = useCallback(
    (_userPrompt?: string) => {
      if (!current) {
        toast.error(t('agents.enhance.selectFirst'));
        return;
      }

      if (isSystemAgent || isManagedAgent) {
        toast.info(t('agents.enhance.systemCannotEnhance'));
        return;
      }

      const builderContext = resolveAgentBuilderContext();
      const opened = openAgentBuilderOverlay(builderContext, null);
      if (!opened) {
        toast.error(t('agents.enhance.sessionFailed'));
      }
    },
    [
      current,
      isSystemAgent,
      isManagedAgent,
      openAgentBuilderOverlay,
      resolveAgentBuilderContext,
      toast,
      t,
    ]
  );

  const handleTestTool = useCallback((tool: MCPTool) => {
    openToolTestModal(tool);
  }, []);

  const handleExecuteTool = useCallback(
    async (
      tool: ExecutableTool,
      parameters: Record<string, any>,
      browserProfileId?: string,
      containerProfileId?: string
    ) => {
      try {
        const agentId = current?.id || 'root-agent';
        const toolIdentifier = (tool.id || tool.name || '').trim();
        if (!toolIdentifier) {
          throw new Error(t('agents.messages.toolIdentifierMissing'));
        }

        const result = await executeTool({
          toolName: toolIdentifier as any,
          args: parameters,
          agentId,
          profiles:
            browserProfileId || containerProfileId
              ? {
                  ...(browserProfileId ? { browser: browserProfileId } : {}),
                  ...(containerProfileId ? { terminal: containerProfileId } : {}),
                }
              : undefined,
          x_aglit_ai_tool_reason: 'UI: Tool test',
        });

        return result.raw ?? result.data ?? result;
      } catch (error) {
        console.error('Tool execution failed:', error);
        throw error;
      }
    },
    [current?.id, t]
  );

  // Actions for detail panel
  const rootApiAgent = useMemo(
    () => agents.find(agent => agent.id === ROOT_AGENT_ID) ?? null,
    [agents]
  );

  const builderUpdateExamplePhrases = useMemo<AgentExamplePhrase[]>(() => {
    if (!rootApiAgent) {
      return [];
    }

    const normalized = normalizeExamplePhraseList(rootApiAgent.examplePhrases || []);
    const builderContext = resolveRootAgentContext(ROOT_AGENT_CONTEXT_IDS.agentBuilder);
    const baseFilter = builderContext.examplePhraseTagFilter ?? 'agent_builder';
    const contextExamples = filterExamplePhrasesByTags(normalized, baseFilter);
    if (contextExamples.length === 0) {
      return [];
    }

    const updateTagged = contextExamples.filter(example =>
      Array.isArray(example.tags)
        ? example.tags.some(tag => tag.trim().toLowerCase() === 'update')
        : false
    );

    const source = updateTagged.length > 0 ? updateTagged : contextExamples;

    return source.map(example =>
      example.tags && example.tags.length > 0
        ? { phrase: example.phrase, tags: [...example.tags] }
        : { phrase: example.phrase }
    );
  }, [rootApiAgent]);

  const actions: ActionConfig[] = useMemo(() => {
    if (!current) return [];

    const launchPhrases =
      resolvedExamplePhrases.length > 0
        ? resolvedExamplePhrases
        : current.isDefault
          ? DEFAULT_EXAMPLE_PHRASES
          : [];

    const enhancePhrases =
      builderUpdateExamplePhrases.length > 0 ? builderUpdateExamplePhrases : [];

    const baseActions: ActionConfig[] = [
      {
        id: 'launch-chat',
        label: 'Chat',
        variant: 'primary',
        size: 'md',
        icon: <MessageSquare size={16} />,
        onClick: () => {
          const opened = enableWindowedOverlay(current.id, 'text');
          if (!opened) {
            void handleLaunchAgent(current.id);
          }
        },
        tooltip: 'Start a chat session with this agent',
        dropdownActions: launchPhrases.map(phrase => ({
          id: `launch-chat-${phrase.phrase}`,
          label: phrase.phrase,
          onClick: () => {
            const opened = enableWindowedOverlay(current.id, 'text', {
              summonMessage: phrase.phrase,
              examplePhraseTagFilter:
                phrase.tags && phrase.tags.length > 0 ? phrase.tags : undefined,
            });
            if (!opened) {
              void handleLaunchAgent(current.id, phrase);
            }
          },
          variant: 'outline',
          size: 'sm',
        })),
      },
      {
        id: 'launch-speak',
        label: 'Speak',
        variant: 'secondary',
        size: 'md',
        icon: <VoiceBarsIcon className="h-4 w-4" />,
        onClick: () => handleLaunchAgent(current.id, undefined, 'voice'),
        tooltip: 'Start a live voice session with this agent',
      },
      {
        id: 'enhance',
        label: 'Enhance',
        variant: 'secondary',
        size: 'md',
        icon: <Sparkles size={16} />,
        onClick: () => handleEnhanceAgent(),
        disabled: isSystemAgent || isManagedAgent,
        tooltip: isManagedAgent
          ? 'Managed agents are read-only. Update them from the Workspaces page.'
          : 'Use an AI agent to help you improve this agent',
        dropdownActions: enhancePhrases.map(phrase => ({
          id: `enhance-${phrase.phrase}`,
          label: phrase.phrase,
          onClick: () => handleEnhanceAgent(phrase.phrase),
          variant: 'outline',
          size: 'sm',
        })),
      },
    ];
    return baseActions;
  }, [
    current,
    enableWindowedOverlay,
    handleLaunchAgent,
    handleEnhanceAgent,
    resolvedExamplePhrases,
    builderUpdateExamplePhrases,
    isSystemAgent,
    isManagedAgent,
    currentAgentStatus,
  ]);

  const agentQuickActions = current
    ? [
        {
          id: 'clone-agent',
          icon: <Copy size={14} />,
          onClick: () => setShowCloneModal(true),
          title: 'Clone agent',
        },
      ]
    : [];

  // Footer actions configuration
  const isAnySaving =
    saveLoading || detailsSaveStatus === 'saving' || securitySaveStatus === 'saving';

  const leftFooterActions: FooterAction[] = current
    ? [
        {
          id: 'revert',
          label: 'Revert',
          variant: 'secondary',
          onClick: handleCombinedRevert,
          disabled: !hasAnyUnsavedChanges || isAnySaving,
        },
        {
          id: 'delete',
          label: 'Delete',
          variant: 'danger',
          icon: <Trash2 size={16} />,
          onClick: handleDelete,
          disabled: isAnySaving || isSystemAgent || isManagedAgent,
          tooltip: isSystemAgent
            ? 'System agents cannot be deleted'
            : isManagedAgent
              ? 'Managed agents are read-only and cannot be deleted locally.'
              : undefined,
        },
      ]
    : [];

  const rightFooterActions: FooterAction[] = current
    ? [
        {
          id: 'save',
          label: 'Save Changes',
          variant: 'primary',
          onClick: handleCombinedSave,
          disabled: !hasAnyUnsavedChanges || isManagedAgent,
          loading: isAnySaving,
        },
      ]
    : [];

  const tabs: TabConfig[] = useMemo(
    () => [
      {
        id: 'details',
        label: 'Details',
        icon: <Settings size={16} />,
        component: DetailsTabContent,
        additionalProps: {
          item: current as any,
          readOnly: isManagedAgent,
          formData: detailsFormData,
          onFormChange: handleDetailsFormChange,
          onSave: handleDetailsSave,
          onRevert: handleDetailsRevert,
          saveStatus: detailsSaveStatus,
          onSystemPromptChange: handleDetailsSystemPromptChange,
          systemChatProvider: systemDefaultProvider,
          systemVisionProvider: systemDefaultVisionProvider,
          systemAvatarEmotions: SYSTEM_AVATAR_EMOTIONS,
          systemAvatarActions: SYSTEM_AVATAR_ACTIONS,
        },
      },
      {
        id: 'tools-and-skills',
        label: 'Tools & Skills',
        icon: <Wrench size={16} />,
        component: ToolsAndSkillsTabContent,
        additionalProps: {
          allTools: toolsForSelection,
          readOnly: isManagedAgent,
          toolsLoading,
          toolsError,
          selectedTools: selectedToolsForUI,
          toolIdToAgentSpecificToolContext,
          onToggleTool: handleToggle,
          onToolContextChange: handleToolContextChange,
          onTestTool: handleTestTool,
          onSave: handleSave,
          onRevert: handleRevert,
          saveStatus,
          availableDelegationAgents: delegationAgents,
          requireApproval: toolApprovalRequired,
          requireReason: toolReasonRequired,
          onRequireApprovalChange: handleRequireApprovalSettingChange,
          onRequireReasonChange: handleRequireReasonSettingChange,
          toolTimeoutSeconds,
          onToolTimeoutChange: handleToolTimeoutChange,
          skills: skillsCatalog,
          linkedSkillIds: linkedSkillIdsDraft,
          savedSkillIds: linkedSkillIdsSaved,
          skillsLoading: agentSkillsLoading,
          skillsSaving: agentSkillsSaving,
          skillsError: agentSkillsError,
          onToggleSkill: handleToggleLinkedSkill,
          onSaveSkills: handleSaveAgentSkills,
        },
      },
      {
        id: 'security',
        label: 'Security',
        icon: <KeyRound size={16} />,
        component: SecurityTabContent,
        additionalProps: {
          onSecurityConfigChange,
          onSecuritySave: handleSecuritySave,
          onSecurityRevert: handleSecurityRevert,
          securitySaveStatus,
          securityConfigOverride:
            securityConfigDraft ?? normalizeSecurityConfig(agentConfig?.securityConfig) ?? null,
        },
      },
      {
        id: 'memories',
        label: 'Memories',
        icon: <Brain size={16} />,
        component: MemoriesTabContent,
        additionalProps: {
          readOnly: isManagedAgent,
          memoryEnabled,
          onMemoryEnabledChange: setMemoryEnabled,
          agentMemoriesText: memoryDialogText,
          onAgentMemoriesTextChange: setMemoryDialogText,
          agentMemoriesLoading: memoryDialogLoading,
          agentMemoriesSaving: memoryDialogSaving,
          agentMemoriesUpdatedAt: memoryDialogUpdatedAt,
          agentMemoriesSize: memoryDialogSize,
          agentMemoriesByteLimit: memoryDialogByteLimit,
          onSaveAgentMemories: handleSaveMemories,
          onDeleteAgentMemories: handleDeleteMemories,
          agentMemoriesDeleting: memoryDialogDeleting,
          agentMemoriesError: memoryDialogError,
        },
      },
      {
        id: 'publishing',
        label: 'Publishing',
        icon: <Share2 size={16} />,
        component: PublishingTabContent,
        statusIndicator:
          isRemoteChatPublished || hasLocalAgentPublish || connectorsOnline
            ? renderTabOnlineIndicator()
            : undefined,
        additionalProps: {
          onOpenPublishDialog: handleOpenPublishDialog,
          onPublishLocalAgent: handleLocalAgentPublish,
          onUnpublishLocalAgent: handleLocalAgentUnpublish,
          localPublishLoading: isLocalPublishLoading,
          localUnpublishLoading: isLocalUnpublishLoading,
          canPublishLocal: canPublishLocalAgent,
          isPublicChatPublished: isRemoteChatPublished,
          publicChatUrl: publicChatUrl,
          onCopyPublicChatUrl: handleCopyUrl,
          onOpenPublicChatUrl: handleOpenUrl,
          copiedPublicChatUrl: copiedUrl,
          agentId: current?.id ?? null,
          localPublishState: current?.id ? localPublishStates[current.id] : null,
          onLaunchAgent: handleLaunchAgent,
          agent: current ?? null,
        },
      },
      {
        id: 'evaluations',
        label: 'Evaluations',
        icon: <MessageSquare size={16} />,
        component: EvaluationTabContent,
        additionalProps: {
          evaluationToolsEnabled,
          onEvaluationToolsToggle: handleEvaluationToolsToggle,
          evaluationToggleDisabled: (current?.isDefault ?? false) || isManagedAgent,
        },
      },
    ],
    [
      detailsFormData,
      isManagedAgent,
      systemDefaultProvider,
      handleDetailsFormChange,
      handleDetailsSave,
      handleDetailsRevert,
      detailsSaveStatus,
      handleDetailsSystemPromptChange,
      toolsForSelection,
      toolsLoading,
      toolsError,
      selectedToolsForUI,
      toolIdToAgentSpecificToolContext,
      handleToggle,
      handleToolContextChange,
      handleTestTool,
      handleSave,
      handleRevert,
      saveStatus,
      delegationAgents,
      evaluationToolsEnabled,
      toolTimeoutSeconds,
      handleToolTimeoutChange,
      handleEvaluationToolsToggle,
      current?.isDefault,
      current?.id,
      handleLaunchAgent,
      onSecurityConfigChange,
      handleSecuritySave,
      handleSecurityRevert,
      securitySaveStatus,
      connectorsOnline,
      renderTabOnlineIndicator,
      handleOpenPublishDialog,
      handleLocalAgentPublish,
      handleLocalAgentUnpublish,
      isLocalPublishLoading,
      isLocalUnpublishLoading,
      canPublishLocalAgent,
      hasLocalAgentPublish,
      isRemoteChatPublished,
      publicChatUrl,
      handleCopyUrl,
      handleOpenUrl,
      copiedUrl,
      localPublishStates,
      memoryEnabled,
      memoryDialogText,
      memoryDialogLoading,
      memoryDialogSaving,
      memoryDialogUpdatedAt,
      memoryDialogSize,
      memoryDialogByteLimit,
      handleSaveMemories,
      handleDeleteMemories,
      memoryDialogDeleting,
      memoryDialogError,
      skillsCatalog,
      linkedSkillIdsDraft,
      linkedSkillIdsSaved,
      agentSkillsLoading,
      agentSkillsSaving,
      agentSkillsError,
      handleToggleLinkedSkill,
      handleSaveAgentSkills,
    ]
  );

  useEffect(() => {
    if (!detailActiveTab) {
      return;
    }
    if (!tabs.some(tab => tab.id === detailActiveTab)) {
      setDetailActiveTab(null);
    }
  }, [detailActiveTab, tabs]);

  // Load agent memories when the Memories tab is active and agent changes
  useEffect(() => {
    if (detailActiveTab === 'memories' && current?.id) {
      void loadAgentMemories();
    }
  }, [detailActiveTab, current?.id, loadAgentMemories]);

  useEffect(() => {
    if (detailActiveTab === 'tools-and-skills' && current?.id) {
      void loadAgentSkills();
    }
  }, [detailActiveTab, current?.id, loadAgentSkills]);

  // Handle selecting an agent
  const handleSelectAgent = React.useCallback(
    (agentId: string) => {
      setCurrentAgent(agentId);
    },
    [setCurrentAgent]
  );

  return (
    <div className="h-full">
      <SearchListLayout selectedId={currentAgentId} onBack={() => setCurrentAgent(null)}>
        <SearchList
          items={filteredAgents}
          sections={agentSections}
          selectedId={currentAgentId}
          onSelect={handleSelectAgent}
          loading={agentsLoading}
          error={agentsErrorMessage}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder={t('agents.searchPlaceholder')}
          filters={categoryFilters}
          activeFilter={activeCategory}
          onFilterChange={filterId => setActiveCategory(filterId as AgentCategoryTab)}
          onCreateAction={handleCreateAgent}
          createButtonText={t('common.action.create')}
          headerPrimaryActions={headerPrimaryActions}
          pageTitle={t('builder.agents.title')}
          pageDescription={t('builder.agents.description')}
          titleAction={docsButton}
          emptyStateTitle={t('agents.noAgents')}
          emptyStateDescription={t('agents.createFirst')}
          noResultsTitle={t('agents.noResultsTitle')}
          noResultsDescription={t('agents.noResultsDescription')}
        />

        <DetailView
          item={current}
          tabs={tabs}
          actions={actions}
          quickActions={agentQuickActions}
          loading={agentLoading}
          title={
            currentIsStoreImported
              ? current?.name || t('agents.selectAgent')
              : stripImportedPrefix(current?.name) || t('agents.selectAgent')
          }
          subtitle={currentManagedLabel || current?.shortDescription || t('agents.chooseFromList')}
          emptyStateTitle={t('agents.agentNotFound')}
          emptyStateDescription={t('agents.selectedAgentLoadError')}
          footerLeftActions={leftFooterActions}
          footerRightActions={rightFooterActions}
          footerClassName="bg-slate-950/50"
          onBack={() => setCurrentAgent(null)}
          activeTabId={detailActiveTab || undefined}
          onActiveTabChange={tabId => setDetailActiveTab(tabId)}
        />
      </SearchListLayout>

      {/* Clone Agent Modal */}
      {showCloneModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-neutral-800 rounded-lg p-6 max-w-md w-full mx-4">
            <div className="flex items-center gap-3 mb-4">
              <Copy className="w-5 h-5 text-blue-600 dark:text-blue-400" />
              <h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
                {t('agents.clone.modalTitle')}
              </h3>
            </div>

            <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-6">
              {t('agents.clone.modalDescription', { name: current?.name ?? '' })}
            </p>

            <div className="flex gap-3 justify-end">
              <button
                onClick={() => setShowCloneModal(false)}
                className="px-4 py-2 text-sm font-medium text-neutral-700 dark:text-neutral-300 bg-neutral-100 dark:bg-neutral-700 hover:bg-neutral-200 dark:hover:bg-neutral-600 rounded-lg transition-colors"
              >
                {t('common.action.cancel')}
              </button>
              <button
                onClick={async () => {
                  if (!current) return;
                  try {
                    // Use the agent tool in clone mode
                    const result = await p1_agentTools.agent(
                      { action: 'clone', cloneFrom: current.id },
                      'Cloning agent from Agents page UI',
                      { agentId: ROOT_AGENT_ID, userInitiated: true }
                    );

                    if (!result.success) {
                      toast.error(result.error || t('agents.clone.failed'));
                      return;
                    }

                    // Parse the result to get the new agent config
                    // executeTool already extracts _meta.result into data
                    const toolResult = result.data as {
                      success?: boolean;
                      operation?: string;
                      agentId?: string;
                      config?: ApiAgent;
                    } | null;

                    if (toolResult?.config && toolResult?.agentId) {
                      // Update store and react-query cache
                      upsertAgentFromConfig(toolResult.config);
                      queryClient.setQueryData<ApiAgent[] | undefined>(
                        agentKeys.lists(),
                        oldList => {
                          const existing = oldList ? [...oldList] : [];
                          const byId = new Map(existing.map(agent => [agent.id, agent]));
                          byId.set(toolResult.agentId!, toolResult.config!);
                          return Array.from(byId.values());
                        }
                      );
                      setCurrentAgent(toolResult.agentId);
                      // Refetch to ensure sync with backend
                      void refetchAgents();
                      toast.success(t('agents.clone.success', { name: current.name }));
                    } else {
                      console.warn('Clone response missing config or agentId:', toolResult);
                      toast.error(t('agents.clone.parseFailed'));
                    }
                    setShowCloneModal(false);
                  } catch (error) {
                    console.error('Failed to clone agent:', error);
                  }
                }}
                className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors"
              >
                {t('agents.clone.modalAction')}
              </button>
            </div>
          </div>
        </div>
      )}

      {showLaunchChatDialog && launchSessionAgentId && (
        <ChatDialog
          key={launchChatDialogKey}
          isOpen={showLaunchChatDialog}
          onClose={handleLaunchSessionClose}
          agentId={launchSessionAgentId}
          initialMessage={launchSessionInitialMessage}
          autoLaunch={launchSessionAutoLaunch}
          onAutoLaunchComplete={handleLaunchAutoLaunchComplete}
          mode={launchSessionMode}
          providerArgs={launchSessionProviderArgs}
          examplePhraseTagFilter={launchSessionTagFilter}
          windowed={launchSessionWindowed}
        />
      )}

      {/* Agent Documentation Dialog */}
      {showAgentDocs && (
        <Dialog
          isOpen={showAgentDocs}
          onClose={handleCloseAgentDocs}
          maxWidth="3xl"
          headerContent={
            <div className="flex flex-col gap-4 px-4 pt-4 sm:px-6 sm:pt-6">
              <div className="flex items-center gap-3">
                <Sparkles className="h-5 w-5 text-cyan-300" />
                <div>
                  <h2 className="text-xl font-semibold text-white">
                    {t('agents.docs.header.title')}
                  </h2>
                  <p className="text-xs text-slate-400">{t('agents.docs.header.description')}</p>
                </div>
              </div>
              <div>
                <div className="flex flex-nowrap items-center gap-2 overflow-x-auto border-b border-slate-800/60 pb-3 scrollbar-thin scrollbar-thumb-slate-700/70 scrollbar-track-transparent">
                  {docTabConfig.map(tab => {
                    const isActive = docsTab === tab.id;
                    const tabId = `agent-doc-tab-${tab.id}`;
                    const panelId = `agent-doc-panel-${tab.id}`;
                    return (
                      <button
                        key={tab.id}
                        id={tabId}
                        role="tab"
                        aria-controls={panelId}
                        aria-selected={isActive}
                        type="button"
                        onClick={() => setDocsTab(tab.id as 'overview' | 'apis')}
                        className={`flex-shrink-0 rounded-t-lg border-b-2 px-4 py-2 text-sm font-semibold transition ${
                          isActive
                            ? 'border-sky-400 text-sky-100'
                            : 'border-transparent text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          }
        >
          <div className="space-y-6 text-sm leading-relaxed text-blue-50/90">
            {docsTab === 'overview' && (
              <>
                <section>
                  <h3 className="text-base font-semibold text-sky-200 mb-2">
                    {t('agents.docs.overview.whatIsAgentTitle')}
                  </h3>
                  <p>{t('agents.docs.overview.whatIsAgentDescription')}</p>
                  <p className="text-xs text-slate-400">
                    {t('agents.docs.overview.whatIsAgentHint')}
                  </p>
                </section>
                <section>
                  <h3 className="text-base font-semibold text-sky-200 mb-2">
                    {t('agents.docs.overview.whatYouCanOfferTitle')}
                  </h3>
                  <ul className="list-disc space-y-2 pl-5 text-blue-50/80">
                    <li>
                      <span className="font-semibold text-white">
                        {t('agents.docs.overview.offer.publicAndRemoteChatsLabel')}
                      </span>{' '}
                      {t('agents.docs.overview.offer.publicAndRemoteChatsDescription')}
                    </li>
                    <li>
                      <span className="font-semibold text-white">
                        {t('agents.docs.overview.offer.easySharingLabel')}
                      </span>{' '}
                      {t('agents.docs.overview.offer.easySharingDescription')}
                    </li>
                    <li>
                      <span className="font-semibold text-white">
                        {t('agents.docs.overview.offer.aggregatedMcpLabel')}
                      </span>{' '}
                      {t('agents.docs.overview.offer.aggregatedMcpDescription')}
                    </li>
                    <li>
                      <span className="font-semibold text-white">
                        {t('agents.docs.overview.offer.systemPromptsLabel')}
                      </span>{' '}
                      {t('agents.docs.overview.offer.systemPromptsDescription')}
                    </li>
                  </ul>
                </section>
                <section className="space-y-2">
                  <h3 className="text-base font-semibold text-sky-200">
                    {t('agents.docs.overview.whenToCreateTitle')}
                  </h3>
                  <p>{t('agents.docs.overview.whenToCreateDescription')}</p>
                </section>
                <section className="space-y-3">
                  <div>
                    <h3 className="text-base font-semibold text-sky-200">
                      {t('agents.docs.overview.schemaReferenceTitle')}
                    </h3>
                    <p className="mt-1">{t('agents.docs.overview.schemaReferenceDescription')}</p>
                  </div>
                  <CopyableCodeSnippet code={agentSchemaText} language="ts" className="mt-1" />
                </section>
              </>
            )}
            {docsTab === 'apis' && (
              <>
                <section className="space-y-2">
                  <h3 className="text-base font-semibold text-sky-200">
                    {t('agents.docs.apis.createAgentTitle')}
                  </h3>
                  <p>
                    {t('agents.docs.apis.createAgentDescriptionPrefix')}{' '}
                    <code className="rounded bg-slate-900/70 px-1 py-0.5 text-[11px]">
                      POST {agentApiBaseUrl}/agents
                    </code>
                    {t('agents.docs.apis.createAgentDescriptionSuffix')}
                  </p>
                  <DocsExamples
                    baseUrl={agentApiBaseUrl}
                    operationIds={agentDocsOperationIds.create}
                    exampleGroup="api"
                  />
                  <p>
                    {t('agents.docs.apis.createAgentResponsePrefix')}{' '}
                    <code className="font-mono text-[11px] text-sky-200">agentId</code>. List agents
                    {t('agents.docs.apis.createAgentResponseMiddle')}{' '}
                    <code className="font-mono text-[11px] text-sky-200">
                      curl {agentApiBaseUrl}/agents
                    </code>{' '}
                    {t('agents.docs.apis.createAgentResponseSuffix')}
                  </p>
                </section>
                <section className="space-y-2">
                  <h3 className="text-base font-semibold text-sky-200">
                    {t('agents.docs.apis.createChatsTitle')}
                  </h3>
                  <p>{t('agents.docs.apis.createChatsDescription')}</p>
                  <DocsExamples
                    baseUrl={agentApiBaseUrl}
                    operationIds={agentDocsOperationIds.chat}
                    exampleIds={['executeTool:createChat', 'executeTool:followUpChat']}
                    exampleGroup="tools"
                  />
                  <p className="text-xs text-slate-400">
                    {t('agents.docs.apis.createChatsResponsePrefix')}{' '}
                    <code className="font-mono text-[11px] text-sky-200">sessionId</code> you can
                    {t('agents.docs.apis.createChatsResponseSuffix')}
                  </p>
                </section>
                <section className="space-y-2">
                  <h3 className="text-base font-semibold text-sky-200">
                    {t('agents.docs.apis.listAgentsTitle')}
                  </h3>
                  <p>{t('agents.docs.apis.listAgentsDescription')}</p>
                  <DocsExamples
                    baseUrl={agentApiBaseUrl}
                    operationIds={agentDocsOperationIds.list}
                    exampleGroup="api"
                  />
                  <p className="text-xs text-slate-400">{t('agents.docs.apis.listAgentsHint')}</p>
                </section>
                <section className="space-y-2">
                  <h3 className="text-base font-semibold text-sky-200">
                    {t('agents.docs.apis.getAgentTitle')}
                  </h3>
                  <p>
                    {t('agents.docs.apis.getAgentDescriptionPrefix')}{' '}
                    <code className="text-sky-200">your-agent-id</code> with the target agent.
                  </p>
                  <DocsExamples
                    baseUrl={agentApiBaseUrl}
                    operationIds={agentDocsOperationIds.get}
                    exampleGroup="api"
                  />
                  <p className="text-xs text-slate-400">{t('agents.docs.apis.getAgentHint')}</p>
                </section>
                <section className="space-y-2">
                  <h3 className="text-base font-semibold text-sky-200">
                    {t('agents.docs.apis.remoteMcpTitle')}
                  </h3>
                  <p>
                    {t('agents.docs.apis.remoteMcpDescriptionPrefix')}{' '}
                    <strong>{t('agents.docs.apis.remoteMcpConnectorsLabel')}</strong>{' '}
                    {t('agents.docs.apis.remoteMcpDescriptionMiddle1')}
                    <code className="mx-1 rounded bg-slate-900/70 px-1 py-0.5 text-[11px]">
                      MCP HTTP
                    </code>{' '}
                    {t('agents.docs.apis.remoteMcpDescriptionMiddle2')}
                    <code className="mx-1 rounded bg-slate-900/70 px-1 py-0.5 text-[11px]">
                      MCP StdIO
                    </code>{' '}
                    {t('agents.docs.apis.remoteMcpDescriptionSuffix')}
                  </p>
                </section>
                <p className="text-xs text-slate-400">
                  {t('agents.docs.apis.chatCreationHintPrefix')}{' '}
                  <code className="font-mono text-[11px] text-sky-200">context</code> string to
                  <code className="mx-1 font-mono text-[11px] text-sky-200">p1_chat</code> so the
                  {t('agents.docs.apis.chatCreationHintSuffix')}
                </p>
                <section className="space-y-2">
                  <h3 className="text-base font-semibold text-sky-200">
                    {t('agents.docs.apis.publishingTitle')}
                  </h3>
                  <p>
                    {t('agents.docs.apis.publishingDescriptionPrefix')}{' '}
                    <strong>{t('agents.docs.apis.publishingLabel')}</strong>{' '}
                    {t('agents.docs.apis.publishingDescriptionMiddle')}{' '}
                    <code className="font-mono text-[11px]">
                      {t('agents.docs.apis.requireApiKeyLabel')}
                    </code>{' '}
                    {t('agents.docs.apis.publishingDescriptionSuffix')}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => handleOpenRootAgentTab('connectors')}
                      className="inline-flex items-center gap-2 rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs font-semibold text-slate-100 transition hover:border-sky-400/40 hover:text-sky-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
                    >
                      {t('agents.docs.apis.openRootAgentConnectors')}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenRootAgentTab('publishing')}
                      className="inline-flex items-center gap-2 rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs font-semibold text-slate-100 transition hover:border-sky-400/40 hover:text-sky-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
                    >
                      {t('agents.docs.apis.openRootAgentPublishing')}
                    </button>
                  </div>
                  <p className="text-xs text-slate-400">{t('agents.docs.apis.tip')}</p>
                </section>
              </>
            )}
          </div>
        </Dialog>
      )}

      {/* Import Agent Dialog */}
      <AgentImportDialog
        isOpen={showImportDialog}
        onClose={handleCloseImportDialog}
        onFetchPreview={handleFetchPreview}
        onImport={handleImportAgent}
        onImportSuccess={handleImportSuccess}
        initialUrl={importUrl}
      />

      {/* Publish Modal */}
      <PublishModal
        isOpen={isPublishDialogOpen}
        onClose={handleClosePublishDialog}
        onConfirm={handleConfirmPublish}
        confirming={isPublishConfirming}
        status={publishDomainStatus}
        statusMessage={publishStatusMessage}
        progress={publishProgress}
        errorMessage={publishError}
        agentName={publishAgent?.name?.trim() ?? null}
        isPublished={isRemoteChatPublished}
        publicChatUrl={publicChatUrl}
        onCopyUrl={handleCopyUrl}
        onOpenUrl={handleOpenUrl}
        copiedUrl={copiedUrl}
        onUnpublish={handleUnpublish}
      >
        <PublishConfiguratorDialog
          isPublished={isRemoteChatPublished}
          subscriptionTier={publishSubscriptionTier}
          generatingApiKey={generatingApiKey}
          generatedApiKey={generatedApiKey}
          copiedGeneratedKey={copiedGeneratedKey}
          generateError={generateError}
          onGenerateApiKey={handleGenerateApiKey}
          onCopyGeneratedKey={handleCopyGeneratedKey}
          chatPreferences={chatPreferences}
          requireApiKey={requireApiKey}
          authMode={authMode}
          allowedEmailPatterns={allowedEmailPatterns}
          updatingEmailPatterns={updatingEmailPatterns}
          onUpdateEmailPatterns={updateAllowedEmailPatterns}
          onTogglePreference={handlePreferenceToggle}
          isPreferenceDisabled={isPreferenceDisabled}
          chatConfigError={chatConfigError}
        />
      </PublishModal>

      {/* Tool Test Modal */}
      <ToolTestModal
        tool={toolTestModalState.tool || null}
        isOpen={toolTestModalState.isOpen}
        onClose={closeToolTestModal}
        onExecuteTool={handleExecuteTool}
        hideBrowserAndContainerProfiles={true}
      />
    </div>
  );
}
