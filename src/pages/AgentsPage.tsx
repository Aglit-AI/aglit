import React, { useEffect, useState } from 'react';
import { useAgentStore } from '../stores/agentStore';
import { Plus, Trash2, Save } from 'lucide-react';
import { useToolVisibilityStore } from '../stores/toolVisibilityStore';
import { ToolsList, CreateAgentModal } from '../components';
import { useTools } from '../hooks/useChat';
import { useAgentTools, MCPTool } from '../hooks/useTools';
import { useAgents } from '../hooks/useAgents';

export function AgentsPage() {
  const { agents, currentAgentId, createAgent, deleteAgent, renameAgent, setCurrentAgent, setAgentTools, setAgentAutoExecuteTools } = useAgentStore();
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const current = agents.find(a => a.id === currentAgentId) || null;
  const { hiddenCompanies, hiddenTools } = useToolVisibilityStore();
  const [contexts, setContexts] = useState<Record<string, string>>({});
  const [autoExecuteSettings, setAutoExecuteSettings] = useState<Record<string, boolean>>({});
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const { getUserTools, getAgentToolsById, executeAgentTool, updateAgentTools } = useAgentTools();
  const { getAgent } = useAgents();

  // Use the useTools hook with React Query - this automatically fetches tools
  // Don't pass agentId - we want to see ALL available tools for configuration
  const { data: allTools = [], isLoading: toolsLoading, error: toolsError } = useTools();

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
        toolIds.forEach(t => map[t] = true);
        setSelected(map);

        // Set contexts (merge with tool descriptions as fallback)
        const ctx: Record<string, string> = {};
        for (const t of allTools) {
          ctx[t.id] = agentConfig.contextsByTool[t.id as keyof typeof agentConfig.contextsByTool] || t.description || '';
        }
        setContexts(ctx);

        // Set auto-execute settings from backend
        setAutoExecuteSettings(agentConfig.autoExecuteTools);

        // Update the agent in the store with the loaded data
        setAgentTools(current.id, toolIds);
        useAgentStore.getState().setAgentContexts(current.id, agentConfig.contextsByTool);
        setAgentAutoExecuteTools(current.id, agentConfig.autoExecuteTools);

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
    const names = allTools.filter(t => selected[t.id]).map(t => t.id);
    setAgentTools(current.id, names);
    setAgentAutoExecuteTools(current.id, autoExecuteSettings);

    try {
      const contextsToSave: Record<string, string> = {};
      for (const n of names) { contextsToSave[n] = contexts[n] || ''; }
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
      agentConfig.toolIds.forEach(toolName => sel[toolName] = true);
      setSelected(sel);
      const ctx: Record<string, string> = {};
      for (const t of allTools) {
        ctx[t.id] = agentConfig.contextsByTool[t.id as keyof typeof agentConfig.contextsByTool] || t.description || '';
      }
      setContexts(ctx);
      setAutoExecuteSettings(agentConfig.autoExecuteTools);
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


  return (
    <div className="h-full flex min-h-0">
      {/* Agents list */}
      <div className="pt-8 w-72 border-r border-warm-300 dark:border-dark-surface-400 p-4 space-y-2">
        <div className="flex items-center justify-between mb-2">
          <div className="text-sm font-medium">Agents</div>
          <button onClick={openCreateAgentModal} className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-gradient-to-r from-warm-100 to-cream-200 border border-warm-300 text-[12px] text-warm-900">
            <Plus size={14} /> New Agent
          </button>
        </div>
        <div className="space-y-1">
          {agents.map(a => (
            <div key={a.id} className={`flex items-center justify-between px-2 py-1 rounded text-sm cursor-pointer ${currentAgentId === a.id ? 'bg-warm-200 dark:bg-dark-surface-300' : 'hover:bg-warm-200/70 dark:hover:bg-dark-surface-300/70'}`} onClick={() => setCurrentAgent(a.id)}>
              <span className="line-clamp-1" title={a.name}>{a.name}</span>
              <button onClick={(e) => { e.stopPropagation(); deleteAgent(a.id); }} className="text-warm-700 hover:text-warm-900 dark:text-dark-surface-600 dark:hover:text-dark-bg-700"><Trash2 size={14} /></button>
            </div>
          ))}
          {agents.length === 0 && <div className="text-xs text-warm-600">No agents yet</div>}
        </div>
      </div>
      {/* Agent detail */}
      <div className="flex-1 pt-6 px-6 pb-6 space-y-4 min-h-0 flex flex-col">
        {current ? (
          <>
            <div className="flex items-center gap-2">
              <input className="px-3 py-2 border rounded w-80" value={current.name} onChange={e => renameAgent(current.id, e.target.value)} />
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium text-warm-700">System Prompt</label>
              <textarea
                className="w-full px-3 py-2 border rounded min-h-[100px] resize-y"
                value={current.systemPrompt || ''}
                onChange={e => useAgentStore.getState().setAgentSystemPrompt(current.id, e.target.value)}
                placeholder="Enter a system prompt for this agent..."
              />
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium text-warm-700">Model</label>
              <select
                className="w-full px-3 py-2 border rounded"
                value={current.model || 'qwen3:latest'}
                onChange={e => useAgentStore.getState().setAgentModel(current.id, e.target.value)}
              >
                <option value="qwen3:latest">Qwen 3 Latest (Default)</option>
                <option value="qwen2.5:7b-instruct">Qwen 2.5 7B Instruct</option>
                <option value="llama3.1:8b">LLaMA 3.1 8B</option>
                <option value="llama3.1:8b-instruct-q5_0">LLaMA 3.1 8B Q5 (Balanced)</option>
                <option value="llama3.1:8b-instruct-q4_0">LLaMA 3.1 8B Q4 (Fastest)</option>
              </select>
            </div>
            <div className="flex items-center text-xs text-warm-700 mb-3">
              <span className="mr-2 whitespace-nowrap">MCP Endpoint:</span>
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="font-mono bg-warm-100 px-2 py-1 rounded border border-warm-300 truncate max-w-[520px]"
                  title={`http://localhost:8080/mcp/agents/${current.id}`}
                >
                  {`http://localhost:8080/mcp/agents/${current.id}`}
                </span>
                <button
                  onClick={() => navigator.clipboard.writeText(`http://localhost:8080/mcp/agents/${current.id}`)}
                  className="px-2 py-1 rounded bg-accent-yellow hover:bg-accent-yellow/80 text-warm-900 border border-accent-yellow whitespace-nowrap"
                  title="Copy endpoint"
                >
                  Copy
                </button>
              </div>
            </div>
            <div className="flex-1 min-h-0 flex flex-col">
              <div className="text-sm font-medium mb-2">Select tools for this agent</div>

              {/* Loading and error states */}
              {toolsLoading && (
                <div className="flex items-center justify-center py-8">
                  <div className="text-warm-600">Loading tools...</div>
                </div>
              )}

              {toolsError && (
                <div className="flex items-center justify-center py-8">
                  <div className="text-red-600">Error loading tools: {toolsError.message}</div>
                  <div className="text-sm text-warm-500 mt-2">
                    Make sure the MCP server is running on localhost:8080
                  </div>
                </div>
              )}

              {!toolsLoading && !toolsError && allTools && allTools.length === 0 && (
                <div className="flex items-center justify-center py-8">
                  <div className="text-warm-600">No tools available</div>
                  <div className="text-sm text-warm-500 mt-2">
                    This agent has no tools configured or the MCP server is not responding
                  </div>
                </div>
              )}

              {!toolsLoading && !toolsError && allTools && allTools.length > 0 && (
                <div className="flex-1 min-h-0 overflow-auto pr-2 pb-16">
                  <ToolsList
                    tools={allTools}
                    selectedTools={selected}
                    contexts={contexts}
                    autoExecuteTools={autoExecuteSettings}
                    onToggleTool={handleToggle}
                    onContextChange={(toolName, context) => setContexts(prev => ({ ...prev, [toolName]: context }))}
                    onToggleAutoExecute={handleToggleAutoExecute}
                    onClearProvider={clearProvider}
                    showContextInputs={true}
                    showAutoExecuteToggles={true}
                  />
                </div>
              )}
              <div className="sticky bottom-0 z-10 py-2 mt-2">
                <div className="flex justify-between">
                  <div className="flex items-center gap-2">
                    <button
                      onClick={handleRevert}
                      disabled={saveStatus === 'saving'}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded bg-white hover:bg-warm-100 text-warm-900 border border-warm-300 text-sm"
                    >
                      Revert
                    </button>
                  </div>
                  <button
                    onClick={handleSave}
                    disabled={saveStatus === 'saving'}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded bg-accent-yellow hover:bg-accent-yellow/80 disabled:opacity-60 text-warm-900 border border-accent-yellow text-sm"
                  >
                    {saveStatus === 'saving' ? (
                      <>
                        <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"></path></svg>
                        Saving...
                      </>
                    ) : saveStatus === 'saved' ? (
                      <>
                        <Save size={16} /> Saved
                      </>
                    ) : (
                      <>
                        <Save size={16} /> Save Tools
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>

          </>
        ) : null}
      </div>

      <CreateAgentModal open={showCreateAgent} onClose={() => setShowCreateAgent(false)} />
    </div>
  );
}
