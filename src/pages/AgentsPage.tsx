/* eslint-disable max-lines */
import { useEffect, useMemo, useState } from 'react';
import ReactDOM from 'react-dom';

import { Edit2, HardDrive, Search, Trash2, Upload } from 'lucide-react';

import { AgentSecurityConfig, AgentToolContext, ToolName } from '../../shared/types/agent-types';
import { AgentTabs } from '../components/agents/AgentTabs';
import { SecureRemoteModal } from '../components/agents/SecureRemoteModal';
import { UpgradePrompt } from '../components/agents/UpgradePrompt';
import { FlexibleTabs } from '../components/universal/FlexibleTabs';
import { GradientButton } from '../components/universal/GradientButton';
import { useExecuteAgentTool, useGetAgent, useUpdateAgentTools } from '../hooks/useAgents';
import { useGemini } from '../hooks/useGemini';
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
import api from '../services/api';
import { AgentScope, useAgentStore } from '../stores/agentStore';
import { useAgentUiStore } from '../stores/agentUiStore';
import { MCPTool } from '../types/toolTypes';

type AgentScopeTab = 'local' | 'personal' | 'team' | 'organization';

// List of default agent IDs that cannot be edited or deleted
const DEFAULT_AGENT_IDS = [
  'agent-builder',
  'web-development-agent-claude',
  'web-development-agent-codex',
  'browser-explorer',
  'executive-assistant-default',
  'hidden-browser-launcher',
  'hidden-browser-launcher-visible',
];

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
  const [activeAgentTab, setActiveAgentTab] = useState<AgentScopeTab>('local');

  // Search state
  const [searchQuery, setSearchQuery] = useState('');

  // Get additional methods from the store
  const setAgentDescription = useAgentStore(state => state.setAgentDescription);
  const setAgentPicture = useAgentStore(state => state.setAgentPicture);
  const setAgentCategories = useAgentStore(state => state.setAgentCategories);
  const setAgentSecurityConfig = useAgentStore(state => state.setAgentSecurityConfig);

  // Count agents by scope
  const agentCounts = useMemo(() => {
    const counts = {
      local: 0,
      personal: 0,
      team: 0,
      organization: 0,
    };

    agents.forEach(agent => {
      const scope = agent.scope || 'local';
      counts[scope]++;
    });

    return counts;
  }, [agents]);

  // Define agent scope pills with counts
  const agentScopePills = [
    { id: 'local', name: 'Local', count: agentCounts.local },
    { id: 'personal', name: 'Personal', count: agentCounts.personal },
    { id: 'team', name: 'Team', count: agentCounts.team },
    { id: 'organization', name: 'Org', count: agentCounts.organization },
  ];

  // Filter agents based on active tab, user permissions, and search query
  const filteredAgents = useMemo(() => {
    const scopeToFilter: AgentScope = activeAgentTab as AgentScope;
    let filtered = agents.filter(agent => (agent.scope || 'local') === scopeToFilter);

    // Apply search filter
    if (searchQuery.trim()) {
      const query = searchQuery.toLowerCase().trim();
      filtered = filtered.filter(agent => {
        // Search in name
        if (agent.name.toLowerCase().includes(query)) return true;

        // Search in description
        if (agent.description?.toLowerCase().includes(query)) return true;

        // Search in categories
        if (agent.categories?.some(category => category.toLowerCase().includes(query))) return true;

        return false;
      });
    }

    return filtered;
  }, [agents, activeAgentTab, searchQuery]);

  // Check if user has full access to current tab (not just promotional access)
  const hasFullTabAccess = useMemo(() => {
    if (activeAgentTab === 'local') return true;
    if (activeAgentTab === 'personal') return hasFullPersonalAccess(subscription);
    if (activeAgentTab === 'team') return hasFullTeamAccess(subscription);
    if (activeAgentTab === 'organization') return hasFullOrgAccess(subscription);
    return false;
  }, [activeAgentTab, subscription]);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const current = agents.find(a => a.id === currentAgentId) || null;
  const [agentSpecificToolContext, setAgentSpecificToolContext] = useState<
    Partial<Record<string, AgentToolContext>>
  >({});
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [isDevMode, setIsDevMode] = useState(false); // TODO: Connect to actual settings store
  const [activeTab, setActiveTab] = useState<
    'details' | 'tools' | 'security' | 'versions' | 'evaluation'
  >('details');
  const { getUserTools } = useGetUserTools();
  const { executeAgentTool } = useExecuteAgentTool();
  const { updateAgentTools } = useUpdateAgentTools();
  const { data: agentConfig, isLoading: agentLoading } = useGetAgent(currentAgentId || '');

  // Publish modal state
  const [showPublishModal, setShowPublishModal] = useState(false);
  const [claudeConfigStatus, setClaudeConfigStatus] = useState<
    'idle' | 'configuring' | 'success' | 'error'
  >('idle');

  // Enable Locally modal state
  const [showEnableLocallyModal, setShowEnableLocallyModal] = useState(false);
  const [enableLocallyActiveTab, setEnableLocallyActiveTab] = useState<
    'claude' | 'chatgpt' | 'gemini'
  >('claude');
  const [chatgptConfigStatus, setChatgptConfigStatus] = useState<
    'idle' | 'configuring' | 'success' | 'error'
  >('idle');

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
    startGeminiCLI,
  } = useGemini();

  // Settings modal state
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [editingName, setEditingName] = useState('');

  // Details tab state
  const [detailsSaveStatus, setDetailsSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [detailsFormData, setDetailsFormData] = useState({
    description: '',
    picture: '',
    categories: [] as string[],
  });

  // Security tab state
  const [securitySaveStatus, setSecuritySaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');

  const enableForClaude = async () => {
    if (!current) return;
    try {
      setClaudeConfigStatus('configuring');
      const result = await api.configureClaudeDesktop(current.id, { autoRestart: true });
      if (result.success) {
        setClaudeConfigStatus('success');
        let timeout = 3000;
        if (result.cleanedUpServers && result.cleanedUpServers.length > 0) timeout = 5000;
        if (result.restartAttempted && result.restartSucceeded) timeout = 4000;
        else if (result.restartAttempted && !result.restartSucceeded) timeout = 6000;
        setTimeout(() => setClaudeConfigStatus('idle'), timeout);
      } else {
        console.error('Configure Claude failed:', result.error || 'Unknown error');
        setClaudeConfigStatus('error');
        setTimeout(() => setClaudeConfigStatus('idle'), 5000);
      }
    } catch (error) {
      console.error('Failed to configure Claude Desktop:', error);
      setClaudeConfigStatus('error');
      setTimeout(() => setClaudeConfigStatus('idle'), 5000);
    }
  };

  const enableForChatGPT = async () => {
    if (!current) return;
    try {
      setChatgptConfigStatus('configuring');
      const result = await api.configureChatGPTDesktop();
      if (result.success) {
        setChatgptConfigStatus('success');
        setTimeout(() => setChatgptConfigStatus('idle'), 5000);
      } else {
        console.error('Configure ChatGPT Desktop failed:', result.error || 'Unknown error');
        setChatgptConfigStatus('error');
        setTimeout(() => setChatgptConfigStatus('idle'), 5000);
      }
    } catch (error) {
      console.error('Failed to configure ChatGPT Desktop:', error);
      setChatgptConfigStatus('error');
      setTimeout(() => setChatgptConfigStatus('idle'), 5000);
    }
  };

  const enableForGemini = async () => {
    if (!current) return;
    await startGeminiCLI(current.id);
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

  // Filter out system tools from the agents page - they shouldn't be configurable per agent
  const allTools = allToolsRaw.filter(tool => tool.providerId !== 'system');

  // Enhance allTools with schema data from agent's tool contexts if available
  const enhancedTools = useMemo(() => {
    if (!agentConfig?.agentSpecificToolContext) return allTools;

    return allTools.map(tool => {
      const toolContext = agentConfig.agentSpecificToolContext[tool.id as ToolName];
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
  }, [allTools, agentConfig?.agentSpecificToolContext]);

  useEffect(() => {
    if (!current || !agentConfig || agentLoading) return;

    // Extract tool names from the agent config
    const toolIds = agentConfig.toolIds;

    // Set selected tools
    const map: Record<string, boolean> = {};
    toolIds.forEach(t => (map[t] = true));
    setSelected(map);

    // Set agent-specific tool context from consolidated field
    setAgentSpecificToolContext(agentConfig.agentSpecificToolContext || {});

    // Set details form data
    setDetailsFormData({
      description: agentConfig.description || '',
      picture: agentConfig.picture || '',
      categories: agentConfig.categories || [],
    });

    // Update the agent in the store with the loaded data
    setAgentTools(current.id, toolIds);

    // Update agent metadata if available from backend
    if (agentConfig.name) {
      renameAgent(current.id, agentConfig.name);
    }
    if (agentConfig.description) {
      setAgentDescription(current.id, agentConfig.description);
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
    setAgentSpecificToolContext(prev => ({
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
        const context = agentSpecificToolContext[toolId];
        if (context) {
          setAgentToolContext(current.id, toolId, context);
        }
      });

      const contextToPersist: Partial<Record<string, AgentToolContext>> = {};

      names.forEach(toolId => {
        const context = agentSpecificToolContext[toolId];
        if (context) {
          contextToPersist[toolId] = {
            ...context,
          };
        }
      });

      const updatedAgent = await updateAgentTools(current.id, names, contextToPersist);
      setAgentSpecificToolContext(updatedAgent.agentSpecificToolContext || {});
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
    setAgentSpecificToolContext(agentConfig.agentSpecificToolContext || {});
    setSaveStatus('idle');
  };

  const handleDetailsSave = async () => {
    if (!current) return;
    setDetailsSaveStatus('saving');

    try {
      // Save details to backend
      setAgentDescription(current.id, detailsFormData.description);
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
      description: agentConfig.description || '',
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

  return (
    <div className="h-full flex min-h-0">
      {/* Agents list */}
      <div
        className={
          'w-80 border-r border-white/15 dark:border-slate-800/60 glass-light transition-all duration-300 h-full flex flex-col min-h-0'
        }
      >
        {/* Search Bar */}
        <div className="px-4 pt-8 pb-4">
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
        <div className="px-4 pb-6">
          <div className="overflow-x-auto">
            <div className="flex items-center gap-2 min-w-max">
              {agentScopePills.map(pill => {
                const isActive = activeAgentTab === pill.id;
                const canAccess =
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
                          ? 'accent-scope-pill'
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
        <div className="flex-1 min-h-0 flex flex-col">
          {hasFullTabAccess ? (
            <>
              {/* Agents List */}
              <div className="space-y-2 overflow-y-auto flex-1 min-h-0 px-4">
                {filteredAgents.map(agent => {
                  const isSelected = currentAgentId === agent.id;
                  return (
                    <div key={agent.id}>
                      <div
                        className={`px-4 py-3 rounded-xl text-sm transition-all duration-300 cursor-pointer ${
                          isSelected
                            ? 'sidebar-selected text-white shadow-lg'
                            : 'glass-light border border-white/25 dark:border-slate-800/70 hover:bg-sky-50/70 dark:hover:bg-slate-800/60 text-neutral-700 dark:text-neutral-300'
                        }`}
                        onClick={() => setCurrentAgent(agent.id)}
                      >
                        <div className="flex items-start gap-3">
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
                          <div className="flex-1 min-w-0">
                            <div
                              className={`font-medium text-sm truncate ${isSelected ? 'text-white' : ''}`}
                              title={agent.name}
                            >
                              {agent.name}
                            </div>
                            {agent.description && (
                              <div
                                className={`text-xs mt-0.5 line-clamp-2 ${
                                  isSelected
                                    ? 'text-white/70'
                                    : 'text-neutral-500 dark:text-neutral-400'
                                }`}
                                title={agent.description}
                              >
                                {agent.description}
                              </div>
                            )}

                            {/* Agent Categories at bottom of card */}
                            {agent.categories && agent.categories.length > 0 && (
                              <div
                                className={`text-xs mt-2 truncate ${
                                  isSelected
                                    ? 'text-white/50'
                                    : 'text-neutral-400 dark:text-neutral-500'
                                }`}
                              >
                                {agent.categories.join(', ')}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
                {filteredAgents.length === 0 && (
                  <div className="text-xs text-warm-600 px-4">No {activeAgentTab} agents yet</div>
                )}
              </div>
            </>
          ) : (
            /* Upgrade Prompt for restricted tabs */
            <UpgradePrompt
              targetFeature={activeAgentTab as 'personal' | 'team' | 'organization'}
              currentTier={subscription.tier}
              className="px-4"
            />
          )}
        </div>
      </div>
      {/* Agent detail */}
      <div className="flex-1 flex flex-col min-h-0">
        {current ? (
          <>
            {/* Agent Header */}
            <div className="px-4 pt-4 pb-2 bg-white dark:bg-dark-surface-100">
              {/* Title Row */}
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <h1 className="text-lg font-semibold text-warm-900 dark:text-dark-bg-800 truncate">
                    {current.name || 'Agent'}
                  </h1>
                  {!DEFAULT_AGENT_IDS.includes(current.id) && (
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => {
                          setEditingName(current.name);
                          setShowSettingsModal(true);
                        }}
                        className="p-1.5 text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 rounded-md transition-colors"
                        title="Edit agent"
                      >
                        <Edit2 size={14} />
                      </button>
                      <button
                        onClick={handleDeleteAgent}
                        className="p-1.5 text-neutral-500 hover:text-red-600 dark:text-neutral-400 dark:hover:text-red-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 rounded-md transition-colors"
                        title="Delete agent"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <GradientButton
                    onClick={() => setShowEnableLocallyModal(true)}
                    variant="subtle"
                    size="md"
                    className=""
                  >
                    <HardDrive size={16} />
                    Enable Locally
                  </GradientButton>
                  <GradientButton
                    onClick={() => setShowPublishModal(true)}
                    variant="light"
                    size="md"
                    className="shine-button"
                  >
                    <Upload size={18} />
                    Enable Remotely
                  </GradientButton>
                </div>
              </div>
            </div>

            <AgentTabs
              agent={current}
              activeTab={activeTab}
              setActiveTab={setActiveTab}
              allTools={enhancedTools}
              toolsLoading={toolsLoading}
              toolsError={toolsError}
              selectedTools={selected}
              agentSpecificToolContext={agentSpecificToolContext}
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
            <SecureRemoteModal
              isOpen={showPublishModal}
              onClose={() => setShowPublishModal(false)}
              agentId={currentAgentId || ''}
              agentName={current?.name || 'Unknown Agent'}
            />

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
                          className="px-4 py-2 bg-red-100 dark:bg-red-900/20 hover:bg-red-200 dark:hover:bg-red-900/40 text-red-700 dark:text-red-400 rounded-lg text-sm font-medium transition-colors"
                        >
                          Delete Agent
                        </button>
                        <GradientButton
                          onClick={handleRenameAgent}
                          disabled={!editingName.trim() || editingName === current?.name}
                          variant="light"
                          className="px-4 py-2"
                        >
                          Save
                        </GradientButton>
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
                        Enable Locally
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

                    {/* Tab Navigation */}
                    <FlexibleTabs
                      tabs={[
                        {
                          id: 'claude',
                          name: 'Claude',
                          icon: <img src="/claude.png" alt="Claude" className="w-5 h-5 rounded" />,
                        },
                        // {
                        //   id: 'chatgpt',
                        //   name: 'ChatGPT',
                        //   icon: (
                        //     <img
                        //       src="/chat-gpt.png"
                        //       alt="ChatGPT"
                        //       className="w-5 h-5 rounded"
                        //     />
                        //   )
                        // },
                        {
                          id: 'gemini',
                          name: 'Gemini',
                          icon: (
                            <span className="inline-flex items-center justify-center w-5 h-5 rounded bg-blue-100 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400 text-[10px] font-bold">
                              G
                            </span>
                          ),
                        },
                      ]}
                      activeTab={enableLocallyActiveTab}
                      onTabChange={tabId =>
                        setEnableLocallyActiveTab(tabId as 'claude' | 'chatgpt' | 'gemini')
                      }
                      variant="pills"
                    />

                    {/* Content */}
                    <div className="p-6">
                      {/* Claude Section */}
                      {enableLocallyActiveTab === 'claude' && (
                        <div>
                          <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                            Claude (MCP Server)
                          </h3>
                          <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
                            Enabling will restart Claude Desktop. After it restarts, manually enable
                            this agent in Claude's Tool section.
                          </p>
                          <div className="mb-4">
                            <img
                              src="/anthropic-local-guide.png"
                              alt="Claude Desktop Tool Enable Guide"
                              className="w-full rounded-lg border border-neutral-300 dark:border-neutral-600"
                            />
                          </div>
                          <GradientButton
                            variant="light"
                            className="w-full shine-button"
                            size="md"
                            onClick={enableForClaude}
                            disabled={claudeConfigStatus === 'configuring'}
                          >
                            {claudeConfigStatus === 'configuring' && 'Publishing & Restarting...'}
                            {claudeConfigStatus === 'success' && '✅ Published to Claude'}
                            {claudeConfigStatus === 'error' && '❌ Enable Failed - Try Again'}
                            {claudeConfigStatus === 'idle' && 'Enable for Claude'}
                          </GradientButton>
                        </div>
                      )}

                      {/* ChatGPT Section */}
                      {enableLocallyActiveTab === 'chatgpt' && (
                        <div>
                          <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                            ChatGPT (MCP Server)
                          </h3>
                          <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
                            ChatGPT Desktop requires manual setup. Click below to prepare the MCP
                            server, then manually add it in ChatGPT Settings &gt; Connectors.
                          </p>
                          <GradientButton
                            variant="light"
                            className="w-full shine-button"
                            size="md"
                            onClick={enableForChatGPT}
                            disabled={chatgptConfigStatus === 'configuring'}
                          >
                            {chatgptConfigStatus === 'configuring' && 'Configuring...'}
                            {chatgptConfigStatus === 'success' && '✅ Configured'}
                            {chatgptConfigStatus === 'error' && '❌ Failed - Try Again'}
                            {chatgptConfigStatus === 'idle' && 'Enable for ChatGPT'}
                          </GradientButton>

                          {/* Show success message */}
                          {chatgptConfigStatus === 'success' && (
                            <div className="mt-4 p-4 bg-green-50 dark:bg-green-900/20 rounded-lg border border-green-200 dark:border-green-800">
                              <div className="flex items-center gap-2 mb-2">
                                <span className="text-green-600 dark:text-green-400">✅</span>
                                <h4 className="text-xs font-semibold text-green-900 dark:text-green-100">
                                  Configuration Complete
                                </h4>
                              </div>
                              <p className="text-xs text-green-700 dark:text-green-300 mb-2">
                                ChatGPT Desktop has been configured to use this agent. Please
                                restart ChatGPT Desktop to see the new MCP tools.
                              </p>
                              <div className="text-xs text-green-600 dark:text-green-400">
                                <p>• Configuration written to ChatGPT Desktop</p>
                                <p>• Agent tools available after restart</p>
                                <p>• Requires ChatGPT Plus/Pro/Team/Enterprise</p>
                              </div>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Gemini Section */}
                      {enableLocallyActiveTab === 'gemini' && (
                        <div>
                          <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                            Gemini CLI (MCP Server)
                          </h3>
                          <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
                            Launch Gemini CLI with your agent's MCP server in a new terminal window.
                            This enables testing your agent locally with Google's Gemini models.
                          </p>
                          <GradientButton
                            variant="light"
                            className="w-full shine-button"
                            size="md"
                            onClick={enableForGemini}
                            disabled={geminiConfigStatus === 'configuring'}
                          >
                            {geminiConfigStatus === 'configuring' && 'Launching Terminal...'}
                            {geminiConfigStatus === 'success' && '✅ Terminal Launched'}
                            {geminiConfigStatus === 'error' && '❌ Launch Failed - Try Again'}
                            {geminiConfigStatus === 'idle' && 'Launch Gemini CLI'}
                          </GradientButton>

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
                                  onClick={() => navigator.clipboard.writeText(geminiInstructions)}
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
                                  Gemini CLI is now running in a new terminal window. Your agent's
                                  tools are available for testing.
                                </p>
                              )}
                              {geminiConfigStatus === 'error' && (
                                <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-2">
                                  Terminal launch failed. Please run the command above manually in
                                  your terminal.
                                </p>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>,
                document.body
              )}
          </>
        ) : null}
      </div>
    </div>
  );
}
