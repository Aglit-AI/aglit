import React from 'react';

import { BarChart3, Clock, Save, Settings, Wrench } from 'lucide-react';

import { AgentToolContext } from '../../../shared/types/agent-types';
import { Agent } from '../../stores/agentStore';
import { MCPTool } from '../../types/toolTypes';
import { GradientButton } from '../universal/GradientButton';
import { TabNavigation } from '../universal/TabNavigation';
import { AgentEvaluation } from './AgentEvaluation';
import { AgentToolSelection } from './AgentToolSelection';
import { AgentVersions } from './AgentVersions';

interface AgentTabsProps {
  agent: Agent;
  activeTab: 'details' | 'tools' | 'versions' | 'evaluation';
  setActiveTab: (tab: 'details' | 'tools' | 'versions' | 'evaluation') => void;

  // Tools tab props
  allTools: MCPTool[];
  toolsLoading: boolean;
  toolsError: Error | null;
  selectedTools: Record<string, boolean>;
  agentSpecificToolContext: Partial<Record<string, AgentToolContext>>;
  onToggleTool: (toolId: string) => void;
  onToolContextChange: (toolId: string, context: Partial<AgentToolContext>) => void;
  onTestTool: (tool: MCPTool) => Promise<any>;

  // Save/revert functions for tools
  handleSave: () => void;
  handleRevert: () => void;
  saveStatus: 'idle' | 'saving' | 'saved';

  // Details tab props
  onSystemPromptChange: (systemPrompt: string) => void;
  onModelChange: (model: string) => void;
  detailsFormData: {
    description: string;
  };
  onDetailsFormChange: (field: string, value: string) => void;
  handleDetailsSave: () => void;
  handleDetailsRevert: () => void;
  detailsSaveStatus: 'idle' | 'saving' | 'saved';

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
  agentSpecificToolContext,
  onToggleTool,
  onToolContextChange,
  onTestTool,
  handleSave,
  handleRevert,
  saveStatus,
  onSystemPromptChange,
  onModelChange,
  detailsFormData,
  onDetailsFormChange,
  handleDetailsSave,
  handleDetailsRevert,
  detailsSaveStatus,
  isDevMode,
}: AgentTabsProps) {
  const tabs = [
    { id: 'details', name: 'Details', icon: <Settings size={14} /> },
    { id: 'tools', name: 'Tools', icon: <Wrench size={14} /> },
    { id: 'versions', name: 'Versions', icon: <Clock size={14} /> },
    { id: 'evaluation', name: 'Evaluation', icon: <BarChart3 size={14} /> },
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
        {activeTab === 'details' && (
          <div className="flex-1 min-h-0 flex flex-col">
            <div className="flex-1 min-h-0 p-8 pb-0 space-y-8">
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
                    value={detailsFormData.description}
                    onChange={e => onDetailsFormChange('description', e.target.value)}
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

            <div className="border-t border-neutral-200 dark:border-neutral-700 px-8 py-2">
              <div className="flex justify-between">
                <button
                  onClick={handleDetailsRevert}
                  disabled={detailsSaveStatus === 'saving'}
                  className="px-3 py-1.5 border border-neutral-300 dark:border-neutral-600 rounded-lg text-xs text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-800 font-medium transition-colors"
                >
                  Reset
                </button>
                <GradientButton
                  onClick={handleDetailsSave}
                  disabled={detailsSaveStatus === 'saving'}
                  variant="light"
                  size="sm"
                >
                  <Save size={14} />
                  {detailsSaveStatus === 'saving'
                    ? 'Saving...'
                    : detailsSaveStatus === 'saved'
                      ? 'Saved'
                      : 'Save'}
                </GradientButton>
              </div>
            </div>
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
                  <AgentToolSelection
                    tools={allTools}
                    selectedTools={selectedTools}
                    agentSpecificToolContext={agentSpecificToolContext}
                    onToggleTool={onToggleTool}
                    onToolContextChange={onToolContextChange}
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
                          : 'Save'}
                    </GradientButton>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {activeTab === 'versions' && <AgentVersions agent={agent} />}

        {activeTab === 'evaluation' && <AgentEvaluation agent={agent} />}

        {/* No publishing tab in this component. Publishing is handled via modal in AgentsPage. */}
      </div>
    </>
  );
}
