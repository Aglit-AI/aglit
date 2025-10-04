/* eslint-disable max-lines */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Clock, Copy, Plus, Search, Settings, Shield, Sparkles, Terminal, Trash2, Upload, Users, Wrench } from 'lucide-react';

import { AgentSecurityConfig, AgentToolContext, ToolName } from '@aglit-ai/types';
import { EnableAgentModal } from '../../components/agents/EnableAgentModal';
import { AgentStatusIndicator } from '../../components/agents/OnlineStatusIndicator';
import { ActionConfig, BaseListItem, DetailPanel, FilterPill, FilterPills, FooterAction, PageFooter, TabConfig, TwoPaneLayout } from '../../components/layouts';
import { ToolTestModal } from '../../components/tools/ToolTestModal';
import { AgentSessionDialog } from '../../components/universal/AgentSessionDialog';
import { GradientButton } from '../../components/universal/GradientButton';
import { API_CONFIG } from '../../config/api';
import api from '../../hooks/api';
import { useAgents, useCreateAgent, useDeleteAgent, useExecuteAgentTool, useGetAgent, useUpdateAgent, useUpdateAgentTools } from '../../hooks/useAgents';
import { useClaudeDesktop } from '../../hooks/useClaudeDesktop';
import { useGemini } from '../../hooks/useGemini';
import { useInfiniteScroll } from '../../hooks/useInfiniteScroll';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { useToast } from '../../hooks/useToast';
import {
  useAllTools,
  useGetUserTools,
  useUserContext
} from '../../hooks/useUser';
import { useAgentStatusStore } from '../../stores/agentStatusStore';
import type { Agent } from '../../stores/agentStore';
import { useAgentStore } from '../../stores/agentStore';
import { useAgentUiStore } from '../../stores/agentUiStore';
import { MCPTool } from '../../types/toolTypes';
import { ApiKeysTab } from './components/tabs/ApiKeysTab';
import { DetailsTab } from './components/tabs/DetailsTab';
import { SecurityTab } from './components/tabs/SecurityTab';
import { ToolsTab } from './components/tabs/ToolsTab';
import { VersionsTab } from './components/tabs/VersionsTab';
import { AGENT_INTERFACE_REFERENCE } from '../../prompts/agentInterfaceReference';

type AgentCategoryTab = 'all' | 'Default' | 'Development' | 'Research' | 'Productivity' | 'System' | 'Uncategorized';

type SessionProvider = 'claude' | 'codex';

const AGENT_BUILDER_AGENT_ID = 'agent-builder';

const prettyJson = (value: unknown) => {
  try {
    return JSON.stringify(value, null, 2);
  } catch (error) {
    console.error('Failed to stringify value for enhancement prompt', error, value);
    return String(value);
  }
};

interface AgentEnhancementPromptArgs {
  agent: Agent;
  formData: AgentDetailsFormData;
  selectedTools: Record<string, boolean>;
  tools: MCPTool[];
  toolContexts: Partial<Record<string, AgentToolContext>>;
  securityConfig?: AgentSecurityConfig;
}

const buildAgentEnhancementPrompt = ({
  agent,
  formData,
  selectedTools,
  tools,
  toolContexts,
  securityConfig,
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
    },
    savedConfiguration: {
      name: agent.name,
      shortDescription: agent.shortDescription,
      categories: agent.categories,
      systemPrompt: agent.systemPrompt,
      picture: agent.picture,
    },
    securityConfig: securityConfig ?? agent.securityConfig,
    remoteAccess: {
      enabled: agent.remoteAccessEnabled,
      domain: agent.remoteAccessDomain,
    },
    enabledTools,
  };

  return [
    'You are the Agent Builder. Help me improve the existing agent below without recreating it from scratch. Review the configuration and propose concrete updates that will make the agent more capable, safer, and easier to maintain. Ask clarifying questions before making major changes if something is unclear.',
    'Agent interface reference (do not paraphrase; use this as the source of truth for field names and semantics):',
    AGENT_INTERFACE_REFERENCE.trim(),
    'Current agent configuration:',
    prettyJson(snapshot),
    'Focus on refining the system prompt, adjusting tool usage, and identifying missing capabilities or risks. Provide updated configuration suggestions and explanations for your recommendations.',
  ].join('\n\n');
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
};

type AgentDetailsFormField = keyof AgentDetailsFormData;
type AgentDetailsFormValue = string | string[];
type AgentDetailsChangeHandler = (field: AgentDetailsFormField, value: AgentDetailsFormValue) => void;

interface DetailsTabContentProps {
  item: Agent;
  formData: AgentDetailsFormData;
  onFormChange: AgentDetailsChangeHandler;
  onSave: () => void;
  onRevert: () => void;
  saveStatus: 'idle' | 'saving' | 'saved';
  onSystemPromptChange: (systemPrompt: string) => void;
}

const DetailsTabContent = ({
  item,
  formData,
  onFormChange,
  onSave,
  onRevert,
  saveStatus,
  onSystemPromptChange,
}: DetailsTabContentProps) => (
  <DetailsTab
    item={item}
    formData={formData}
    onFormChange={(field, value) => onFormChange(field as AgentDetailsFormField, value as AgentDetailsFormValue)}
    onSave={onSave}
    onRevert={onRevert}
    saveStatus={saveStatus}
    onSystemPromptChange={onSystemPromptChange}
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
  />
);

interface SecurityTabContentProps {
  item: Agent;
  onSecurityConfigChange: (config: AgentSecurityConfig) => void;
  onSave: () => void;
  onRevert: () => void;
  saveStatus: 'idle' | 'saving' | 'saved';
}

const SecurityTabContent = ({
  item,
  onSecurityConfigChange,
  onSave,
  onRevert,
  saveStatus,
}: SecurityTabContentProps) => (
  <SecurityTab
    item={item}
    onSecurityConfigChange={onSecurityConfigChange}
    onSave={onSave}
    onRevert={onRevert}
    saveStatus={saveStatus}
  />
);

const ApiKeysTabContent = ({ item }: { item: Agent }) => (
  <ApiKeysTab item={item} />
);

const VersionsTabContent = ({ item }: { item: Agent }) => (
  <VersionsTab item={item} />
);

// For the frontend, we'll use a different approach - let the shell handle path expansion
// The AGLIT_AI_PATH environment variable will be set by the backend/Electron app
// and the shell will expand it when the user runs the command

// Note: Default agents are now identified by the isDefault property and cannot be edited or deleted

// Company configuration for Local Test modal
// Memoized Agent Card Component for performance

// Helper function to get agent icon
const getAgentIcon = (agent: Agent) => {
  const initials = agent.name
    .split(' ')
    .map(part => part.charAt(0))
    .join('')
    .slice(0, 2)
    .toUpperCase();

  if (agent.picture) {
    return (
      <img
        src={agent.picture}
        alt={agent.name}
        className="w-5 h-5 rounded-lg object-cover shadow-sm"
      />
    );
  }
  return (
    <div className="flex h-5 w-5 items-center justify-center rounded-lg bg-cyan-500/20 text-[10px] font-semibold text-cyan-300 border border-cyan-400/30">
      {initials}
    </div>
  );
};

const COMPANY_CONFIGS = {
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic',
    icon: <img src="/anthropic.png" alt="Anthropic" className="w-5 h-5 rounded" />,
    products: [
      {
        id: 'claude-desktop',
        name: 'Claude Desktop',
        description: 'MCP Server integration with Claude Desktop application',
        icon: <img src="/claude.png" alt="Claude Desktop" className="w-4 h-4 rounded" />,
      },
      {
        id: 'claude-cli',
        name: 'Claude CLI',
        description: 'Command line interface for Claude AI',
        icon: <Terminal className="w-4 h-4 text-orange-600 dark:text-orange-400" />,
      },
    ],
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    icon: <img src="/chat-gpt.png" alt="OpenAI" className="w-5 h-5 rounded" />,
    products: [
      {
        id: 'codex-cli',
        name: 'Codex CLI',
        description: 'Code generation and completion via OpenAI CLI',
        icon: <Terminal className="w-4 h-4 text-green-600 dark:text-green-400" />,
      },
    ],
  },
  google: {
    id: 'google',
    name: 'Google',
    icon: <img src="/google.png" alt="Google" className="w-5 h-5 rounded" />,
    products: [
      {
        id: 'gemini-cli',
        name: 'Gemini CLI',
        description: 'MCP server integration with Gemini AI',
        icon: <Terminal className="w-4 h-4 text-blue-600 dark:text-blue-400" />,
      },
    ],
  },
  xai: {
    id: 'xai',
    name: 'xAI',
    icon: <img src="/xai.png" alt="xAI" className="w-5 h-5 rounded" />,
    products: [
      {
        id: 'grok-cli',
        name: 'Grok CLI',
        description: 'Future integration with Grok AI (coming soon)',
        icon: <Terminal className="w-4 h-4 text-purple-600 dark:text-purple-400" />,
      },
    ],
  },
} as const;

export function AgentsPage() {
  const toast = useToast();
  const {
    agents,
    currentAgentId,
    createAgent,
    renameAgent,
    setCurrentAgent,
    setAgentTools,
    setAgentToolContext,
  } = useAgentStore();

  const pendingAction = useAgentUiStore(state => state.pendingAction);
  const clearPendingAction = useAgentUiStore(state => state.clearPendingAction);

  // User context for tier-based features
  const { subscription } = useUserContext();

  // Agent category tab state
  const [activeCategory, setActiveCategory] = useState<AgentCategoryTab>('all');

  // Search state
  const [searchQuery, setSearchQuery] = useState('');

  // Installation info state for CLI commands
  const [installationInfo, setInstallationInfo] = useState<{
    mcpStandalonePath?: string;
    nodeExecutablePath?: string;
    loading: boolean;
    error?: string;
  }>({ loading: true });

  // Agent creation modal state
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);

  // Ref for auto-scrolling to newly created agents
  const agentListRef = useRef<HTMLDivElement>(null);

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

  // Get additional methods from the store
const setAgentDescription = useAgentStore(state => state.setAgentDescription);
const setAgentShortDescription = useAgentStore(state => state.setAgentShortDescription);
const setAgentPicture = useAgentStore(state => state.setAgentPicture);
const setAgentCategories = useAgentStore(state => state.setAgentCategories);
const setAgentStartDirectory = useAgentStore(state => state.setAgentStartDirectory);
const setAgentSecurityConfig = useAgentStore(state => state.setAgentSecurityConfig);
  const setAgentRemoteAccess = useAgentStore(state => state.setAgentRemoteAccess);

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
        count: categoryCounts[category]
      }))
    ];
  }, [backendAgents, categoryCounts]);

  // Transform agents to AgentListItem format
  const transformedAgents = useMemo((): AgentListItem[] => {
    return (backendAgents || []).map(agent => {
      const { tags: _legacyTags, ...rest } = agent;
      const categoryTags = (agent.categories || [])
        .filter(category => category !== 'Default') // Don't show Default as a badge
        .map(category => ({
          id: category,
          name: category,
          color: undefined
        }));

      return {
        ...rest,
        description: agent.shortDescription || agent.systemPrompt || 'No description available',
        createdAt: agent.createdAt || new Date().toISOString(),
        isActive: agent.remoteAccessEnabled ?? false,
        tags: categoryTags
      };
    });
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
    const agentsToFilter = transformedAgents;

    // For "all" category, include all agents, otherwise filter by category
    let filtered = activeCategory === 'all'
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

    return filtered;
  }, [transformedAgents, activeCategory, searchQuery]);

  // Create filtered grouped agents for display
  const filteredGroupedAgents = useMemo(() => {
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

    return { groups, sortedCategories };
  }, [filteredAgents]);

  // All categories are accessible (no permission restrictions for categories)
  const hasFullTabAccess = true;

  // Infinite scroll for agents list
  const { visibleItems: visibleAgents, hasMoreItems, containerRef } = useInfiniteScroll(filteredAgents, {
    itemsPerPage: 30,
    threshold: 150,
    enabled: filteredAgents.length > 30 // Only enable for larger lists
  });

  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const current = (backendAgents || []).find(a => a.id === currentAgentId) || null;
  const currentAgentStatus = useAgentStatusStore(state =>
    currentAgentId ? state.getAgentStatus(currentAgentId) : null
  );
  const remoteAccessEnabled = currentAgentStatus?.remoteAccessEnabled || false;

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
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');

  // Derived state for save-related variables
  const saveLoading = saveStatus === 'saving';


  const [isDevMode, setIsDevMode] = useState(false); // TODO: Connect to actual settings store
  const [activeTab, setActiveTab] = useState<
    'details' | 'tools' | 'security' | 'versions' | 'evaluation' | 'api-keys'
  >('details');
  const { getUserTools } = useGetUserTools();
  const { executeAgentTool } = useExecuteAgentTool();
  const { updateAgentTools } = useUpdateAgentTools();
  const {
    data: agentConfig,
    isLoading: agentLoading,
    refetch: refetchAgentConfig,
  } = useGetAgent(currentAgentId || '');

  // Check if tools selection has changed from saved state
  const hasToolsChanges = useMemo(() => {
    if (!agentConfig) return false;

    const currentSelectedTools = Object.entries(selected)
      .filter(([, isSelected]) => Boolean(isSelected))
      .map(([toolId]) => toolId)
      .sort();

    const savedTools = [...(agentConfig.toolIds || [])].sort();

    return JSON.stringify(currentSelectedTools) !== JSON.stringify(savedTools);
  }, [selected, agentConfig]);

  // Check if tool contexts have changed
  const hasToolContextChanges = useMemo(() => {
    if (!agentConfig) return false;
    const savedContexts = agentConfig.toolIdToAgentSpecificToolContext || {};
    const currentContexts = toolIdToAgentSpecificToolContext;

    // Check if contexts are different
    return JSON.stringify(savedContexts) !== JSON.stringify(currentContexts);
  }, [toolIdToAgentSpecificToolContext, agentConfig]);

  const hasUnsavedChanges = hasToolsChanges || hasToolContextChanges;

  // Consolidated Publish modal state
  const [showPublishModal, setShowPublishModal] = useState(false);
  const [activeCompanyTab, setActiveCompanyTab] = useState<
    'anthropic' | 'openai' | 'google' | 'xai'
  >('anthropic');
  type ActiveProductsState = {
    anthropic: 'claude-desktop' | 'claude-cli';
    openai: 'codex-cli';
    google: 'gemini-cli';
    xai: 'grok-cli';
  };
  const [activeProducts, setActiveProducts] = useState<ActiveProductsState>({
    anthropic: 'claude-desktop',
    openai: 'codex-cli',
    google: 'gemini-cli',
    xai: 'grok-cli',
  });

  useEffect(() => {
    if (!pendingAction) return;

    const { agentId, action } = pendingAction;

    if (agentId) {
      if (currentAgentId !== agentId) {
        setCurrentAgent(agentId);
      }

      if (action === 'enableLocally' || action === 'enableRemotely') {
        setShowPublishModal(true);
      }
    }

    clearPendingAction();
  }, [
    pendingAction,
    currentAgentId,
    setCurrentAgent,
    clearPendingAction,
    setShowPublishModal,
  ]);

  // Use Gemini hook
  const {
    configStatus: geminiConfigStatus,
    instructions: geminiInstructions,
    mcpStatus,
    startGeminiCLI,
    checkMCPStatus,
    configureMCP,
    disableMCP,
  } = useGemini();

  // Use Claude Desktop hook
  const {
    configStatus: claudeConfigStatus,
    claudeStatus,
    checkClaudeDesktopStatus,
    configureClaudeDesktop,
    disableClaudeDesktop,
  } = useClaudeDesktop();

  // Throttle status checks to once per minute per agent/product combination
  const lastStatusCheckRef = useRef<Record<string, number>>({});

  // Check status when Publish modal opens or company/product changes (throttled)
  useEffect(() => {
    if (showPublishModal && current?.id) {
      const checkCurrentProductStatus = async () => {
        try {
          const currentProduct = activeCompanyTab === 'anthropic'
            ? activeProducts.anthropic
            : activeCompanyTab === 'google'
            ? activeProducts.google
            : activeCompanyTab === 'openai'
            ? activeProducts.openai
            : activeProducts.xai;

          const statusKey = `${current.id}-${activeCompanyTab}-${currentProduct}`;
          const now = Date.now();
          const lastCheck = lastStatusCheckRef.current[statusKey] || 0;

          // Only check if it's been more than 60 seconds since last check
          if (now - lastCheck < 60000) {
            return;
          }

          lastStatusCheckRef.current[statusKey] = now;

          if (activeCompanyTab === 'anthropic' && activeProducts.anthropic === 'claude-desktop') {
            await checkClaudeDesktopStatus(current.id);
          } else if (activeCompanyTab === 'google' && activeProducts.google === 'gemini-cli') {
            await checkMCPStatus(current.id);
          }
          // TODO: Add status checking for other products when implemented
        } catch (error) {
          console.error(
            'Failed to check status for',
            activeCompanyTab,
            activeProducts[activeCompanyTab],
            ':',
            error
          );
        }
      };

      // Add a small delay to prevent immediate requests on modal open
      const timeoutId = setTimeout(checkCurrentProductStatus, 200);
      return () => clearTimeout(timeoutId);
    }
  }, [
    showPublishModal,
    current?.id,
    activeCompanyTab,
    activeProducts,
    checkMCPStatus,
    checkClaudeDesktopStatus,
  ]);

  // Settings modal state
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [editingName, setEditingName] = useState('');
  const [toolTestModalState, setToolTestModalState] = useState<{ isOpen: boolean; tool?: any }>({ isOpen: false });

  // Clone Agent Modal state
  const [showCloneModal, setShowCloneModal] = useState(false);

  // Enhance session state
  const [showEnhanceSessionDialog, setShowEnhanceSessionDialog] = useState(false);
  const [enhanceSessionProvider, setEnhanceSessionProvider] = useState<SessionProvider>('claude');
  const [enhanceSessionInitialMessage, setEnhanceSessionInitialMessage] = useState('');
  const preferredProviderRef = useRef<SessionProvider>('claude');

  const fetchPreferredProvider = useCallback(async (): Promise<SessionProvider> => {
    try {
      const response = await api.call<{
        success: boolean;
        settings: { llmProvider?: 'anthropic' | 'openai' };
      }>({
        method: 'GET',
        path: '/system/user-settings',
      });

      if (response.success && response.settings.llmProvider) {
        return response.settings.llmProvider === 'anthropic' ? 'claude' : 'codex';
      }

      return enhanceSessionProvider;
    } catch (error) {
      console.error('❌ [AgentsPage] Failed to resolve preferred provider:', error);
      return enhanceSessionProvider;
    }
  }, [enhanceSessionProvider]);

  // Details tab state
  const [detailsSaveStatus, setDetailsSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [detailsFormData, setDetailsFormData] = useState<AgentDetailsFormData>({
    name: '',
    systemPrompt: '',
    shortDescription: '',
    picture: '',
    categories: [] as string[],
    startDirectory: '',
  });

  const handleDetailsFormChange = useCallback<AgentDetailsChangeHandler>((field, value) => {
    setDetailsFormData(prev => ({
      ...prev,
      [field]: value as AgentDetailsFormData[AgentDetailsFormField],
    }));
  }, []);

  const handleDetailsSystemPromptChange = useCallback((systemPrompt: string) => {
    setDetailsFormData(prev => ({ ...prev, systemPrompt }));
  }, []);

  // Check if details form has changes (after all useState declarations)
  const detailsComparisonSource = agentConfig ?? current;

  const currentDetailsSnapshot = useMemo(() => {
    return JSON.stringify({
      name: detailsFormData.name || '',
      systemPrompt: detailsFormData.systemPrompt || '',
      shortDescription: detailsFormData.shortDescription || '',
      picture: detailsFormData.picture || '',
      categories: [...(detailsFormData.categories || [])],
      startDirectory: detailsFormData.startDirectory.trim(),
    });
  }, [detailsFormData]);

  const savedDetailsSnapshot = useMemo(() => {
    if (!detailsComparisonSource) return null;
    return JSON.stringify({
      name: detailsComparisonSource.name || '',
      systemPrompt: detailsComparisonSource.systemPrompt || '',
      shortDescription: detailsComparisonSource.shortDescription || '',
      picture: detailsComparisonSource.picture || '',
      categories: [...(detailsComparisonSource.categories || [])],
      startDirectory: detailsComparisonSource.startDirectory
        ? detailsComparisonSource.startDirectory.trim()
        : '',
    });
  }, [detailsComparisonSource]);

  const hasDetailsChanges = savedDetailsSnapshot !== null && currentDetailsSnapshot !== savedDetailsSnapshot;

  // Combined unsaved changes state (after all useState declarations)
  const hasAnyUnsavedChanges = hasUnsavedChanges || hasDetailsChanges || detailsSaveStatus === 'saving';

  useUnsavedChangesGuard(
    'agents-page',
    hasAnyUnsavedChanges,
    'You have unsaved changes on the Agents page. Navigating away will discard them. Continue?'
  );

  // Initialize form data when current agent changes
  React.useEffect(() => {
    if (current) {
      setDetailsFormData({
        name: current.name || '',
        systemPrompt: current.systemPrompt || '',
        shortDescription: current.shortDescription || '',
        picture: current.picture || '',
        categories: current.categories || [],
        startDirectory: current.startDirectory || '',
      });
    }
  }, [current]);

  // Security tab state
  const [securitySaveStatus, setSecuritySaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');

  const enableForClaude = async () => {
    if (!current) return;
    await configureClaudeDesktop(current.id, true);
  };

  const enableForGemini = async () => {
    if (!current) return;
    // Configure MCP and then automatically start Gemini CLI
    await configureMCP(current.id, true); // Configure with auto-cleanup
    await startGeminiCLI(current.id); // Automatically start after configuration
  };

  const disableForGemini = async () => {
    if (!current) return;
    await disableMCP(current.id);
  };

  const disableForClaude = async () => {
    if (!current) return;
    await disableClaudeDesktop(current.id, true);
  };

  const startClaudeDesktop = async () => {
    if (!current) return;
    // For now, just call configure with autoRestart=true to start Claude Desktop
    await configureClaudeDesktop(current.id, true);
  };

  const baseApiUrl = useMemo(() => API_CONFIG.BASE_URL.replace(/\/$/, ''), []);

  const handleCopy = (value: string | undefined) => {
    if (!value) return;
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(value).catch(error => {
        console.error('Failed to copy text:', error);
      });
    }
  };

  const cliSnippets = useMemo(() => {
    if (!current)
      return {} as Record<
        string,
        { description: string; command?: string; notes?: string[]; disabled?: boolean }
      >;

    const localMcpUrl = `${baseApiUrl}/${current.id}/mcp`;
    const executeEndpoint = `${baseApiUrl}/agents/${current.id}/tools/execute`;
    const defaultServerName = current.id.replace(/[^a-zA-Z0-9_-]/g, '-');

    // Check environment once for all commands
    const isDevelopment = process.env.NODE_ENV === 'development' ||
                         window.location.hostname === 'localhost' ||
                         window.location.hostname === '127.0.0.1';

    // Generate aglit command based on environment
    const getAglitCommand = (app: string) => {
      if (isDevelopment) {
        // For development, use full path relative to project root
        return `node packages/cli/bin/aglit.js -a ${current.id} -app ${app}`;
      } else {
        // For production, use the bundled CLI with the bundled Node.js
        const nodeExecutable = installationInfo.nodeExecutablePath || 'node';
        return `"${nodeExecutable}" cli/bin/aglit.js -a ${current.id} -app ${app}`;
      }
    };

    return {
      'claude-cli': {
        description:
          'Configure Claude CLI to use this agent with automatic server setup.',
        command: getAglitCommand('claude-cli'),
        notes: [
          'Requires Claude CLI 0.3.0+ with MCP beta enabled in Anthropic settings.',
          'Uses bundled Node.js for consistent version compatibility.',
          'Automatically removes existing servers and adds this agent.',
          isDevelopment ?
            'Run from project root directory for development.' :
            'If "aglit" command not found, run "npm run install-cli" from app directory.',
          `Manual fallback: POST JSON-RPC payloads to ${executeEndpoint}.`,
        ],
      },
      'gemini-cli': {
        description: "Configure Gemini CLI to use this agent's MCP server.",
        command: getAglitCommand('gemini-cli'),
        notes: [
          'Requires Gemini CLI: npm install -g @google-ai/generative-ai-cli',
          'Will check for existing MCP server configuration.',
          'Starts Gemini CLI with restricted server access for this agent.',
        ],
      },
      'codex-cli': {
        description: "Configure OpenAI CLI to use this agent's tools via MCP.",
        command: getAglitCommand('codex-cli'),
        notes: [
          'Requires OpenAI CLI and OPENAI_API_KEY environment variable.',
          'Demonstrates MCP tool integration with OpenAI models.',
          'Uses gpt-4o-mini model for tool demonstration.',
        ],
      },
      'grok-cli': {
        description:
          'Grok CLI integration is coming soon. Use the aglit CLI once xAI releases tooling.',
        command: getAglitCommand('grok-cli'),
        notes: [
          'Grok CLI integration is not yet available.',
          'xAI has not released official MCP or CLI tools.',
          'This command will show placeholder information until tooling is available.',
        ],
        disabled: true,
      },
    } satisfies Record<
      string,
      { description: string; command?: string; notes?: string[]; disabled?: boolean }
    >;
  }, [baseApiUrl, current, mcpStatus?.serverName, installationInfo]);

  const renderCliSnippet = (productId: string) => {
    const snippet = cliSnippets[productId];
    if (!snippet) return null;

    return (
      <div className="mt-4 space-y-2">
        <p className="text-xs text-neutral-700 dark:text-neutral-300">{snippet.description}</p>
        {snippet.command && !snippet.disabled ? (
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold text-neutral-700 dark:text-neutral-300">
                Run in terminal
              </span>
              <button
                onClick={() => handleCopy(snippet.command)}
                className="px-2 py-1 text-xs bg-neutral-200 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300 rounded hover:bg-neutral-300 dark:hover:bg-neutral-700 transition-colors"
              >
                Copy
              </button>
            </div>
            <pre className="text-xs text-neutral-800 dark:text-neutral-200 bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 rounded-lg px-3 py-2 whitespace-pre overflow-x-auto">
              {snippet.command}
            </pre>
          </div>
        ) : null}
        {snippet.notes && snippet.notes.length > 0 && (
          <ul className="text-xs text-neutral-600 dark:text-neutral-400 space-y-1 list-disc list-inside">
            {snippet.notes.map((note, index) => (
              <li key={`${productId}-note-${index}`}>{note}</li>
            ))}
          </ul>
        )}
        {snippet.disabled && (
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Command templates will appear here once the CLI is available.
          </p>
        )}
      </div>
    );
  };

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

  // Fetch installation info for CLI commands
  useEffect(() => {
    const fetchInstallationInfo = async () => {
      try {
        setInstallationInfo({ loading: true });
        const response = await api.call({ method: 'GET', path: '/system/installation-info' });

        if (response.success && response.installation) {
          setInstallationInfo({
            mcpStandalonePath: response.installation.mcpStandalonePath,
            nodeExecutablePath: response.installation.nodeExecutablePath,
            loading: false
          });
        } else {
          setInstallationInfo({
            loading: false,
            error: 'Failed to fetch installation info'
          });
        }
      } catch (error) {
        console.error('Failed to fetch installation info:', error);
        setInstallationInfo({
          loading: false,
          error: error instanceof Error ? error.message : 'Unknown error'
        });
      }
    };

    fetchInstallationInfo();
  }, []);

  // Filter out system tools from the agents page - they shouldn't be configurable per agent
  const allTools = allToolsRaw.filter(tool => tool.providerId !== 'system');

  // Enhance allTools with schema data from agent's tool contexts if available
  const enhancedTools = useMemo(() => {
    if (!agentConfig?.toolIdToAgentSpecificToolContext) return allTools;

    return allTools.map(tool => {
      const toolContext = agentConfig.toolIdToAgentSpecificToolContext[tool.id as ToolName];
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

  useEffect(() => {
    if (!agentConfig || agentLoading || !currentAgentId) return;

    // Extract tool names from the agent config
    const toolIds = agentConfig.toolIds;

    // Set selected tools
    const map: Record<string, boolean> = {};
    toolIds.forEach(t => (map[t] = true));
    setSelected(map);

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
    });

    // Update the agent in the store with the loaded data
    setAgentTools(currentAgentId, toolIds as ToolName[]);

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
  ]);

  const handleToggle = useCallback((name: string) => {
    setSelected(prev => ({ ...prev, [name]: !prev[name] }));
  }, []);

  const handleToolContextChange = useCallback(
    (toolId: string, context: Partial<AgentToolContext>) => {
      settoolIdToAgentSpecificToolContext(prev => ({
        ...prev,
        [toolId]: { ...prev[toolId], ...context },
      }));
    },
    [],
  );

  const handleSave = useCallback(async () => {
    if (!current) return;
    setSaveStatus('saving');
    const names = enhancedTools.filter(t => selected[t.id]).map(t => t.id as ToolName);
    setAgentTools(current.id, names);

    try {
      names.forEach(toolId => {
        const context = toolIdToAgentSpecificToolContext[toolId];
        if (context) {
          setAgentToolContext(current.id, toolId, context);
        }
      });

      const contextToPersist: Partial<Record<string, AgentToolContext>> = {};

      names.forEach(toolId => {
        const context = toolIdToAgentSpecificToolContext[toolId];
        if (context) {
          contextToPersist[toolId] = {
            ...context,
          };
        }
      });

      const updatedAgent = await updateAgentTools(current.id, names, contextToPersist);
      settoolIdToAgentSpecificToolContext(updatedAgent.toolIdToAgentSpecificToolContext || {});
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
  ]);

  const handleRevert = useCallback(async () => {
    if (!current || !agentConfig) return;

    const sel: Record<string, boolean> = {};
    agentConfig.toolIds.forEach(toolName => (sel[toolName] = true));
    setSelected(sel);

    settoolIdToAgentSpecificToolContext(agentConfig.toolIdToAgentSpecificToolContext || {});
    setSaveStatus('idle');
  }, [agentConfig, current, setSelected, settoolIdToAgentSpecificToolContext, setSaveStatus]);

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
        });
      }
      setDetailsSaveStatus('idle');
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
      const updates = {
        name: detailsFormData.name.trim() || current.name,
        systemPrompt: detailsFormData.systemPrompt,
        shortDescription: detailsFormData.shortDescription,
        picture: detailsFormData.picture,
        categories: detailsFormData.categories,
        startDirectory: trimmedStartDirectory || undefined,
      };

      const updatedAgent = await updateAgentMutation.mutateAsync({
        agentId: current.id,
        updates,
      });

      // Sync local stores with the persisted agent
      renameAgent(current.id, updatedAgent.name || updates.name);
      setAgentDescription(current.id, updatedAgent.systemPrompt || updates.systemPrompt);
      setAgentShortDescription(current.id, updatedAgent.shortDescription || updates.shortDescription);
      setAgentPicture(current.id, updatedAgent.picture || updates.picture);
      setAgentCategories(current.id, updatedAgent.categories || updates.categories || []);
      setAgentStartDirectory(current.id, updatedAgent.startDirectory ?? updates.startDirectory);

      setDetailsFormData({
        name: updatedAgent.name || updates.name || '',
        systemPrompt: updatedAgent.systemPrompt || updates.systemPrompt || '',
        shortDescription: updatedAgent.shortDescription || updates.shortDescription || '',
        picture: updatedAgent.picture || updates.picture || '',
        categories: updatedAgent.categories || updates.categories || [],
        startDirectory: updatedAgent.startDirectory ?? updates.startDirectory ?? '',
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
    setAgentStartDirectory,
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
    });
    setDetailsSaveStatus('idle');
  }, [current, agentConfig]);

  const handleSecuritySave = useCallback(async () => {
    if (!current) return;
    setSecuritySaveStatus('saving');

    try {
      setAgentSecurityConfig(current.id, current.securityConfig || {});

      setSecuritySaveStatus('saved');
      setTimeout(() => setSecuritySaveStatus('idle'), 1500);
    } catch (e) {
      console.error('Failed to save security configuration:', e);
      setSecuritySaveStatus('idle');
    }
  }, [current, setAgentSecurityConfig]);

  const handleSecurityRevert = useCallback(() => {
    if (!current || !agentConfig) return;
    setAgentSecurityConfig(current.id, agentConfig.securityConfig || {});
    setSecuritySaveStatus('idle');
  }, [agentConfig, current, setAgentSecurityConfig]);

  const onSecurityConfigChange = useCallback((securityConfig: AgentSecurityConfig) => {
    if (!current) return;
    setAgentSecurityConfig(current.id, securityConfig);
  }, [current, setAgentSecurityConfig]);

  const handleRenameAgent = async () => {
    if (!current || !editingName.trim()) return;
    try {
      // Update backend first using the unified API call pattern
      await api.call({
        method: 'PUT',
        path: '/agents/:agentId',
        params: { agentId: current.id },
        body: { name: editingName.trim() }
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

  useEffect(() => {
    void fetchPreferredProvider();
  }, [fetchPreferredProvider]);

  const handleEnhanceAgent = useCallback(async () => {
    if (!current) {
      toast.error('Select an agent to enhance first.');
      return;
    }

    if (current.isDefault) {
      toast.info('Default agents cannot be enhanced.');
      return;
    }

    try {
      const prompt = buildAgentEnhancementPrompt({
        agent: current,
        formData: detailsFormData,
        selectedTools: selected,
        tools: enhancedTools,
        toolContexts: toolIdToAgentSpecificToolContext,
        securityConfig: agentConfig?.securityConfig ?? current.securityConfig,
      });

      const provider = await fetchPreferredProvider();

      setEnhanceSessionInitialMessage(prompt);
      setEnhanceSessionProvider(provider);
      setShowEnhanceSessionDialog(true);
    } catch (error) {
      console.error('Failed to prepare agent enhancement session:', error);
      toast.error('Unable to start enhancement session. Please try again.');
    }
  }, [
    agentConfig,
    current,
    detailsFormData,
    fetchPreferredProvider,
    enhancedTools,
    selected,
    toast,
    toolIdToAgentSpecificToolContext,
  ]);

  const handleTestTool = useCallback((tool: MCPTool) => {
    openToolTestModal(tool);
  }, []);

  const handleExecuteTool = useCallback(async (tool: MCPTool, parameters: Record<string, any>, browserProfileId?: string, terminalProfileId?: string) => {
    try {
      const agentId = current?.id || 'default';

      const body: any = {
        params: {
          name: tool.id,
          arguments: parameters
        }
      };

      // Add profile information if provided
      if (browserProfileId || terminalProfileId) {
        body.profiles = {};
        if (browserProfileId) body.profiles.browser = browserProfileId;
        if (terminalProfileId) body.profiles.terminal = terminalProfileId;
      }

      const result = await api.call({
        method: 'POST',
        path: `/agents/${agentId}/tools/execute`,
        body
      });

      return result;
    } catch (error) {
      console.error('Tool execution failed:', error);
      throw error;
    }
  }, [current?.id]);

  // Actions for detail panel
  const actions: ActionConfig[] = current ? [
    {
      id: 'test-publish',
      label: 'Enable',
      variant: 'primary',
      size: 'md',
      icon: <Upload size={16} />,
      onClick: () => setShowPublishModal(true)
    },
    {
      id: 'enhance',
      label: 'Enhance',
      variant: 'secondary',
      icon: <Sparkles size={16} />,
      onClick: () => { void handleEnhanceAgent(); },
      disabled: current.isDefault
    }
  ] : [];

  // Footer actions configuration
  const isAnySaving = saveLoading || detailsSaveStatus === 'saving';

  const leftFooterActions: FooterAction[] = current ? [
    {
      id: 'revert',
      label: 'Revert',
      variant: 'secondary',
      onClick: handleCombinedRevert,
      disabled: !hasAnyUnsavedChanges || isAnySaving || current.isDefault,
      tooltip: current.isDefault ? 'Default agents cannot be changed' : undefined
    },
    {
      id: 'delete',
      label: 'Delete',
      variant: 'danger',
      icon: <Trash2 size={16} />,
      onClick: handleDelete,
      disabled: isAnySaving || current.isDefault,
      tooltip: current.isDefault ? 'Default agents cannot be deleted' : undefined
    }
  ] : [];

  const rightFooterActions: FooterAction[] = current ? [
    {
      id: 'save',
      label: 'Save Changes',
      variant: 'primary',
      onClick: handleCombinedSave,
      disabled: !hasAnyUnsavedChanges || current.isDefault,
      loading: isAnySaving,
      tooltip: current.isDefault ? 'Default agents cannot be changed' : undefined
    }
  ] : [];

  const tabs: TabConfig[] = useMemo(() => [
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
      },
    },
    {
      id: 'tools',
      label: 'Tools',
      icon: <Wrench size={16} />,
      component: ToolsTabContent,
      additionalProps: {
        allTools: enhancedTools,
        toolsLoading,
        toolsError,
        selectedTools: selected,
        toolIdToAgentSpecificToolContext,
        onToggleTool: handleToggle,
        onToolContextChange: handleToolContextChange,
        onTestTool: handleTestTool,
        onSave: handleSave,
        onRevert: handleRevert,
        saveStatus,
        availableDelegationAgents: delegationAgents,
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
      },
    },
    {
      id: 'api-keys',
      label: 'API Keys',
      icon: <Users size={16} />,
      component: ApiKeysTabContent,
    },
    {
      id: 'versions',
      label: 'Versions',
      icon: <Clock size={16} />,
      component: VersionsTabContent,
    },
  ], [
    detailsFormData,
    handleDetailsFormChange,
    handleDetailsSave,
    handleDetailsRevert,
    detailsSaveStatus,
    handleDetailsSystemPromptChange,
    enhancedTools,
    toolsLoading,
    toolsError,
    selected,
    toolIdToAgentSpecificToolContext,
    handleToggle,
    handleToolContextChange,
    handleTestTool,
    handleSave,
    handleRevert,
    saveStatus,
    delegationAgents,
    onSecurityConfigChange,
    handleSecuritySave,
    handleSecurityRevert,
    securitySaveStatus,
  ]);

  // Custom render function for agent list items
  const renderAgentItem = React.useCallback((agent: AgentListItem, isSelected: boolean, onClick: () => void) => (
    <div
      key={agent.id}
      className={`px-4 py-3 rounded-xl text-sm transition-all duration-300 cursor-pointer ${
        isSelected
          ? 'sidebar-selected text-white shadow-lg'
          : 'glass-light border border-primary-200/30 hover:bg-primary-50/80 dark:hover:bg-primary-900/20 text-neutral-700 dark:text-neutral-300'
      }`}
      onClick={onClick}
    >
      <div className="flex items-start gap-3 relative">
        {/* Online Status Indicator */}
        <div className="absolute top-0 right-0">
          <AgentStatusIndicator agentId={agent.id} size="sm" />
        </div>

        {/* Agent Icon */}
        <div
          className={`p-2 rounded-lg ${
            isSelected
              ? 'bg-white/15 text-white'
              : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300'
          }`}
        >
          {getAgentIcon(agent)}
        </div>

        {/* Agent Content */}
        <div className="flex-1 min-w-0 pr-6">
          <div className={`font-medium truncate ${isSelected ? 'text-white' : ''}`}>
            {agent.name}
          </div>
          <div
            className={`text-xs leading-relaxed line-clamp-2 ${
              isSelected ? 'text-white/80' : 'text-neutral-500 dark:text-neutral-400'
            }`}
          >
            {agent.description}
          </div>
        </div>
      </div>
    </div>
  ), []);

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
                  createAgentMutation.mutate({
                    name: 'New Agent',
                    systemPrompt: 'You are a helpful AI assistant.',
                    toolIds: [],
                  }, {
                    onSuccess: (newAgent) => {
                      setCurrentAgent(newAgent.id);
                    }
                  });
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
                onFilterChange={(filterId) => setActiveCategory(filterId as AgentCategoryTab)}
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
                    {searchQuery.trim() ? 'Try adjusting your search or filters' : 'Create your first agent to get started'}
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
                          {renderAgentItem(agent, currentAgentId === agent.id, () => setCurrentAgent(agent.id))}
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
        <div className="flex-1 flex flex-col min-h-0">
          <DetailPanel
            item={current}
            tabs={tabs}
            actions={actions}
            loading={agentLoading}
            title={current?.name || 'Agent'}
            subtitle={current?.shortDescription || 'AI Agent Configuration'}
            quickActions={current ? [
              {
                id: 'clone',
                icon: <Copy size={14} />,
                onClick: () => setShowCloneModal(true),
                title: 'Clone agent'
              }
            ] : []}
            emptyStateTitle="Select an agent"
            emptyStateDescription="Choose an agent from the list to view its details and configuration"
            headerPaddingClassName="px-6 sm:px-8 lg:px-12"
            tabPaddingClassName="px-6 sm:px-8 lg:px-12"
            contentPaddingClassName="px-6 sm:px-8 lg:px-12"
          />

          {/* Fixed footer - only render if there are actions */}
          {(leftFooterActions.length > 0 || rightFooterActions.length > 0) && (
            <div className="h-[70px] border-t border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800">
              <PageFooter
                leftActions={leftFooterActions}
                rightActions={rightFooterActions}
                className="h-full"
                paddingClassName="px-6 sm:px-8 lg:px-12"
              />
            </div>
          )}
        </div>
      </TwoPaneLayout>

      {/* Agent Publish Modal (Test & Publish) */}
      {current && (
        <EnableAgentModal
          isOpen={showPublishModal}
          onClose={() => setShowPublishModal(false)}
          agent={current}
          onSuccess={() => {
            // Refresh agent status when remote access is enabled
            if (current.id) {
              useAgentStatusStore.getState().refreshAgent(current.id);
            }
          }}
        />
      )}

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
                      name: `${current.name} (Copy)`,
                      systemPrompt: current.systemPrompt || '',
                      toolIds: current.toolIds || [],
                      shortDescription: current.shortDescription || '',
                      categories: current.categories || [],
                      securityConfig: current.securityConfig || {},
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

      <AgentSessionDialog
        isOpen={showEnhanceSessionDialog}
        onClose={() => setShowEnhanceSessionDialog(false)}
        agentId={AGENT_BUILDER_AGENT_ID}
        provider={enhanceSessionProvider}
        initialMessage={enhanceSessionInitialMessage}
        shouldPrefillInitialMessage={false}
        messagePlaceholder="help me point the electron path to my project, or give it access to the browser tools, and etc."
        enhancementTarget={current ? {
          id: current.id,
          name: current.name || 'Untitled Agent',
          description: current.shortDescription || current.description || agentConfig?.shortDescription || agentConfig?.description || null,
          version: agentConfig?.version ?? null,
          updatedAt: agentConfig?.updatedAt ?? null
        } : null}
      />

      {/* Tool Test Modal */}
      <ToolTestModal
        tool={toolTestModalState.tool || null}
        isOpen={toolTestModalState.isOpen}
        onClose={closeToolTestModal}
        onExecuteTool={handleExecuteTool}
        hideBrowserAndTerminalProfiles={true}
      />
    </div>
  );
}
