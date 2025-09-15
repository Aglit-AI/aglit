import React, { useEffect, useMemo, useState } from 'react';

import { BarChart3, Clock, Save, Settings, Wrench } from 'lucide-react';

import { getApiUrl } from '../../config/api';
import { MCPTool } from '../../hooks/useTools';
import { Agent } from '../../stores/agentStore';
import { GradientButton } from '../universal/GradientButton';
import { TabNavigation } from '../universal/TabNavigation';
import { AgentToolSelection } from './AgentToolSelection';

interface AgentTabsProps {
  agent: Agent;
  activeTab: 'details' | 'tools' | 'versions' | 'metrics';
  setActiveTab: (tab: 'details' | 'tools' | 'versions' | 'metrics') => void;

  // Tools tab props
  allTools: MCPTool[];
  toolsLoading: boolean;
  toolsError: Error | null;
  selectedTools: Record<string, boolean>;
  contexts: Record<string, string>;
  toolFlags: Record<string, Record<string, any>>;
  onToggleTool: (toolId: string) => void;
  onContextChange: (toolId: string, context: string) => void;
  onToolFlagsChange: (toolId: string, flags: Record<string, any>) => void;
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
    successCriteria: string;
    failureCriteria: string;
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
  contexts,
  toolFlags,
  onToggleTool,
  onContextChange,
  onToolFlagsChange,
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
    { id: 'metrics', name: 'Metrics', icon: <BarChart3 size={14} /> },
  ];

  // Versions state
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [versionsError, setVersionsError] = useState<string | null>(null);
  const [versionHistory, setVersionHistory] = useState<{
    agentId: string;
    versions: Array<{ version: string; createdAt: string; createdBy: string; changelog?: string }>;
    currentVersion: string;
  } | null>(null);
  const [fromVersion, setFromVersion] = useState<string | null>(null);
  const [toVersion, setToVersion] = useState<string | null>(null);
  const [deltaLoading, setDeltaLoading] = useState(false);
  const [deltaError, setDeltaError] = useState<string | null>(null);
  const [delta, setDelta] = useState<{
    fromVersion: string;
    toVersion: string;
    changes: Array<{
      field: string;
      type: 'added' | 'removed' | 'modified';
      description: string;
      oldValue?: any;
      newValue?: any;
    }>;
    summary?: { added: number; removed: number; modified: number; unchanged: number };
  } | null>(null);

  // Fetch version history when Versions tab is active
  useEffect(() => {
    if (activeTab !== 'versions' || !agent?.id) return;
    let aborted = false;
    (async () => {
      try {
        setVersionsLoading(true);
        setVersionsError(null);
        const res = await fetch(getApiUrl(`/agents/${agent.id}/versions`));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (aborted) return;
        setVersionHistory(data);

        // Pick default compare range: previous -> current
        const versions = data?.versions || [];
        const current = data?.currentVersion;
        const currentIdx = versions.findIndex((v: any) => v.version === current);
        const prev = currentIdx > 0 ? versions[currentIdx - 1].version : null;
        setToVersion(current || null);
        setFromVersion(prev);
      } catch (e: any) {
        if (!aborted) setVersionsError(e?.message || 'Failed to load versions');
      } finally {
        if (!aborted) setVersionsLoading(false);
      }
    })();
    return () => {
      aborted = true;
    };
  }, [activeTab, agent?.id]);

  // Fetch delta when versions selected
  useEffect(() => {
    if (activeTab !== 'versions' || !agent?.id || !fromVersion || !toVersion) {
      setDelta(null);
      setDeltaError(null);
      return;
    }
    let aborted = false;
    (async () => {
      try {
        setDeltaLoading(true);
        setDeltaError(null);
        const res = await fetch(
          getApiUrl(`/agents/${agent.id}/compare/${fromVersion}/${toVersion}`)
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (aborted) return;
        setDelta(data?.delta || null);
      } catch (e: any) {
        if (!aborted) setDeltaError(e?.message || 'Failed to load version delta');
      } finally {
        if (!aborted) setDeltaLoading(false);
      }
    })();
    return () => {
      aborted = true;
    };
  }, [activeTab, agent?.id, fromVersion, toVersion]);

  const versionOptions = useMemo(() => versionHistory?.versions ?? [], [versionHistory]);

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

                <div className="mb-6">
                  <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                    Success Criteria
                  </h3>
                  <p className="text-xs text-neutral-600 dark:text-neutral-400 mb-3">
                    Define what constitutes successful completion or good performance for this agent
                  </p>
                  <textarea
                    className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-xl min-h-[100px] resize-y focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 transition-all shadow-sm hover:shadow-md focus:shadow-lg text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800"
                    value={detailsFormData.successCriteria}
                    onChange={e => onDetailsFormChange('successCriteria', e.target.value)}
                    placeholder="Define what success looks like for this agent..."
                  />
                </div>

                <div className="mb-6">
                  <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                    Failure Criteria
                  </h3>
                  <p className="text-xs text-neutral-600 dark:text-neutral-400 mb-3">
                    Define what constitutes failure or poor performance that should trigger
                    intervention
                  </p>
                  <textarea
                    className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-xl min-h-[100px] resize-y focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 transition-all shadow-sm hover:shadow-md focus:shadow-lg text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800"
                    value={detailsFormData.failureCriteria}
                    onChange={e => onDetailsFormChange('failureCriteria', e.target.value)}
                    placeholder="Define what failure looks like and when to intervene..."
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
                      : 'Save Changes'}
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
                    contexts={contexts}
                    toolFlags={toolFlags}
                    onToggleTool={onToggleTool}
                    onContextChange={onContextChange}
                    onToolFlagsChange={onToolFlagsChange}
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

        {activeTab === 'versions' && (
          <div className="p-8 space-y-4 flex-1 min-h-0 flex flex-col">
            {versionsLoading ? (
              <div className="text-sm text-neutral-600 dark:text-neutral-400">
                Loading version history…
              </div>
            ) : versionsError ? (
              <div className="text-sm text-neutral-600 dark:text-neutral-400">
                {versionsError.includes('version history') || versionsError.includes('404')
                  ? 'Version history is not available for this agent.'
                  : `Error loading versions: ${versionsError}`}
              </div>
            ) : !versionHistory || versionOptions.length === 0 ? (
              <div className="text-sm text-neutral-600 dark:text-neutral-400">
                No versions found.
              </div>
            ) : (
              <>
                <div className="flex items-center gap-3">
                  <div className="text-xs text-neutral-700 dark:text-neutral-300">Compare</div>
                  <select
                    className="px-2 py-1.5 border border-neutral-300 dark:border-neutral-600 rounded-md text-xs bg-white dark:bg-neutral-800"
                    value={fromVersion || ''}
                    onChange={e => setFromVersion(e.target.value || null)}
                  >
                    <option value="">Select from…</option>
                    {versionOptions.map(v => (
                      <option key={v.version} value={v.version}>
                        {v.version} — {new Date(v.createdAt).toLocaleString()}
                      </option>
                    ))}
                  </select>
                  <div className="text-xs text-neutral-700 dark:text-neutral-300">to</div>
                  <select
                    className="px-2 py-1.5 border border-neutral-300 dark:border-neutral-600 rounded-md text-xs bg-white dark:bg-neutral-800"
                    value={toVersion || ''}
                    onChange={e => setToVersion(e.target.value || null)}
                  >
                    <option value="">Select to…</option>
                    {versionOptions.map(v => (
                      <option key={v.version} value={v.version}>
                        {v.version} — {new Date(v.createdAt).toLocaleString()}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex-1 min-h-0 overflow-auto border border-neutral-200 dark:border-neutral-700 rounded-lg p-4 bg-white dark:bg-neutral-900/30">
                  {!fromVersion || !toVersion ? (
                    <div className="text-xs text-neutral-600 dark:text-neutral-400">
                      Select two versions to compare.
                    </div>
                  ) : deltaLoading ? (
                    <div className="text-xs text-neutral-600 dark:text-neutral-400">
                      Loading delta…
                    </div>
                  ) : deltaError ? (
                    <div className="text-xs text-red-600">{deltaError}</div>
                  ) : !delta ? (
                    <div className="text-xs text-neutral-600 dark:text-neutral-400">
                      No differences.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {delta.summary && (
                        <div className="text-xs text-neutral-700 dark:text-neutral-300">
                          Changes — Added {delta.summary.added}, Removed {delta.summary.removed},
                          Modified {delta.summary.modified}
                        </div>
                      )}
                      {delta.changes.map((c, idx) => (
                        <div
                          key={idx}
                          className="text-xs p-2 rounded border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800/40"
                        >
                          <div className="font-medium text-neutral-800 dark:text-neutral-200">
                            {c.field} — {c.type}
                          </div>
                          <div className="text-neutral-700 dark:text-neutral-300">
                            {c.description}
                          </div>
                          {'oldValue' in c || 'newValue' in c ? (
                            <div className="mt-1 grid grid-cols-2 gap-2">
                              <div>
                                <div className="text-[10px] uppercase text-neutral-500">Old</div>
                                <pre className="text-[11px] whitespace-pre-wrap break-words bg-white dark:bg-neutral-900 p-2 rounded border border-neutral-200 dark:border-neutral-700 max-h-40 overflow-auto">
                                  {JSON.stringify(c.oldValue, null, 2)}
                                </pre>
                              </div>
                              <div>
                                <div className="text-[10px] uppercase text-neutral-500">New</div>
                                <pre className="text-[11px] whitespace-pre-wrap break-words bg-white dark:bg-neutral-900 p-2 rounded border border-neutral-200 dark:border-neutral-700 max-h-40 overflow-auto">
                                  {JSON.stringify(c.newValue, null, 2)}
                                </pre>
                              </div>
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {activeTab === 'metrics' && (
          <div className="p-8 space-y-6">
            <div className="text-center py-12">
              <BarChart3 className="mx-auto h-16 w-16 text-neutral-400 dark:text-neutral-500 mb-4" />
              <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-2">
                Agent Metrics
              </h3>
              <p className="text-sm text-neutral-600 dark:text-neutral-400 max-w-md mx-auto">
                Performance metrics and analytics for {agent.name} will be available here. Track
                usage, success rates, and performance over time.
              </p>
            </div>
          </div>
        )}

        {/* No publishing tab in this component. Publishing is handled via modal in AgentsPage. */}
      </div>
    </>
  );
}
