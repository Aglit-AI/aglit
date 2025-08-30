import React, { useEffect, useState } from 'react';
import { useAgentStore } from '../stores/agentStore';
import { mcpIntegrationService, MCPTool } from '../services/mcpIntegrationService';
import { Plus, Trash2, Save } from 'lucide-react';

export function AgentsPage() {
  const { agents, currentAgentId, createAgent, deleteAgent, renameAgent, setCurrentAgent, setAgentTools } = useAgentStore();
  const [allTools, setAllTools] = useState<MCPTool[]>([]);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const current = agents.find(a => a.id === currentAgentId) || null;

  useEffect(() => {
    (async () => {
      try {
        const tools = await mcpIntegrationService.getAllTools();
        setAllTools(tools);
      } catch (e) {
        void e;
        setAllTools([]);
      }
    })();
  }, []);

  useEffect(() => {
    if (!current) return;
    const map: Record<string, boolean> = {};
    current.toolNames.forEach(t => map[t] = true);
    setSelected(map);
  }, [currentAgentId, agents.length]);

  const handleToggle = (name: string) => setSelected(s => ({ ...s, [name]: !s[name] }));
  const handleSave = async () => {
    if (!current) return;
    const names = allTools.filter(t => selected[t.name]).map(t => t.name);
    setAgentTools(current.id, names);
    try {
      await mcpIntegrationService.setAgentTools(current.id, names);
    } catch (e) {
      void e;
    }
  };

  return (
    <div className="h-full flex">
      {/* Agents list */}
      <div className="w-72 border-r border-warm-300 dark:border-dark-surface-400 p-4 space-y-2">
        <div className="flex items-center justify-between mb-2">
          <div className="text-sm font-medium">Agents</div>
          <button onClick={() => createAgent('New Agent')} className="inline-flex items-center gap-1 px-2 py-1 rounded bg-black text-white text-xs">
            <Plus size={14} /> New
          </button>
        </div>
        <div className="space-y-1">
          {agents.map(a => (
            <div key={a.id} className={`flex items-center justify-between px-2 py-1 rounded text-sm cursor-pointer ${currentAgentId===a.id? 'bg-warm-200 dark:bg-dark-surface-300' : 'hover:bg-warm-200/70 dark:hover:bg-dark-surface-300/70'}`} onClick={() => setCurrentAgent(a.id)}>
              <span className="line-clamp-1" title={a.name}>{a.name}</span>
              <button onClick={(e)=>{e.stopPropagation(); deleteAgent(a.id);}} className="text-warm-700 hover:text-warm-900 dark:text-dark-surface-600 dark:hover:text-dark-bg-700"><Trash2 size={14} /></button>
            </div>
          ))}
          {agents.length===0 && <div className="text-xs text-warm-600">No agents yet</div>}
        </div>
      </div>
      {/* Agent detail */}
      <div className="flex-1 p-6 space-y-4">
        {current ? (
          <>
            <div className="flex items-center gap-2">
              <input className="px-3 py-2 border rounded w-80" value={current.name} onChange={e=>renameAgent(current.id, e.target.value)} />
              <div className="text-xs text-warm-600">Agent ID: <span className="font-mono">{current.id}</span></div>
            </div>
            <div>
              <div className="text-sm font-medium mb-2">Select tools for this agent</div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {allTools.map(t => (
                  <label key={t.name} className="flex items-start gap-2 px-3 py-2 rounded border hover:bg-warm-200/40">
                    <input type="checkbox" className="mt-1" checked={!!selected[t.name]} onChange={()=>handleToggle(t.name)} />
                    <div>
                      <div className="text-sm font-medium">{t.name}</div>
                      <div className="text-xs text-warm-600">{t.description}</div>
                    </div>
                  </label>
                ))}
              </div>
              <button onClick={handleSave} className="mt-3 inline-flex items-center gap-2 px-3 py-2 rounded bg-black text-white text-sm"><Save size={16}/> Save Tools</button>
            </div>
            <div className="text-xs text-warm-600">
              MCP Endpoint: <span className="font-mono">http://localhost:8080/mcp/tools?agentId={current.id}</span>
            </div>
          </>
        ) : (
          <div className="text-sm text-warm-700">Select or create an agent to configure tools.</div>
        )}
      </div>
    </div>
  );
}
