import React, { useEffect, useMemo, useState } from 'react';
import { useAgentStore } from '../stores/agentStore';
import { mcpIntegrationService, MCPTool } from '../services/mcpIntegrationService';
import { Play, RefreshCw } from 'lucide-react';

export function AgentsDebugPage() {
  const { agents } = useAgentStore();
  const [agentId, setAgentId] = useState<string>('');
  const [serverTools, setServerTools] = useState<string[]>([]);
  const [allAgentTools, setAllAgentTools] = useState<MCPTool[]>([]);
  const [selectedTool, setSelectedTool] = useState<string>('');
  const [argsText, setArgsText] = useState<string>('{}');
  const [result, setResult] = useState<string>('');
  const [error, setError] = useState<string>('');

  const currentAgent = useMemo(() => agents.find(a => a.id === agentId) || null, [agentId, agents]);

  useEffect(() => {
    if (agents.length > 0 && !agentId) {
      setAgentId(agents[0].id);
    }
  }, [agents.length]);

  useEffect(() => {
    (async () => {
      setError('');
      setResult('');
      if (!agentId) return;
      try {
        const allowed = await mcpIntegrationService.getAgentTools(agentId);
        setServerTools(allowed);
        const tools = await mcpIntegrationService.getAllTools(agentId);
        setAllAgentTools(tools);
        if (tools.length > 0) setSelectedTool(tools[0].name);
      } catch (e: any) {
        setError(e?.message || 'Failed to load agent tools');
        setServerTools([]);
        setAllAgentTools([]);
      }
    })();
  }, [agentId]);

  const execute = async () => {
    setError('');
    setResult('');
    try {
      const parsed = argsText.trim() ? JSON.parse(argsText) : {};
      const out = await mcpIntegrationService.executeTool(selectedTool, parsed, 'default-user', agentId);
      setResult(JSON.stringify(out, null, 2));
    } catch (e: any) {
      setError(e?.message || 'Execution failed');
    }
  };

  return (
    <div className="h-full p-6 space-y-6">
      <div>
        <h1 className="text-lg font-semibold">Agents Debug</h1>
        <p className="text-sm text-warm-600">Test agent tool filtering and execution.</p>
      </div>

      <div className="flex items-center gap-3">
        <label className="text-sm">Agent:</label>
        <select className="px-2 py-1 border rounded" value={agentId} onChange={e=>setAgentId(e.target.value)}>
          {agents.map(a => (
            <option key={a.id} value={a.id}>{a.name} — {a.id}</option>
          ))}
        </select>
        <button
          onClick={async ()=>{
            if (!agentId) return;
            try {
              const allowed = await mcpIntegrationService.getAgentTools(agentId);
              setServerTools(allowed);
              const tools = await mcpIntegrationService.getAllTools(agentId);
              setAllAgentTools(tools);
            } catch (e: any) {
              setError(e?.message || 'Refresh failed');
            }
          }}
          className="inline-flex items-center gap-2 px-3 py-1.5 rounded border text-sm"
        >
          <RefreshCw size={14}/> Refresh
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-2">
          <div className="text-sm font-medium">Server-allowed tools ({serverTools.length})</div>
          <div className="text-xs text-warm-600 break-words border rounded p-2 bg-white/60 min-h-[42px]">
            {serverTools.length ? serverTools.join(', ') : 'None'}
          </div>
        </div>
        <div className="space-y-2">
          <div className="text-sm font-medium">Agent tools (filtered view)</div>
          <div className="border rounded p-2 bg-white/60 max-h-40 overflow-auto">
            {allAgentTools.length === 0 ? (
              <div className="text-xs text-warm-600">No tools available</div>
            ) : (
              <ul className="text-sm list-disc ml-5">
                {allAgentTools.map(t => (
                  <li key={t.name}>{t.name} — <span className="text-xs text-warm-600">{t.description}</span></li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <label className="text-sm">Execute tool:</label>
          <select className="px-2 py-1 border rounded" value={selectedTool} onChange={e=>setSelectedTool(e.target.value)}>
            {allAgentTools.map(t => (
              <option key={t.name} value={t.name}>{t.name}</option>
            ))}
          </select>
          <button onClick={execute} className="inline-flex items-center gap-2 px-3 py-1.5 rounded bg-black text-white text-sm">
            <Play size={14}/> Run
          </button>
        </div>
        <textarea
          className="w-full h-28 border rounded p-2 font-mono text-sm"
          placeholder={`{\n  "query": "example"\n}`}
          value={argsText}
          onChange={e=>setArgsText(e.target.value)}
        />
      </div>

      {error && (
        <div className="border border-red-300 bg-red-50 rounded p-3 text-sm text-red-700 whitespace-pre-wrap">{error}</div>
      )}
      {result && (
        <pre className="border rounded p-3 bg-warm-100 whitespace-pre-wrap overflow-auto max-h-80 text-sm">{result}</pre>
      )}
    </div>
  );
}
