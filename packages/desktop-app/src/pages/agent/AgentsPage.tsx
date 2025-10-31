/* eslint-disable max-lines */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  AgentAsset,
  AgentExamplePhrase,
  AgentSecurityConfig,
  AgentToolContext,
  SessionConversation,
  ToolName,
} from '@aglit-ai/types';
import {
  Clock,
  Copy,
  Earth as Globe,
  MessageCircle,
  MessageSquare,
  Plus,
  Search,
  Settings,
  Shield,
  Sparkles,
  Trash2,
  Wrench,
} from 'lucide-react';

import { GradientButton } from '../../components/GradientButton';
import {
  ActionConfig,
  BaseListItem,
  DetailView,
  FilterPill,
  FilterPills,
  FooterAction,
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
import { useInfiniteScroll } from '../../hooks/useInfiniteScroll';
import { useRemoteChatPublish } from '../../hooks/useRemoteChatPublish';
import { useToast } from '../../hooks/useToast';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { useAllTools } from '../../hooks/useUser';
import { AGENT_INTERFACE_REFERENCE } from '../../prompts/agentInterfaceReference';
import { useAgentStatusStore } from '../../stores/agentStatusStore';
import type { Agent } from '../../stores/agentStore';
import { useAgentStore } from '../../stores/agentStore';
import { useSessionNavigationStore } from '../../stores/sessionNavigationStore';
import { MCPTool } from '../../types/toolTypes';
import { generateDefaultAgentName } from '../../utils/agentName';
import { createBuildAction } from '../../utils/buildAction';
import { normalizeProviderInput } from '../../utils/provider';
import { fetchProviderSettings } from '../../utils/providerSettings';
import { ToolTestModal } from '../tools/ToolTestModal';
import { AgentStatusIndicator } from './components/shared/OnlineStatusIndicator';
import { PublishConfiguratorDialog } from './components/shared/PublishConfiguratorDialog';
import { PublishModal } from './components/shared/PublishModal';
import { AgentEvaluation } from './components/tabs/AgentEvaluationTab';
import { ConnectorsTab } from './components/tabs/ConnectorsTab';
import { DetailsTab } from './components/tabs/DetailsTab';
import { SecurityTab } from './components/tabs/SecurityTab';
import { ToolsTab } from './components/tabs/ToolsTab';
import { VersionsTab } from './components/tabs/VersionsTab';
import { usePerformanceMonitor } from '@/utils/performanceMonitor';
import { useWhyDidYouUpdate } from '@/utils/useWhyDidYouUpdate';

type AgentCategoryTab =
  | 'all'
  | 'Default'
  | 'Development'
  | 'Research'
  | 'Productivity'
  | 'System'
  | 'Uncategorized';

type SessionProvider = 'claude' | 'codex';

const AGENT_BUILDER_AGENT_ID = 'agent-builder';

const normalizeToolNames = (toolIds?: readonly string[]): ToolName[] =>
  (toolIds ?? []).map(id => id as ToolName);

const DEFAULT_EXAMPLE_PHRASES: AgentExamplePhrase[] = [
  { phrase: 'Help me analyze this data' },
  { phrase: 'Create a summary of recent changes' },
  { phrase: 'What should I focus on today?' },
];

const isEvaluationToolId = (toolId: string): toolId is (typeof EVALUATION_TOOL_IDS)[number] =>
  (EVALUATION_TOOL_IDS as readonly string[]).includes(toolId);

const toExamplePhrase = (
  input: string | AgentExamplePhrase | undefined | null
): AgentExamplePhrase | null => {
  if (!input) {
    return null;
  }

  if (typeof input === 'string') {
    const phrase = input.trim();
    if (!phrase) return null;
    return { phrase };
  }

  const phrase = (input.phrase || '').trim();
  if (!phrase) return null;

  return {
    phrase,
  };
};

const normalizeExamplePhrases = (
  phrases?: Array<string | AgentExamplePhrase> | AgentExamplePhrase[] | null
): AgentExamplePhrase[] => {
  if (!Array.isArray(phrases)) {
    return [];
  }

  return phrases
    .map(toExamplePhrase)
    .filter((item): item is AgentExamplePhrase => Boolean(item?.phrase));
};

const sanitizeExamplePhrases = (
  phrases: Array<string | AgentExamplePhrase>
): AgentExamplePhrase[] => {
  const normalized = normalizeExamplePhrases(phrases);
  const seen = new Set<string>();

  return normalized
    .filter(entry => {
      const key = entry.phrase.toLowerCase();
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    })
    .map(entry => ({
      phrase: entry.phrase,
    }));
};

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

const prettyJson = (value: unknown) => {
  try {
    return JSON.stringify(value, null, 2);
  } catch (error) {
    console.error('Failed to stringify value for enhancement prompt', error, value);
    return String(value);
  }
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

interface AgentEnhancementPromptArgs {
  agent: Agent;
  formData: AgentDetailsFormData;
  selectedTools: Record<string, boolean>;
  tools: MCPTool[];
  toolContexts: Partial<Record<string, AgentToolContext>>;
  securityConfig?: AgentSecurityConfig;
  userQuery?: string;
}

const buildAgentEnhancementPrompt = ({
  agent,
  formData,
  selectedTools,
  tools,
  toolContexts,
  securityConfig,
  userQuery,
}: AgentEnhancementPromptArgs) => {
  const enabledTools = Object.entries(selectedTools)
    .filter(([, enabled]) => enabled)
    .map(([toolId]) => {
      const tool = tools.find(t => t.id === toolId);
      const context = toolContexts[toolId] || {};
      return {
        id: toolId,
        name: tool?.name || toolId,
        description: tool?.description,
        providerId: tool?.providerId,
        categories: tool?.categories,
        context,
        inputSchema: tool?.inputSchema,
        outputSchema: tool?.outputSchema,
      };
    });

  const snapshot = {
    agentId: agent.id,
    currentDraft: {
      name: formData.name,
      shortDescription: formData.shortDescription,
      categories: formData.categories,
      systemPrompt: formData.systemPrompt,
      picture: formData.picture,
      assets: sanitizeAgentAssets(formData.assets),
    },
    savedConfiguration: {
      name: agent.name,
      shortDescription: agent.shortDescription,
      categories: agent.categories,
      systemPrompt: agent.systemPrompt,
      picture: agent.picture,
      assets: sanitizeAgentAssets(agent.assets),
    },
    securityConfig: securityConfig ?? agent.securityConfig,
    remoteAccess: {
      mcpEnabled: agent.remoteMcpEnabled,
      chatEnabled: agent.remotePublicChatEnabled,
      domain: agent.remotePublicChatDomain,
    },
    enabledTools,
  };

  const baseParts = [
    'You are the Agent Builder. Help me improve the existing agent below without recreating it from scratch. Review the configuration and propose concrete updates that will make the agent more capable, safer, and easier to maintain. Ask clarifying questions before making major changes if something is unclear.',
    'Agent interface reference (do not paraphrase; use this as the source of truth for field names and semantics):',
    AGENT_INTERFACE_REFERENCE.trim(),
    'Current agent configuration:',
    prettyJson(snapshot),
    'Focus on refining the system prompt, adjusting tool usage, and identifying missing capabilities or risks. Provide updated configuration suggestions and explanations for your recommendations.',
  ];

  // If user provided a specific improvement request, add it to the prompt
  if (userQuery) {
    baseParts.push(`User's specific improvement request: ${userQuery}`);
  }

  return baseParts.join('\n\n');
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
  provider: 'system' | 'claude' | 'codex';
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
  systemProvider: 'claude' | 'codex';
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

interface ConnectorsTabContentProps {
  item: Agent;
  onLaunchAgent: (agentId: string, message?: string) => void;
}

const ConnectorsTabContent = ({ item, onLaunchAgent }: ConnectorsTabContentProps) => (
  <ConnectorsTab item={item as any} onLaunchAgent={onLaunchAgent} />
);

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

  // Evaluation data state
  const [hasEvaluations, setHasEvaluations] = useState(false);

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

    const agentsToCount = backendAgents || [];
    agentsToCount.forEach(agent => {
      const category = agent.categories?.[0] || 'Uncategorized';
      counts[category] = (counts[category] || 0) + 1;
    });

    return counts;
  }, [backendAgents]);

  // Define agent category filters with counts (FilterPill format)
  const categoryFilters: FilterPill[] = useMemo(() => {
    const allCount = (backendAgents || []).length;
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
  }, [backendAgents, categoryCounts]);

  // Transform agents to AgentListItem format
  const transformedAgents = useMemo((): AgentListItem[] => {
    const start = performance.now();
    const mapped = (backendAgents || []).map(agent => {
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
  }, [backendAgents]);

  const delegationAgents = useMemo(
    () =>
      (backendAgents || []).map(agent => ({
        id: agent.id,
        name: agent.name || agent.id,
      })),
    [backendAgents]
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

  // All categories are accessible (no permission restrictions for categories)
  const hasFullTabAccess = true;

  // Infinite scroll for agents list
  const {
    visibleItems: visibleAgents,
    hasMoreItems,
    containerRef,
  } = useInfiniteScroll(filteredAgents, {
    itemsPerPage: 30,
    threshold: 150,
    enabled: filteredAgents.length > 30, // Only enable for larger lists
  });


  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [evaluationToolsEnabled, setEvaluationToolsEnabled] = useState<boolean>(false);
  const current = (backendAgents || []).find(a => a.id === currentAgentId) || null;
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

  // Fetch evaluations to check if they exist
  useEffect(() => {
    if (!currentAgentId) {
      setHasEvaluations(false);
      return;
    }

    const fetchEvaluations = async () => {
      try {
        const data = await api.call<{ evaluations?: unknown[] }>({
          method: 'GET',
          path: `/agents/${currentAgentId}/evaluations?includeAddressed=true`,
        });
        setHasEvaluations(Boolean(data?.evaluations && data.evaluations.length > 0));
      } catch (error) {
        console.error('[AgentsPage] Failed to fetch evaluations:', error);
        setHasEvaluations(false);
      }
    };

    void fetchEvaluations();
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
  const prevApprovalStateRef = useRef<boolean | null>(null);
  const prevReasonStateRef = useRef<boolean | null>(null);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');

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

    return toolsChanged || evaluationToggleChanged;
  }, [selected, agentConfig, evaluationToolsEnabled]);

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

  // Publish Dialog state - using useRemoteChatPublish hook
  const publishHook = useRemoteChatPublish({ agent: current ?? null });

  // Enhance session state
  const [showEnhanceSessionDialog, setShowEnhanceSessionDialog] = useState(false);
  const [enhanceSessionProvider, setEnhanceSessionProvider] = useState<SessionProvider>('claude');
  const [enhanceSessionModel, setEnhanceSessionModel] = useState<string | null>(null);
  const [enhanceSessionInitialMessage, setEnhanceSessionInitialMessage] = useState('');
  const [enhanceSessionAutoLaunch, setEnhanceSessionAutoLaunch] = useState(false);
  const preferredProviderRef = useRef<SessionProvider>('claude');
  const preferredModelRef = useRef<string | null>(null);
  const [enhanceSessionInitialSession, setEnhanceSessionInitialSession] =
    useState<SessionConversation | null>(null);
  const pendingNavigation = useSessionNavigationStore(state => state.pendingRequest);
  const consumeNavigation = useSessionNavigationStore(state => state.consumeNavigation);
  const [systemDefaultProvider, setSystemDefaultProvider] = useState<'claude' | 'codex'>('claude');

  // Memoized callbacks for SessionDialog to prevent unnecessary re-renders
  const handleEnhanceSessionClose = useCallback(() => {
    setEnhanceSessionAutoLaunch(false);
    setShowEnhanceSessionDialog(false);
    setEnhanceSessionInitialSession(null);
  }, []);

  const handleEnhanceAutoLaunchComplete = useCallback(() => {
    setEnhanceSessionAutoLaunch(false);
  }, []);

  const fetchPreferredProvider = useCallback(async (): Promise<{
    provider: SessionProvider;
    model: string | null;
  }> => {
    try {
      const { provider, model } = await fetchProviderSettings();

      if (preferredProviderRef.current !== provider) {
        preferredProviderRef.current = provider;
        setEnhanceSessionProvider(provider);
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

    setEnhanceSessionProvider(pendingNavigation.provider);
    preferredProviderRef.current = pendingNavigation.provider;
    setEnhanceSessionModel(preferredModelRef.current);
    setEnhanceSessionInitialSession(pendingNavigation.session);
    setEnhanceSessionInitialMessage('');
    setEnhanceSessionAutoLaunch(false);
    setShowEnhanceSessionDialog(true);
    if (pendingNavigation.agentId) {
      setCurrentAgent(pendingNavigation.agentId);
    }
    consumeNavigation();
  }, [pendingNavigation, consumeNavigation, setCurrentAgent]);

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
          provider: normalized as 'claude' | 'codex',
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
      const providerSelection: 'system' | 'claude' | 'codex' = normalized ?? 'system';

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
    } else {
      setDetailsFormData(prev => ({
        ...prev,
        provider: 'system',
      }));
    }
  }, [
    agentConfig,
    currentAgentId,
    backendAgents,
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
    visibleAgentsCount: visibleAgents.length,
    toolsLoading,
    hasMoreItems,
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

      const updatedAgent = await updateAgentTools(current.id, names, contextToPersist);
      settoolIdToAgentSpecificToolContext(updatedAgent.toolIdToAgentSpecificToolContext || {});
      const updatedEvaluationEnabled = EVALUATION_TOOL_IDS.every(toolId =>
        (updatedAgent.toolIds || []).includes(toolId)
      );
      setEvaluationToolsEnabled(updatedEvaluationEnabled);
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
        // Clear current agent if it was deleted
        if (currentAgentId === current.id) {
          setCurrentAgent(null);
        }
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
        // Clear current agent if it was deleted
        if (currentAgentId === current.id) {
          setCurrentAgent(null);
        }
      } catch (e) {
        console.warn('Delete agent failed', e);
      }
    }
  };

  const handleLaunchAgent = useCallback(
    async (agentId: string, examplePhrase?: AgentExamplePhrase | string) => {
      try {
        const agent = agents.find(a => a.id === agentId);
        const agentName = agent?.name || agentId;

        const { provider: preferredProvider, model } = await fetchPreferredProvider();

        const phraseObject: AgentExamplePhrase | null =
          typeof examplePhrase === 'string'
            ? toExamplePhrase(examplePhrase)
            : toExamplePhrase(examplePhrase);

        const starterMessage = phraseObject?.phrase || '';
        const shouldAutoLaunch = Boolean(starterMessage);

        setEnhanceSessionProvider(preferredProvider);
        setEnhanceSessionModel(model);
        setEnhanceSessionInitialSession(null);
        setEnhanceSessionInitialMessage(starterMessage);
        setEnhanceSessionAutoLaunch(shouldAutoLaunch);
        setShowEnhanceSessionDialog(true);
      } catch (error) {
        console.error('❌ [AgentsPage] Failed to open session dialog:', error);
        const phraseObject: AgentExamplePhrase | null =
          typeof examplePhrase === 'string'
            ? toExamplePhrase(examplePhrase)
            : toExamplePhrase(examplePhrase);
        const starterMessage = phraseObject?.phrase || '';
        const shouldAutoLaunch = Boolean(starterMessage);

        setEnhanceSessionProvider(preferredProviderRef.current);
        setEnhanceSessionModel(preferredModelRef.current);

        setEnhanceSessionInitialMessage(starterMessage);
        setEnhanceSessionAutoLaunch(shouldAutoLaunch);
        setEnhanceSessionInitialSession(null);
        setShowEnhanceSessionDialog(true);
      }
    },
    [agents, fetchPreferredProvider]
  );

  const handleEnhanceAgent = useCallback(
    async (userPrompt?: string) => {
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
        // If user provided a custom prompt (from example phrase), prepend it to the enhancement prompt
        const agentRecord = agents.find(a => a.id === current.id);
        if (!agentRecord) {
          toast.error('Agent data is unavailable.');
          return;
        }

        const basePrompt = buildAgentEnhancementPrompt({
          agent: agentRecord,
          formData: detailsFormData,
          selectedTools: selected,
          tools: enhancedTools as MCPTool[],
          toolContexts: toolIdToAgentSpecificToolContext,
          securityConfig:
            securityConfigDraft ??
            normalizeSecurityConfig(agentConfig?.securityConfig) ??
            normalizeSecurityConfig(
              current.securityConfig as AgentSecurityConfig | null | undefined
            ) ??
            undefined,
          userQuery: userPrompt,
        });

        const { provider, model } = await fetchPreferredProvider();

        setEnhanceSessionInitialSession(null);
        setEnhanceSessionInitialMessage(basePrompt);
        setEnhanceSessionProvider(provider);
        setEnhanceSessionModel(model);
        setShowEnhanceSessionDialog(true);
      } catch (error) {
        console.error('Failed to prepare agent enhancement session:', error);
        setEnhanceSessionProvider(preferredProviderRef.current);
        setEnhanceSessionModel(preferredModelRef.current);
        toast.error('Unable to start enhancement session. Please try again.');
      }
    },
    [
      agentConfig,
      current,
      isSystemAgent,
      detailsFormData,
      fetchPreferredProvider,
      enhancedTools,
      selected,
      toast,
      toolIdToAgentSpecificToolContext,
    ]
  );

  const handleTestTool = useCallback((tool: MCPTool) => {
    openToolTestModal(tool);
  }, []);

  const handleExecuteTool = useCallback(
    async (
      tool: MCPTool,
      parameters: Record<string, any>,
      browserProfileId?: string,
      containerProfileId?: string
    ) => {
      try {
        const agentId = current?.id || 'default';

        const body: any = {
          params: {
            name: tool.id,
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
  const actions: ActionConfig[] = useMemo(() => {
    if (!current) return [];

    const launchPhrases =
      resolvedExamplePhrases.length > 0
        ? resolvedExamplePhrases
        : current.isDefault
          ? DEFAULT_EXAMPLE_PHRASES
          : [];

    // Build enhance example phrases - add evaluation feedback phrase first if evaluations exist
    const enhancePhrases: AgentExamplePhrase[] = [];
    if (hasEvaluations) {
      enhancePhrases.push({ phrase: 'Improve the agent based on the evaluation feedback' });
    }
    enhancePhrases.push(
      { phrase: "Improve the agent's response quality" },
      { phrase: 'Make it handle edge cases better' }
    );

    const isPublished = currentAgentStatus?.remotePublicChatEnabled;

    return [
      {
        id: 'launch',
        label: 'Launch',
        variant: 'primary',
        size: 'md',
        icon: <Sparkles size={16} />,
        onClick: () => {
          void handleLaunchAgent(current.id);
        },
        onPhraseClick: phrase => {
          void handleLaunchAgent(current.id, phrase);
        },
        examplePhrases: launchPhrases,
        disabled: current.disabled === true,
        tooltip: current.disabled ? 'This agent is disabled in this environment' : undefined,
      },
      {
        id: 'publish',
        label: isPublished ? 'Published' : 'Publish',
        variant: 'secondary',
        size: 'md',
        icon: isPublished ? (
          <span className="flex items-center gap-1.5">
            <span className="relative inline-flex h-2 w-2 flex-shrink-0">
              <span className="absolute inset-0 rounded-full bg-emerald-500" />
              <span className="absolute inset-0 rounded-full bg-emerald-500 opacity-60 animate-ping" />
              <span className="absolute inset-0 rounded-full bg-emerald-400 opacity-40 animate-pulse" />
            </span>
            <Globe size={16} />
          </span>
        ) : (
          <Globe size={16} />
        ),
        onClick: () => {
          publishHook.setIsPublishDialogOpen(true);
        },
        disabled: current.disabled === true,
        tooltip: current.disabled
          ? 'This agent is disabled in this environment'
          : 'Publish agent for remote access',
      },
      createBuildAction({
        disabled: isSystemAgent || current.disabled,
        onClick: () => {
          void handleEnhanceAgent();
        },
        onPhraseClick: phrase => {
          void handleEnhanceAgent(phrase.phrase);
        },
        examplePhrases: enhancePhrases,
      }),
    ];
  }, [
    current,
    handleLaunchAgent,
    handleEnhanceAgent,
    resolvedExamplePhrases,
    hasEvaluations,
    isSystemAgent,
    currentAgentStatus,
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
        },
      },
      {
        id: 'connectors',
        label: 'Connectors',
        icon: <Globe size={16} />,
        component: ConnectorsTabContent,
        statusIndicator: connectorsOnline ? renderTabOnlineIndicator() : undefined,
        additionalProps: {
          onLaunchAgent: handleLaunchAgent,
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
      handleEvaluationToolsToggle,
      current?.isDefault,
      handleLaunchAgent,
      onSecurityConfigChange,
      handleSecuritySave,
      handleSecurityRevert,
      securitySaveStatus,
      connectorsOnline,
      renderTabOnlineIndicator,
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
      <TwoPaneLayout>
        {/* Custom Grouped Agents Sidebar */}
        <div className="flex flex-col h-full flex-shrink-0 border-r border-primary-200/30 dark:border-primary-700/20 overflow-hidden">
          {/* Header */}
          <div className="px-4 pt-6 pb-3 border-b border-primary-200/30 dark:border-primary-700/20">
            <div className="flex items-center justify-between mb-3">
              <div className="text-sm font-medium bg-gradient-to-r from-primary-500 via-cyan-500 to-blue-500 bg-clip-text text-transparent">
                Agents
              </div>
              <GradientButton
                onClick={() => {
                  const defaultName = generateDefaultAgentName();
                  createAgentMutation.mutate(
                    {
                      name: defaultName,
                      systemPrompt: 'You are a helpful AI assistant.',
                      toolIds: [],
                    },
                    {
                      onSuccess: newAgent => {
                        setCurrentAgent(newAgent.id);
                      },
                    }
                  );
                }}
                variant="primary-light"
              >
                <Plus size={16} /> Create
              </GradientButton>
            </div>
            <div className="text-xs text-neutral-600 dark:text-neutral-400 leading-relaxed">
              Create and manage AI agents with custom tools and configurations
            </div>
          </div>

          {/* Search */}
          <div className="px-4 pt-3 pb-2">
            <div className="relative">
              <Search
                size={16}
                className="absolute left-3 top-1/2 transform -translate-y-1/2 text-neutral-400 dark:text-neutral-500"
              />
              <input
                type="text"
                placeholder="Search agents..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="w-full pl-10 pr-4 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800"
              />
            </div>
          </div>

          {/* Filters */}
          {categoryFilters.length > 0 && (
            <div className="px-4 pb-4">
              <FilterPills
                filters={categoryFilters}
                activeFilter={activeCategory}
                onFilterChange={filterId => setActiveCategory(filterId as AgentCategoryTab)}
              />
            </div>
          )}

          {/* Grouped Agent List */}
          <div className="flex-1 min-h-0 overflow-y-auto px-4 pb-6">
            {agentsLoading ? (
              <div className="flex items-center justify-center h-full text-sm text-neutral-500 dark:text-neutral-400">
                <div className="w-4 h-4 mr-2 border-2 border-current border-t-transparent rounded-full animate-spin" />
                Loading...
              </div>
            ) : filteredAgents.length === 0 ? (
              <div className="flex items-center justify-center text-center h-full">
                <div>
                  <div className="text-neutral-500 dark:text-neutral-400 text-sm mb-2">
                    {searchQuery.trim() ? 'No agents match your search' : 'No agents yet'}
                  </div>
                  <div className="text-xs text-neutral-400 dark:text-neutral-500 mb-4">
                    {searchQuery.trim()
                      ? 'Try adjusting your search or filters'
                      : 'Create your first agent to get started'}
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {filteredGroupedAgents.sortedCategories.map(category => (
                  <div key={category}>
                    {/* Category Header */}
                    <div className="text-xs font-semibold text-neutral-600 dark:text-neutral-400 uppercase tracking-wider mb-2 px-1">
                      {category}
                    </div>
                    {/* Agents in Category */}
                    <div className="space-y-2">
                      {filteredGroupedAgents.groups[category].map(agent => (
                        <div key={agent.id}>
                          {renderAgentItem(agent, currentAgentId === agent.id, () =>
                            setCurrentAgent(agent.id)
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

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

      {showEnhanceSessionDialog && (
        <SessionDialog
          isOpen={showEnhanceSessionDialog}
          onClose={handleEnhanceSessionClose}
          agentId={currentAgentId || AGENT_BUILDER_AGENT_ID}
          provider={enhanceSessionProvider}
          defaultModel={enhanceSessionModel}
          initialMessage={enhanceSessionInitialMessage}
          autoLaunch={enhanceSessionAutoLaunch}
          onAutoLaunchComplete={handleEnhanceAutoLaunchComplete}
          initialSession={enhanceSessionInitialSession}
          messagePlaceholder="Example: Craft an agent that triages customer feedback and files crisp bug reports."
        />
      )}

      {/* Tool Test Modal */}
      <ToolTestModal
        tool={toolTestModalState.tool || null}
        isOpen={toolTestModalState.isOpen}
        onClose={closeToolTestModal}
        onExecuteTool={handleExecuteTool}
        hideBrowserAndContainerProfiles={true}
      />

      {/* Publish Dialog */}
      {current && (
        <PublishModal
          isOpen={publishHook.isPublishDialogOpen}
          onClose={publishHook.handleClosePublishDialog}
          onConfirm={publishHook.handleConfirmPublish}
          confirming={publishHook.confirmingPublish}
          status={publishHook.domainStatus}
          statusMessage={publishHook.statusMessage}
          progress={publishHook.progress}
          errorMessage={publishHook.publishError}
          agentName={current.name}
          isPublished={publishHook.isPublished}
          publicChatUrl={publishHook.publicChatUrl}
          onCopyUrl={publishHook.handleCopyUrl}
          onOpenUrl={publishHook.handleOpenUrl}
          copiedUrl={publishHook.copiedUrl}
          onUnpublish={publishHook.handleUnpublish}
        >
          <PublishConfiguratorDialog
            isPublished={publishHook.isPublished}
            subscriptionTier={publishHook.subscriptionTier}
            generatingApiKey={publishHook.generatingApiKey}
            generatedApiKey={publishHook.generatedApiKey}
            copiedGeneratedKey={publishHook.copiedGeneratedKey}
            generateError={publishHook.generateError}
            onGenerateApiKey={publishHook.handleGenerateApiKey}
            onCopyGeneratedKey={publishHook.handleCopyGeneratedKey}
            chatPreferences={publishHook.chatPreferences}
            requireApiKey={publishHook.requireApiKey}
            onTogglePreference={publishHook.handlePreferenceToggle}
            isPreferenceDisabled={publishHook.isPreferenceDisabled}
            chatConfigError={publishHook.chatConfigError}
          />
        </PublishModal>
      )}
    </div>
  );
}
