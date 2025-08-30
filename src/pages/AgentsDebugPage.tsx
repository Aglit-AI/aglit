import React, { useEffect, useMemo, useState, useRef } from 'react';
import { useAgentStore } from '../stores/agentStore';
import { mcpIntegrationService, MCPTool } from '../services/mcpIntegrationService';
import { Play, RefreshCw } from 'lucide-react';
import { Tabs } from '../components/Tabs';

export function AgentsDebugPage() {
  const { agents } = useAgentStore();
  const [agentId, setAgentId] = useState<string>('');
  const [tab, setTab] = useState<'tools'|'models'>('tools');
  const [allAgentTools, setAllAgentTools] = useState<MCPTool[]>([]);
  const [selectedTool, setSelectedTool] = useState<string>('');
  const [argsText, setArgsText] = useState<string>('{}');
  const [result, setResult] = useState<string>('');
  const [error, setError] = useState<string>('');

  // Models tab state
  const [modelsLoading, setModelsLoading] = useState(false);
  const [providers, setProviders] = useState<{ provider: 'openai'|'anthropic'|'ollama'; models: string[] }[]>([]);
  const [modelProvider, setModelProvider] = useState<'openai'|'anthropic'|'ollama'>('ollama');
  const [modelName, setModelName] = useState<string>('');
  const [modelPrompt, setModelPrompt] = useState<string>('Test the MCP tools endpoint and describe what tools are available.');
  const [modelOutput, setModelOutput] = useState<string>('');
  const streamCleanupRef = useRef<() => void>(() => {});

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
        const tools = await mcpIntegrationService.getAllTools(agentId);
        setAllAgentTools(tools);
        if (tools.length > 0) setSelectedTool(tools[0].name);
      } catch (e: any) {
        setError(e?.message || 'Failed to load agent tools');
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

  // Load models list for Models tab
  const loadModels = async () => {
    setModelsLoading(true);
    try {
      const fetched = await (window as any)?.electronAPI?.fetchModels?.();
      if (fetched) {
        const provs: { provider: 'openai'|'anthropic'|'ollama'; models: string[] }[] = [];
        if (fetched.ollama) provs.push({ provider: 'ollama', models: fetched.ollama.map((m: any) => m.id || m.name) });
        if (fetched.openai) provs.push({ provider: 'openai', models: fetched.openai.map((m: any) => m.id) });
        if (fetched.anthropic) provs.push({ provider: 'anthropic', models: fetched.anthropic.map((m: any) => m.id) });
        setProviders(provs);
        const currentList = provs.find(p => p.provider === modelProvider)?.models || provs[0]?.models || [];
        if (!currentList.includes(modelName)) setModelName(currentList[0] || '');
      }
    } catch (e) {
      // ignore
    } finally {
      setModelsLoading(false);
    }
  };

  useEffect(() => {
    if (tab === 'models') {
      loadModels();
    }
  }, [tab]);

  const runModel = async () => {
    setModelOutput('');
    const endpoint = `http://localhost:8080/mcp/tools/${agentId}`;
    const prompt = `You are testing the MCP tools endpoint for this agent: ${endpoint}\n\nInstructions: Describe the tools available and optionally try a simple plan using these tools.`;
    const messages = [
      { role: 'user', content: `${prompt}\n\nTask: ${modelPrompt}` }
    ];
    try {
      const bridge = (window as any).electronAPI || (window as any).api;
      if (!bridge?.chat || !bridge?.onChatStream || !bridge?.removeChatStreamListener) {
        setModelOutput('Electron bridge not available.');
        return;
      }
      // register stream handler
      const handler = (data: { text: string; done: boolean }) => {
        if (data?.text) setModelOutput(prev => prev + data.text);
        if (data?.done) {
          try { bridge.removeChatStreamListener(); } catch (e) { void e; }
        }
      };
      bridge.onChatStream(handler);
      streamCleanupRef.current = () => { try { bridge.removeChatStreamListener(); } catch (e) { void e; } };
      await bridge.chat({ provider: modelProvider, model: modelName, messages });
    } catch (e: any) {
      setModelOutput(`Error: ${e?.message || String(e)}`);
      try { (window as any).electronAPI?.removeChatStreamListener?.(); } catch (err) { void err; }
    }
  };

  useEffect(() => () => { try { streamCleanupRef.current(); } catch (e) { void e; } }, []);

  return (
    <div className="h-full p-6 space-y-6">
      <div>
        <h1 className="text-lg font-semibold">Debug</h1>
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
              const tools = await mcpIntegrationService.getAllTools(agentId);
              setAllAgentTools(tools);
              if (!tools.find(t => t.name === selectedTool)) {
                setSelectedTool(tools[0]?.name || '');
              }
            } catch (e: any) {
              setError(e?.message || 'Refresh failed');
            }
          }}
          className="inline-flex items-center gap-2 px-3 py-1.5 rounded border text-sm"
        >
          <RefreshCw size={14}/> Refresh
        </button>
      </div>
      <Tabs
        items={[{value:'tools',label:'Tools'},{value:'models',label:'Models'}]}
        value={tab}
        onChange={v => setTab(v as typeof tab)}
        panels={{
          tools: (
            <div className="space-y-4">
              <div className="space-y-2">
                <div className="text-sm font-medium">Available tools for agent ({allAgentTools.length})</div>
                <div className="border rounded p-2 bg-white/60 max-h-40 overflow-auto">
                  {allAgentTools.length === 0 ? (
                    <div className="text-xs text-warm-600">No tools available for this agent</div>
                  ) : (
                    <ul className="text-sm list-disc ml-5">
                      {allAgentTools.map(t => (
                        <li key={t.name}>{t.name} — <span className="text-xs text-warm-600">{t.description}</span></li>
                      ))}
                    </ul>
                  )}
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
                  <button onClick={execute} className="inline-flex items-center gap-2 px-3 py-1.5 rounded bg-accent-yellow hover:bg-accent-yellow/80 text-warm-900 border border-accent-yellow text-sm">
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
          ),
          models: (
            <div className="space-y-3">
              <div className="text-sm">
                MCP Endpoint: <span className="font-mono">http://localhost:8080/mcp/tools/{agentId}</span>
              </div>
              <div className="flex items-center gap-3">
                <label className="text-sm">Provider:</label>
                <select className="px-2 py-1 border rounded" value={modelProvider} onChange={e=>{
                  const p = e.target.value as any; setModelProvider(p);
                  const list = providers.find(x=>x.provider===p)?.models || [];
                  setModelName(list[0] || '');
                }}>
                  {providers.map(p => (
                    <option key={p.provider} value={p.provider}>{p.provider}</option>
                  ))}
                </select>
                <label className="text-sm">Model:</label>
                <select className="px-2 py-1 border rounded" value={modelName} onChange={e=>setModelName(e.target.value)}>
                  {(providers.find(p=>p.provider===modelProvider)?.models || []).map(m => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </select>
                <button onClick={loadModels} className="inline-flex items-center gap-2 px-3 py-1.5 rounded border text-sm">
                  <RefreshCw size={14}/> Refresh
                </button>
              </div>
              <textarea
                className="w-full h-28 border rounded p-2 font-mono text-sm"
                value={modelPrompt}
                onChange={e=>setModelPrompt(e.target.value)}
              />
              <div>
                <button onClick={runModel} disabled={modelsLoading || !modelName} className="inline-flex items-center gap-2 px-3 py-1.5 rounded bg-accent-yellow hover:bg-accent-yellow/80 text-warm-900 border border-accent-yellow text-sm">
                  <Play size={14}/> Run
                </button>
              </div>
              {modelOutput && (
                <pre className="border rounded p-3 bg-warm-100 whitespace-pre-wrap overflow-auto max-h-80 text-sm">{modelOutput}</pre>
              )}
            </div>
          )
        }}
      />
    </div>
  );
}
