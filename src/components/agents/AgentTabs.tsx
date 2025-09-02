import React from 'react';

import { Save } from 'lucide-react';

import { MCPTool } from '../../hooks/useTools';
import { Agent } from '../../stores/agentStore';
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
  onDescriptionChange: (description: string) => void;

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
  onDescriptionChange,
  isDevMode,
}: AgentTabsProps) {
  const tabs = [
    { id: 'configuration', name: 'Configuration', icon: '⚙️' },
    { id: 'tools', name: 'Tools', icon: '🔧' },
    { id: 'metrics', name: 'Metrics', icon: '📊' },
    { id: 'publishing', name: 'Publishing', icon: '🚀' },
  ];

  return (
    <>
      {/* Tab Navigation */}
      <div className="px-8 pt-2 border-b border-warm-200 dark:border-dark-surface-400 bg-white dark:bg-dark-surface-100">
        <nav className="flex space-x-8" aria-label="Tabs">
          {tabs.map(tab => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as any)}
              className={`pb-2 border-b-2 font-medium text-sm transition-colors ${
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
          <div className="p-8 pb-0 space-y-8">
            <div className="max-w-4xl">
              <div className="mb-6">
                <h3 className="text-lg font-semibold text-warm-900 dark:text-dark-bg-800 mb-2">
                  Description
                </h3>
                <p className="text-sm text-warm-600 dark:text-dark-surface-600 mb-3">
                  Describe what this agent does and how it should behave
                </p>
                <textarea
                  className="w-full px-3 py-3 border border-warm-300 dark:border-dark-surface-400 rounded-xl min-h-[200px] resize-y focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all shadow-sm hover:shadow-md focus:shadow-lg text-warm-900 dark:text-dark-bg-800 placeholder-warm-400 dark:placeholder-dark-surface-500 bg-white dark:bg-dark-surface-50"
                  value={agent.description || ''}
                  onChange={e => onDescriptionChange(e.target.value)}
                  placeholder="Describe what this agent does, its purpose, and how it should behave..."
                />
              </div>
            </div>

            {isDevMode && (
              <div className="max-w-2xl">
                <label className="block text-sm font-medium text-warm-900 dark:text-dark-bg-800 mb-3">
                  Model <span className="text-xs text-warm-500">(Developer)</span>
                </label>
                <select
                  className="w-full px-4 py-3 border border-warm-300 dark:border-dark-surface-400 rounded-lg focus:ring-2 focus:ring-yellow-500 focus:border-yellow-500 transition-colors text-warm-900 dark:text-dark-bg-800"
                  value={agent.model || 'qwen3:latest'}
                  onChange={e => onModelChange(e.target.value)}
                >
                  <option value="qwen3:latest">Qwen 3 Latest</option>
                  <option value="qwen2.5:7b-instruct">Qwen 2.5 7B Instruct</option>
                  <option value="llama3.1:8b">LLaMA 3.1 8B</option>
                  <option value="llama3.1:8b-instruct-q5_0">LLaMA 3.1 8B Q5</option>
                  <option value="llama3.1:8b-instruct-q4_0">LLaMA 3.1 8B Q4</option>
                </select>
              </div>
            )}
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
                      {saveStatus === 'saving'
                        ? 'Saving...'
                        : saveStatus === 'saved'
                          ? 'Saved'
                          : 'Save Changes'}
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
              <div className="text-warm-600 dark:text-dark-surface-600 font-medium mb-3">
                Analytics Coming Soon
              </div>
              <div className="text-sm text-warm-500 dark:text-dark-surface-600">
                Track conversations, tool usage, and performance metrics for this agent.
              </div>
            </div>
          </div>
        )}

        {activeTab === 'publishing' && (
          <div className="p-8 pb-0 space-y-8">
            <div className="max-w-4xl">
              <div className="mb-6">
                <h3 className="text-lg font-semibold text-warm-900 dark:text-dark-bg-800 mb-2">
                  MCP Connection
                </h3>
                <p className="text-sm text-warm-600 dark:text-dark-surface-600 mb-4">
                  Connect this agent to your favorite applications
                </p>

                <div className="bg-warm-50 dark:bg-dark-surface-100 rounded-xl p-6 mb-6">
                  <div className="flex items-center gap-3 mb-4">
                    <input
                      readOnly
                      value={`http://localhost:8080/mcp/agents/${agent.id}`}
                      className="flex-1 px-3 py-2 bg-white dark:bg-dark-surface-50 border border-warm-300 dark:border-dark-surface-400 rounded-lg font-mono text-sm text-warm-700 dark:text-dark-surface-700"
                    />
                    <button
                      onClick={() =>
                        navigator.clipboard.writeText(
                          `http://localhost:8080/mcp/agents/${agent.id}`
                        )
                      }
                      className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-medium transition-colors"
                    >
                      Copy URL
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div className="border border-warm-300 dark:border-dark-surface-400 rounded-xl p-6 hover:shadow-md transition-all">
                    <div className="flex items-center gap-3 mb-4">
                      <div className="w-10 h-10 bg-orange-100 dark:bg-orange-900/20 rounded-lg flex items-center justify-center">
                        <span className="text-orange-600 dark:text-orange-400 font-bold text-lg">
                          C
                        </span>
                      </div>
                      <div>
                        <h4 className="font-semibold text-warm-900 dark:text-dark-bg-800">
                          Claude Desktop
                        </h4>
                        <p className="text-xs text-warm-600 dark:text-dark-surface-600">
                          Anthropic's desktop app
                        </p>
                      </div>
                    </div>
                    <button className="w-full px-4 py-2 bg-orange-600 hover:bg-orange-700 text-white rounded-lg font-medium transition-colors">
                      Configure Claude
                    </button>
                  </div>

                  <div className="border border-warm-300 dark:border-dark-surface-400 rounded-xl p-6 hover:shadow-md transition-all">
                    <div className="flex items-center gap-3 mb-4">
                      <div className="w-10 h-10 bg-blue-100 dark:bg-blue-900/20 rounded-lg flex items-center justify-center">
                        <span className="text-blue-600 dark:text-blue-400 font-bold text-lg">
                          ⚡
                        </span>
                      </div>
                      <div>
                        <h4 className="font-semibold text-warm-900 dark:text-dark-bg-800">
                          Cursor
                        </h4>
                        <p className="text-xs text-warm-600 dark:text-dark-surface-600">
                          AI code editor
                        </p>
                      </div>
                    </div>
                    <button className="w-full px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-medium transition-colors">
                      Configure Cursor
                    </button>
                  </div>

                  <div className="border border-warm-300 dark:border-dark-surface-400 rounded-xl p-6 hover:shadow-md transition-all">
                    <div className="flex items-center gap-3 mb-4">
                      <div className="w-10 h-10 bg-green-100 dark:bg-green-900/20 rounded-lg flex items-center justify-center">
                        <span className="text-green-600 dark:text-green-400 font-bold text-lg">
                          ◯
                        </span>
                      </div>
                      <div>
                        <h4 className="font-semibold text-warm-900 dark:text-dark-bg-800">Other</h4>
                        <p className="text-xs text-warm-600 dark:text-dark-surface-600">
                          Manual configuration
                        </p>
                      </div>
                    </div>
                    <button className="w-full px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-lg font-medium transition-colors">
                      Setup Guide
                    </button>
                  </div>
                </div>

                <div className="mt-6 p-4 bg-blue-50 dark:bg-blue-900/10 rounded-lg">
                  <p className="text-sm text-blue-800 dark:text-blue-200">
                    <strong>Note:</strong> Your MCP server must be running for these connections to
                    work. Each application will need to be configured to connect to the endpoint
                    above.
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
