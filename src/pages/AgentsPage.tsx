import React, { useState } from 'react';
import { Plus, Eye, EyeOff, Edit, Trash2, Save, X } from 'lucide-react';
import { BrandIcon } from '../components/BrandIcon';
import { useToolsStore } from '../stores/toolsStore';

interface Agent {
  id: string;
  name: string;
  systemPrompt: string;
  defaultTools: string[];
  visible: boolean;
}

interface AgentsPageProps {
  onNavigate?: (view: string) => void;
  className?: string;
}

export function AgentsPage({ onNavigate, className = "" }: AgentsPageProps) {
  const [agents, setAgents] = useState<Agent[]>([
    {
      id: '1',
      name: 'Executive Assistant',
      systemPrompt: 'You are an executive assistant helping with calendar management, email drafting, and administrative tasks.',
      defaultTools: ['Google Calendar', 'Google Directory'],
      visible: true
    },
    {
      id: '2',
      name: 'Data Analyst',
      systemPrompt: 'You are a data analyst helping with data analysis, reporting, and insights generation.',
      defaultTools: ['Redash', 'Snowflake', 'Coding'],
      visible: true
    },
    {
      id: '3',
      name: 'Support Engineer',
      systemPrompt: 'You are a support engineer helping with technical issues, debugging, and customer support.',
      defaultTools: ['Datadog', 'PagerDuty', 'Slack'],
      visible: true
    }
  ]);
  
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingAgent, setEditingAgent] = useState<Agent | null>(null);
  const [newAgent, setNewAgent] = useState({
    name: '',
    systemPrompt: '',
    defaultTools: [] as string[]
  });

  const { enabledTools } = useToolsStore();
  const availableTools = Array.from(enabledTools);

  const handleCreateAgent = () => {
    if (newAgent.name.trim() && newAgent.systemPrompt.trim()) {
      const agent: Agent = {
        id: Date.now().toString(),
        name: newAgent.name.trim(),
        systemPrompt: newAgent.systemPrompt.trim(),
        defaultTools: newAgent.defaultTools,
        visible: true
      };
      setAgents(prev => [...prev, agent]);
      setNewAgent({ name: '', systemPrompt: '', defaultTools: [] });
      setShowCreateModal(false);
    }
  };

  const handleEditAgent = (agent: Agent) => {
    setEditingAgent(agent);
    setNewAgent({
      name: agent.name,
      systemPrompt: agent.systemPrompt,
      defaultTools: agent.defaultTools
    });
    setShowCreateModal(true);
  };

  const handleUpdateAgent = () => {
    if (editingAgent && newAgent.name.trim() && newAgent.systemPrompt.trim()) {
      setAgents(prev => prev.map(agent => 
        agent.id === editingAgent.id 
          ? {
              ...agent,
              name: newAgent.name.trim(),
              systemPrompt: newAgent.systemPrompt.trim(),
              defaultTools: newAgent.defaultTools
            }
          : agent
      ));
      setEditingAgent(null);
      setNewAgent({ name: '', systemPrompt: '', defaultTools: [] });
      setShowCreateModal(false);
    }
  };

  const handleDeleteAgent = (agentId: string) => {
    setAgents(prev => prev.filter(agent => agent.id !== agentId));
  };

  const handleToggleVisibility = (agentId: string) => {
    setAgents(prev => prev.map(agent => 
      agent.id === agentId 
        ? { ...agent, visible: !agent.visible }
        : agent
    ));
  };

  const handleToolToggle = (tool: string) => {
    setNewAgent(prev => ({
      ...prev,
      defaultTools: prev.defaultTools.includes(tool)
        ? prev.defaultTools.filter(t => t !== tool)
        : [...prev.defaultTools, tool]
    }));
  };

  const handleCloseModal = () => {
    setShowCreateModal(false);
    setEditingAgent(null);
    setNewAgent({ name: '', systemPrompt: '', defaultTools: [] });
  };

  return (
    <div className={`flex flex-col items-center justify-center min-h-screen p-8 ${className}`}>
      <div className="w-full max-w-4xl space-y-8">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <BrandIcon />
            <h1 className="text-[38px] md:text-[46px] font-semibold tracking-tight text-white">Agents</h1>
          </div>
          <button
            onClick={() => setShowCreateModal(true)}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-[#9c1c2a] text-white hover:bg-[#b71c2a] transition-colors"
          >
            <Plus size={16} />
            Create Agent
          </button>
        </div>

        {/* Agents Grid */}
        <div className="flex gap-6 overflow-x-auto pb-4 scrollbar-hide">
          {agents.map((agent) => (
            <div key={agent.id} className="relative flex-shrink-0">
              <div className="rounded-[22px] border border-[#2b2b2e] bg-[#141418]/90 shadow-lg p-6 hover:bg-[#1c1c1f] transition w-80 h-80">
                {/* Header */}
                <div className="flex items-start justify-between mb-6">
                  <h3 className="text-xl font-semibold text-zinc-100">{agent.name}</h3>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => handleToggleVisibility(agent.id)}
                      className={`p-2 rounded-lg transition-colors ${
                        agent.visible 
                          ? 'bg-green-500/20 text-green-400 hover:bg-green-500/30' 
                          : 'bg-zinc-500/20 text-zinc-500 hover:bg-zinc-500/30'
                      }`}
                      title={agent.visible ? 'Hide from home page' : 'Show on home page'}
                    >
                      {agent.visible ? (
                        <Eye size={18} />
                      ) : (
                        <EyeOff size={18} />
                      )}
                    </button>
                    <button
                      onClick={() => handleEditAgent(agent)}
                      className="p-2 rounded-lg hover:bg-[#2a2a2d] transition-colors"
                      title="Edit agent"
                    >
                      <Edit size={18} className="text-zinc-400" />
                    </button>
                    <button
                      onClick={() => handleDeleteAgent(agent.id)}
                      className="p-2 rounded-lg hover:bg-[#2a2a2d] transition-colors"
                      title="Delete agent"
                    >
                      <Trash2 size={18} className="text-red-400" />
                    </button>
                  </div>
                </div>

                {/* System Prompt */}
                <div className="mb-6 flex-1">
                  <h4 className="text-sm font-medium text-zinc-300 mb-3">System Prompt</h4>
                  <p className="text-sm text-zinc-400 line-clamp-4 leading-relaxed">{agent.systemPrompt}</p>
                </div>

                {/* Default Tools */}
                <div className="mb-6">
                  <h4 className="text-sm font-medium text-zinc-300 mb-3">Default Tools</h4>
                  <div className="flex flex-wrap gap-2">
                    {agent.defaultTools.map((tool) => (
                      <span
                        key={tool}
                        className="px-3 py-1 text-xs bg-[#2a2a2d] text-zinc-300 rounded-md"
                      >
                        {tool}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Create/Edit Agent Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-[#1a1a1d] rounded-2xl p-6 max-w-2xl w-full mx-4 max-h-[90vh] overflow-y-auto">
            {/* Header */}
            <div className="flex items-center justify-between mb-6">
              <h3 className="text-xl font-semibold text-white">
                {editingAgent ? 'Edit Agent' : 'Create New Agent'}
              </h3>
              <button
                onClick={handleCloseModal}
                className="p-2 rounded-lg hover:bg-[#2a2a2d] transition-colors"
              >
                <X size={20} className="text-zinc-400" />
              </button>
            </div>

            <div className="space-y-6">
              {/* Agent Name */}
              <div>
                <label className="block text-sm font-medium text-zinc-300 mb-2">
                  Agent Name *
                </label>
                <input
                  type="text"
                  value={newAgent.name}
                  onChange={(e) => setNewAgent(prev => ({ ...prev, name: e.target.value }))}
                  className="w-full p-3 rounded-lg bg-[#2a2a2d] border border-[#3a3a3d] text-white placeholder-zinc-500 focus:border-[#9c1c2a] focus:outline-none"
                  placeholder="Enter agent name..."
                />
              </div>

              {/* System Prompt */}
              <div>
                <label className="block text-sm font-medium text-zinc-300 mb-2">
                  System Prompt *
                </label>
                <textarea
                  value={newAgent.systemPrompt}
                  onChange={(e) => setNewAgent(prev => ({ ...prev, systemPrompt: e.target.value }))}
                  rows={4}
                  className="w-full p-3 rounded-lg bg-[#2a2a2d] border border-[#3a3a3d] text-white placeholder-zinc-500 focus:border-[#9c1c2a] focus:outline-none resize-none"
                  placeholder="Enter the system prompt that defines this agent's role and behavior..."
                />
              </div>

              {/* Default Tools */}
              <div>
                <label className="block text-sm font-medium text-zinc-300 mb-2">
                  Default Tools
                </label>
                <div className="grid grid-cols-2 gap-2 max-h-40 overflow-y-auto">
                  {availableTools.map((tool) => (
                    <label key={tool} className="flex items-center gap-2 p-2 rounded-lg hover:bg-[#2a2a2d] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={newAgent.defaultTools.includes(tool)}
                        onChange={() => handleToolToggle(tool)}
                        className="rounded border-[#3a3a3d] bg-[#2a2a2d] text-[#9c1c2a] focus:ring-[#9c1c2a]"
                      />
                      <span className="text-sm text-zinc-300">{tool}</span>
                    </label>
                  ))}
                </div>
              </div>

              {/* Actions */}
              <div className="flex gap-3 pt-4">
                <button
                  onClick={handleCloseModal}
                  className="flex-1 px-4 py-2 rounded-lg bg-[#2a2a2d] text-white hover:bg-[#3a3a3d] transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={editingAgent ? handleUpdateAgent : handleCreateAgent}
                  disabled={!newAgent.name.trim() || !newAgent.systemPrompt.trim()}
                  className="flex-1 px-4 py-2 rounded-lg bg-[#9c1c2a] text-white hover:bg-[#b71c2a] transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  <Save size={16} />
                  {editingAgent ? 'Update Agent' : 'Create Agent'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
