import React from 'react';

import { Save, Settings, Upload, Wrench } from 'lucide-react';

import { MCPTool } from '../../hooks/useTools';
import { Agent } from '../../stores/agentStore';
import { getApiUrl } from '../../config/api';
import { GradientButton } from '../universal/GradientButton';
import { TabNavigation } from '../universal/TabNavigation';
import { ScalableToolSelection } from './ScalableToolSelection';
import api from '../../services/api';

interface AgentTabsProps {
  agent: Agent;
  activeTab: 'configuration' | 'tools' | 'publishing';
  setActiveTab: (tab: 'configuration' | 'tools' | 'publishing') => void;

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
  const [claudeConfigStatus, setClaudeConfigStatus] = React.useState<'idle' | 'configuring' | 'success' | 'error'>('idle');

  const handleConfigureClaude = async () => {
    try {
      setClaudeConfigStatus('configuring');
      const result = await api.configureClaudeDesktop(agent.id, { autoRestart: true });
      if (result.success) {
        setClaudeConfigStatus('success');
        
        // Show success message with different timeouts based on result
        let timeout = 3000;
        if (result.cleanedUpServers && result.cleanedUpServers.length > 0) {
          timeout = 5000; // Longer for cleanup messages
        }
        if (result.restartAttempted && result.restartSucceeded) {
          timeout = 4000; // Medium timeout for successful restart
        } else if (result.restartAttempted && !result.restartSucceeded) {
          timeout = 6000; // Longer for failed restart (user needs to see manual restart message)
        }
        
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

  const tabs = [
    { id: 'configuration', name: 'Configuration', icon: <Settings size={14} /> },
    { id: 'tools', name: 'Tools', icon: <Wrench size={14} /> },
    { id: 'publishing', name: 'Test', icon: <Upload size={14} /> },
  ];

  return (
    <>
      {/* Tab Navigation */}
      <TabNavigation
        tabs={tabs}
        activeTab={activeTab}
        onTabChange={tabId => setActiveTab(tabId as any)}
      />

      {/* Tab Content */}
      <div className="flex-1 min-h-0 flex flex-col">
        {activeTab === 'configuration' && (
          <div className="p-8 pb-0 space-y-8">
            <div className="max-w-4xl">
              <div className="mb-6">
                <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                  Description
                </h3>
                <p className="text-xs text-neutral-600 dark:text-neutral-400 mb-3">
                  Describe what this agent does and how it should behave
                </p>
                <textarea
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-xl min-h-[150px] resize-y focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 transition-all shadow-sm hover:shadow-md focus:shadow-lg text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800"
                  value={agent.description || ''}
                  onChange={e => onDescriptionChange(e.target.value)}
                  placeholder="Describe what this agent does, its purpose, and how it should behave..."
                />
              </div>
            </div>

            {isDevMode && (
              <div className="max-w-2xl">
                <label className="block text-xs font-medium text-neutral-900 dark:text-neutral-100 mb-3">
                  Model <span className="text-xs text-neutral-500">(Developer)</span>
                </label>
                <select
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800"
                  value={agent.model || 'qwen3:4b-instruct'}
                  onChange={e => onModelChange(e.target.value)}
                >
                  <option value="qwen3:4b-instruct">Qwen 3 4B Instruct</option>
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
                <div className="text-sm text-neutral-600 dark:text-neutral-400">
                  Loading tools...
                </div>
              </div>
            ) : toolsError ? (
              <div className="flex items-center justify-center py-16">
                <div className="text-center max-w-md">
                  <div className="text-sm text-red-600 font-medium mb-2">Error loading tools</div>
                  <div className="text-xs text-neutral-500 dark:text-neutral-400">
                    {toolsError.message}
                  </div>
                </div>
              </div>
            ) : !allTools?.length ? (
              <div className="flex items-center justify-center py-16">
                <div className="text-center">
                  <div className="text-sm text-neutral-600 dark:text-neutral-400 mb-2">
                    No tools available
                  </div>
                  <div className="text-xs text-neutral-500 dark:text-neutral-400">
                    Connect to an MCP server to see tools
                  </div>
                </div>
              </div>
            ) : (
              <>
                <div className="flex-1 min-h-0 px-8 pt-8 pb-0">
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

                <div className="border-t border-neutral-200 dark:border-neutral-700 px-8 py-2">
                  <div className="flex justify-between">
                    <button
                      onClick={handleRevert}
                      disabled={saveStatus === 'saving'}
                      className="px-3 py-1.5 border border-neutral-300 dark:border-neutral-600 rounded-lg text-xs text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-800 font-medium transition-colors"
                    >
                      Reset
                    </button>
                    <GradientButton
                      onClick={handleSave}
                      disabled={saveStatus === 'saving'}
                      variant="light"
                      size="sm"
                    >
                      <Save size={14} />
                      {saveStatus === 'saving'
                        ? 'Saving...'
                        : saveStatus === 'saved'
                          ? 'Saved'
                          : 'Save Changes'}
                    </GradientButton>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {activeTab === 'publishing' && (
          <div className="p-8 pb-0 space-y-8">
            <div className="max-w-4xl">
              <div className="mb-6">
                <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                  MCP Connection
                </h3>
                <p className="text-xs text-neutral-600 dark:text-neutral-400 mb-4">
                  Connect this agent to your favorite applications
                </p>

                <div className="bg-neutral-50 dark:bg-neutral-800 rounded-xl p-6 mb-6">
                  <div className="flex items-center gap-3 mb-4">
                    <input
                      readOnly
                      value={getApiUrl(`/mcp/tools/${agent.id}`)}
                      className="flex-1 px-3 py-2 bg-white dark:bg-neutral-700 border border-neutral-300 dark:border-neutral-600 rounded-lg font-mono text-xs text-neutral-700 dark:text-neutral-300"
                    />
                    <button
                      onClick={() =>
                        navigator.clipboard.writeText(
                          getApiUrl(`/mcp/tools/${agent.id}`)
                        )
                      }
                      className="px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-sm font-medium transition-colors"
                    >
                      Copy URL
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div className="border border-neutral-300 dark:border-neutral-600 rounded-xl p-4 hover:shadow-md transition-all">
                    <div className="flex items-center gap-3 mb-4">
                      <div className="w-10 h-10 bg-orange-100 dark:bg-orange-900/20 rounded-lg flex items-center justify-center">
                        <span className="text-orange-600 dark:text-orange-400 font-bold text-lg">
                          C
                        </span>
                      </div>
                      <div>
                        <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                          Claude Desktop
                        </h4>
                        <p className="text-xs text-neutral-600 dark:text-neutral-400">
                          Anthropic's desktop app
                        </p>
                      </div>
                    </div>
                    <GradientButton 
                      variant="subtle" 
                      className="w-full" 
                      size="sm"
                      onClick={handleConfigureClaude}
                      disabled={claudeConfigStatus === 'configuring'}
                    >
                      {claudeConfigStatus === 'configuring' && 'Configuring & Restarting...'}
                      {claudeConfigStatus === 'success' && '✅ Configured & Restarted!'}
                      {claudeConfigStatus === 'error' && '❌ Failed - Try Again'}
                      {claudeConfigStatus === 'idle' && 'Configure & Restart Claude'}
                    </GradientButton>
                  </div>

                  <div className="border border-neutral-300 dark:border-neutral-600 rounded-xl p-4 hover:shadow-md transition-all">
                    <div className="flex items-center gap-3 mb-4">
                      <div className="w-10 h-10 bg-blue-100 dark:bg-blue-900/20 rounded-lg flex items-center justify-center">
                        <span className="text-blue-600 dark:text-blue-400 font-bold text-lg">
                          ⚡
                        </span>
                      </div>
                      <div>
                        <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                          Cursor
                        </h4>
                        <p className="text-xs text-neutral-600 dark:text-neutral-400">
                          AI code editor
                        </p>
                      </div>
                    </div>
                    <GradientButton variant="subtle" className="w-full" size="sm">
                      Configure Cursor
                    </GradientButton>
                  </div>

                  <div className="border border-neutral-300 dark:border-neutral-600 rounded-xl p-4 hover:shadow-md transition-all">
                    <div className="flex items-center gap-3 mb-4">
                      <div className="w-10 h-10 bg-green-100 dark:bg-green-900/20 rounded-lg flex items-center justify-center">
                        <span className="text-green-600 dark:text-green-400 font-bold text-lg">
                          ◯
                        </span>
                      </div>
                      <div>
                        <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                          Other
                        </h4>
                        <p className="text-xs text-neutral-600 dark:text-neutral-400">
                          Manual configuration
                        </p>
                      </div>
                    </div>
                    <GradientButton variant="subtle" className="w-full" size="sm">
                      Setup Guide
                    </GradientButton>
                  </div>
                </div>

                <div className="mt-6 p-4 bg-emerald-50 dark:bg-emerald-900/10 rounded-lg">
                  <p className="text-xs text-emerald-800 dark:text-emerald-200">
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
