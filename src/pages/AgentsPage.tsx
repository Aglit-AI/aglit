import React, { useEffect, useState } from 'react';

import { Edit3, Plus, Save, Settings, Trash2 } from 'lucide-react';

import { ToolName } from '../../shared/types/agent-types';
import { CreateAgentModal, ToolsList } from '../components';
import { AgentTabs } from '../components/agents/AgentTabs';
import { ScalableToolSelection } from '../components/agents/ScalableToolSelection';
import { useAgents } from '../hooks/useAgents';
import { useTools } from '../hooks/useChat';
import { MCPTool, useAgentTools } from '../hooks/useTools';
import { useAgentStore } from '../stores/agentStore';
import { useToolVisibilityStore } from '../stores/toolVisibilityStore';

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
  const { hiddenCompanies, hiddenTools } = useToolVisibilityStore();
  const [contexts, setContexts] = useState<Record<string, string>>({});
  const [autoExecuteSettings, setAutoExecuteSettings] = useState<Record<string, boolean>>({});
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [isDevMode, setIsDevMode] = useState(false); // TODO: Connect to actual settings store
  const [activeTab, setActiveTab] = useState<'configuration' | 'tools' | 'metrics' | 'publishing'>(
    'configuration'
  );
  const { getUserTools, getAgentToolsById, executeAgentTool, updateAgentTools } = useAgentTools();
  const { getAgent } = useAgents();

  // Use the useTools hook with React Query - this automatically fetches tools
  // Don't pass agentId - we want to see ALL available tools for configuration
  const { data: allToolsRaw = [], isLoading: toolsLoading, error: toolsError } = useTools();

  // Filter out system tools from the agents page - they shouldn't be configurable per agent
  const allTools = allToolsRaw.filter(tool => tool.providerId !== 'system');

  // Shared New Agent modal
  const [showCreateAgent, setShowCreateAgent] = useState(false);

  useEffect(() => {
    if (!current) return;

    // Load agent configuration from backend
    (async () => {
      try {
        // Load agent configuration from backend
        const agentConfig = await getAgent(current.id);

        // Extract tool names from the agent config
        const toolIds = agentConfig.toolIds;

        // Set selected tools
        const map: Record<string, boolean> = {};
        toolIds.forEach(t => (map[t] = true));
        setSelected(map);

        // Set contexts from agent config (contexts field)
        const ctx: Record<string, string> = {};
        for (const t of allTools) {
          ctx[t.id] = agentConfig.contexts?.[t.id] || t.description || '';
        }
        setContexts(ctx);

        // Set auto-execute settings from backend
        setAutoExecuteSettings(agentConfig.autoExecuteTools || {});

        // Update the agent in the store with the loaded data
        setAgentTools(current.id, toolIds);
        useAgentStore.getState().setAgentContexts(current.id, agentConfig.contexts || {});
        setAgentAutoExecuteTools(current.id, agentConfig.autoExecuteTools || {});

        // Update agent metadata if available from backend
        if (agentConfig.name) {
          renameAgent(current.id, agentConfig.name);
        }
        if (agentConfig.description) {
          setAgentDescription(current.id, agentConfig.description);
        }
      } catch (error) {
        console.error('Failed to load agent configuration:', error);
        // Fallback to empty state
        setSelected({});
        setContexts({});
        setAutoExecuteSettings({});
      }
    })();
  }, [currentAgentId, allTools.length, getAgent, setAgentTools, setAgentAutoExecuteTools]);

  const openCreateAgentModal = () => setShowCreateAgent(true);

  const handleToggle = (name: string) => setSelected(s => ({ ...s, [name]: !s[name] }));
  const handleToggleAutoExecute = (name: string) => {
    setAutoExecuteSettings(prev => ({ ...prev, [name]: !prev[name] }));
  };

  const handleSave = async () => {
    if (!current) return;
    setSaveStatus('saving');
    const names = allTools.filter(t => selected[t.id]).map(t => t.id as ToolName);
    setAgentTools(current.id, names);
    setAgentAutoExecuteTools(current.id, autoExecuteSettings);

    try {
      const contextsToSave: Record<string, string> = {};
      for (const n of names) {
        contextsToSave[n] = contexts[n] || '';
      }
      await updateAgentTools(current.id, names, contextsToSave, autoExecuteSettings);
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
    if (!current) return;
    try {
      const agentConfig = await getAgent(current.id);
      const sel: Record<string, boolean> = {};
      agentConfig.toolIds.forEach(toolName => (sel[toolName] = true));
      setSelected(sel);
      const ctx: Record<string, string> = {};
      for (const t of allTools) {
        ctx[t.id] = agentConfig.contexts?.[t.id] || t.description || '';
      }
      setContexts(ctx);
      setAutoExecuteSettings(agentConfig.autoExecuteTools || {});
      setSaveStatus('idle');
    } catch {
      // ignore
    }
  };

  const clearProvider = (tools: MCPTool[]) => {
    setSelected(prev => {
      const next = { ...prev };
      for (const t of tools) {
        delete next[t.id];
      }
      return next;
    });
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
      <div className="pt-8 w-72 border-r border-warm-300 dark:border-dark-surface-400 p-4 space-y-2">
        <div className="flex items-center justify-between mb-2">
          <div className="text-sm font-medium">Agents</div>
          <button
            onClick={openCreateAgentModal}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-gradient-to-r from-warm-100 to-cream-200 border border-warm-300 text-[12px] text-warm-900"
          >
            <Plus size={14} /> New Agent
          </button>
        </div>
        <div className="space-y-2">
          {agents.map(agent => (
            <div
              key={agent.id}
              className={`px-3 py-3 rounded-lg text-sm cursor-pointer transition-colors ${currentAgentId === agent.id ? 'bg-warm-200 dark:bg-dark-surface-300' : 'hover:bg-warm-200/70 dark:hover:bg-dark-surface-300/70'}`}
              onClick={() => setCurrentAgent(agent.id)}
            >
              <div className="flex items-center justify-between mb-1">
                <span
                  className="font-medium text-sm text-warm-900 dark:text-dark-bg-800 truncate"
                  title={agent.name}
                >
                  {agent.name}
                </span>
              </div>
              {agent.description && (
                <p className="text-xs text-warm-600 dark:text-dark-surface-600 leading-relaxed line-clamp-2">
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
            <div className="flex items-center justify-between p-4 border-b border-warm-200 dark:border-dark-surface-400 bg-white dark:bg-dark-surface-100">
              <div className="flex items-center gap-4 flex-1 min-w-0">
                <h1 className="text-lg font-semibold text-warm-900 dark:text-dark-bg-800 truncate">
                  {current.name || 'Agent'}
                </h1>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    if (
                      confirm(
                        'Are you sure you want to delete this agent? This action cannot be undone.'
                      )
                    ) {
                      deleteAgent(current.id);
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

            {/* Agent Content */}
            <div className="p-8 pb-6">
              <div className="relative group mb-2">
                <input
                  className="bg-transparent text-2xl font-light text-warm-900 dark:text-dark-bg-800 border-0 outline-0 focus:outline-0 w-full placeholder-warm-400 pr-8"
                  value={current.name}
                  onChange={e => renameAgent(current.id, e.target.value)}
                  placeholder="Agent name..."
                />
                <Edit3
                  size={16}
                  className="absolute right-0 top-2 text-warm-400 dark:text-dark-surface-500 opacity-0 group-focus-within:opacity-100 transition-opacity"
                />
              </div>
              <div className="relative group">
                <textarea
                  className="bg-transparent text-lg text-warm-600 dark:text-dark-surface-600 border-0 outline-0 focus:outline-0 w-full placeholder-warm-400 resize-none pr-8 leading-relaxed"
                  value={current.description || ''}
                  onChange={e => setAgentDescription(current.id, e.target.value)}
                  placeholder="What does this agent do?"
                  rows={2}
                />
                <Edit3
                  size={16}
                  className="absolute right-0 top-2 text-warm-400 dark:text-dark-surface-500 opacity-0 group-focus-within:opacity-100 transition-opacity"
                />
              </div>
            </div>

            <AgentTabs
              agent={current}
              activeTab={activeTab}
              setActiveTab={setActiveTab}
              allTools={allTools}
              toolsLoading={toolsLoading}
              toolsError={toolsError}
              selectedTools={selected}
              contexts={contexts}
              autoExecuteSettings={autoExecuteSettings}
              onToggleTool={handleToggle}
              onContextChange={(toolName, context) =>
                setContexts(prev => ({ ...prev, [toolName]: context }))
              }
              onToggleAutoExecute={handleToggleAutoExecute}
              onTestTool={handleTestTool}
              handleSave={handleSave}
              handleRevert={handleRevert}
              saveStatus={saveStatus}
              onSystemPromptChange={systemPrompt =>
                useAgentStore.getState().setAgentSystemPrompt(current.id, systemPrompt)
              }
              onModelChange={model => useAgentStore.getState().setAgentModel(current.id, model)}
              isDevMode={isDevMode}
            />
          </>
        ) : null}
      </div>

      <CreateAgentModal open={showCreateAgent} onClose={() => setShowCreateAgent(false)} />
    </div>
  );
}
