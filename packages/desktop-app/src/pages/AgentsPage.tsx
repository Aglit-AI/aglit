/* eslint-disable max-lines */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom';

import { Building, Check, Clock, Edit2, Globe, Plus, Save, Search, Settings, Shield, Terminal, Trash2, Upload, Users, Wrench } from 'lucide-react';

import { AgentSecurityConfig, AgentToolContext, ToolName } from '../../shared/types/agent-types';
import { AgentTabs } from '../components/agents/AgentTabs';
import { AgentStatusIndicator } from '../components/agents/OnlineStatusIndicator';
import { ActionConfig, DetailHeader, TabConfig } from '../components/layouts';
import { FlexibleTabs } from '../components/universal/FlexibleTabs';
import { TabContent } from '../components/universal/TabContent';
import { GradientButton } from '../components/universal/GradientButton';
import { UpgradePlanDialog } from '../components/universal/UpgradePlanDialog';
import { API_CONFIG } from '../config/api';
import api from '../hooks/api';
import { useAgents, useCreateAgent, useExecuteAgentTool, useGetAgent, useUpdateAgentTools } from '../hooks/useAgents';
import { useClaudeDesktop } from '../hooks/useClaudeDesktop';
import { useGemini } from '../hooks/useGemini';
import { useInfiniteScroll } from '../hooks/useInfiniteScroll';
import {
  canAccessOrgAgents,
  canAccessPersonalAgents,
  canAccessTeamAgents,
  hasFullOrgAccess,
  hasFullPersonalAccess,
  hasFullTeamAccess,
  useAllTools,
  useGetUserTools,
  useUserContext,
} from '../hooks/useUser';
import { useAgentStatusStore } from '../stores/agentStatusStore';
import { AgentScope, useAgentStore } from '../stores/agentStore';
import { useAgentUiStore } from '../stores/agentUiStore';
import { MCPTool } from '../types/toolTypes';
import { ApiKeysTab } from './agent/components/tabs/ApiKeysTab';
import { DetailsTab } from './agent/components/tabs/DetailsTab';
import { RemoteAccessModal } from './agent/components/tabs/RemoteAccessModal';
import { SecurityTab } from './agent/components/tabs/SecurityTab';
import { ToolsTab } from './agent/components/tabs/ToolsTab';
import { VersionsTab } from './agent/components/tabs/VersionsTab';

type AgentScopeTab = 'all' | 'local' | 'personal' | 'team' | 'organization';

// For the frontend, we'll use a different approach - let the shell handle path expansion
// The AGLIT_AI_PATH environment variable will be set by the backend/Electron app
// and the shell will expand it when the user runs the command

// Note: Default agents are now identified by the isDefault property and cannot be edited or deleted

// Company configuration for Local Test modal
// Memoized Agent Card Component for performance
const MemoizedAgentCard = React.memo(({ agent, isSelected, onSelect }: {
  agent: any;
  isSelected: boolean;
  onSelect: (id: string) => void;
}) => (
  <div key={agent.id}>
    <div
      data-agent-id={agent.id}
      className={`px-4 py-3 rounded-xl text-sm transition-all duration-300 cursor-pointer ${
        isSelected
          ? 'sidebar-selected text-white shadow-lg'
          : 'glass-light border border-primary-200/30 hover:bg-primary-50/80 dark:hover:bg-primary-900/20 text-neutral-700 dark:text-neutral-300'
      }`}
      onClick={() => onSelect(agent.id)}
    >
      <div className="flex items-start gap-3 relative">
        {/* Online Status Indicator - Fixed top-right */}
        <div className="absolute top-0 right-0">
          <AgentStatusIndicator agentId={agent.id} size="sm" />
        </div>

        {/* Agent Avatar */}
        <div
          className={`p-2 rounded-lg ${
            isSelected
              ? 'bg-white/15 text-white'
              : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300'
          }`}
        >
          {agent.picture ? (
            <img
              src={agent.picture}
              alt={agent.name}
              className="w-6 h-6 rounded object-cover"
            />
          ) : (
            <div className="w-6 h-6 flex items-center justify-center font-semibold text-xs">
              {agent.name.charAt(0).toUpperCase()}
            </div>
          )}
        </div>

        {/* Agent Content */}
        <div className="flex-1 min-w-0 pr-6">
          <div className={`font-medium truncate ${isSelected ? 'text-white' : ''}`}>
            {agent.name}
          </div>
          {agent.shortDescription && (
            <div
              className={`text-xs leading-relaxed line-clamp-2 ${
                isSelected ? 'text-white/80' : 'text-neutral-500 dark:text-neutral-400'
              }`}
              title={agent.shortDescription}
            >
              {agent.shortDescription || 'No description available'}
            </div>
          )}
        </div>
      </div>
    </div>
  </div>
));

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
  const {
    agents,
    currentAgentId,
    createAgent,
    deleteAgent,
    renameAgent,
    setCurrentAgent,
    setAgentTools,
    setAgentToolContext,
  } = useAgentStore();

  const pendingAction = useAgentUiStore(state => state.pendingAction);
  const clearPendingAction = useAgentUiStore(state => state.clearPendingAction);

  // User context for tier-based features
  const { subscription } = useUserContext();

  // Agent scope tab state
  const [activeAgentTab, setActiveAgentTab] = useState<AgentScopeTab>('all');

  // Search state
  const [searchQuery, setSearchQuery] = useState('');

  // Installation info state for CLI commands
  const [installationInfo, setInstallationInfo] = useState<{
    mcpStandalonePath?: string;
    loading: boolean;
    error?: string;
  }>({ loading: true });

  // Agent creation modal state
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);

  // Ref for auto-scrolling to newly created agents
  const agentListRef = useRef<HTMLDivElement>(null);

  // Agent data fetching and creation
  const { data: backendAgents, isLoading: agentsLoading, error: agentsError } = useAgents();
  const createAgentMutation = useCreateAgent();

  // Get additional methods from the store
  const setAgentDescription = useAgentStore(state => state.setAgentDescription);
  const setAgentShortDescription = useAgentStore(state => state.setAgentShortDescription);
  const setAgentPicture = useAgentStore(state => state.setAgentPicture);
  const setAgentCategories = useAgentStore(state => state.setAgentCategories);
  const setAgentSecurityConfig = useAgentStore(state => state.setAgentSecurityConfig);
  const setAgentRemoteAccess = useAgentStore(state => state.setAgentRemoteAccess);

  // Count agents by scope
  const agentCounts = useMemo(() => {
    const counts = {
      local: 0,
      personal: 0,
      team: 0,
      organization: 0,
    };

    const agentsToCount = backendAgents || [];
    agentsToCount.forEach(agent => {
      const scope = agent.scope || 'local';
      counts[scope]++;
    });

    return counts;
  }, [backendAgents]);

  // Define agent scope pills with counts
  const agentScopePills = [
    { id: 'all', name: 'All', count: agentCounts.local + agentCounts.personal + agentCounts.team + agentCounts.organization },
    { id: 'local', name: 'Local', count: agentCounts.local },
    { id: 'personal', name: 'Personal', count: agentCounts.personal },
    { id: 'team', name: 'Team', count: agentCounts.team },
    { id: 'organization', name: 'Org', count: agentCounts.organization },
  ];

  // Filter agents based on active tab, user permissions, and search query
  const filteredAgents = useMemo(() => {
    const agentsToFilter = backendAgents || [];

    // For "all" tab, include all agents, otherwise filter by scope
    let filtered = activeAgentTab === 'all'
      ? agentsToFilter
      : agentsToFilter.filter(agent => (agent.scope || 'local') === activeAgentTab);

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
  }, [backendAgents, activeAgentTab, searchQuery]);

  // Check if user has full access to current tab (not just promotional access)
  const hasFullTabAccess = useMemo(() => {
    if (activeAgentTab === 'all') return true;
    if (activeAgentTab === 'local') return true;
    if (activeAgentTab === 'personal') return hasFullPersonalAccess(subscription);
    if (activeAgentTab === 'team') return hasFullTeamAccess(subscription);
    if (activeAgentTab === 'organization') return hasFullOrgAccess(subscription);
    return false;
  }, [activeAgentTab, subscription]);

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
  const [toolIdToAgentSpecificToolContext, settoolIdToAgentSpecificToolContext] = useState<
    Partial<Record<string, AgentToolContext>>
  >({});
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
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

  // Publish modal state
  const [showPublishModal, setShowPublishModal] = useState(false);

  // Local Test modal state
  const [showEnableLocallyModal, setShowEnableLocallyModal] = useState(false);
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

      if (action === 'enableLocally') {
        setShowEnableLocallyModal(true);
      }

      if (action === 'enableRemotely') {
        setShowPublishModal(true);
      }
    }

    clearPendingAction();
  }, [
    pendingAction,
    currentAgentId,
    setCurrentAgent,
    clearPendingAction,
    setShowEnableLocallyModal,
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

  // Check status when Local Test modal opens or company/product changes
  useEffect(() => {
    if (showEnableLocallyModal && current?.id) {
      const checkCurrentProductStatus = async () => {
        try {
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
    showEnableLocallyModal,
    current?.id,
    activeCompanyTab,
    activeProducts,
    checkMCPStatus,
    checkClaudeDesktopStatus,
  ]);

  // Settings modal state
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [editingName, setEditingName] = useState('');

  // Details tab state
  const [detailsSaveStatus, setDetailsSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [detailsFormData, setDetailsFormData] = useState({
    systemPrompt: '',
    shortDescription: '',
    picture: '',
    categories: [] as string[],
  });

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
  } = useAllTools(currentAgentId);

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
      systemPrompt: agentConfig.systemPrompt || '',
      shortDescription: agentConfig.shortDescription || '',
      picture: agentConfig.picture || '',
      categories: agentConfig.categories || [],
    });

    // Update the agent in the store with the loaded data
    setAgentTools(currentAgentId, toolIds);

    // Update agent metadata if available from backend
    if (agentConfig.name) {
      renameAgent(currentAgentId, agentConfig.name);
    }
    if (agentConfig.systemPrompt) {
      setAgentDescription(currentAgentId, agentConfig.systemPrompt);
    }
  }, [
    currentAgentId,
    agentConfig,
    agentLoading,
    enhancedTools.length,
    setAgentTools,
    renameAgent,
    setAgentDescription,
  ]);

  const handleToggle = (name: string) => setSelected(s => ({ ...s, [name]: !s[name] }));
  const handleToolContextChange = (toolId: string, context: Partial<AgentToolContext>) => {
    settoolIdToAgentSpecificToolContext(prev => ({
      ...prev,
      [toolId]: { ...prev[toolId], ...context },
    }));
  };

  const handleSave = async () => {
    if (!current) return;
    setSaveStatus('saving');
    const names = enhancedTools.filter(t => selected[t.id]).map(t => t.id as ToolName);
    setAgentTools(current.id, names);

    try {
      // Update agent tool contexts using the consolidated structure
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
      setTimeout(() => setSaveStatus('idle'), 1500);
    } catch (e) {
      void e;
      setSaveStatus('idle');
    }
  };

  const handleRevert = async () => {
    if (!current || !agentConfig) return;

    const sel: Record<string, boolean> = {};
    agentConfig.toolIds.forEach(toolName => (sel[toolName] = true));
    setSelected(sel);

    // Revert to saved agent-specific tool context
    settoolIdToAgentSpecificToolContext(agentConfig.toolIdToAgentSpecificToolContext || {});
    setSaveStatus('idle');
  };

  const handleDetailsSave = async () => {
    if (!current) return;
    setDetailsSaveStatus('saving');

    try {
      // Save details to backend
      setAgentDescription(current.id, detailsFormData.systemPrompt);
      setAgentShortDescription(current.id, detailsFormData.shortDescription);
      setAgentPicture(current.id, detailsFormData.picture);
      setAgentCategories(current.id, detailsFormData.categories);

      setDetailsSaveStatus('saved');
      setTimeout(() => setDetailsSaveStatus('idle'), 1500);
    } catch (e) {
      console.error('Failed to save details:', e);
      setDetailsSaveStatus('idle');
    }
  };

  const handleDetailsRevert = () => {
    if (!current || !agentConfig) return;
    setDetailsFormData({
      systemPrompt: agentConfig.systemPrompt || '',
      shortDescription: agentConfig.shortDescription || '',
      picture: agentConfig.picture || '',
      categories: agentConfig.categories || [],
    });
    setDetailsSaveStatus('idle');
  };

  const handleSecuritySave = async () => {
    if (!current) return;
    setSecuritySaveStatus('saving');

    try {
      // Save security configuration to backend
      setAgentSecurityConfig(current.id, current.securityConfig || {});

      setSecuritySaveStatus('saved');
      setTimeout(() => setSecuritySaveStatus('idle'), 1500);
    } catch (e) {
      console.error('Failed to save security configuration:', e);
      setSecuritySaveStatus('idle');
    }
  };

  const handleSecurityRevert = () => {
    if (!current || !agentConfig) return;
    // Revert security config to original agent config
    setAgentSecurityConfig(current.id, agentConfig.securityConfig || {});
    setSecuritySaveStatus('idle');
  };

  const onSecurityConfigChange = (securityConfig: AgentSecurityConfig) => {
    if (!current) return;
    setAgentSecurityConfig(current.id, securityConfig);
  };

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
        await deleteAgent(current.id);
        setShowSettingsModal(false);
      } catch (e) {
        console.warn('Delete agent failed', e);
      }
    }
  };

  const handleTestTool = async (tool: MCPTool) => {
    // For now, just test the tool with empty parameters
    // In a real implementation, this would use the agent's tool execution
    try {
      const result = await executeAgentTool(current?.id || 'default', tool.id, {}, 'test-user');
      return result;
    } catch (error) {
      console.error('Tool test failed:', error);
      throw error;
    }
  };

  // Actions for detail panel
  const actions: ActionConfig[] = current ? [
    {
      id: 'enable-locally',
      label: 'Test Locally',
      variant: 'secondary',
      onClick: () => setShowEnableLocallyModal(true)
    },
    {
      id: 'publish',
      label: remoteAccessEnabled ? 'Published' : 'Publish',
      variant: remoteAccessEnabled ? 'primary-light' : 'primary',
      size: 'md',
      icon: remoteAccessEnabled ? <Globe size={16} /> : <Upload size={16} />,
      onClick: () => setShowPublishModal(true)
    }
  ] : [];

  // Tab configuration for detail panel
  const tabs: TabConfig[] = [
    {
      id: 'details',
      label: 'Details',
      icon: <Settings size={16} />,
      component: DetailsTab
    },
    {
      id: 'tools',
      label: 'Tools',
      icon: <Wrench size={16} />,
      component: ToolsTab
    },
    {
      id: 'security',
      label: 'Security',
      icon: <Shield size={16} />,
      component: SecurityTab
    },
    {
      id: 'api-keys',
      label: 'API Keys',
      icon: <Users size={16} />,
      component: ApiKeysTab
    },
    {
      id: 'versions',
      label: 'Versions',
      icon: <Clock size={16} />,
      component: VersionsTab
    },
    // Evaluation tab temporarily hidden
    // {
    //   id: 'evaluation',
    //   label: 'Evaluation',
    //   icon: <BarChart3 size={16} />,
    //   component: EvaluationTab
    // }
  ];

  return (
    <div className="h-full flex min-h-0">
      {/* Agents list */}
      <div
        className={
          'w-80 border-r border-white/15 dark:border-slate-800/60 glass-light transition-all duration-300 h-full flex flex-col min-h-0'
        }
      >
        {/* Header with Search and Create Button */}
        <div className="px-4 pt-8 pb-4 border-b border-white/15 dark:border-slate-800/60">
          <div className="flex items-center justify-between mb-4">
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

                    // Auto-scroll to the new agent after a short delay to allow for re-render
                    setTimeout(() => {
                      const agentElement = document.querySelector(`[data-agent-id="${newAgent.id}"]`);
                      if (agentElement) {
                        agentElement.scrollIntoView({
                          behavior: 'smooth',
                          block: 'nearest'
                        });
                      }
                    }, 300);
                  }
                });
              }}
              variant="primary-light"
              className=""
            >
              <Plus size={16} /> Create
            </GradientButton>
          </div>
          <div className="mb-3 text-xs text-neutral-600 dark:text-neutral-400">
            Create and manage AI agents with custom tools and configurations
          </div>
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

        {/* Agent Scope Pills */}
        <div className="px-4">
          <div className="overflow-x-auto">
            <div className="flex items-center gap-2 min-w-max">
              {agentScopePills.map(pill => {
                const isActive = activeAgentTab === pill.id;
                const canAccess =
                  pill.id === 'all' ||
                  pill.id === 'local' ||
                  (pill.id === 'personal' && canAccessPersonalAgents(subscription)) ||
                  (pill.id === 'team' && canAccessTeamAgents(subscription)) ||
                  (pill.id === 'organization' && canAccessOrgAgents(subscription));

                return (
                  <button
                    key={pill.id}
                    onClick={() => setActiveAgentTab(pill.id as AgentScopeTab)}
                    disabled={!canAccess}
                    className={`flex-shrink-0 px-3 py-1.5 rounded-full text-xs font-medium transition-all duration-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 ${
                      isActive
                        ? 'sidebar-selected text-white shadow-sm'
                        : canAccess
                          ? 'bg-neutral-100 dark:bg-neutral-700 text-neutral-700 dark:text-neutral-300 hover:bg-emerald-100 dark:hover:bg-emerald-800'
                          : 'bg-neutral-100/80 dark:bg-neutral-800/80 text-neutral-400 dark:text-neutral-500 border border-neutral-200/50 dark:border-neutral-700/50 cursor-not-allowed'
                    }`}
                  >
                    <span>{pill.name}</span>
                    <span className="ml-2 text-[10px] uppercase tracking-wide opacity-80">
                      {pill.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Tab Content */}
        <div className="mt-3 flex-1 min-h-0 flex flex-col">
          {hasFullTabAccess ? (
            <>
              {/* Agents List */}
              <div ref={containerRef} className="space-y-2 overflow-y-auto flex-1 min-h-0 px-4">
                {visibleAgents.map(agent => {
                  const isSelected = currentAgentId === agent.id;
                  return (
                    <MemoizedAgentCard
                      key={agent.id}
                      agent={agent}
                      isSelected={isSelected}
                      onSelect={setCurrentAgent}
                    />
                  );
                })}
                {hasMoreItems && (
                  <div className="flex justify-center py-4">
                    <div className="animate-pulse text-xs text-neutral-500 dark:text-neutral-400">
                      Loading more agents...
                    </div>
                  </div>
                )}
                {filteredAgents.length === 0 && (
                  <div className="text-xs text-warm-600 px-4">No {activeAgentTab} agents yet</div>
                )}
              </div>
            </>
          ) : (
            /* Enhanced Upgrade Dialog for restricted tabs */
            <div className="flex-1 flex flex-col items-center justify-center p-8">
              <div className="text-center max-w-md">
                <div className="flex items-center justify-center gap-2 mb-4">
                  <div className="text-blue-600 dark:text-blue-400">
                    {activeAgentTab === 'personal' ? (
                      <Users className="h-5 w-5" />
                    ) : activeAgentTab === 'team' ? (
                      <Building className="h-5 w-5" />
                    ) : (
                      <Building className="h-5 w-5" />
                    )}
                  </div>
                  <h3 className="text-xl font-semibold text-neutral-900 dark:text-neutral-100">
                    {activeAgentTab === 'personal'
                      ? 'Personal Agents'
                      : activeAgentTab === 'team'
                      ? 'Team Agents'
                      : 'Organization Agents'}
                  </h3>
                </div>

                <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-6">
                  {activeAgentTab === 'personal'
                    ? 'Create public agents accessible by external LLMs and share your AI workflows with the community.'
                    : activeAgentTab === 'team'
                    ? 'Collaborate with your team and share agents across your organization with advanced controls.'
                    : 'Enterprise-wide agent governance with organization-level access controls and centralized management.'}
                </p>

                <div className="mb-8">
                  <ul className="space-y-3 text-left">
                    {(activeAgentTab === 'personal' ? [
                      'Create public agents accessible by external LLMs',
                      'Share your AI workflows with the community',
                      'Cross-device agent synchronization',
                      'Enhanced agent discoverability',
                      'Community collaboration features'
                    ] : activeAgentTab === 'team' ? [
                      'Team agent collaboration and sharing',
                      'Centralized team workspace',
                      'Advanced permission controls',
                      'Team productivity analytics',
                      'Business-grade security & compliance'
                    ] : [
                      'Enterprise-wide agent governance',
                      'Organization-level access controls',
                      'Centralized management dashboard',
                      'Custom deployment & integration',
                      'Premium support & SLA guarantees'
                    ]).map((feature, index) => (
                      <li
                        key={index}
                        className="flex items-center gap-3 text-sm text-neutral-700 dark:text-neutral-300"
                      >
                        <div className="flex-shrink-0 w-5 h-5 rounded-full bg-blue-100 dark:bg-blue-900/20 flex items-center justify-center">
                          <Check className="h-3 w-3 text-blue-600 dark:text-blue-400" />
                        </div>
                        {feature}
                      </li>
                    ))}
                  </ul>
                </div>

                <UpgradePlanDialog
                  currentTier={subscription.tier}
                  size="lg"
                  variant="primary-light"
                  className="w-full shine-button"
                >
                  Upgrade Plan
                </UpgradePlanDialog>
              </div>
            </div>
          )}
        </div>
      </div>
      {/* Agent detail */}
      <div className="flex-1 flex flex-col min-h-0">
        {current ? (
          <div className="flex-1 flex flex-col min-h-0 bg-white dark:bg-dark-surface-100">
            <DetailHeader
              title={current ? (
                <div className="flex items-center gap-2">
                  <span>{current.name || 'Agent'}</span>
                  {!current.isDefault && (
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => {
                          setEditingName(current.name);
                          setShowSettingsModal(true);
                        }}
                        className="p-1 text-neutral-400 hover:text-neutral-600 dark:text-neutral-500 dark:hover:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-700 rounded transition-colors"
                        title="Edit agent"
                      >
                        <Edit2 size={14} />
                      </button>
                      <button
                        onClick={handleDeleteAgent}
                        className="p-1 text-neutral-400 hover:text-red-600 dark:text-neutral-500 dark:hover:text-red-400 hover:bg-neutral-100 dark:hover:bg-neutral-700 rounded transition-colors"
                        title="Delete agent"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  )}
                </div>
              ) : 'Agent'}
              subtitle={current?.shortDescription || 'AI Agent Configuration'}
              actions={actions}
            />

            {agentLoading ? (
              <div className="flex-1 flex items-center justify-center">
                <div className="text-center">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-sky-600 mx-auto mb-4"></div>
                  <p className="text-sm text-neutral-500 dark:text-neutral-400">Loading agent details...</p>
                </div>
              </div>
            ) : (
              <AgentTabs
                agent={current}
                activeTab={activeTab}
                setActiveTab={setActiveTab}
                allTools={enhancedTools}
                toolsLoading={toolsLoading}
                toolsError={toolsError}
                selectedTools={selected}
                toolIdToAgentSpecificToolContext={toolIdToAgentSpecificToolContext}
                onToggleTool={handleToggle}
                onToolContextChange={handleToolContextChange}
                onTestTool={handleTestTool}
                handleSave={handleSave}
                handleRevert={handleRevert}
                saveStatus={saveStatus}
              onSystemPromptChange={systemPrompt =>
                useAgentStore.getState().setAgentSystemPrompt(current.id, systemPrompt)
              }
              onModelChange={model => useAgentStore.getState().setAgentModel(current.id, model)}
              detailsFormData={detailsFormData}
              onDetailsFormChange={(field, value) =>
                setDetailsFormData(prev => ({ ...prev, [field]: value }))
              }
              handleDetailsSave={handleDetailsSave}
              handleDetailsRevert={handleDetailsRevert}
              detailsSaveStatus={detailsSaveStatus}
              onSecurityConfigChange={onSecurityConfigChange}
              handleSecuritySave={handleSecuritySave}
              handleSecurityRevert={handleSecurityRevert}
              securitySaveStatus={securitySaveStatus}
              isDevMode={isDevMode}
            />
            )}

            {/* Agent Footer */}
            {current && (
              <div className="border-t border-neutral-200 dark:border-neutral-700 p-4 bg-white dark:bg-neutral-800">
                <div className="flex justify-between">
                  <div className="flex gap-2">
                    {activeTab === 'tools' && (
                      <>
                        <GradientButton
                          onClick={handleSave}
                          disabled={saveStatus === 'saving'}
                          variant="primary-light"
                          size="md"
                          className="shine-button"
                        >
                          <Save size={16} />
                          {saveStatus === 'saving'
                            ? 'Saving...'
                            : saveStatus === 'saved'
                              ? 'Saved'
                              : 'Save'}
                        </GradientButton>
                        <button
                          onClick={handleRevert}
                          disabled={saveStatus === 'saving'}
                          className="px-4 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg text-sm text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-800 font-medium transition-colors"
                        >
                          Reset
                        </button>
                      </>
                    )}
                    {activeTab === 'details' && (
                      <>
                        <GradientButton
                          onClick={handleDetailsSave}
                          disabled={detailsSaveStatus === 'saving'}
                          variant="primary-light"
                          size="md"
                          className="shine-button"
                        >
                          <Save size={16} />
                          {detailsSaveStatus === 'saving'
                            ? 'Saving...'
                            : detailsSaveStatus === 'saved'
                              ? 'Saved'
                              : 'Save'}
                        </GradientButton>
                        <button
                          onClick={handleDetailsRevert}
                          disabled={detailsSaveStatus === 'saving'}
                          className="px-4 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg text-sm text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-800 font-medium transition-colors"
                        >
                          Reset
                        </button>
                      </>
                    )}
                  </div>
                  <button
                    onClick={() => {
                      if (confirm(`Are you sure you want to delete "${current.name}"? This action cannot be undone.`)) {
                        // TODO: Implement delete agent functionality
                        console.log('Delete agent:', current.id);
                      }
                    }}
                    className="inline-flex items-center gap-2 px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-sm font-medium rounded-lg transition-colors"
                  >
                    <Trash2 size={16} />
                    Delete Agent
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="flex-1 flex items-center justify-center">
            <div className="text-center">
              <div className="text-neutral-500 dark:text-neutral-400 mb-2">
                Select an agent to configure
              </div>
              <div className="text-sm text-neutral-400 dark:text-neutral-500">
                Choose an agent from the list to view and configure its settings
              </div>
            </div>
          </div>
        )}
        {current && (
          <RemoteAccessModal
                agent={current}
                isOpen={showPublishModal}
                onClose={() => setShowPublishModal(false)}
                onSuccess={() => {
                  // Refresh agent data after remote enable succeeds
                  void refetchAgentConfig();
                }}
              />
            )}

            {showSettingsModal &&
              ReactDOM.createPortal(
                <div
                  className="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
                  onClick={() => setShowSettingsModal(false)}
                >
                  <div
                    className="bg-white dark:bg-neutral-800 rounded-xl shadow-xl w-[480px] max-w-[95vw] overflow-hidden"
                    onClick={e => e.stopPropagation()}
                  >
                    {/* Modal Header */}
                    <div className="relative p-6 border-b border-neutral-200 dark:border-neutral-700">
                      <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
                        Agent Settings
                      </h2>
                      <button
                        onClick={() => setShowSettingsModal(false)}
                        className="absolute top-4 right-4 p-2 rounded-md hover:bg-neutral-100 dark:hover:bg-neutral-700 text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200"
                        aria-label="Close"
                      >
                        <svg
                          width="16"
                          height="16"
                          viewBox="0 0 16 16"
                          fill="none"
                          xmlns="http://www.w3.org/2000/svg"
                        >
                          <path
                            d="M12 4L4 12M4 4l8 8"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </button>
                    </div>

                    {/* Content */}
                    <div className="p-6">
                      <div>
                        <label className="block text-sm font-medium text-neutral-900 dark:text-neutral-100 mb-2">
                          Agent Name
                        </label>
                        <input
                          type="text"
                          value={editingName}
                          onChange={e => setEditingName(e.target.value)}
                          className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800"
                          placeholder="Enter agent name"
                        />
                      </div>
                    </div>

                    <div className="border-t border-neutral-200 dark:border-neutral-700 px-6 py-4">
                      <div className="flex items-center justify-between">
                        <button
                          onClick={handleDeleteAgent}
                          className="px-4 py-2 text-sm font-medium text-neutral-700 dark:text-neutral-300 bg-neutral-100 dark:bg-neutral-700 hover:bg-neutral-200 dark:hover:bg-neutral-600 rounded-lg transition-colors"
                        >
                          Delete Agent
                        </button>
                        <button
                          onClick={handleRenameAgent}
                          disabled={!editingName.trim() || editingName === current?.name}
                          className="px-4 py-2 text-sm font-medium text-white bg-sky-600 hover:bg-sky-700 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors"
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  </div>
                </div>,
                document.body
              )}

            {showEnableLocallyModal &&
              ReactDOM.createPortal(
                <div
                  className="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
                  onClick={() => setShowEnableLocallyModal(false)}
                >
                  <div
                    className="bg-white dark:bg-neutral-800 rounded-xl shadow-xl w-[720px] max-w-[95vw] max-h-[90vh] overflow-hidden"
                    onClick={e => e.stopPropagation()}
                  >
                    {/* Modal Header */}
                    <div className="relative pt-6 pl-6 pr-6 dark:border-neutral-700">
                      <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
                        Test Locally
                      </h2>
                      <p className="text-xs text-neutral-600 dark:text-neutral-400 mb-3">
                        Enables this agent locally on your favorite LLM prvoiders. This enables
                        testing for these agents locally. When you enable an agent, the other agents
                        will be disabled to prevent confusion.
                      </p>
                      <button
                        onClick={() => setShowEnableLocallyModal(false)}
                        className="absolute top-4 right-4 p-2 rounded-md hover:bg-neutral-100 dark:hover:bg-neutral-700 text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200"
                        aria-label="Close"
                      >
                        <svg
                          width="16"
                          height="16"
                          viewBox="0 0 16 16"
                          fill="none"
                          xmlns="http://www.w3.org/2000/svg"
                        >
                          <path
                            d="M12 4L4 12M4 4l8 8"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </button>
                    </div>

                    {/* Company Tab Navigation */}
                    <FlexibleTabs
                      tabs={Object.values(COMPANY_CONFIGS).map(company => ({
                        id: company.id,
                        name: company.name,
                        icon: company.icon,
                      }))}
                      activeTab={activeCompanyTab}
                      onTabChange={tabId =>
                        setActiveCompanyTab(tabId as 'anthropic' | 'openai' | 'google' | 'xai')
                      }
                      variant="pills"
                    />

                    {/* Content */}
                    <TabContent className="p-6">
                      {/* Current Company Content */}
                      {Object.entries(COMPANY_CONFIGS).map(
                        ([companyId, company]) =>
                          activeCompanyTab === companyId && (
                            <div key={companyId}>
                              {/* Product Pills Navigation */}
                              <div className="mb-4">
                                <div className="flex gap-2">
                                  {company.products.map(product => (
                                    <button
                                      key={product.id}
                                      onClick={() =>
                                        setActiveProducts(prev => {
                                          const key = companyId as keyof ActiveProductsState;
                                          return {
                                            ...prev,
                                            [key]: product.id,
                                          } as ActiveProductsState;
                                        })
                                      }
                                      className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
                                        activeProducts[companyId as keyof typeof activeProducts] ===
                                        product.id
                                          ? 'bg-sky-100 dark:bg-sky-900/20 text-sky-700 dark:text-sky-300'
                                          : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-400 hover:bg-neutral-200 dark:hover:bg-neutral-700'
                                      }`}
                                    >
                                      {product.icon}
                                      {product.name}
                                    </button>
                                  ))}
                                </div>
                              </div>

                              {/* Product Content */}
                              {company.products.map(
                                product =>
                                  activeProducts[companyId as keyof typeof activeProducts] ===
                                    product.id && (
                                    <div key={product.id}>
                                      <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                                        {product.name}
                                      </h3>
                                      <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
                                        {product.description}
                                      </p>

                                      {/* Product-specific content */}
                                      {companyId === 'anthropic' &&
                                        product.id === 'claude-desktop' && (
                                          <div>
                                            {/* Claude Desktop Status */}
                                            {claudeStatus && (
                                              <div className="mb-3">
                                                {!claudeStatus.available && (
                                                  <p className="text-xs text-amber-600 dark:text-amber-400 mb-2">
                                                    ⚠️ Claude Desktop configuration not found.
                                                    Install Claude Desktop from claude.ai
                                                  </p>
                                                )}
                                                {claudeStatus.available &&
                                                  claudeStatus.configured && (
                                                    <p className="text-xs text-green-600 dark:text-green-400 mb-2">
                                                      ✅ MCP server configured as "
                                                      {claudeStatus.serverName}"
                                                      {claudeStatus.otherServers &&
                                                        claudeStatus.otherServers.length > 0 && (
                                                          <span className="text-neutral-600 dark:text-neutral-400">
                                                            {' '}
                                                            ({claudeStatus.totalServers} total
                                                            server
                                                            {claudeStatus.totalServers! > 1
                                                              ? 's'
                                                              : ''}
                                                            )
                                                          </span>
                                                        )}
                                                    </p>
                                                  )}
                                                {claudeStatus.available &&
                                                  !claudeStatus.configured && (
                                                    <p className="text-xs text-neutral-600 dark:text-neutral-400 mb-2">
                                                      Ready to configure MCP server for this agent
                                                    </p>
                                                  )}
                                              </div>
                                            )}

                                            <div className="mb-4">
                                              <img
                                                src="/anthropic-local-guide.png"
                                                alt="Claude Desktop Tool Enable Guide"
                                                className="w-full rounded-lg border border-neutral-300 dark:border-neutral-600"
                                              />
                                            </div>

                                            {/* Status messages */}
                                            {claudeConfigStatus === 'success' && (
                                              <div className="mb-3 p-3 bg-green-50 dark:bg-green-900/20 rounded-lg border border-green-200 dark:border-green-800">
                                                <p className="text-xs text-green-600 dark:text-green-400">
                                                  ✅ Published to Claude Desktop. Enable this agent
                                                  in Claude's Tool section.
                                                </p>
                                              </div>
                                            )}

                                            {claudeConfigStatus === 'error' && (
                                              <div className="mb-3 p-3 bg-red-50 dark:bg-red-900/20 rounded-lg border border-red-200 dark:border-red-800">
                                                <p className="text-xs text-red-600 dark:text-red-400">
                                                  ❌ Configuration failed. Please try again.
                                                </p>
                                              </div>
                                            )}
                                          </div>
                                        )}

                                      {companyId === 'anthropic' && product.id === 'claude-cli' && (
                                        <div>
                                          <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
                                            Launch Claude CLI in your terminal with this agent's
                                            context for local development and testing.
                                          </p>
                                          {renderCliSnippet('claude-cli')}
                                        </div>
                                      )}

                                      {companyId === 'google' && product.id === 'gemini-cli' && (
                                        <div>
                                          {/* Gemini Status */}
                                          {mcpStatus && (
                                            <div className="mb-3">
                                              {!mcpStatus.available && (
                                                <p className="text-xs text-amber-600 dark:text-amber-400 mb-2">
                                                  ⚠️ Gemini CLI not installed. Install with: npm
                                                  install -g @google-ai/generative-ai-cli
                                                </p>
                                              )}
                                              {mcpStatus.available && mcpStatus.configured && (
                                                <p className="text-xs text-green-600 dark:text-green-400 mb-2">
                                                  ✅ MCP server configured as "
                                                  {mcpStatus.serverName}"
                                                  {mcpStatus.otherServers &&
                                                    mcpStatus.otherServers.length > 0 && (
                                                      <span className="text-neutral-600 dark:text-neutral-400">
                                                        {' '}
                                                        (removed {
                                                          mcpStatus.otherServers.length
                                                        }{' '}
                                                        other server
                                                        {mcpStatus.otherServers.length > 1
                                                          ? 's'
                                                          : ''}
                                                        )
                                                      </span>
                                                    )}
                                                </p>
                                              )}
                                              {mcpStatus.available && !mcpStatus.configured && (
                                                <p className="text-xs text-neutral-600 dark:text-neutral-400 mb-2">
                                                  Ready to configure MCP server for this agent
                                                </p>
                                              )}
                                            </div>
                                          )}

                                          <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
                                            {mcpStatus?.configured
                                              ? "Your agent is configured with Gemini CLI. Use the Start button below to launch Gemini with only this agent's tools."
                                              : 'Configure this agent with Gemini CLI to enable local testing. This will remove other MCP servers to ensure tool isolation.'}
                                          </p>

                                          {/* Show instructions when available */}
                                          {geminiInstructions && (
                                            <div className="mt-4 p-4 bg-neutral-50 dark:bg-neutral-900 rounded-lg">
                                              <div className="flex items-center justify-between mb-2">
                                                <h4 className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                                                  {geminiConfigStatus === 'success'
                                                    ? 'Terminal Launched Successfully'
                                                    : 'Manual Setup Instructions'}
                                                </h4>
                                                <button
                                                  onClick={() =>
                                                    navigator.clipboard.writeText(
                                                      geminiInstructions
                                                    )
                                                  }
                                                  className="px-2 py-1 text-xs bg-sky-100 dark:bg-sky-900/20 text-sky-700 dark:text-sky-300 rounded hover:bg-sky-200 dark:hover:bg-sky-900/40 transition-colors"
                                                >
                                                  Copy
                                                </button>
                                              </div>
                                              <pre className="text-xs text-neutral-700 dark:text-neutral-300 whitespace-pre-wrap max-h-32 overflow-y-auto">
                                                {geminiInstructions}
                                              </pre>
                                              {geminiConfigStatus === 'success' && (
                                                <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-2">
                                                  Gemini CLI is now running in a new terminal
                                                  window. Your agent's tools are available for
                                                  testing.
                                                </p>
                                              )}
                                              {geminiConfigStatus === 'error' && (
                                                <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-2">
                                                  Terminal launch failed. Please run the command
                                                  above manually in your terminal.
                                                </p>
                                              )}
                                            </div>
                                          )}
                                          {renderCliSnippet('gemini-cli')}
                                        </div>
                                      )}

                                      {companyId === 'openai' && product.id === 'codex-cli' && (
                                        <div>
                                          <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
                                            Launch OpenAI CLI with Codex model for code generation
                                            and completion tasks.
                                          </p>
                                          {renderCliSnippet('codex-cli')}
                                        </div>
                                      )}

                                      {companyId === 'xai' && product.id === 'grok-cli' && (
                                        <div>
                                          <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
                                            Grok CLI integration coming soon. Stay tuned for xAI's
                                            developer tools.
                                          </p>
                                          {renderCliSnippet('grok-cli')}
                                        </div>
                                      )}
                                    </div>
                                  )
                              )}
                            </div>
                          )
                      )}
                    </TabContent>

                    {/* Modal Footer with Action Buttons */}
                    <div className="border-t border-neutral-200 dark:border-neutral-700 px-6 py-4">
                      <div className="flex items-center justify-between">
                        {/* Company/Product Footer */}
                        {Object.entries(COMPANY_CONFIGS).map(
                          ([companyId, company]) =>
                            activeCompanyTab === companyId && (
                              <React.Fragment key={companyId}>
                                {/* Anthropic Footer */}
                                {companyId === 'anthropic' && (
                                  <>
                                    <button
                                      onClick={disableForClaude}
                                      disabled={claudeConfigStatus === 'configuring'}
                                      className="px-4 py-2 text-sm font-medium text-neutral-700 dark:text-neutral-300 bg-neutral-100 dark:bg-neutral-700 hover:bg-neutral-200 dark:hover:bg-neutral-600 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                    >
                                      {claudeConfigStatus === 'configuring'
                                        ? 'Removing...'
                                        : 'Disable Agent'}
                                    </button>
                                    <div className="flex gap-2">
                                      {activeProducts.anthropic === 'claude-desktop' && (
                                        <GradientButton
                                          onClick={enableForClaude}
                                          disabled={
                                            claudeConfigStatus === 'configuring' ||
                                            !claudeStatus?.available
                                          }
                                          variant="primary-light"
                                          size="md"
                                          className="shine-button"
                                        >
                                          {claudeConfigStatus === 'configuring' && 'Enabling...'}
                                          {claudeConfigStatus === 'success' && '✅ Enabled'}
                                          {claudeConfigStatus === 'error' &&
                                            'Enable for Claude Desktop'}
                                          {claudeConfigStatus === 'idle' &&
                                            (!claudeStatus?.available
                                              ? 'Install Claude Desktop'
                                              : 'Enable for Claude Desktop')}
                                        </GradientButton>
                                      )}
                                      {activeProducts.anthropic === 'claude-cli' && (
                                        <GradientButton
                                          onClick={() => {
                                            /* TODO: Implement startClaudeCLI */
                                          }}
                                          disabled={false}
                                          variant="primary-light"
                                          size="md"
                                          className="shine-button"
                                        >
                                          Enable for Claude CLI
                                        </GradientButton>
                                      )}
                                    </div>
                                  </>
                                )}

                                {/* Google Footer */}
                                {companyId === 'google' && (
                                  <>
                                    <button
                                      onClick={disableForGemini}
                                      disabled={
                                        geminiConfigStatus === 'configuring' ||
                                        !mcpStatus?.configured
                                      }
                                      className="px-4 py-2 text-sm font-medium text-neutral-700 dark:text-neutral-300 bg-neutral-100 dark:bg-neutral-700 hover:bg-neutral-200 dark:hover:bg-neutral-600 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                    >
                                      {geminiConfigStatus === 'configuring'
                                        ? 'Removing...'
                                        : 'Disable Agent'}
                                    </button>
                                    <GradientButton
                                      onClick={enableForGemini}
                                      disabled={
                                        geminiConfigStatus === 'configuring' ||
                                        !mcpStatus?.available
                                      }
                                      variant="primary-light"
                                      size="md"
                                      className="shine-button"
                                    >
                                      {geminiConfigStatus === 'configuring' && 'Enabling...'}
                                      {geminiConfigStatus === 'success' && '✅ Enabled'}
                                      {geminiConfigStatus === 'error' && 'Enable for Gemini CLI'}
                                      {geminiConfigStatus === 'idle' &&
                                        (!mcpStatus?.available
                                          ? 'Install Gemini CLI'
                                          : 'Enable for Gemini CLI')}
                                    </GradientButton>
                                  </>
                                )}

                                {/* OpenAI Footer */}
                                {companyId === 'openai' && (
                                  <>
                                    <button
                                      onClick={() => {
                                        /* TODO: Implement disableOpenAI */
                                      }}
                                      disabled={false}
                                      className="px-4 py-2 text-sm font-medium text-neutral-700 dark:text-neutral-300 bg-neutral-100 dark:bg-neutral-700 hover:bg-neutral-200 dark:hover:bg-neutral-600 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                    >
                                      Disable Agent
                                    </button>
                                    <GradientButton
                                      onClick={() => {
                                        /* TODO: Implement startCodexCLI */
                                      }}
                                      disabled={false}
                                      variant="primary-light"
                                      size="md"
                                      className="shine-button"
                                    >
                                      Enable for Codex CLI
                                    </GradientButton>
                                  </>
                                )}

                                {/* xAI Footer */}
                                {companyId === 'xai' && (
                                  <>
                                    <button
                                      disabled={true}
                                      className="px-4 py-2 text-sm font-medium text-neutral-700 dark:text-neutral-300 bg-neutral-100 dark:bg-neutral-700 hover:bg-neutral-200 dark:hover:bg-neutral-600 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                    >
                                      Coming Soon
                                    </button>
                                    <GradientButton
                                      onClick={() => {
                                        /* TODO: Future implementation */
                                      }}
                                      disabled={true}
                                      variant="primary-light"
                                      size="md"
                                      className="shine-button"
                                    >
                                      Enable for Grok CLI
                                    </GradientButton>
                                  </>
                                )}
                              </React.Fragment>
                            )
                        )}
                      </div>
                    </div>
                  </div>
                </div>,
                document.body
              )}
      </div>
    </div>
  );
}
