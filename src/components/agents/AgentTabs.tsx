import React from 'react';
import { Save } from 'lucide-react';
import { Agent } from '../../stores/agentStore';
import { MCPTool } from '../../hooks/useTools';
import { ScalableToolSelection } from './ScalableToolSelection';

interface AgentTabsProps {
  agent: Agent;
  activeTab: 'configuration' | 'tools' | 'metrics' | 'publishing';
  setActiveTab: (tab: 'configuration' | 'tools' | 'metrics' | 'publishing') => void;
  
  // Tools tab props
  allTools: MCPTool[];
  toolsLoading: boolean;
  toolsError: Error | null;
  selectedTools: Record<string, boolean>;
  contexts: Record<string, string>;
  autoExecuteSettings: Record<string, boolean>;
  onToggleTool: (toolId: string) => void;
  onContextChange: (toolId: string, context: string) => void;
  onToggleAutoExecute: (toolId: string) => void;
  onTestTool: (tool: MCPTool) => Promise<any>;
  
  // Save/revert functions for tools
  handleSave: () => void;
  handleRevert: () => void;
  saveStatus: 'idle' | 'saving' | 'saved';
  
  // Configuration tab props
  onSystemPromptChange: (systemPrompt: string) => void;
  onModelChange: (model: string) => void;
  
  // Dev mode flag
  isDevMode: boolean;
}

export function AgentTabs({
  agent,
  activeTab,
  setActiveTab,
  allTools,
  toolsLoading,
  toolsError,
  selectedTools,
  contexts,
  autoExecuteSettings,
  onToggleTool,
  onContextChange,
  onToggleAutoExecute,
  onTestTool,
  handleSave,
  handleRevert,
  saveStatus,
  onSystemPromptChange,
  onModelChange,
  isDevMode
}: AgentTabsProps) {
  const tabs = [
    { id: 'configuration', name: 'Configuration', icon: '⚙️' },
    { id: 'tools', name: 'Tools', icon: '🔧' },
    { id: 'metrics', name: 'Metrics', icon: '📊' },
    { id: 'publishing', name: 'Publishing', icon: '🚀' }
  ];

  return (
    <>
      {/* Tab Navigation */}
      <div className="px-8 pt-6 border-b border-warm-200 dark:border-dark-surface-400">
        <nav className="flex space-x-8" aria-label="Tabs">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as any)}
              className={`pb-4 border-b-2 font-medium text-sm transition-colors ${
                activeTab === tab.id
                  ? 'border-yellow-500 text-yellow-600 dark:text-yellow-400'
                  : 'border-transparent text-warm-600 dark:text-dark-surface-600 hover:text-warm-900 dark:hover:text-dark-bg-800 hover:border-warm-300 dark:hover:border-dark-surface-500'
              }`}
            >
              {tab.name}
            </button>
          ))}
        </nav>
      </div>

      {/* Tab Content */}
      <div className="flex-1 min-h-0 flex flex-col">
        {activeTab === 'configuration' && (
          <div className="p-8 space-y-8">
            <div className="max-w-2xl">
              <label className="block text-sm font-medium text-warm-900 dark:text-dark-bg-800 mb-3">
                Instructions
              </label>
              <textarea
                className="w-full px-4 py-4 border border-warm-300 dark:border-dark-surface-400 rounded-lg min-h-[160px] resize-y focus:ring-2 focus:ring-yellow-500 focus:border-yellow-500 transition-colors text-warm-900 dark:text-dark-bg-800 placeholder-warm-500 dark:placeholder-dark-surface-600"
                value={agent.systemPrompt || ''}
                onChange={(e) => onSystemPromptChange(e.target.value)}
                placeholder="Tell your agent how to behave..."
              />
            </div>

            {isDevMode && (
              <div className="max-w-2xl">
                <label className="block text-sm font-medium text-warm-900 dark:text-dark-bg-800 mb-3">
                  Model <span className="text-xs text-warm-500">(Developer)</span>
                </label>
                <select
                  className="w-full px-4 py-3 border border-warm-300 dark:border-dark-surface-400 rounded-lg focus:ring-2 focus:ring-yellow-500 focus:border-yellow-500 transition-colors text-warm-900 dark:text-dark-bg-800"
                  value={agent.model || 'qwen3:latest'}
                  onChange={(e) => onModelChange(e.target.value)}
                >
                  <option value="qwen3:latest">Qwen 3 Latest</option>
                  <option value="qwen2.5:7b-instruct">Qwen 2.5 7B Instruct</option>
                  <option value="llama3.1:8b">LLaMA 3.1 8B</option>
                  <option value="llama3.1:8b-instruct-q5_0">LLaMA 3.1 8B Q5</option>
                  <option value="llama3.1:8b-instruct-q4_0">LLaMA 3.1 8B Q4</option>
                </select>
              </div>
            )}

            <div className="max-w-2xl">
              <label className="block text-sm font-medium text-warm-900 dark:text-dark-bg-800 mb-3">
                MCP Endpoint
              </label>
              <div className="flex items-center gap-3">
                <input
                  readOnly
                  value={`http://localhost:8080/mcp/agents/${agent.id}`}
                  className="flex-1 px-4 py-3 bg-warm-50 dark:bg-dark-surface-200 border border-warm-300 dark:border-dark-surface-400 rounded-lg font-mono text-sm text-warm-700 dark:text-dark-surface-700"
                />
                <button
                  onClick={() => navigator.clipboard.writeText(`http://localhost:8080/mcp/agents/${agent.id}`)}
                  className="px-4 py-3 bg-yellow-600 hover:bg-yellow-700 text-white rounded-lg font-medium transition-colors"
                >
                  Copy
                </button>
              </div>
              <p className="text-xs text-warm-500 dark:text-dark-surface-600 mt-2">
                Connect external applications via MCP
              </p>
            </div>
          </div>
        )}

        {activeTab === 'tools' && (
          <div className="flex-1 min-h-0 flex flex-col">
            {toolsLoading ? (
              <div className="flex items-center justify-center py-16">
                <div className="text-warm-600">Loading tools...</div>
              </div>
            ) : toolsError ? (
              <div className="flex items-center justify-center py-16">
                <div className="text-center max-w-md">
                  <div className="text-red-600 font-medium mb-2">Error loading tools</div>
                  <div className="text-sm text-warm-500">{toolsError.message}</div>
                </div>
              </div>
            ) : !allTools?.length ? (
              <div className="flex items-center justify-center py-16">
                <div className="text-center">
                  <div className="text-warm-600 mb-2">No tools available</div>
                  <div className="text-sm text-warm-500">Connect to an MCP server to see tools</div>
                </div>
              </div>
            ) : (
              <>
                <div className="flex-1 p-8">
                  <ScalableToolSelection
                    tools={allTools}
                    selectedTools={selectedTools}
                    contexts={contexts}
                    autoExecuteTools={autoExecuteSettings}
                    onToggleTool={onToggleTool}
                    onContextChange={onContextChange}
                    onToggleAutoExecute={onToggleAutoExecute}
                    onTestTool={onTestTool}
                    showTestButtons={true}
                  />
                </div>
                
                <div className="border-t border-warm-200 dark:border-dark-surface-400 p-8">
                  <div className="flex justify-between max-w-2xl">
                    <button
                      onClick={handleRevert}
                      disabled={saveStatus === 'saving'}
                      className="px-6 py-3 border border-warm-300 dark:border-dark-surface-400 rounded-lg text-warm-700 dark:text-dark-surface-700 hover:bg-warm-50 dark:hover:bg-dark-surface-200 font-medium transition-colors"
                    >
                      Reset
                    </button>
                    <button
                      onClick={handleSave}
                      disabled={saveStatus === 'saving'}
                      className="px-6 py-3 bg-yellow-600 hover:bg-yellow-700 disabled:opacity-50 text-white rounded-lg font-medium transition-colors"
                    >
                      {saveStatus === 'saving' ? 'Saving...' : saveStatus === 'saved' ? 'Saved' : 'Save Changes'}
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {activeTab === 'metrics' && (
          <div className="flex items-center justify-center flex-1">
            <div className="text-center max-w-md">
              <div className="text-warm-600 dark:text-dark-surface-600 font-medium mb-3">Analytics Coming Soon</div>
              <div className="text-sm text-warm-500 dark:text-dark-surface-600">
                Track conversations, tool usage, and performance metrics for this agent.
              </div>
            </div>
          </div>
        )}

        {activeTab === 'publishing' && (
          <div className="flex items-center justify-center flex-1">
            <div className="text-center max-w-md">
              <div className="text-warm-600 dark:text-dark-surface-600 font-medium mb-3">Publishing Coming Soon</div>
              <div className="text-sm text-warm-500 dark:text-dark-surface-600">
                Share agents with your team and the community.
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}