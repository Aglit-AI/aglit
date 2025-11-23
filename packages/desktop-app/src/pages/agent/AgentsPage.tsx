/* eslint-disable max-lines */
import { usePerformanceMonitor } from '@/utils/performanceMonitor';
import { ROOT_AGENT_CONTEXT_IDS, resolveRootAgentContext } from '@/utils/rootAgentContext';
import { useWhyDidYouUpdate } from '@/utils/useWhyDidYouUpdate';

import React, { ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  AgentAsset,
  AgentConfig,
  AgentExamplePhrase,
  AgentSecurityConfig,
  AgentToolContext,
  Provider,
  SessionConversation,
  ToolName,
  normalizeProviderInput,
} from '@aglit-ai/types';
import {
  Clock,
  Copy,
  DownloadCloud,
  MessageSquare,
  Plug,
  Plus,
  Settings,
  Share2,
  Shield,
  Sparkles,
  Trash2,
  Wrench,
} from 'lucide-react';

import { Dialog } from '../../components/Dialog';
import { GradientButton } from '../../components/GradientButton';
import {
  ActionConfig,
  BaseListItem,
  DetailView,
  FilterPill,
  FooterAction,
  ListSidebar,
  TabConfig,
  TwoPaneLayout,
} from '../../components/layouts';
import { SessionDialog } from '../../components/session-viewer/session-dialog/SessionDialog';
import { EVALUATION_TOOL_IDS } from '../../constants/evaluation-tools';
import api from '../../hooks/api';
import {
  useAgents,
  useCreateAgent,
  useDeleteAgent,
  useGetAgent,
  useUpdateAgent,
  useUpdateAgentTools,
} from '../../hooks/useAgents';
import { useRemoteChatPublish } from '../../hooks/useRemoteChatPublish';
import { useToast } from '../../hooks/useToast';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { useAllTools } from '../../hooks/useUser';
import { useAgentStatusStore } from '../../stores/agentStatusStore';
import type { Agent } from '../../stores/agentStore';
import { useAgentStore } from '../../stores/agentStore';
import { useSessionNavigationStore } from '../../stores/sessionNavigationStore';
import { MCPTool } from '../../types/toolTypes';
import { generateDefaultAgentName } from '../../utils/agentName';
import {
  filterExamplePhrasesByTags,
  normalizeExamplePhrase,
  normalizeExamplePhraseList,
} from '../../utils/examplePhraseUtils';
import { fetchProviderSettings } from '../../utils/providerSettings';
import { ToolTestModal } from '../tools/ToolTestModal';
import { AgentStatusIndicator } from './components/shared/OnlineStatusIndicator';
import { PublishConfiguratorDialog } from './components/shared/PublishConfiguratorDialog';
import { PublishModal } from './components/shared/PublishModal';
import { AgentEvaluation } from './components/tabs/AgentEvaluationTab';
import { ConnectorsTab } from './components/tabs/ConnectorsTab';
import { DetailsTab } from './components/tabs/DetailsTab';
import { PublishingTab } from './components/tabs/PublishingTab';
import { SecurityTab } from './components/tabs/SecurityTab';
import { ToolsTab } from './components/tabs/ToolsTab';
import { VersionsTab } from './components/tabs/VersionsTab';

type AgentCategoryTab =
  | 'all'
  | 'Default'
  | 'Development'
  | 'Research'
  | 'Productivity'
  | 'System'
  | 'Uncategorized';

const ROOT_AGENT_ID = 'root-agent';

const normalizeToolNames = (toolIds?: readonly string[]): ToolName[] =>
  (toolIds ?? []).map(id => id as ToolName);

const DEFAULT_EXAMPLE_PHRASES: AgentExamplePhrase[] = [
  { phrase: 'Help me analyze this data', tags: ['create'] },
  { phrase: 'Create a summary of recent changes', tags: ['create'] },
  { phrase: 'What should I focus on today?', tags: ['create'] },
];

const isEvaluationToolId = (toolId: string): toolId is (typeof EVALUATION_TOOL_IDS)[number] =>
  (EVALUATION_TOOL_IDS as readonly string[]).includes(toolId);

const toExamplePhrase = (input?: string | AgentExamplePhrase | null): AgentExamplePhrase | null =>
  normalizeExamplePhrase(input);

const normalizeExamplePhrases = (
  phrases?: Array<string | AgentExamplePhrase> | AgentExamplePhrase[] | null
): AgentExamplePhrase[] =>
  normalizeExamplePhraseList(
    (phrases as Array<string | AgentExamplePhrase | null | undefined> | null) ?? null
  );

const sanitizeExamplePhrases = (
  phrases: Array<string | AgentExamplePhrase>
): AgentExamplePhrase[] => normalizeExamplePhraseList(phrases);

const sanitizeAgentAssets = (assets: AgentAsset[] | undefined | null): AgentAsset[] => {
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

const serializeSecurityConfig = (config: AgentSecurityConfig | null | undefined) => {
  if (!config) {
    return 'null';
  }

  const normalized = { ...config } as Record<string, unknown>;
  Object.keys(normalized).forEach(key => {
    if (normalized[key] === undefined) {
      delete normalized[key];
    }
  });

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
    if (normalized[key] === undefined) {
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
  assets: AgentAsset[];
  provider: Provider | 'system';
  model: string;
};

type AgentDetailsFormField = keyof AgentDetailsFormData;
type AgentDetailsFormValue = string | string[] | AgentExamplePhrase[] | AgentAsset[];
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
  systemProvider: Provider;
}

const DetailsTabContent = ({
  item,
  formData,
  onFormChange,
  onSave,
  onRevert,
  saveStatus,
  onSystemPromptChange,
  systemProvider,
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
    systemProvider={systemProvider}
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

interface SecurityTabContentProps {
  item: Agent;
  onSecurityConfigChange: (config: AgentSecurityConfig) => void;
  onSave: () => void;
  onRevert: () => void;
  saveStatus: 'idle' | 'saving' | 'saved';
  securityConfigOverride?: AgentSecurityConfig | null;
}

const SecurityTabContent = ({
  item,
  onSecurityConfigChange,
  onSave,
  onRevert,
  saveStatus,
  securityConfigOverride,
}: SecurityTabContentProps) => (
  <SecurityTab
    item={item}
    onSecurityConfigChange={onSecurityConfigChange}
    onSave={onSave}
    onRevert={onRevert}
    saveStatus={saveStatus}
    securityConfigOverride={securityConfigOverride}
  />
);

const VersionsTabContent = ({ item }: { item: Agent }) => <VersionsTab item={item} />;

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

const shouldHideAgent = (agent: Agent | AgentConfig | undefined | null): boolean => {
  // No filtering - show all agents
  return false;
};

const MAX_TOOL_TIMEOUT_SECONDS = 1800;

interface ConnectorsTabContentProps {
  item: Agent;
  onLaunchAgent: (agentId: string, message?: string) => void;
}

const ConnectorsTabContent = ({ item, onLaunchAgent }: ConnectorsTabContentProps) => (
  <ConnectorsTab item={item as any} onLaunchAgent={onLaunchAgent} />
);

interface PublishingTabContentProps {
  onOpenPublishDialog: () => void;
  onPublishLocalAgent: () => void;
  onUnpublishLocalAgent: () => void;
  localPublishLoading: boolean;
  localUnpublishLoading: boolean;
  canPublishLocal: boolean;
  isPublicChatPublished?: boolean;
  publicChatUrl?: string;
  onCopyPublicChatUrl: () => void;
  onOpenPublicChatUrl: () => void;
  copiedPublicChatUrl: boolean;
  agentId?: string | null;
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
  agentId,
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
    agentId={agentId}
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
  const toast = useToast();
  usePerformanceMonitor('AgentsPage');
  const {
    agents,
    currentAgentId,
    upsertAgentFromConfig,
    createAgent,
    renameAgent,
    setCurrentAgent,
    setAgentTools,
    setAgentToolContext,
  } = useAgentStore();

  // Agent category tab state
  const [activeCategory, setActiveCategory] = useState<AgentCategoryTab>('all');

  // Search state
  const [searchQuery, setSearchQuery] = useState('');

  // Agent data fetching and creation
  const {
    data: backendAgents,
    isLoading: agentsLoading,
    error: agentsError,
    refetch: refetchAgents,
  } = useAgents();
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

  const filteredBackendAgents: AgentConfig[] = useMemo(
    () => (backendAgents || []).filter(agent => !shouldHideAgent(agent)),
    [backendAgents]
  );

  // Evaluation data state

  // Get additional methods from the store
  const setAgentDescription = useAgentStore(state => state.setAgentDescription);
  const setAgentShortDescription = useAgentStore(state => state.setAgentShortDescription);
  const setAgentPicture = useAgentStore(state => state.setAgentPicture);
  const setAgentCategories = useAgentStore(state => state.setAgentCategories);
  const setAgentExamplePhrases = useAgentStore(state => state.setAgentExamplePhrases);
  const setAgentStartDirectory = useAgentStore(state => state.setAgentStartDirectory);
  const setAgentSecurityConfig = useAgentStore(state => state.setAgentSecurityConfig);
  const setAgentRemoteAccess = useAgentStore(state => state.setAgentRemoteAccess);
  const setAgentAssets = useAgentStore(state => state.setAgentAssets);

  // Count agents by category
  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {};

    const agentsToCount = filteredBackendAgents;
    agentsToCount.forEach(agent => {
      const category = agent.categories?.[0] || 'Uncategorized';
      counts[category] = (counts[category] || 0) + 1;
    });

    return counts;
  }, [filteredBackendAgents]);

  // Define agent category filters with counts (FilterPill format)
  const categoryFilters: FilterPill[] = useMemo(() => {
    const allCount = filteredBackendAgents.length;
    const categories = Object.keys(categoryCounts).sort((a, b) => {
      // Sort: Default first, then alphabetical
      const order = ['Default'];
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
    const mapped = filteredBackendAgents.map(agent => {
      const { tags: _unusedTags, toolIds, ...rest } = agent;
      const categoryTags = (agent.categories || [])
        .filter(category => category !== 'Default') // Don't show Default as a badge
        .map(category => ({
          id: category,
          name: category,
          color: undefined,
        }));

      return {
        ...rest,
        toolIds: normalizeToolNames(toolIds),
        description: agent.shortDescription || agent.systemPrompt || 'No description available',
        createdAt: agent.createdAt || new Date().toISOString(),
        isActive: (agent.remoteMcpEnabled || agent.remotePublicChatEnabled) ?? false,
        tags: categoryTags,
      } as AgentListItem;
    });
    if (import.meta.env.DEV) {
      const duration = performance.now() - start;
      console.debug(
        `[AgentsPage] transformedAgents computed in ${duration.toFixed(2)}ms (count: ${mapped.length})`
      );
    }
    return mapped;
  }, [filteredBackendAgents]);

  const delegationAgents = useMemo(
    () =>
      filteredBackendAgents.map(agent => ({
        id: agent.id,
        name: agent.name || agent.id,
      })),
    [filteredBackendAgents]
  );

  // Group agents by category
  const groupedAgents = useMemo(() => {
    const groups: Record<string, AgentListItem[]> = {};

    transformedAgents.forEach(agent => {
      const category = agent.categories?.[0] || 'Uncategorized';
      if (!groups[category]) {
        groups[category] = [];
      }
      groups[category].push(agent);
    });

    // Sort categories: prioritize Default first, then alphabetical
    const categoryOrder = ['Default'];
    const sortedCategories = Object.keys(groups).sort((a, b) => {
      const aIndex = categoryOrder.indexOf(a);
      const bIndex = categoryOrder.indexOf(b);
      if (aIndex !== -1 && bIndex !== -1) return aIndex - bIndex;
      if (aIndex !== -1) return -1;
      if (bIndex !== -1) return 1;
      return a.localeCompare(b);
    });

    return { groups, sortedCategories };
  }, [transformedAgents]);

  // Filter agents based on active category and search query
  const filteredAgents = useMemo((): AgentListItem[] => {
    const start = performance.now();
    const agentsToFilter = transformedAgents;

    // For "all" category, include all agents, otherwise filter by category
    let filtered =
      activeCategory === 'all'
        ? agentsToFilter
        : agentsToFilter.filter(agent => {
            const agentCategory = agent.categories?.[0] || 'Uncategorized';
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
        if (agent.categories?.some(category => category.toLowerCase().includes(query))) return true;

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
      const category = agent.categories?.[0] || 'Uncategorized';
      if (!groups[category]) {
        groups[category] = [];
      }
      groups[category].push(agent);
    });

    // Sort categories: prioritize Default first, then alphabetical
    const categoryOrder = ['Default'];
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
  const hasFullTabAccess = true;

  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [evaluationToolsEnabled, setEvaluationToolsEnabled] = useState<boolean>(false);
  const current: AgentConfig | null =
    filteredBackendAgents.find(agent => agent.id === currentAgentId) ?? null;

  useEffect(() => {
    if (!filteredBackendAgents.length) {
      return;
    }
    if (!current) {
      const fallback = filteredBackendAgents[0];
      if (fallback && fallback.id !== currentAgentId) {
        setCurrentAgent(fallback.id);
      }
    }
  }, [filteredBackendAgents, current, currentAgentId, setCurrentAgent]);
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
    } catch (error) {
      console.warn('⚠️ [AgentsPage] Failed to serialize agent context for session init:', error);
      return null;
    }
  }, [current]);
  const applyAgentBuilderSessionContext = useCallback(() => {
    const session = resolveRootAgentContext(
      ROOT_AGENT_CONTEXT_IDS.agentBuilder,
      agentSessionContext
    );
    setEnhanceSessionContext(session.sessionContext);
    setEnhanceExampleTagFilter(session.examplePhraseTagFilter ?? null);
    return session.defaultInitialMessage ?? '';
  }, [agentSessionContext]);
  const isSystemAgent = current?.categories?.includes('System') ?? false;
  const currentAgentStatus = useAgentStatusStore(state =>
    currentAgentId ? state.getAgentStatus(currentAgentId) : null
  );
  const remoteAccessEnabled =
    currentAgentStatus?.remoteMcpEnabled || currentAgentStatus?.remotePublicChatEnabled || false;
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

    window.addEventListener('builder:agents-updated', handleAgentsUpdated);
    return () => {
      window.removeEventListener('builder:agents-updated', handleAgentsUpdated);
    };
  }, [refetchAgents]);
  const [toolIdToAgentSpecificToolContext, settoolIdToAgentSpecificToolContext] = useState<
    Partial<Record<string, AgentToolContext>>
  >({});
  const [toolApprovalRequired, setToolApprovalRequired] = useState<boolean>(true);
  const [toolReasonRequired, setToolReasonRequired] = useState<boolean>(false);
  const [toolTimeoutSeconds, setToolTimeoutSeconds] = useState<number | null>(
    DEFAULT_TOOL_TIMEOUT_SECONDS
  );
  const prevApprovalStateRef = useRef<boolean | null>(null);
  const prevReasonStateRef = useRef<boolean | null>(null);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [isExportingDefaults, setIsExportingDefaults] = useState(false);
  const [isImportingDefaults, setIsImportingDefaults] = useState(false);
  const defaultsFileInputRef = useRef<HTMLInputElement | null>(null);
  const isDefaultsActionBusy = isExportingDefaults || isImportingDefaults;
  const isDevEnvironment = import.meta.env.DEV;

  // Derived state for save-related variables
  const saveLoading = saveStatus === 'saving';

  const { updateAgentTools } = useUpdateAgentTools();
  const {
    data: agentConfig,
    isLoading: agentLoading,
    refetch: refetchAgentConfig,
  } = useGetAgent(currentAgentId || '');

  const [securitySaveStatus, setSecuritySaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [securityConfigDraft, setSecurityConfigDraft] = useState<AgentSecurityConfig | null>(null);

  // Check if tools selection has changed from saved state
  const hasToolsChanges = useMemo(() => {
    if (!agentConfig) return false;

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

    return toolsChanged || evaluationToggleChanged || timeoutChanged;
  }, [selected, agentConfig, evaluationToolsEnabled, toolTimeoutSeconds]);

  // Check if tool contexts have changed
  const hasToolContextChanges = useMemo(() => {
    if (!agentConfig) return false;
    const savedContexts = agentConfig.toolIdToAgentSpecificToolContext || {};
    const currentContexts = toolIdToAgentSpecificToolContext;

    // Check if contexts are different
    return JSON.stringify(savedContexts) !== JSON.stringify(currentContexts);
  }, [toolIdToAgentSpecificToolContext, agentConfig]);

  const hasUnsavedChanges = hasToolsChanges || hasToolContextChanges;

  const hasSecurityChanges = useMemo(() => {
    const persistedConfig = normalizeSecurityConfig(agentConfig?.securityConfig);
    return (
      serializeSecurityConfig(securityConfigDraft) !== serializeSecurityConfig(persistedConfig)
    );
  }, [agentConfig?.securityConfig, securityConfigDraft]);

  // Settings modal state
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [editingName, setEditingName] = useState('');
  const [toolTestModalState, setToolTestModalState] = useState<{ isOpen: boolean; tool?: any }>({
    isOpen: false,
  });

  // Clone Agent Modal state
  const [showCloneModal, setShowCloneModal] = useState(false);
  const [showImportDialog, setShowImportDialog] = useState(false);
  const [importUrl, setImportUrl] = useState('');
  const [isImportingAgent, setIsImportingAgent] = useState(false);
  const [isLocalPublishLoading, setIsLocalPublishLoading] = useState(false);
  const [isLocalUnpublishLoading, setIsLocalUnpublishLoading] = useState(false);
  const [localPublishStates, setLocalPublishStates] = useState<Record<string, boolean>>({});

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

  const handleOpenImportDialog = useCallback(() => {
    setShowImportDialog(true);
  }, []);

  const handleCloseImportDialog = useCallback(() => {
    setShowImportDialog(false);
    setImportUrl('');
  }, []);

  const handleImportSubmit = useCallback(async () => {
    const downloadUrl = importUrl.trim();
    if (!downloadUrl) {
      toast.error('Provide a download URL to import.');
      return;
    }

    let normalizedUrl: string | null = null;
    try {
      const parsed = new URL(downloadUrl);
      if (parsed.protocol !== 'https:') {
        throw new Error('Only https:// links are supported.');
      }

      if (parsed.hostname !== 'app.aglit.ai') {
        throw new Error('Only app.aglit.ai download links are allowed.');
      }

      const pathSegments = parsed.pathname.replace(/\/+$/, '').split('/').filter(Boolean);
      if (
        pathSegments.length !== 4 ||
        pathSegments[0] !== 'users' ||
        pathSegments[2] !== 'agents' ||
        !pathSegments[1] ||
        !pathSegments[3]
      ) {
        throw new Error(
          'Download URL must match https://app.aglit.ai/users/<user-id>/agents/<agent-id>.'
        );
      }

      normalizedUrl = `https://app.aglit.ai/users/${pathSegments[1]}/agents/${pathSegments[3]}`;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Invalid download URL. Please check the format.';
      toast.error(message);
      return;
    }

    setIsImportingAgent(true);
    try {
      const response = await api.call<{ success: boolean; agents?: AgentConfig[] }>({
        method: 'POST',
        path: '/agents/import',
        body: { url: normalizedUrl },
      });

      await refetchAgents();
      const importedAgents = response?.agents ?? [];
      if (importedAgents.length > 0) {
        setCurrentAgent(importedAgents[0].id);
      }

      toast.success(
        importedAgents.length > 0
          ? `Imported ${importedAgents.length} agent${importedAgents.length === 1 ? '' : 's'}.`
          : 'Import complete.'
      );
      handleCloseImportDialog();
    } catch (error) {
      console.error('❌ [AgentsPage] Failed to import agent:', error);
      const message =
        error instanceof Error ? error.message : 'Failed to import agent. Please try again.';
      toast.error(message);
    } finally {
      setIsImportingAgent(false);
    }
  }, [handleCloseImportDialog, importUrl, refetchAgents, setCurrentAgent, toast]);
  const sidebarPrimaryActions = useMemo(
    () => (
      <div className="flex items-center gap-2">
        <GradientButton variant="primary-light" size="sm" onClick={handleCreateAgent}>
          <Plus size={14} />
          Create
        </GradientButton>
        <GradientButton variant="secondary" size="sm" onClick={handleOpenImportDialog}>
          <DownloadCloud size={14} />
          Import
        </GradientButton>
      </div>
    ),
    [handleCreateAgent, handleOpenImportDialog]
  );

  const handleLocalAgentPublish = useCallback(async () => {
    if (!current) {
      toast.error('Select an agent to publish first.');
      return;
    }
    if (isSystemAgent) {
      toast.info('System agents cannot be published.');
      return;
    }
    const agentId = current.id;

    setIsLocalPublishLoading(true);
    try {
      const response = await api.call<{ success: boolean; shareUrl?: string; userId?: string }>({
        method: 'POST',
        path: `/agents/${current.id}/publish/local`,
      });

      const shareUrl = response?.shareUrl ?? null;
      toast.success(
        shareUrl
          ? `Agent published. Share this download link:\n${shareUrl}`
          : 'Agent published for download.'
      );
      if (agentId) {
        setLocalPublishStates(prev => ({
          ...prev,
          [agentId]: true,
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
  }, [current, isSystemAgent, toast, setLocalPublishStates]);

  const handleLocalAgentUnpublish = useCallback(async () => {
    if (!current) {
      toast.error('Select an agent to unpublish first.');
      return;
    }
    if (isSystemAgent) {
      toast.info('System agents cannot be unpublished.');
      return;
    }
    const agentId = current.id;

    setIsLocalUnpublishLoading(true);
    try {
      await api.call({
        method: 'DELETE',
        path: `/agents/${current.id}/publish/local`,
      });
      toast.success('Agent unpublished.');
      if (agentId) {
        setLocalPublishStates(prev => ({
          ...prev,
          [agentId]: false,
        }));
      }
    } catch (error) {
      console.error('❌ [AgentsPage] Failed to unpublish agent:', error);
      const message = error instanceof Error ? error.message : 'Failed to unpublish agent archive.';
      toast.error(message);
    } finally {
      setIsLocalUnpublishLoading(false);
    }
  }, [current, isSystemAgent, toast, setLocalPublishStates]);

  const canPublishLocalAgent = Boolean(current && !isSystemAgent);
  const hasLocalAgentPublish = current?.id ? Boolean(localPublishStates[current.id]) : false;

  // Enhance session state
  const [showEnhanceSessionDialog, setShowEnhanceSessionDialog] = useState(false);
  const [enhanceProvider, setEnhanceProvider] = useState<Provider>('claude');
  const [enhanceSessionModel, setEnhanceSessionModel] = useState<string | null>(null);
  const [enhanceSessionContext, setEnhanceSessionContext] = useState<string | null>(null);
  const [enhanceExampleTagFilter, setEnhanceExampleTagFilter] = useState<string | string[] | null>(
    null
  );
  const [enhanceSessionInitialMessage, setEnhanceSessionInitialMessage] = useState('');
  const [enhanceSessionAutoLaunch, setEnhanceSessionAutoLaunch] = useState(false);
  const preferredProviderRef = useRef<Provider>('claude');
  const preferredModelRef = useRef<string | null>(null);
  const [enhanceSessionInitialSession, setEnhanceSessionInitialSession] =
    useState<SessionConversation | null>(null);

  const [showLaunchSessionDialog, setShowLaunchSessionDialog] = useState(false);
  const [launchSessionAgentId, setLaunchSessionAgentId] = useState<string | null>(null);
  const [launchProvider, setLaunchProvider] = useState<Provider>('claude');
  const [launchSessionModel, setLaunchSessionModel] = useState<string | null>(null);
  const [launchSessionInitialMessage, setLaunchSessionInitialMessage] = useState('');
  const [launchSessionAutoLaunch, setLaunchSessionAutoLaunch] = useState(false);
  const [launchSessionDialogKey, setLaunchSessionDialogKey] = useState(0);
  const [launchSessionProviderArgs, setLaunchSessionProviderArgs] = useState<string[]>([]);
  const pendingNavigation = useSessionNavigationStore(state => state.pendingRequest);
  const consumeNavigation = useSessionNavigationStore(state => state.consumeNavigation);
  const [systemDefaultProvider, setSystemDefaultProvider] = useState<Provider>('claude');

  // Memoized callbacks for SessionDialog to prevent unnecessary re-renders
  const handleEnhanceSessionClose = useCallback(() => {
    setEnhanceSessionAutoLaunch(false);
    setShowEnhanceSessionDialog(false);
    setEnhanceSessionInitialSession(null);
    setEnhanceSessionInitialMessage('');
    setEnhanceSessionContext(null);
    setEnhanceExampleTagFilter(null);
  }, []);

  const handleEnhanceAutoLaunchComplete = useCallback(() => {
    setEnhanceSessionAutoLaunch(false);
  }, []);

  const handleLaunchSessionClose = useCallback(() => {
    setShowLaunchSessionDialog(false);
    setLaunchSessionAgentId(null);
    setLaunchSessionInitialMessage('');
    setLaunchSessionAutoLaunch(false);
  }, []);

  const handleLaunchAutoLaunchComplete = useCallback(() => {
    setLaunchSessionAutoLaunch(false);
  }, []);

  const fetchPreferredProvider = useCallback(async (): Promise<{
    provider: Provider;
    model: string | null;
  }> => {
    try {
      const { provider, model } = await fetchProviderSettings();

      if (preferredProviderRef.current !== provider) {
        preferredProviderRef.current = provider;
        setEnhanceProvider(provider);
      }

      if (preferredModelRef.current !== model) {
        preferredModelRef.current = model;
        setEnhanceSessionModel(model);
      }

      setSystemDefaultProvider(provider);

      return { provider, model };
    } catch (error) {
      console.error('❌ [AgentsPage] Failed to resolve preferred provider:', error);
      setSystemDefaultProvider(preferredProviderRef.current);
      return {
        provider: preferredProviderRef.current,
        model: preferredModelRef.current,
      };
    }
  }, []);

  useEffect(() => {
    if (!pendingNavigation) {
      return;
    }

    const defaultMessage = applyAgentBuilderSessionContext();
    setEnhanceProvider(pendingNavigation.provider);
    preferredProviderRef.current = pendingNavigation.provider;
    setEnhanceSessionModel(preferredModelRef.current);
    setEnhanceSessionInitialSession(pendingNavigation.session);
    setEnhanceSessionInitialMessage(defaultMessage);
    setEnhanceSessionAutoLaunch(false);
    setShowEnhanceSessionDialog(true);
    if (pendingNavigation.agentId) {
      setCurrentAgent(pendingNavigation.agentId);
    }
    consumeNavigation();
  }, [applyAgentBuilderSessionContext, consumeNavigation, pendingNavigation, setCurrentAgent]);

  // Details tab state
  const [detailsSaveStatus, setDetailsSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [detailsFormData, setDetailsFormData] = useState<AgentDetailsFormData>({
    name: '',
    systemPrompt: '',
    shortDescription: '',
    picture: '',
    categories: [] as string[],
    startDirectory: '',
    examplePhrases: [] as AgentExamplePhrase[],
    assets: [] as AgentAsset[],
    provider: 'system',
    model: '',
  });

  const handleDetailsFormChange = useCallback<AgentDetailsChangeHandler>((field, value) => {
    setDetailsFormData(prev => {
      if (field === 'provider') {
        const selection = (value as string) ?? 'system';
        if (selection === 'system') {
          return {
            ...prev,
            provider: 'system',
          };
        }
        const normalized = normalizeProviderInput(selection) ?? prev.provider;
        return {
          ...prev,
          provider: normalized,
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

  // Check if details form has changes (after all useState declarations)
  const detailsComparisonSource = agentConfig ?? current;

  const hasDetailsChanges = useMemo(() => {
    if (!detailsComparisonSource) return false;

    const sanitizedCurrentExamplePhrases = sanitizeExamplePhrases(
      detailsFormData.examplePhrases || []
    );
    const sanitizedSavedExamplePhrases = sanitizeExamplePhrases(
      detailsComparisonSource.examplePhrases || []
    );
    const sanitizedResolvedExamplePhrases = sanitizeExamplePhrases(resolvedExamplePhrases || []);
    const sanitizedCurrentAssets = sanitizeAgentAssets(detailsFormData.assets);
    const sanitizedSavedAssets = sanitizeAgentAssets(detailsComparisonSource.assets);

    const currentSnapshot = {
      name: detailsFormData.name || '',
      systemPrompt: detailsFormData.systemPrompt || '',
      shortDescription: detailsFormData.shortDescription || '',
      picture: detailsFormData.picture || '',
      categories: [...(detailsFormData.categories || [])],
      startDirectory: detailsFormData.startDirectory.trim(),
      examplePhrases: sanitizedCurrentExamplePhrases,
      assets: sanitizedCurrentAssets,
    };

    const savedSnapshot = {
      name: detailsComparisonSource.name || '',
      systemPrompt: detailsComparisonSource.systemPrompt || '',
      shortDescription: detailsComparisonSource.shortDescription || '',
      picture: detailsComparisonSource.picture || '',
      categories: [...(detailsComparisonSource.categories || [])],
      startDirectory: detailsComparisonSource.startDirectory
        ? detailsComparisonSource.startDirectory.trim()
        : '',
      examplePhrases: sanitizedSavedExamplePhrases,
      assets: sanitizedSavedAssets,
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
  }, [detailsComparisonSource, detailsFormData, resolvedExamplePhrases]);

  // Combined unsaved changes state (after all useState declarations)
  const hasAnyUnsavedChangesPlaceholder =
    hasUnsavedChanges || hasDetailsChanges || hasSecurityChanges;

  const hasAnyUnsavedChanges =
    hasAnyUnsavedChangesPlaceholder ||
    detailsSaveStatus === 'saving' ||
    securitySaveStatus === 'saving';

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
    if (source) {
      const normalized = normalizeProviderInput(
        typeof source.provider === 'string' ? source.provider : undefined
      );
      const providerSelection: Provider | 'system' = normalized ?? 'system';

      setDetailsFormData({
        name: source.name || '',
        systemPrompt: source.systemPrompt || '',
        shortDescription: source.shortDescription || '',
        picture: source.picture || '',
        categories: source.categories || [],
        startDirectory: source.startDirectory || '',
        examplePhrases: resolvedExamplePhrases,
        assets: sanitizeAgentAssets(source.assets),
        provider: providerSelection,
        model: typeof source.model === 'string' ? source.model : '',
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
        provider: 'system',
      }));
    }
  }, [
    agentConfig,
    currentAgentId,
    filteredBackendAgents,
    current,
    resolvedExamplePhrases,
    systemDefaultProvider,
  ]);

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
      const toolContext = agentConfig.toolIdToAgentSpecificToolContext?.[tool.id as ToolName];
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

  useEffect(() => {
    prevApprovalStateRef.current = null;
    prevReasonStateRef.current = null;

    if (!agentConfig) {
      return;
    }

    const contexts = agentConfig.toolIdToAgentSpecificToolContext || {};
    const toolIds = agentConfig.toolIds || [];

    const hasAnyApprovalOverride = toolIds.some(
      toolId => contexts[toolId]?.x_aglit_ai_requires_approval !== undefined
    );

    const approvalPersisted = hasAnyApprovalOverride
      ? toolIds.every(toolId => contexts[toolId]?.x_aglit_ai_requires_approval !== false)
      : true;

    const reasonPersisted = toolIds.some(toolId => {
      const value = contexts[toolId]?.x_aglit_ai_tool_reason;
      if (typeof value === 'string') {
        return value.trim().length > 0;
      }
      return value === true;
    });

    if (!hasToolContextChanges) {
      setToolApprovalRequired(approvalPersisted);
      setToolReasonRequired(approvalPersisted && reasonPersisted);
    }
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
            if (existing.x_aglit_ai_requires_approval !== true) {
              next[toolId] = {
                ...existing,
                x_aglit_ai_requires_approval: true,
              };
              mutated = true;
            }
          } else if (
            Object.prototype.hasOwnProperty.call(existing, 'x_aglit_ai_requires_approval')
          ) {
            const { x_aglit_ai_requires_approval: _removed, ...rest } = existing;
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
        if (targetIds.length === 0) {
          return prev;
        }

        let mutated = false;
        const next: Partial<Record<string, AgentToolContext>> = { ...prev };

        targetIds.forEach(toolId => {
          const existing = next[toolId] || {};
          if (enabled) {
            if (
              existing.x_aglit_ai_tool_reason === undefined ||
              existing.x_aglit_ai_tool_reason === false ||
              existing.x_aglit_ai_tool_reason === null
            ) {
              next[toolId] = {
                ...existing,
                x_aglit_ai_tool_reason: true,
              };
              mutated = true;
            }
          } else if (Object.prototype.hasOwnProperty.call(existing, 'x_aglit_ai_tool_reason')) {
            const { x_aglit_ai_tool_reason: _removed, ...rest } = existing;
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
    if (prevApprovalStateRef.current === null) {
      prevApprovalStateRef.current = toolApprovalRequired;
      return;
    }

    if (prevApprovalStateRef.current === toolApprovalRequired) {
      return;
    }

    prevApprovalStateRef.current = toolApprovalRequired;
    syncApprovalFlag(toolApprovalRequired);
  }, [toolApprovalRequired, syncApprovalFlag]);

  useEffect(() => {
    if (prevReasonStateRef.current === null) {
      prevReasonStateRef.current = toolReasonRequired;
      return;
    }

    if (prevReasonStateRef.current === toolReasonRequired) {
      return;
    }

    prevReasonStateRef.current = toolReasonRequired;
    syncReasonFlag(toolApprovalRequired && toolReasonRequired);
  }, [toolReasonRequired, toolApprovalRequired, syncReasonFlag]);

  useEffect(() => {
    if (!agentConfig || agentLoading || !currentAgentId) return;

    // Extract tool names from the agent config
    const toolIds = agentConfig.toolIds ?? [];

    // Set selected tools
    const map: Record<string, boolean> = {};
    toolIds.forEach(t => (map[t] = true));
    setSelected(map);
    const evaluationEnabled = EVALUATION_TOOL_IDS.every(toolId => toolIds.includes(toolId));
    setEvaluationToolsEnabled(evaluationEnabled);

    // Set agent-specific tool context from consolidated field
    settoolIdToAgentSpecificToolContext(agentConfig.toolIdToAgentSpecificToolContext || {});

    // Set details form data
    setDetailsFormData({
      name: agentConfig.name || '',
      systemPrompt: agentConfig.systemPrompt || '',
      shortDescription: agentConfig.shortDescription || '',
      picture: agentConfig.picture || '',
      categories: agentConfig.categories || [],
      startDirectory: agentConfig.startDirectory || '',
      examplePhrases: resolvedExamplePhrases,
      assets: sanitizeAgentAssets(agentConfig.assets),
      provider:
        normalizeProviderInput(
          typeof agentConfig.provider === 'string' ? agentConfig.provider : undefined
        ) ?? 'system',
      model: typeof agentConfig.model === 'string' ? agentConfig.model : '',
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
    setSaveStatus('saving');
    const selectedToolIds = enhancedTools.filter(t => selected[t.id]).map(t => t.id as ToolName);

    const namesSet = new Set<ToolName>(selectedToolIds);

    if (evaluationToolsEnabled) {
      EVALUATION_TOOL_IDS.forEach(toolId => {
        namesSet.add(toolId as ToolName);
      });
    } else {
      EVALUATION_TOOL_IDS.forEach(toolId => {
        namesSet.delete(toolId as ToolName);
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

      const contextToPersist: Partial<Record<ToolName, AgentToolContext>> = {};

      selectedToolIds.forEach(toolId => {
        const context = toolIdToAgentSpecificToolContext[toolId];
        if (context) {
          contextToPersist[toolId] = {
            ...context,
          };
        }
      });

      const updatedAgent = await updateAgentTools(current.id, names, contextToPersist, {
        toolTimeoutSeconds,
      });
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
      setToolTimeoutSeconds(refreshedTimeout);
      upsertAgentFromConfig(updatedAgent);
      await refetchAgentConfig();
      setSaveStatus('saved');
      toast.success('Agent saved successfully');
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
    refetchAgentConfig,
    evaluationToolsEnabled,
    setEvaluationToolsEnabled,
  ]);

  const handleRevert = useCallback(async () => {
    if (!current || !agentConfig) return;

    const sel: Record<string, boolean> = {};
    agentConfig.toolIds.forEach(toolName => (sel[toolName] = true));
    setSelected(sel);

    settoolIdToAgentSpecificToolContext(agentConfig.toolIdToAgentSpecificToolContext || {});
    const evaluationEnabled = EVALUATION_TOOL_IDS.every(toolId =>
      agentConfig.toolIds.includes(toolId)
    );
    setEvaluationToolsEnabled(evaluationEnabled);
    const timeoutFromConfig =
      agentConfig.toolTimeoutSeconds === undefined
        ? DEFAULT_TOOL_TIMEOUT_SECONDS
        : (agentConfig.toolTimeoutSeconds ?? null);
    setToolTimeoutSeconds(timeoutFromConfig);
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
    if (confirm('Are you sure you want to delete this agent? This action cannot be undone.')) {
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
          assets: sanitizeAgentAssets(current.assets),
          provider:
            normalizeProviderInput(
              typeof current.provider === 'string' ? current.provider : undefined
            ) ?? 'system',
          model: typeof current.model === 'string' ? current.model : '',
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
    setDetailsSaveStatus('saving');

    try {
      const trimmedStartDirectory = detailsFormData.startDirectory.trim();
      const providerSelection =
        detailsFormData.provider === 'system' ? undefined : detailsFormData.provider;
      const trimmedModel = detailsFormData.model.trim();
      const sanitizedExamplePhrases = sanitizeExamplePhrases(detailsFormData.examplePhrases);
      const sanitizedAssets = sanitizeAgentAssets(detailsFormData.assets);
      const updates = {
        name: detailsFormData.name.trim() || current.name,
        systemPrompt: detailsFormData.systemPrompt,
        shortDescription: detailsFormData.shortDescription,
        picture: detailsFormData.picture,
        categories: detailsFormData.categories,
        startDirectory: trimmedStartDirectory || undefined,
        examplePhrases: sanitizedExamplePhrases,
        assets: sanitizedAssets,
        provider: providerSelection,
        model: trimmedModel || undefined,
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
      setAgentPicture(current.id, updatedAgent.picture || updates.picture);
      setAgentCategories(current.id, updatedAgent.categories || updates.categories || []);
      const persistedExamplePhrases = sanitizeExamplePhrases(
        updatedAgent.examplePhrases || updates.examplePhrases || []
      );
      const persistedAssets = sanitizeAgentAssets(updatedAgent.assets || updates.assets || []);
      setAgentExamplePhrases(current.id, persistedExamplePhrases);
      setAgentStartDirectory(current.id, updatedAgent.startDirectory ?? updates.startDirectory);
      setAgentAssets(current.id, persistedAssets);

      const updatedProviderNormalized = normalizeProviderInput(updatedAgent.provider ?? undefined);

      setDetailsFormData({
        name: updatedAgent.name || updates.name || '',
        systemPrompt: updatedAgent.systemPrompt || updates.systemPrompt || '',
        shortDescription: updatedAgent.shortDescription || updates.shortDescription || '',
        picture: updatedAgent.picture || updates.picture || '',
        categories: updatedAgent.categories || updates.categories || [],
        startDirectory: updatedAgent.startDirectory ?? updates.startDirectory ?? '',
        examplePhrases: persistedExamplePhrases,
        assets: persistedAssets,
        provider: updatedProviderNormalized ?? 'system',
        model: updatedAgent.model || trimmedModel || '',
      });

      // Refresh cached agent data to keep derived state in sync
      await refetchAgentConfig();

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
    setAgentAssets,
    updateAgentMutation,
    refetchAgentConfig,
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
      assets: sanitizeAgentAssets(agentConfig.assets),
      provider:
        normalizeProviderInput(
          typeof agentConfig.provider === 'string' ? agentConfig.provider : undefined
        ) ?? 'system',
      model: typeof agentConfig.model === 'string' ? agentConfig.model : '',
    });
    setDetailsSaveStatus('idle');
  }, [current, agentConfig, resolvedExamplePhrases]);

  const handleSecuritySave = useCallback(async () => {
    if (!current) return;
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

      await refetchAgentConfig();

      setSecuritySaveStatus('saved');
      setTimeout(() => setSecuritySaveStatus('idle'), 1500);
    } catch (e) {
      console.error('Failed to save security configuration:', e);
      setSecuritySaveStatus('idle');
    }
  }, [
    current,
    refetchAgentConfig,
    securityConfigDraft,
    setAgentSecurityConfig,
    setSecurityConfigDraft,
    updateAgentMutation,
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

  const handleRenameAgent = async () => {
    if (!current || !editingName.trim()) return;
    try {
      // Update backend first using the unified API call pattern
      await api.call({
        method: 'PUT',
        path: '/agents/:agentId',
        params: { agentId: current.id },
        body: { name: editingName.trim() },
      });
      // Update local store
      renameAgent(current.id, editingName.trim());
      setShowSettingsModal(false);
    } catch (e) {
      console.error('Failed to rename agent:', e);
    }
  };

  const handleDeleteAgent = async () => {
    if (!current) return;
    if (confirm('Are you sure you want to delete this agent? This action cannot be undone.')) {
      try {
        await deleteAgentMutation.mutateAsync(current.id);
        setShowSettingsModal(false);

        // Update the Zustand store to remove the deleted agent
        useAgentStore.setState(state => ({
          agents: state.agents.filter(a => a.id !== current.id),
          currentAgentId: state.currentAgentId === current.id ? null : state.currentAgentId,
        }));
      } catch (e) {
        console.warn('Delete agent failed', e);
      }
    }
  };

  const handleLaunchAgent = useCallback(
    async (agentId: string, examplePhrase?: AgentExamplePhrase | string) => {
      const agent = agents.find(a => a.id === agentId);
      const agentProvider = normalizeProviderInput(agent?.provider);
      const agentModel =
        typeof agent?.model === 'string' && agent.model.trim().length > 0
          ? agent.model.trim()
          : null;

      const phraseObject: AgentExamplePhrase | null =
        typeof examplePhrase === 'string'
          ? toExamplePhrase(examplePhrase)
          : toExamplePhrase(examplePhrase);

      const starterMessage = phraseObject?.phrase || '';
      const shouldAutoLaunch = Boolean(starterMessage);

      setLaunchSessionAgentId(agentId);
      setLaunchSessionInitialMessage(starterMessage);
      setLaunchSessionAutoLaunch(shouldAutoLaunch);
      setLaunchSessionDialogKey(prev => prev + 1);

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

      setShowLaunchSessionDialog(true);
    },
    [agents, fetchPreferredProvider]
  );

  const handleEnhanceAgent = useCallback(
    async (_userPrompt?: string) => {
      if (!current) {
        toast.error('Select an agent to enhance first.');
        return;
      }

      if (isSystemAgent) {
        toast.info('System agents cannot be enhanced.');
        return;
      }

      try {
        setEnhanceSessionAutoLaunch(false);
        const defaultMessage = applyAgentBuilderSessionContext();
        const { provider, model } = await fetchPreferredProvider();

        setEnhanceSessionInitialSession(null);
        setEnhanceSessionInitialMessage(defaultMessage);
        setEnhanceProvider(provider);
        setEnhanceSessionModel(model);
        setShowEnhanceSessionDialog(true);
      } catch (error) {
        console.error('Failed to prepare agent enhancement session:', error);
        setEnhanceProvider(preferredProviderRef.current);
        setEnhanceSessionModel(preferredModelRef.current);
        applyAgentBuilderSessionContext();
        toast.error('Unable to start enhancement session. Please try again.');
      }
    },
    [applyAgentBuilderSessionContext, current, fetchPreferredProvider, isSystemAgent, toast]
  );

  const handleExportDefaults = useCallback(async () => {
    setIsExportingDefaults(true);
    try {
      const response = await api.call<Response>({
        method: 'GET',
        path: '/agents/default-sync',
        rawResponse: true,
      });

      if (!(response instanceof Response)) {
        throw new Error('Unexpected response type');
      }

      if (!response.ok) {
        const text = await response.text();
        throw new Error(text || 'Failed to generate defaults package');
      }

      const blob = await response.blob();
      const disposition = response.headers.get('content-disposition') || '';
      const filenameMatch = disposition.match(/filename\*?=(?:UTF-8'')?("?)([^";]+)\1/i);
      let filename = `aglit-defaults-${new Date().toISOString().replace(/[:.]/g, '-')}.zip`;
      if (filenameMatch) {
        try {
          filename = decodeURIComponent(filenameMatch[2]);
        } catch {
          filename = filenameMatch[2];
        }
      }

      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
      toast.success('Exported defaults package.');
    } catch (error) {
      console.error('❌ [AgentsPage] Failed to export defaults:', error);
      const message =
        error instanceof Error && error.message ? error.message : 'Failed to export defaults.';
      toast.error(message);
    } finally {
      setIsExportingDefaults(false);
    }
  }, [toast]);

  const handleImportDefaultsClick = useCallback(() => {
    defaultsFileInputRef.current?.click();
  }, []);

  const handleDefaultsFileChange = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (!file) {
        return;
      }
      setIsImportingDefaults(true);
      try {
        const formData = new FormData();
        formData.append('defaults', file);
        await api.call({
          method: 'POST',
          path: '/agents/default-sync',
          body: formData,
          isFormData: true,
        });
        toast.success('Imported defaults package.');
        void refetchAgents();
      } catch (error) {
        console.error('❌ [AgentsPage] Failed to import defaults:', error);
        const message =
          error instanceof Error && error.message ? error.message : 'Failed to import defaults.';
        toast.error(message);
      } finally {
        setIsImportingDefaults(false);
        if (event.target) {
          event.target.value = '';
        }
      }
    },
    [refetchAgents, toast]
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
        const agentId = current?.id || 'default';
        const toolIdentifier = (tool.id || tool.name || '').trim();
        if (!toolIdentifier) {
          throw new Error('Tool identifier is missing.');
        }

        const body: any = {
          params: {
            name: toolIdentifier,
            arguments: parameters,
          },
        };

        // Add profile information if provided
        if (browserProfileId || containerProfileId) {
          body.profiles = {};
          if (browserProfileId) body.profiles.browser = browserProfileId;
          if (containerProfileId) body.profiles.terminal = containerProfileId;
        }

        const result = await api.call({
          method: 'POST',
          path: `/agents/${agentId}/tools/execute`,
          body,
        });

        return result;
      } catch (error) {
        console.error('Tool execution failed:', error);
        throw error;
      }
    },
    [current?.id]
  );

  // Actions for detail panel
  const rootAgentConfig = useMemo(
    () => agents.find(agent => agent.id === ROOT_AGENT_ID) ?? null,
    [agents]
  );

  const builderUpdateExamplePhrases = useMemo<AgentExamplePhrase[]>(() => {
    if (!rootAgentConfig) {
      return [];
    }

    const normalized = normalizeExamplePhraseList(rootAgentConfig.examplePhrases || []);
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
  }, [rootAgentConfig]);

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

    const isPublished = currentAgentStatus?.remotePublicChatEnabled;

    const baseActions: ActionConfig[] = [
      {
        id: 'launch',
        label: 'Launch',
        variant: 'primary',
        size: 'md',
        icon: <Sparkles size={16} />,
        onClick: () => handleLaunchAgent(current.id, launchPhrases[0]),
        tooltip: 'Start a new session with this agent',
        dropdownActions: launchPhrases.map(phrase => ({
          id: `launch-${phrase.phrase}`,
          label: phrase.phrase,
          onClick: () => handleLaunchAgent(current.id, phrase),
          variant: 'outline',
          size: 'sm',
        })),
      },
      {
        id: 'enhance',
        label: 'Enhance',
        variant: 'secondary',
        size: 'md',
        icon: <Sparkles size={16} />,
        onClick: () => handleEnhanceAgent(),
        disabled: isSystemAgent,
        tooltip: 'Use an AI agent to help you improve this agent',
        dropdownActions: enhancePhrases.map(phrase => ({
          id: `enhance-${phrase.phrase}`,
          label: phrase.phrase,
          onClick: () => handleEnhanceAgent(phrase.phrase),
          variant: 'outline',
          size: 'sm',
        })),
      },
    ];
    if (isDevEnvironment) {
      baseActions.push({
        id: 'manage-defaults',
        label: current.isDefault ? 'Update Default' : 'Create Default',
        variant: 'secondary',
        size: 'md',
        icon: <Copy size={16} />,
        onClick: handleExportDefaults,
        loading: isDefaultsActionBusy,
        dropdownActions: [
          {
            id: 'export-defaults',
            label: 'Export defaults zip',
            onClick: handleExportDefaults,
          },
          {
            id: 'import-defaults',
            label: 'Import defaults zip',
            onClick: handleImportDefaultsClick,
          },
        ],
      });
    }
    return baseActions;
  }, [
    current,
    handleLaunchAgent,
    handleEnhanceAgent,
    resolvedExamplePhrases,
    builderUpdateExamplePhrases,
    isSystemAgent,
    currentAgentStatus,
    handleExportDefaults,
    handleImportDefaultsClick,
    isDefaultsActionBusy,
    isDevEnvironment,
  ]);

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
          disabled: !hasAnyUnsavedChanges || isAnySaving || isSystemAgent,
          tooltip: isSystemAgent ? 'System agents cannot be changed' : undefined,
        },
        {
          id: 'delete',
          label: 'Delete',
          variant: 'danger',
          icon: <Trash2 size={16} />,
          onClick: handleDelete,
          disabled: isAnySaving || isSystemAgent,
          tooltip: isSystemAgent ? 'System agents cannot be deleted' : undefined,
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
          disabled: !hasAnyUnsavedChanges || isSystemAgent,
          loading: isAnySaving,
          tooltip: isSystemAgent ? 'System agents cannot be changed' : undefined,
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
          formData: detailsFormData,
          onFormChange: handleDetailsFormChange,
          onSave: handleDetailsSave,
          onRevert: handleDetailsRevert,
          saveStatus: detailsSaveStatus,
          onSystemPromptChange: handleDetailsSystemPromptChange,
          systemProvider: systemDefaultProvider,
        },
      },
      {
        id: 'tools',
        label: 'Tools',
        icon: <Wrench size={16} />,
        component: ToolsTabContent,
        additionalProps: {
          allTools: toolsForSelection,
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
        },
      },
      {
        id: 'connectors',
        label: 'Connectors',
        icon: <Plug size={16} />,
        component: ConnectorsTabContent,
        statusIndicator: connectorsOnline ? renderTabOnlineIndicator() : undefined,
        additionalProps: {
          onLaunchAgent: handleLaunchAgent,
        },
      },
      {
        id: 'publishing',
        label: 'Publishing',
        icon: <Share2 size={16} />,
        component: PublishingTabContent,
        statusIndicator:
          isRemoteChatPublished || hasLocalAgentPublish ? renderTabOnlineIndicator() : undefined,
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
        },
      },
      {
        id: 'security',
        label: 'Security',
        icon: <Shield size={16} />,
        component: SecurityTabContent,
        additionalProps: {
          onSecurityConfigChange,
          onSave: handleSecuritySave,
          onRevert: handleSecurityRevert,
          saveStatus: securitySaveStatus,
          securityConfigOverride:
            securityConfigDraft ?? normalizeSecurityConfig(agentConfig?.securityConfig) ?? null,
        },
      },
      {
        id: 'versions',
        label: 'Versions',
        icon: <Clock size={16} />,
        component: VersionsTabContent,
      },
      {
        id: 'evaluations',
        label: 'Evaluations',
        icon: <MessageSquare size={16} />,
        component: EvaluationTabContent,
        additionalProps: {
          evaluationToolsEnabled,
          onEvaluationToolsToggle: handleEvaluationToolsToggle,
          evaluationToggleDisabled: current?.isDefault ?? false,
        },
      },
    ],
    [
      detailsFormData,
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
    ]
  );

  // Custom render function for agent list items
  const renderAgentItem = React.useCallback(
    (agent: AgentListItem, isSelected: boolean, onClick: () => void) => (
      <div
        key={agent.id}
        className={`px-4 py-3 rounded-xl text-sm transition-all duration-300 cursor-pointer ${
          isSelected
            ? 'sidebar-selected text-white shadow-lg'
            : 'glass-light border border-primary-200/30 hover:bg-primary-50/80 dark:hover:bg-primary-900/20 text-neutral-700 dark:text-neutral-300'
        }`}
        onClick={onClick}
      >
        <div className="flex flex-col gap-2">
          <div className="flex items-start justify-between gap-2">
            <div className={`font-medium truncate ${isSelected ? 'text-white' : ''}`}>
              {agent.name}
            </div>
            <div className="flex-shrink-0">
              <AgentStatusIndicator agentId={agent.id} size="sm" />
            </div>
          </div>
          <div
            className={`text-xs leading-relaxed line-clamp-2 ${
              isSelected ? 'text-white/80' : 'text-neutral-500 dark:text-neutral-400'
            }`}
          >
            {agent.description}
          </div>
          {agent.tags && agent.tags.length > 0 && (
            <div className="flex items-center gap-1 overflow-hidden flex-nowrap">
              {agent.tags.slice(0, 2).map(tag => (
                <span
                  key={tag.id}
                  className={`text-xs px-2 py-0.5 rounded-full whitespace-nowrap ${
                    isSelected
                      ? 'bg-white/20 text-white'
                      : 'bg-neutral-200 dark:bg-neutral-700 text-neutral-600 dark:text-neutral-300'
                  }`}
                >
                  {tag.name}
                </span>
              ))}
              {agent.tags.length > 2 && (
                <span
                  className={`text-xs px-2 py-0.5 rounded-full whitespace-nowrap ${
                    isSelected ? 'bg-white/20 text-white' : 'bg-slate-900/50 text-slate-100'
                  }`}
                >
                  +{agent.tags.length - 2}
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    ),
    []
  );

  return (
    <div className="h-full">
      <input
        ref={defaultsFileInputRef}
        type="file"
        accept=".zip"
        className="hidden"
        onChange={handleDefaultsFileChange}
      />
      <TwoPaneLayout>
        <ListSidebar
          title="Agents"
          description="Create and manage AI agents with custom tools and configurations"
          items={filteredAgents}
          sections={agentSections}
          selectedId={currentAgentId}
          onSelect={agentId => setCurrentAgent(agentId)}
          loading={agentsLoading}
          error={agentsErrorMessage}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder="Search agents..."
          filters={categoryFilters}
          activeFilter={activeCategory}
          onFilterChange={filterId => setActiveCategory(filterId as AgentCategoryTab)}
          onCreateAction={handleCreateAgent}
          createButtonText="Create"
          headerPrimaryActions={sidebarPrimaryActions}
          renderItem={renderAgentItem}
          emptyStateTitle="No agents yet"
          emptyStateDescription="Create your first agent to get started"
          noResultsTitle="No agents match your search"
          noResultsDescription="Try adjusting your search or filters."
        />

        {/* Detail panel with footer */}
        <DetailView
          item={current}
          tabs={tabs}
          actions={actions}
          loading={agentLoading}
          title={current?.name || 'Agent'}
          subtitle={current?.shortDescription || 'AI Agent Configuration'}
          subtitleClassName="text-sm text-neutral-600 dark:text-neutral-300 leading-relaxed line-clamp-2"
          quickActions={
            current
              ? [
                  {
                    id: 'clone',
                    icon: <Copy size={14} />,
                    onClick: () => setShowCloneModal(true),
                    title: 'Clone agent',
                  },
                ]
              : []
          }
          emptyStateTitle="Select an agent"
          emptyStateDescription="Choose an agent from the list to view its details and configuration"
          footerLeftActions={leftFooterActions}
          footerRightActions={rightFooterActions}
          footerClassName="bg-white dark:bg-neutral-800"
        />
      </TwoPaneLayout>

      {/* Clone Agent Modal */}
      {showCloneModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-neutral-800 rounded-lg p-6 max-w-md w-full mx-4">
            <div className="flex items-center gap-3 mb-4">
              <Copy className="w-5 h-5 text-blue-600 dark:text-blue-400" />
              <h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
                Clone Agent
              </h3>
            </div>

            <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-6">
              Create a copy of "{current?.name}" with all its configurations, tools, and settings.
            </p>

            <div className="flex gap-3 justify-end">
              <button
                onClick={() => setShowCloneModal(false)}
                className="px-4 py-2 text-sm font-medium text-neutral-700 dark:text-neutral-300 bg-neutral-100 dark:bg-neutral-700 hover:bg-neutral-200 dark:hover:bg-neutral-600 rounded-lg transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={async () => {
                  if (!current) return;
                  try {
                    const newAgent = await createAgentMutation.mutateAsync({
                      name: `${current.name || 'Agent'} (Copy)`,
                      systemPrompt: current.systemPrompt || '',
                      toolIds: (current.toolIds as string[]) || [],
                      shortDescription: (current as any).shortDescription || '',
                      categories: current.categories || [],
                      securityConfig:
                        securityConfigDraft ??
                        normalizeSecurityConfig(agentConfig?.securityConfig) ??
                        normalizeSecurityConfig(
                          current.securityConfig as AgentSecurityConfig | null | undefined
                        ) ??
                        {},
                      examplePhrases: current.examplePhrases || [],
                    });
                    upsertAgentFromConfig(newAgent);
                    setCurrentAgent(newAgent.id);
                    setShowCloneModal(false);
                  } catch (error) {
                    console.error('Failed to clone agent:', error);
                  }
                }}
                className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors"
              >
                Clone Agent
              </button>
            </div>
          </div>
        </div>
      )}

      {showLaunchSessionDialog && launchSessionAgentId && (
        <SessionDialog
          key={launchSessionDialogKey}
          isOpen={showLaunchSessionDialog}
          onClose={handleLaunchSessionClose}
          agentId={launchSessionAgentId}
          provider={launchProvider}
          defaultModel={launchSessionModel}
          initialMessage={launchSessionInitialMessage}
          autoLaunch={launchSessionAutoLaunch}
          onAutoLaunchComplete={handleLaunchAutoLaunchComplete}
          providerArgs={launchSessionProviderArgs}
        />
      )}

      {showEnhanceSessionDialog && (
        <SessionDialog
          isOpen={showEnhanceSessionDialog}
          onClose={handleEnhanceSessionClose}
          agentId={ROOT_AGENT_ID}
          provider={enhanceProvider}
          defaultModel={enhanceSessionModel}
          initialMessage={enhanceSessionInitialMessage}
          autoLaunch={enhanceSessionAutoLaunch}
          onAutoLaunchComplete={handleEnhanceAutoLaunchComplete}
          initialSession={enhanceSessionInitialSession}
          sessionContext={enhanceSessionContext || agentSessionContext}
          examplePhraseTagFilter={enhanceExampleTagFilter || undefined}
        />
      )}

      {/* Import Agent Dialog */}
      <Dialog
        isOpen={showImportDialog}
        onClose={handleCloseImportDialog}
        title="Import Agent"
        maxWidth="lg"
      >
        <div className="space-y-4 text-slate-200">
          <p className="text-sm text-slate-300">
            Paste the public download URL that another user shared with you. The agent (and its
            related settings) will be imported into your workspace.
          </p>
          <div className="space-y-2">
            <label htmlFor="import-url" className="text-xs uppercase tracking-wide text-slate-400">
              Agent download URL
            </label>
            <input
              id="import-url"
              type="url"
              value={importUrl}
              onChange={event => setImportUrl(event.target.value)}
              placeholder="https://example.com/my-agent.zip"
              className="w-full rounded-lg border border-slate-700/70 bg-slate-900/50 px-3 py-2 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-cyan-400"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={handleCloseImportDialog}
              className="rounded-lg border border-slate-600/60 px-4 py-2 text-sm font-medium text-slate-200 transition hover:bg-slate-800/70"
            >
              Cancel
            </button>
            <GradientButton
              variant="primary"
              onClick={handleImportSubmit}
              disabled={!importUrl.trim() || isImportingAgent}
            >
              <DownloadCloud size={16} />
              {isImportingAgent ? 'Importing…' : 'Import'}
            </GradientButton>
          </div>
        </div>
      </Dialog>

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
