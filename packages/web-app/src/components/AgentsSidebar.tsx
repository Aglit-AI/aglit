/**
 * Agents Sidebar - Slide-out panel showing user's agents
 */

import { useEffect, useState } from 'react';
import { X, Bot, Loader2, AlertCircle, ExternalLink, Settings } from 'lucide-react';

interface Agent {
  id: string;
  name: string;
  shortDescription: string;
  description: string;
  picture?: string;
  tags?: string[];
  remoteAccessEnabled?: boolean;
  remoteAccessDomain?: string;
}

interface AgentsSidebarProps {
  isOpen: boolean;
  onClose: () => void;
}

export function AgentsSidebar({ isOpen, onClose }: AgentsSidebarProps) {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isRemoteAccessDisabled, setIsRemoteAccessDisabled] = useState(false);

  useEffect(() => {
    if (isOpen) {
      loadAgents();
    }
  }, [isOpen]);

  const loadAgents = async () => {
    try {
      setIsLoading(true);
      setError(null);
      setIsRemoteAccessDisabled(false);

      const response = await fetch('https://api.aglit.ai/users/me/agents', {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${localStorage.getItem('google_access_token') || ''}`,
        },
        credentials: 'include',
      });

      if (!response.ok) {
        const data = await response.json().catch(() => ({}));

        // Check if it's a remote access issue
        if (response.status === 404 && data.message?.includes('No remote access tunnel')) {
          setIsRemoteAccessDisabled(true);
          setError(null);
          return;
        }

        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const data = await response.json();
      if (data.success) {
        setAgents(data.agents || []);
      }
    } catch (err: any) {
      console.error('Failed to load agents:', err);
      setError(err.message || 'Failed to load agents');
    } finally {
      setIsLoading(false);
    }
  };

  const handleAgentClick = (agent: Agent) => {
    if (agent.remoteAccessEnabled && agent.remoteAccessDomain) {
      // Open agent's remote access URL in new tab
      window.open(`https://${agent.remoteAccessDomain}`, '_blank');
    }
  };

  if (!isOpen) return null;

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 transition-opacity"
        onClick={onClose}
      />

      {/* Sidebar */}
      <div className="fixed top-0 left-0 h-full w-full sm:w-96 bg-gradient-to-b from-gray-900 to-black border-r border-blue-400/20 shadow-2xl z-50 flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b border-blue-400/20">
          <div className="flex items-center gap-3">
            <Bot className="w-5 h-5 text-blue-400" />
            <h2 className="text-xl font-bold text-white">Your Agents</h2>
          </div>
          <button
            onClick={onClose}
            className="p-2 hover:bg-gray-800 rounded-lg transition-colors"
          >
            <X className="w-5 h-5 text-gray-400" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-6">
          {isLoading ? (
            <div className="flex items-center justify-center py-16">
              <Loader2 className="w-8 h-8 animate-spin text-blue-400" />
              <span className="ml-3 text-gray-400">Loading agents...</span>
            </div>
          ) : isRemoteAccessDisabled ? (
            <div className="bg-blue-500/10 border border-blue-400/20 rounded-lg p-8 text-center">
              <Settings className="w-16 h-16 text-blue-400 mx-auto mb-4" />
              <h3 className="text-xl font-semibold text-white mb-3">Remote Access Not Enabled</h3>
              <p className="text-gray-400 mb-6 leading-relaxed">
                To access your agents remotely, please enable <span className="font-semibold text-blue-300">"Full Remote Access"</span> in your Aglit desktop app.
              </p>
              <div className="bg-gray-900/50 rounded-lg p-4 mb-6 text-left">
                <p className="text-sm text-gray-300 font-medium mb-2">How to enable:</p>
                <ol className="text-sm text-gray-400 space-y-2 list-decimal list-inside">
                  <li>Open the Aglit desktop app</li>
                  <li>Click on your profile in the top right</li>
                  <li>Navigate to <span className="text-blue-300">Remote Access</span> settings</li>
                  <li>Toggle <span className="text-blue-300">Full Remote Access</span> to ON</li>
                </ol>
              </div>
              <button
                onClick={loadAgents}
                className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 rounded-lg text-sm font-medium transition-colors"
              >
                Check Again
              </button>
            </div>
          ) : error ? (
            <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-6 text-center">
              <AlertCircle className="w-8 h-8 text-red-400 mx-auto mb-2" />
              <p className="text-red-400">{error}</p>
              <button
                onClick={loadAgents}
                className="mt-4 px-4 py-2 bg-red-600 hover:bg-red-700 rounded-lg text-sm transition-colors"
              >
                Retry
              </button>
            </div>
          ) : agents.length === 0 ? (
            <div className="text-center py-16">
              <Bot className="w-16 h-16 text-gray-600 mx-auto mb-4" />
              <h3 className="text-xl font-semibold text-gray-400 mb-2">No Agents Found</h3>
              <p className="text-gray-500">Create agents in your desktop app to see them here.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {agents.map((agent) => (
                <button
                  key={agent.id}
                  onClick={() => handleAgentClick(agent)}
                  disabled={!agent.remoteAccessEnabled}
                  className={`w-full text-left p-4 rounded-lg border transition-all ${
                    agent.remoteAccessEnabled
                      ? 'bg-gray-800/50 border-blue-400/20 hover:border-blue-400/50 hover:bg-gray-800 cursor-pointer'
                      : 'bg-gray-900/30 border-gray-700/20 cursor-not-allowed opacity-50'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    {agent.picture ? (
                      <img
                        src={agent.picture}
                        alt={agent.name}
                        className="w-10 h-10 rounded-lg object-cover"
                      />
                    ) : (
                      <div className="w-10 h-10 rounded-lg bg-blue-500/20 flex items-center justify-center">
                        <Bot className="w-5 h-5 text-blue-400" />
                      </div>
                    )}

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between">
                        <h3 className="font-semibold text-white truncate">{agent.name}</h3>
                        {agent.remoteAccessEnabled && (
                          <ExternalLink className="w-4 h-4 text-blue-400 flex-shrink-0 ml-2" />
                        )}
                      </div>
                      <p className="text-sm text-gray-400 mt-1 line-clamp-2">
                        {agent.shortDescription || agent.description}
                      </p>

                      {agent.tags && agent.tags.length > 0 && (
                        <div className="flex flex-wrap gap-1 mt-2">
                          {agent.tags.slice(0, 3).map((tag, idx) => (
                            <span
                              key={idx}
                              className="text-xs px-2 py-0.5 bg-blue-500/10 text-blue-300 rounded"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}

                      {!agent.remoteAccessEnabled && (
                        <p className="text-xs text-gray-500 mt-2">Remote access not enabled</p>
                      )}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
