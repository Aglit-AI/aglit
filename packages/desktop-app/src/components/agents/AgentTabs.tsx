import { FlexibleTabs } from '@/components/universal/FlexibleTabs';
import { GradientButton } from '@/components/universal/GradientButton';
import { AgentToolContext } from '@/shared/types/agent-types';
import { Agent } from '@/stores/agentStore';
import { MCPTool } from '@/types/toolTypes';


import { BarChart3, Clock, Save, Settings, Shield, Users, Wrench } from 'lucide-react';

import { AgentEvaluation } from './AgentEvaluation';
import { AgentSecurity } from './AgentSecurity';
import { AgentToolSelection } from './AgentToolSelection';
import { AgentVersions } from './AgentVersions';
import { ApiKeysPanel } from './ApiKeysPanel';

interface AgentTabsProps {
  agent: Agent;
  activeTab: 'details' | 'tools' | 'security' | 'versions' | 'evaluation' | 'api-keys';
  setActiveTab: (tab: 'details' | 'tools' | 'security' | 'versions' | 'evaluation' | 'api-keys') => void;

  // Tools tab props
  allTools: MCPTool[];
  toolsLoading: boolean;
  toolsError: Error | null;
  selectedTools: Record<string, boolean>;
  toolIdToAgentSpecificToolContext: Partial<Record<string, AgentToolContext>>;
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
    systemPrompt: string;
    shortDescription: string;
    picture: string;
    categories: string[];
  };
  onDetailsFormChange: (field: string, value: string | string[]) => void;
  handleDetailsSave: () => void;
  handleDetailsRevert: () => void;
  detailsSaveStatus: 'idle' | 'saving' | 'saved';

  // Security tab props
  onSecurityConfigChange: (securityConfig: any) => void;
  handleSecuritySave: () => void;
  handleSecurityRevert: () => void;
  securitySaveStatus: 'idle' | 'saving' | 'saved';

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
  toolIdToAgentSpecificToolContext,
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
  onSecurityConfigChange,
  handleSecuritySave,
  handleSecurityRevert,
  securitySaveStatus,
  isDevMode,
}: AgentTabsProps) {
  const tabs = [
    { id: 'details', name: 'Details', icon: <Settings size={14} /> },
    { id: 'tools', name: 'Tools', icon: <Wrench size={14} /> },
    { id: 'security', name: 'Security', icon: <Shield size={14} /> },
    { id: 'api-keys', name: 'API Keys', icon: <Users size={14} /> },
    { id: 'versions', name: 'Versions', icon: <Clock size={14} /> },
    // Evaluation tab temporarily hidden
    // { id: 'evaluation', name: 'Evaluation', icon: <BarChart3 size={14} /> },
  ];

  return (
    <>
      {/* Tab Navigation */}
      <FlexibleTabs
        tabs={tabs}
        activeTab={activeTab}
        onTabChange={tabId => setActiveTab(tabId as any)}
        variant="underline"
      />

      {/* Tab Content */}
      <div className="flex-1 min-h-0 flex flex-col">
        {activeTab === 'details' && (
          <div className="flex-1 min-h-0 flex flex-col">
            <div className="flex-1 min-h-0 p-8 pb-0 space-y-8">
              <div className="max-w-4xl">
                <div className="mb-6">
                  <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                    Instructions
                  </h3>
                  <p className="text-xs text-neutral-600 dark:text-neutral-400 mb-3">
                    The instructions used as the system prompt for the agent
                  </p>
                  <textarea
                    className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-xl min-h-[150px] resize-y focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-all shadow-sm hover:shadow-md focus:shadow-lg text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800"
                    value={detailsFormData.systemPrompt}
                    onChange={e => onDetailsFormChange('systemPrompt', e.target.value)}
                    placeholder="Describe what this agent does, its purpose, and how it should behave..."
                  />
                </div>

                {/* Profile Picture */}
                <div className="mb-6">
                  <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                    Profile Picture
                  </h3>
                  <p className="text-xs text-neutral-600 dark:text-neutral-400 mb-3">
                    Upload a profile picture for this agent
                  </p>
                  <div className="flex items-center gap-4">
                    {detailsFormData.picture && (
                      <div className="w-16 h-16 rounded-full overflow-hidden bg-neutral-100 dark:bg-neutral-700">
                        <img
                          src={detailsFormData.picture}
                          alt="Agent profile"
                          className="w-full h-full object-cover"
                          onError={e => {
                            // If image fails to load, show initials instead
                            const target = e.target as HTMLImageElement;
                            target.style.display = 'none';
                          }}
                        />
                      </div>
                    )}
                    <div className="flex-1">
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        id="agent-picture-upload"
                        onChange={async e => {
                          const file = e.target.files?.[0];
                          if (file) {
                            // Convert to base64 data URL for storage
                            const reader = new FileReader();
                            reader.onload = event => {
                              const dataUrl = event.target?.result as string;
                              onDetailsFormChange('picture', dataUrl);
                            };
                            reader.readAsDataURL(file);
                          }
                        }}
                      />
                      <label
                        htmlFor="agent-picture-upload"
                        className="inline-flex items-center px-4 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg text-sm font-medium text-neutral-700 dark:text-neutral-300 bg-white dark:bg-neutral-800 hover:bg-sky-50/80 dark:hover:bg-slate-800/60 focus:outline-none focus:ring-2 focus:ring-sky-500 focus:border-sky-500 cursor-pointer transition-colors"
                      >
                        Choose Image
                      </label>
                      {detailsFormData.picture && (
                        <button
                          type="button"
                          onClick={() => onDetailsFormChange('picture', '')}
                          className="ml-2 text-xs text-red-600 dark:text-red-400 hover:text-red-800 dark:hover:text-red-200"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Categories */}
                <div className="mb-6">
                  <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                    Categories
                  </h3>
                  <p className="text-xs text-neutral-600 dark:text-neutral-400 mb-3">
                    Enter comma-separated categories to help organize and find this agent
                  </p>
                  <input
                    type="text"
                    className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-xl focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-all shadow-sm hover:shadow-md focus:shadow-lg text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800"
                    value={detailsFormData.categories.join(', ')}
                    onChange={e => {
                      const categoriesString = e.target.value;
                      const categories = categoriesString
                        .split(',')
                        .map(cat => cat.trim())
                        .filter(cat => cat.length > 0);
                      onDetailsFormChange('categories', categories);
                    }}
                    placeholder="e.g. productivity, automation, communication"
                  />
                </div>
              </div>

              {isDevMode && (
                <div className="max-w-2xl">
                  <label className="block text-xs font-medium text-neutral-900 dark:text-neutral-100 mb-3">
                    Model <span className="text-xs text-neutral-500">(Developer)</span>
                  </label>
                  <select
                    className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 bg-white dark:bg-neutral-800"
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

            <div className="panel-footer px-8 py-3">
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
                    toolIdToAgentSpecificToolContext={toolIdToAgentSpecificToolContext}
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

        {activeTab === 'security' && (
          <AgentSecurity
            agent={agent}
            onSecurityConfigChange={onSecurityConfigChange}
            onSave={handleSecuritySave}
            onRevert={handleSecurityRevert}
            saveStatus={securitySaveStatus}
          />
        )}

        {activeTab === 'versions' && <AgentVersions agent={agent} />}

        {activeTab === 'api-keys' && <ApiKeysPanel agent={agent} />}

        {activeTab === 'evaluation' && <AgentEvaluation agent={agent} />}

        {/* No publishing tab in this component. Publishing is handled via modal in AgentsPage. */}
      </div>
    </>
  );
}
