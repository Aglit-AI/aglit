import React, { useEffect, useMemo, useState } from 'react';
import ReactDOM from 'react-dom';

import { Settings, Upload } from 'lucide-react';

import { ToolName } from '../../shared/types/agent-types';
import { CreateAgentModal } from '../components';
import { AgentTabs } from '../components/agents/AgentTabs';
import { PlusIcon } from '../components/universal/CustomIcons';
import { GradientButton } from '../components/universal/GradientButton';
import { useGetAgent } from '../hooks/useAgents';
import { useTools } from '../hooks/useChat';
import { MCPTool, useAgentTools } from '../hooks/useTools';
import api from '../services/api';
import { useAgentStore } from '../stores/agentStore';

export function AgentsPage() {
  const {
    agents,
    currentAgentId,
    createAgent,
    deleteAgent,
    renameAgent,
    setCurrentAgent,
    setAgentTools,
    setAgentAutoExecuteTools,
  } = useAgentStore();
  // Get additional methods from the store
  const setAgentDescription = useAgentStore(state => state.setAgentDescription);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const current = agents.find(a => a.id === currentAgentId) || null;
  const [contexts, setContexts] = useState<Record<string, string>>({});
  const [autoExecuteSettings, setAutoExecuteSettings] = useState<Record<string, boolean>>({});
  const [toolFlags, setToolFlags] = useState<Record<string, Record<string, any>>>({});
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [isDevMode, setIsDevMode] = useState(false); // TODO: Connect to actual settings store
  const [activeTab, setActiveTab] = useState<'configuration' | 'tools' | 'versions'>(
    'configuration'
  );
  const { getUserTools, executeAgentTool, updateAgentTools } = useAgentTools();
  const { data: agentConfig, isLoading: agentLoading } = useGetAgent(currentAgentId || '');

  // Publish modal state
  const [showPublishModal, setShowPublishModal] = useState(false);
  const [claudeConfigStatus, setClaudeConfigStatus] = useState<
    'idle' | 'configuring' | 'success' | 'error'
  >('idle');

  const handlePublishToClaude = async () => {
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

  // Get all available tools from the tools endpoint for tool selection
  const { data: allToolsRaw = [], isLoading: toolsLoading, error: toolsError } = useTools();

  // Filter out system tools from the agents page - they shouldn't be configurable per agent
  const allTools = allToolsRaw.filter(tool => tool.providerId !== 'system');

  // Enhance allTools with schema data from agent's tools if available
  const enhancedTools = useMemo(() => {
    if (!agentConfig?.tools) return allTools;

    const agentToolsMap = new Map(agentConfig.tools.map(tool => [tool.id, tool]));

    return allTools.map(tool => {
      const agentTool = agentToolsMap.get(tool.id);
      if (agentTool) {
        // Merge the enhanced schema data from agent's tools
        return {
          ...tool,
          inputSchema: agentTool.inputSchema || tool.inputSchema,
          outputSchema: agentTool.outputSchema || tool.outputSchema,
          flagsSchema: agentTool.flagsSchema || tool.flagsSchema,
        };
      }
      return tool;
    });
  }, [allTools, agentConfig?.tools]);

  // Shared New Agent modal
  const [showCreateAgent, setShowCreateAgent] = useState(false);

  useEffect(() => {
    if (!current || !agentConfig || agentLoading) return;

    // Extract tool names from the agent config
    const toolIds = agentConfig.toolIds;

    // Set selected tools
    const map: Record<string, boolean> = {};
    toolIds.forEach(t => (map[t] = true));
    setSelected(map);

    // Set contexts from agent config (contexts field)
    const ctx: Record<string, string> = {};

    // Use agent's tools data if available, otherwise fall back to enhancedTools
    const toolsToProcess =
      agentConfig.tools || enhancedTools.filter(tool => toolIds.includes(tool.id as ToolName));

    for (const t of toolsToProcess) {
      ctx[t.id] = agentConfig.contextsByTool?.[t.id as ToolName] || t.description || '';
    }
    setContexts(ctx);

    // Set auto-execute settings from backend
    setAutoExecuteSettings(agentConfig.autoExecuteTools || {});

    // Set tool flags from backend
    setToolFlags(agentConfig.toolFlags || {});

    // Update the agent in the store with the loaded data
    setAgentTools(current.id, toolIds);
    useAgentStore.getState().setAgentContexts(current.id, agentConfig.contextsByTool || {});
    setAgentAutoExecuteTools(current.id, agentConfig.autoExecuteTools || {});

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
    setAgentAutoExecuteTools,
    renameAgent,
    setAgentDescription,
  ]);

  const openCreateAgentModal = () => setShowCreateAgent(true);

  const handleToggle = (name: string) => setSelected(s => ({ ...s, [name]: !s[name] }));
  const handleToggleAutoExecute = (name: string) => {
    setAutoExecuteSettings(prev => ({ ...prev, [name]: !prev[name] }));
  };

  const handleSave = async () => {
    if (!current) return;
    setSaveStatus('saving');
    const names = enhancedTools.filter(t => selected[t.id]).map(t => t.id as ToolName);
    setAgentTools(current.id, names);
    setAgentAutoExecuteTools(current.id, autoExecuteSettings);

    try {
      const contextsToSave: Record<string, string> = {};
      for (const n of names) {
        contextsToSave[n] = contexts[n] || '';
      }
      await updateAgentTools(current.id, names, contextsToSave, autoExecuteSettings, toolFlags);
      // persist in local store as well
      useAgentStore.getState().setAgentContexts(current.id, contextsToSave);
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

    const ctx: Record<string, string> = {};
    // Use agent's tools data if available, otherwise fall back to enhancedTools
    const toolsToProcess =
      agentConfig.tools ||
      enhancedTools.filter(tool => agentConfig.toolIds.includes(tool.id as ToolName));

    for (const t of toolsToProcess) {
      ctx[t.id] = agentConfig.contextsByTool?.[t.id as ToolName] || t.description || '';
    }
    setContexts(ctx);
    setAutoExecuteSettings(agentConfig.autoExecuteTools || {});
    setToolFlags(agentConfig.toolFlags || {});
    setSaveStatus('idle');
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
          'pt-8 w-72 border-r border-primary-200/30 dark:border-primary-700/30 p-4 glass-light transition-all duration-300 h-full flex flex-col min-h-0'
        }
      >
        <div className="flex items-center mb-4">
          <div className="text-sm font-medium bg-gradient-to-r from-primary-500 via-cyan-500 to-blue-500 bg-clip-text text-transparent">
            Agents
          </div>
          <GradientButton onClick={openCreateAgentModal} variant="subtle" className="ml-auto">
            <PlusIcon size={16} /> Create
          </GradientButton>
        </div>
        <div className="space-y-2 overflow-y-auto flex-1 min-h-0 pr-1">
          {agents.map(agent => (
            <div
              key={agent.id}
              className={`px-4 py-3 rounded-xl text-sm cursor-pointer transition-all duration-300 transform hover:scale-102 ${currentAgentId === agent.id ? 'sidebar-selected text-white shadow-lg' : 'glass-light border border-primary-200/30 hover:bg-primary-50/80 dark:hover:bg-primary-900/20 text-neutral-700 dark:text-neutral-300'}`}
              onClick={() => setCurrentAgent(agent.id)}
            >
              <div className="flex items-center justify-between mb-1">
                <span
                  className={`font-medium text-sm truncate ${currentAgentId === agent.id ? 'text-white' : ''}`}
                  title={agent.name}
                >
                  {agent.name}
                </span>
              </div>
              {agent.description && (
                <p
                  className={`text-xs leading-relaxed line-clamp-2 ${currentAgentId === agent.id ? 'text-white/80' : 'text-neutral-500 dark:text-neutral-400'}`}
                >
                  {agent.description}
                </p>
              )}
            </div>
          ))}
          {agents.length === 0 && <div className="text-xs text-warm-600">No agents yet</div>}
        </div>
      </div>
      {/* Agent detail */}
      <div className="flex-1 flex flex-col min-h-0">
        {current ? (
          <>
            {/* Agent Header */}
            <div className="flex items-center justify-between px-4 pt-4 pb-2 bg-white dark:bg-dark-surface-100">
              <div className="flex items-center gap-4 flex-1 min-w-0">
                <h1 className="text-lg font-semibold text-warm-900 dark:text-dark-bg-800 truncate">
                  {current.name || 'Agent'}
                </h1>
              </div>

              <div className="flex items-center gap-2">
                <GradientButton
                  onClick={() => setShowPublishModal(true)}
                  variant="light"
                  size="lg"
                  className="shine-button"
                >
                  <Upload size={18} />
                  Publish
                </GradientButton>
                <button
                  onClick={async () => {
                    if (
                      confirm(
                        'Are you sure you want to delete this agent? This action cannot be undone.'
                      )
                    ) {
                      try {
                        await deleteAgent(current.id);
                      } catch (e) {
                        console.warn('Delete agent failed', e);
                      }
                    }
                  }}
                  className="flex items-center gap-2 px-3 py-2 bg-warm-100 dark:bg-dark-surface-200 hover:bg-warm-200 dark:hover:bg-dark-surface-300 text-warm-700 dark:text-dark-surface-700 rounded-lg transition-colors"
                  title="Agent settings"
                >
                  <Settings size={16} />
                  Settings
                </button>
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
              contexts={contexts}
              autoExecuteSettings={autoExecuteSettings}
              toolFlags={toolFlags}
              onToggleTool={handleToggle}
              onContextChange={(toolName, context) =>
                setContexts(prev => ({ ...prev, [toolName]: context }))
              }
              onToggleAutoExecute={handleToggleAutoExecute}
              onToolFlagsChange={(toolName, flags) =>
                setToolFlags(prev => ({ ...prev, [toolName]: flags }))
              }
              onTestTool={handleTestTool}
              handleSave={handleSave}
              handleRevert={handleRevert}
              saveStatus={saveStatus}
              onSystemPromptChange={systemPrompt =>
                useAgentStore.getState().setAgentSystemPrompt(current.id, systemPrompt)
              }
              onModelChange={model => useAgentStore.getState().setAgentModel(current.id, model)}
              onDescriptionChange={description => setAgentDescription(current.id, description)}
              isDevMode={isDevMode}
            />
            {showPublishModal &&
              ReactDOM.createPortal(
                <div
                  className="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
                  onClick={() => setShowPublishModal(false)}
                >
                  <div
                    className="bg-white dark:bg-neutral-800 rounded-xl shadow-xl w-[720px] max-w-[95vw] max-h-[90vh] overflow-hidden"
                    onClick={e => e.stopPropagation()}
                  >
                    {/* Modal Header with X close */}
                    <div className="relative p-6 border-b border-neutral-200 dark:border-neutral-700">
                      <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
                        Publish
                      </h2>
                      <button
                        onClick={() => setShowPublishModal(false)}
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

                    {/* Single tab selector with Claude icon */}
                    <div className="px-6 pt-4 border-b border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800">
                      <div className="flex items-center gap-4">
                        <button className="inline-flex items-center gap-2 px-3 py-2 rounded-md text-sm font-medium border-b-2 border-emerald-500 text-emerald-600 dark:text-emerald-400">
                          <span className="inline-flex items-center justify-center w-5 h-5 rounded bg-orange-100 dark:bg-orange-900/20 text-orange-600 dark:text-orange-400 text-[10px] font-bold">
                            C
                          </span>
                          Claude Desktop (Local)
                        </button>
                      </div>
                    </div>

                    {/* Content */}
                    <div className="p-6 space-y-4">
                      <p className="text-xs text-neutral-700 dark:text-neutral-300">
                        Publishing will restart Claude Desktop. After it restarts, manually enable
                        this agent in Claude Desktop’s Tools section.
                      </p>

                      <GradientButton
                        variant="light"
                        className="w-full shine-button"
                        size="md"
                        onClick={handlePublishToClaude}
                        disabled={claudeConfigStatus === 'configuring'}
                      >
                        {claudeConfigStatus === 'configuring' && 'Publishing & Restarting...'}
                        {claudeConfigStatus === 'success' && '✅ Published to Claude Desktop'}
                        {claudeConfigStatus === 'error' && '❌ Publish Failed - Try Again'}
                        {claudeConfigStatus === 'idle' && 'Publish to Claude Desktop'}
                      </GradientButton>
                    </div>
                  </div>
                </div>,
                document.body
              )}
          </>
        ) : null}
      </div>

      <CreateAgentModal open={showCreateAgent} onClose={() => setShowCreateAgent(false)} />
    </div>
  );
}
