/* eslint-disable max-lines */
import { AGENT_INTERFACE_REFERENCE } from '@/generated/agent-interface-reference';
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
  BUILDER_SHORTCUT_COPY,
  Provider,
  SessionConversation,
  ToolName,
  normalizeProviderInput,
} from '@aglit-ai/types';
import {
  filterExamplePhrasesByTags,
  normalizeExamplePhrase,
  normalizeExamplePhraseList,
} from '@aglit-ai/types';
import {
  BookOpen,
  Bot,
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

import { CopyableCodeSnippet } from '../../components/CopyableCodeSnippet';
import { Dialog } from '../../components/Dialog';
import { GradientButton } from '../../components/GradientButton';
import { ChatDialog } from '../../components/chat/dialog/ChatDialog';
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
import { fetchProviderSettings } from '../../utils/providerSettings';
import { ToolTestModal } from '../tools/ToolTestModal';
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
  memoryEnabled: boolean;
  onMemoryEnabledChange: (value: boolean) => void;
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
  memoryEnabled,
  onMemoryEnabledChange,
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
    memoryEnabled={memoryEnabled}
    onMemoryEnabledChange={onMemoryEnabledChange}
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

const shouldHideAgent = (_agent: Agent | AgentConfig | undefined | null): boolean => {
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
        icon:
          agent.id === ROOT_AGENT_ID ? (
            <Sparkles size={16} className="text-sky-400" />
          ) : (
            <Bot size={16} className="text-slate-400" />
          ),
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
  const current: AgentConfig | null =
    filteredBackendAgents.find(agent => agent.id === currentAgentId) ?? null;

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
  const [toolReasonRequired, setToolReasonRequired] = useState<boolean>(true);
  const [toolTimeoutSeconds, setToolTimeoutSeconds] = useState<number | null>(
    DEFAULT_TOOL_TIMEOUT_SECONDS
  );
  const [memoryEnabled, setMemoryEnabled] = useState<boolean>(true);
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
    const savedMemoryEnabled = agentConfig.memoryEnabled !== false;
    const memoryChanged = memoryEnabled !== savedMemoryEnabled;

    return toolsChanged || evaluationToggleChanged || timeoutChanged || memoryChanged;
  }, [selected, agentConfig, evaluationToolsEnabled, toolTimeoutSeconds, memoryEnabled]);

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
  const [isImportingAgent, setIsImportingAgent] = useState(false);
  const [isLocalPublishLoading, setIsLocalPublishLoading] = useState(false);
  const [isLocalUnpublishLoading, setIsLocalUnpublishLoading] = useState(false);
  const [localPublishStates, setLocalPublishStates] = useState<Record<string, boolean>>({});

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
      { id: 'overview', label: 'Overview' },
      { id: 'apis', label: 'APIs' },
    ],
    []
  );
  const createAgentCurl = useMemo(
    () =>
      [
        `curl -X POST ${agentApiBaseUrl}/agents/root-agent/tools/execute \\`,
        `  -H 'Content-Type: application/json' \\`,
        "  -d '{",
        '    "jsonrpc": "2.0",',
        '    "id": "create-agent-cli",',
        '    "params": {',
        '      "name": "p1_system_create_agent",',
        '      "arguments": {',
        '        "name": "CLI bootstrap agent",',
        '        "description": "CLI-managed helper agent.",',
        '        "systemPrompt": "You are the automation bootstrapper.",',
        '        "toolIds": ["p1_browser_navigate", "p1_terminal_type"],',
        '        "categories": ["Automation"],',
        '        "examplePhrases": [{"phrase": "Prepare my dev shell"}],',
        '        "toolTimeoutSeconds": 90,',
        '        "x_aglit_ai_tool_reason": "Docs demo: create agent via CLI"',
        '      }',
        '    },',
        '    "context": {',
        '      "sessionId": "seed-cli-session",',
        '      "agentId": "root-agent"',
        '    },',
        '    "_meta": {',
        '      "sessionId": "seed-cli-session"',
        '    }',
        "  }'",
      ].join('\n'),
    [agentApiBaseUrl]
  );
  const updateAgentCurl = useMemo(
    () =>
      [
        `curl -X POST ${agentApiBaseUrl}/agents/root-agent/tools/execute \\`,
        `  -H 'Content-Type: application/json' \\`,
        "  -d '{",
        '    "jsonrpc": "2.0",',
        '    "id": "update-agent-cli",',
        '    "params": {',
        '      "name": "p1_system_update_agent",',
        '      "arguments": {',
        '        "agentId": "your-agent-id",',
        '        "updates": {',
        '          "systemPrompt": "Tighten the prompt with new SOPs.",',
        '          "toolIds": ["p1_browser_navigate", "p1_terminal_type"],',
        '          "categories": ["Automation", "SRE"]',
        '        },',
        '        "x_aglit_ai_tool_reason": "Docs demo: update agent via CLI"',
        '      }',
        '    },',
        '    "context": {',
        '      "sessionId": "seed-cli-session",',
        '      "agentId": "root-agent"',
        '    },',
        '    "_meta": {',
        '      "sessionId": "seed-cli-session"',
        '    }',
        "  }'",
      ].join('\n'),
    [agentApiBaseUrl]
  );
  const deleteAgentCurl = useMemo(
    () => `curl -X DELETE ${agentApiBaseUrl}/agents/your-agent-id`,
    [agentApiBaseUrl]
  );
  const listAgentsCurl = useMemo(() => `curl -X GET ${agentApiBaseUrl}/agents`, [agentApiBaseUrl]);
  const getAgentCurl = useMemo(
    () => `curl -X GET ${agentApiBaseUrl}/agents/your-agent-id`,
    [agentApiBaseUrl]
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

  // Import button as a header action (not primary)
  const importHeaderAction = useMemo(
    () => (
      <button
        type="button"
        onClick={handleOpenImportDialog}
        className="inline-flex items-center gap-2 rounded-lg border border-slate-700/60 bg-slate-800/50 px-3 py-2 text-sm font-medium text-slate-300 transition hover:border-slate-600/80 hover:bg-slate-800/80"
      >
        <DownloadCloud size={14} />
        Import
      </button>
    ),
    [handleOpenImportDialog]
  );

  const docsButton = useMemo(
    () => (
      <button
        type="button"
        onClick={handleOpenAgentDocs}
        className="inline-flex items-center gap-1 rounded-md border border-slate-600/50 px-2 py-1 text-xs font-medium text-slate-400 transition hover:text-slate-200 hover:bg-slate-800 hover:border-slate-500/60"
        title="Documentation"
      >
        <BookOpen size={12} /> Docs
      </button>
    ),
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
      const response = await api.call<{ success: boolean; shareUrl?: string; pageUrl?: string; userId?: string }>({
        method: 'POST',
        path: `/agents/${current.id}/publish/local`,
      });

      const shareUrl = response?.shareUrl ?? null;
      const pageUrl = response?.pageUrl ?? null;
      toast.success(
        pageUrl
          ? `Agent published!\n\nView page: ${pageUrl}\n\nDownload: ${shareUrl}`
          : shareUrl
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
  const [showEnhanceChatDialog, setShowEnhanceChatDialog] = useState(false);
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

  const [showLaunchChatDialog, setShowLaunchChatDialog] = useState(false);
  const [launchSessionAgentId, setLaunchSessionAgentId] = useState<string | null>(null);
  const [launchProvider, setLaunchProvider] = useState<Provider>('claude');
  const [launchSessionModel, setLaunchSessionModel] = useState<string | null>(null);
  const [launchSessionInitialMessage, setLaunchSessionInitialMessage] = useState('');
  const [launchSessionAutoLaunch, setLaunchSessionAutoLaunch] = useState(false);
  const [launchChatDialogKey, setLaunchChatDialogKey] = useState(0);
  const [launchSessionProviderArgs, _setLaunchSessionProviderArgs] = useState<string[]>([]);
  const pendingNavigation = useSessionNavigationStore(state => state.pendingRequest);
  const consumeNavigation = useSessionNavigationStore(state => state.consumeNavigation);
  const [systemDefaultProvider, setSystemDefaultProvider] = useState<Provider>('claude');

  // Memoized callbacks for ChatDialog to prevent unnecessary re-renders
  const handleEnhanceSessionClose = useCallback(() => {
    setEnhanceSessionAutoLaunch(false);
    setShowEnhanceChatDialog(false);
    setEnhanceSessionInitialSession(null);
    setEnhanceSessionInitialMessage('');
    setEnhanceSessionContext(null);
    setEnhanceExampleTagFilter(null);
  }, []);

  const handleEnhanceAutoLaunchComplete = useCallback(() => {
    setEnhanceSessionAutoLaunch(false);
  }, []);

  const handleLaunchSessionClose = useCallback(() => {
    setShowLaunchChatDialog(false);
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
    setShowEnhanceChatDialog(true);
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

    const toolReasonEnabled = toolIds.some(toolId => {
      const value = contexts[toolId]?.x_aglit_ai_tool_reason;
      if (typeof value === 'string') {
        return value.trim().length > 0;
      }
      return value === true;
    });

    const defaultReasonValue = (contexts.__default__ as AgentToolContext | undefined)
      ?.x_aglit_ai_tool_reason;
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
        let mutated = false;
        const next: Partial<Record<string, AgentToolContext>> = { ...prev };

        if (targetIds.length > 0) {
          targetIds.forEach(toolId => {
            const existing = next[toolId] || {};
            const reasonValue = existing.x_aglit_ai_tool_reason;
            if (enabled) {
              if (reasonValue === undefined || reasonValue === false || reasonValue === null) {
                next[toolId] = {
                  ...existing,
                  x_aglit_ai_tool_reason: true,
                };
                mutated = true;
              }
            } else if (
              Object.prototype.hasOwnProperty.call(existing, 'x_aglit_ai_tool_reason') &&
              typeof reasonValue !== 'string'
            ) {
              const { x_aglit_ai_tool_reason: _removed, ...rest } = existing;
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
          if (existingDefault?.x_aglit_ai_tool_reason !== true) {
            next.__default__ = {
              ...(existingDefault || {}),
              x_aglit_ai_tool_reason: true,
            };
            mutated = true;
          }
        } else {
          if (existingDefault?.x_aglit_ai_tool_reason !== false || !existingDefault) {
            next.__default__ = {
              ...(existingDefault || {}),
              x_aglit_ai_tool_reason: false,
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
        memoryEnabled,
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
      setMemoryEnabled(updatedAgent.memoryEnabled !== false);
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
    memoryEnabled,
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
        setShowEnhanceChatDialog(true);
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

    const baseActions: ActionConfig[] = [
      {
        id: 'launch',
        label: 'Launch',
        variant: 'primary',
        size: 'md',
        icon: <Sparkles size={16} />,
        onClick: () => handleLaunchAgent(current.id),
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
          memoryEnabled,
          onMemoryEnabledChange: setMemoryEnabled,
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

  useEffect(() => {
    if (!detailActiveTab) {
      return;
    }
    if (!tabs.some(tab => tab.id === detailActiveTab)) {
      setDetailActiveTab(null);
    }
  }, [detailActiveTab, tabs]);

  // Handle selecting an agent
  const handleSelectAgent = React.useCallback(
    (agentId: string) => {
      setCurrentAgent(agentId);
    },
    [setCurrentAgent]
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
          searchPlaceholder="Search agents..."
          filters={categoryFilters}
          activeFilter={activeCategory}
          onFilterChange={filterId => setActiveCategory(filterId as AgentCategoryTab)}
          onCreateAction={handleCreateAgent}
          createButtonText="Create"
          headerPrimaryActions={headerPrimaryActions}
          headerActions={importHeaderAction}
          pageTitle={BUILDER_SHORTCUT_COPY['build-agents'].title}
          pageDescription={BUILDER_SHORTCUT_COPY['build-agents'].description}
          titleAction={docsButton}
          emptyStateTitle="No agents yet"
          emptyStateDescription="Create your first agent to get started"
          noResultsTitle="No agents match your search"
          noResultsDescription="Try adjusting your search or filters"
        />

        <DetailView
          item={current}
          tabs={tabs}
          actions={actions}
          loading={agentLoading}
          title={current?.name || 'Select an agent'}
          subtitle={current?.shortDescription || 'Choose an agent from the list'}
          emptyStateTitle="Agent not found"
          emptyStateDescription="The selected agent could not be loaded"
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
                    // Use the clone_agent tool via the tool execution API
                    const result = await api.call<{ result: { content: Array<{ text: string }> } }>(
                      {
                        method: 'POST',
                        path: '/agents/:agentId/tools/execute',
                        params: { agentId: ROOT_AGENT_ID },
                        body: {
                          params: {
                            name: 'p1_system_clone_agent',
                            arguments: {
                              sourceAgentId: current.id,
                            },
                          },
                        },
                      }
                    );
                    // Parse the result to get the new agent config
                    const toolResult = result?.result?.content?.[0]?.text;
                    if (toolResult) {
                      const parsed = JSON.parse(toolResult);
                      if (parsed.config) {
                        upsertAgentFromConfig(parsed.config);
                        setCurrentAgent(parsed.agentId);
                      }
                    }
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

      {showLaunchChatDialog && launchSessionAgentId && (
        <ChatDialog
          key={launchChatDialogKey}
          isOpen={showLaunchChatDialog}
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

      {showEnhanceChatDialog && (
        <ChatDialog
          isOpen={showEnhanceChatDialog}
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
                  <h2 className="text-xl font-semibold text-white">Agents reference</h2>
                  <p className="text-xs text-slate-400">
                    Programmatic workflows for creating, updating, and orchestrating agents.
                  </p>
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
                  <h3 className="text-base font-semibold text-sky-200 mb-2">What is an agent?</h3>
                  <p>
                    Agents bundle a system prompt, security policy, tool loadout, and sharing
                    preferences into a reusable copilot. Each agent preserves its own example
                    phrases, default provider, categories, and system instructions so the people you
                    invite get the same workflow every time they launch it.
                  </p>
                  <p className="text-xs text-slate-400">
                    Copy the StdIO snippet into clients like Claude Desktop/CLI, Cursor, or Codex to
                    run the same toolchain locally while the HTTP endpoint services remote devices.
                  </p>
                </section>
                <section>
                  <h3 className="text-base font-semibold text-sky-200 mb-2">What you can offer</h3>
                  <ul className="list-disc space-y-2 pl-5 text-blue-50/80">
                    <li>
                      <span className="font-semibold text-white">Remote MCP tools.</span> Agents can
                      execute MCP tools installed through{' '}
                      <code className="font-mono text-[11px] text-sky-200">
                        scripts/install-provider-modules.js
                      </code>
                      , giving teammates safe access to the remote CLI providers that live under{' '}
                      <code className="font-mono text-[11px] text-sky-200">
                        ~/.aglit-ai/provider-modules
                      </code>
                      .
                    </li>
                    <li>
                      <span className="font-semibold text-white">Public & remote chats.</span>{' '}
                      Publish an agent to share curated public chats or grant Anywhere Access so
                      collaborators can reach your desktop securely.
                    </li>
                    <li>
                      <span className="font-semibold text-white">Easy sharing.</span> Generate
                      signed ZIPs or remote download links so other desktops can import the exact
                      same agent configuration, tools, and guardrails.
                    </li>
                    <li>
                      <span className="font-semibold text-white">Aggregated MCP server.</span> Every
                      agent can talk to the standalone MCP stdio bridge, so Claude, Codex, Gemini,
                      Qwen, and other providers see the same merged toolchain without extra setup.
                    </li>
                    <li>
                      <span className="font-semibold text-white">System prompts & context.</span>{' '}
                      Tune prompts, instructions, example phrases, and categories to lock down how
                      the agent behaves before you hand it off to teammates or share it publicly.
                    </li>
                  </ul>
                </section>
                <section className="space-y-2">
                  <h3 className="text-base font-semibold text-sky-200">
                    When to create a new agent
                  </h3>
                  <p>
                    Spin up a dedicated agent whenever you need a fresh security boundary, a
                    different MCP toolbox, or a new set of instructions for a workflow (e.g.,
                    production incidents, design QA, or research assistants). Build once, share
                    everywhere.
                  </p>
                </section>
                <section className="space-y-3">
                  <div>
                    <h3 className="text-base font-semibold text-sky-200">Schema reference</h3>
                    <p className="mt-1">
                      The desktop app syncs this TypeScript interface into the OpenAPI spec we
                      publish for provider adapters and remote tooling. Use it as the contract when
                      importing/exporting agent definitions.
                    </p>
                  </div>
                  <CopyableCodeSnippet code={agentSchemaText} language="ts" className="mt-1" />
                </section>
              </>
            )}
            {docsTab === 'apis' && (
              <>
                <section className="space-y-2">
                  <h3 className="text-base font-semibold text-sky-200">Create an agent via HTTP</h3>
                  <p>
                    The root agent exposes the builder toolset through{' '}
                    <code className="rounded bg-slate-900/70 px-1 py-0.5 text-[11px]">
                      POST {agentApiBaseUrl}/agents/root-agent/tools/execute
                    </code>
                    . Specify the canonical tool ID{' '}
                    <code className="font-mono text-[11px] text-sky-200">
                      p1_system_create_agent
                    </code>{' '}
                    and include every required field (the tool enforces{' '}
                    <code className="font-mono text-[11px] text-sky-200">description</code> and
                    <code className="font-mono text-[11px] text-sky-200">toolIds</code>).
                  </p>
                  <p className="mb-2 text-blue-100/80">Create agent (verbatim curl):</p>
                  <CopyableCodeSnippet code={createAgentCurl} language="bash" />
                  <p>
                    The response contains a summary plus the new{' '}
                    <code className="font-mono text-[11px] text-sky-200">agentId</code>. List agents
                    any time with{' '}
                    <code className="font-mono text-[11px] text-sky-200">
                      curl {agentApiBaseUrl}/agents
                    </code>{' '}
                    to confirm it was persisted.
                  </p>
                </section>
                <section className="space-y-2">
                  <h3 className="text-base font-semibold text-sky-200">Update an agent</h3>
                  <p>
                    Use the same endpoint with{' '}
                    <code className="font-mono text-[11px] text-sky-200">
                      p1_system_update_agent
                    </code>{' '}
                    to patch name, system prompt, tools, or metadata. Provide the target
                    <code className="font-mono text-[11px] text-sky-200">agentId</code> plus a
                    partial
                    <code className="font-mono text-[11px] text-sky-200">updates</code> object.
                  </p>
                  <CopyableCodeSnippet code={updateAgentCurl} language="bash" />
                  <p>
                    Read the latest config at any time via{' '}
                    <code className="font-mono text-[11px] text-sky-200">
                      GET {agentApiBaseUrl}/agents/&lt;agentId&gt;
                    </code>
                    .
                  </p>
                </section>
                <section className="space-y-2">
                  <h3 className="text-base font-semibold text-sky-200">Delete an agent</h3>
                  <p>
                    Deletion goes through the standard REST router. Make sure the agent is not the
                    root/system default before sending the request. Replace{' '}
                    <code className="text-sky-200">your-agent-id</code> with the target agent.
                  </p>
                  <CopyableCodeSnippet code={deleteAgentCurl} language="bash" />
                  <p>
                    The endpoint returns{' '}
                    <code className="font-mono text-[11px]">204 No Content</code> on success. If the
                    agent is still published or marked default you'll receive a 400/403 with the
                    reason.
                  </p>
                </section>
                <section className="space-y-2">
                  <h3 className="text-base font-semibold text-sky-200">List all agents</h3>
                  <p>Fetch all agents registered in the desktop app.</p>
                  <CopyableCodeSnippet code={listAgentsCurl} language="bash" />
                  <p className="text-xs text-slate-400">
                    Returns an array of agent objects with their IDs, names, and configuration.
                  </p>
                </section>
                <section className="space-y-2">
                  <h3 className="text-base font-semibold text-sky-200">Get a single agent</h3>
                  <p>
                    Fetch the full configuration for a specific agent. Replace{' '}
                    <code className="text-sky-200">your-agent-id</code> with the target agent.
                  </p>
                  <CopyableCodeSnippet code={getAgentCurl} language="bash" />
                  <p className="text-xs text-slate-400">
                    Returns the complete agent object including system prompt, tools, and metadata.
                  </p>
                </section>
                <section className="space-y-2">
                  <h3 className="text-base font-semibold text-sky-200">Remote MCP endpoints</h3>
                  <p>
                    The <strong>Connectors</strong> tab on the root agent exposes two pills:
                    <code className="mx-1 rounded bg-slate-900/70 px-1 py-0.5 text-[11px]">
                      MCP HTTP
                    </code>{' '}
                    provides a Cloudflare-proxied HTTPS endpoint for Claude, ChatGPT, Cursor, etc.,
                    while
                    <code className="mx-1 rounded bg-slate-900/70 px-1 py-0.5 text-[11px]">
                      MCP StdIO
                    </code>{' '}
                    streams the exact same toolset locally via the standalone stdio server. Keep
                    running
                    <code className="mx-1 font-mono text-[11px] text-sky-200">
                      scripts/install-provider-modules.js
                    </code>{' '}
                    so the CLI providers in
                    <code className="mx-1 font-mono text-[11px] text-sky-200">
                      ~/.aglit-ai/provider-modules
                    </code>{' '}
                    stay in sync with the packaged stdio bridge.
                  </p>
                </section>
                <p className="text-xs text-slate-400">
                  When automating chat creation, pass a{' '}
                  <code className="font-mono text-[11px] text-sky-200">context</code> string to
                  <code className="mx-1 font-mono text-[11px] text-sky-200">
                    p1_system_create_chat
                  </code>{' '}
                  so the provider receives hidden guidance (the session docs in the chat header show
                  a verbatim payload).
                </p>
                <section className="space-y-2">
                  <h3 className="text-base font-semibold text-sky-200">
                    Publishing & Anywhere Access
                  </h3>
                  <p>
                    The <strong>Publishing</strong> tab issues signed Anywhere Access domains and
                    remote chat links. Toggle{' '}
                    <code className="font-mono text-[11px]">Require API key</code> to gate shared
                    chats and generate scoped keys for remote automations. You can also publish
                    local bundles for Sharing (ZIP download) flows.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => handleOpenRootAgentTab('connectors')}
                      className="inline-flex items-center gap-2 rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs font-semibold text-slate-100 transition hover:border-sky-400/40 hover:text-sky-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
                    >
                      Open Root Agent → Connectors
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenRootAgentTab('publishing')}
                      className="inline-flex items-center gap-2 rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-xs font-semibold text-slate-100 transition hover:border-sky-400/40 hover:text-sky-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60"
                    >
                      Open Root Agent → Publishing
                    </button>
                  </div>
                  <p className="text-xs text-slate-400">
                    Tip: keep the root agent selected when wiring up remote MCP so the aggregator
                    merges your full toolset before exposing it over HTTP/StdIO.
                  </p>
                </section>
              </>
            )}
          </div>
        </Dialog>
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
