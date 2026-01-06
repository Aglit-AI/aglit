/**
 * Agent preview tabs container component.
 * Provides tabbed navigation between Overview, Tools, Memories, and Security tabs.
 * Ported from packages/web-app/src/pages/AgentPage.tsx
 */
import { useState } from 'react';
import type { PublishableProfileSummary } from '@aglit-ai/types';
import { MemoriesTab } from './MemoriesTab';
import { OverviewTab } from './OverviewTab';
import { ToolsTab } from './ToolsTab';
import { SecurityTab } from './SecurityTab';

export type AgentPreviewTabType =
  | 'overview'
  | 'tools'
  | 'memories'
  | 'security'
  | 'evaluations'
  | 'scenarios';

export interface DailyEvaluationAggregate {
  date: string;
  agentId: string;
  agentVersion?: string;
  desktopBuild?: string;
  source?: string;
  sessions?: number;
  conversations?: number;
  messages?: number;
  toolRuns?: number;
  successCount?: number;
  failureCount?: number;
  resolutionRate?: number;
  escalationCount?: number;
}

export interface ScenarioManifest {
  id: string;
  name: string;
  description?: string;
  toolId?: string;
  entryPoint?: string;
  version?: string;
  tags?: string[];
}

export interface AgentPreviewTabsProps {
  /** System prompt text */
  systemPrompt?: string;
  /** Example phrases */
  examplePhrases?: Array<{ phrase: string }>;
  /** Chat provider ID */
  provider?: string;
  /** Chat model name */
  model?: string;
  /** Vision provider ID */
  visionProvider?: string;
  /** Vision model name */
  visionModel?: string;
  /** Categories for the agent */
  categories?: string[];
  /** Cross-session memories for the agent */
  memories?: string;
  /** Assets list */
  assets?: Array<{ type: string; label: string; id: string }>;
  /** List of tool IDs */
  toolIds?: string[];
  /** Tool execution counts (toolId -> count) - for session dialogs */
  toolExecutionCounts?: Record<string, number>;
  /** Tool IDs that auto-execute without approval */
  autoExecuteToolIds?: string[];
  /** Source URL (for imports) */
  sourceUrl?: string;
  /** Browser security profile */
  browserProfile?: PublishableProfileSummary | null;
  /** Terminal/container security profile */
  terminalProfile?: Omit<PublishableProfileSummary, 'allowedOrigins'> | null;
  /** Desktop app automation security profile */
  desktopAppProfile?: Omit<PublishableProfileSummary, 'allowedOrigins'> | null;
  /** Default active tab */
  defaultTab?: AgentPreviewTabType;
  /** Whether to show the overview tab */
  showOverview?: boolean;
  /** Number of tools per page */
  toolsPerPage?: number;
  /** Callback when a tool is clicked */
  onToolClick?: (toolId: string) => void;
  /** Additional CSS class names */
  className?: string;
  /** Evaluation aggregates */
  evaluations?: DailyEvaluationAggregate[];
  /** Scenario manifest entries */
  scenarios?: ScenarioManifest[];
  /** Optional scenarios download URL */
  scenariosDownloadUrl?: string;
}

export function AgentPreviewTabs({
  systemPrompt,
  examplePhrases,
  provider,
  model,
  visionProvider,
  visionModel,
  categories,
  memories,
  assets,
  toolIds,
  toolExecutionCounts,
  autoExecuteToolIds,
  sourceUrl,
  browserProfile,
  terminalProfile,
  desktopAppProfile,
  defaultTab = 'overview',
  showOverview = true,
  toolsPerPage = 6,
  onToolClick,
  className = '',
  evaluations = [],
  scenarios = [],
  scenariosDownloadUrl,
}: AgentPreviewTabsProps) {
  // If overview is hidden and defaultTab is overview, default to tools
  const initialTab = !showOverview && defaultTab === 'overview' ? 'tools' : defaultTab;
  const [activeTab, setActiveTab] = useState<AgentPreviewTabType>(initialTab);

  const baseTabs: AgentPreviewTabType[] = showOverview
    ? ['overview', 'tools', 'memories', 'security']
    : ['tools', 'memories', 'security'];
  const includeEvaluations = evaluations.length > 0;
  const includeScenarios = scenarios.length > 0 || !!scenariosDownloadUrl;
  const extraTabs: AgentPreviewTabType[] = [];
  if (includeEvaluations) extraTabs.push('evaluations');
  if (includeScenarios) extraTabs.push('scenarios');
  const availableTabs: AgentPreviewTabType[] = [...baseTabs, ...extraTabs];

  const renderEvaluationsTab = () => {
    if (activeTab !== 'evaluations') return null;
    const recent = [...evaluations].sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 14);
    return (
      <div className="space-y-4">
        <h3 className="text-sm font-semibold text-cyan-200">Evaluations</h3>
        {recent.length === 0 ? (
          <p className="text-xs text-blue-200/70">No evaluations yet.</p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {recent.map(entry => (
              <div
                key={`${entry.date}-${entry.agentVersion || 'na'}`}
                className="rounded-lg border border-blue-400/10 bg-slate-900/40 p-3"
              >
                <div className="flex justify-between text-xs text-blue-200/80">
                  <span>{entry.date}</span>
                  <span className="text-blue-300/70">{entry.agentVersion || 'v?'}</span>
                </div>
                <div className="mt-2 flex items-center gap-3 text-xs text-blue-100/80">
                  <span>Sessions: {entry.sessions ?? 0}</span>
                  <span>Success: {entry.successCount ?? 0}</span>
                  <span>Failure: {entry.failureCount ?? 0}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  const renderScenariosTab = () => {
    if (activeTab !== 'scenarios') return null;
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-cyan-200">Scenarios</h3>
          {scenariosDownloadUrl && (
            <a
              href={scenariosDownloadUrl}
              className="text-xs px-3 py-1 rounded-md border border-blue-400/30 text-blue-100 hover:text-cyan-200 hover:border-blue-300/60 transition"
            >
              Download
            </a>
          )}
        </div>
        {scenarios.length === 0 ? (
          <p className="text-xs text-blue-200/70">No scenarios published.</p>
        ) : (
          <div className="space-y-2">
            {scenarios.map(s => (
              <div
                key={s.id}
                className="rounded-lg border border-blue-400/10 bg-slate-900/40 p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-medium text-blue-50">{s.name}</p>
                    <p className="text-xs text-blue-200/70">{s.description}</p>
                  </div>
                  {s.version && (
                    <span className="text-[10px] text-blue-300/70">v{s.version}</span>
                  )}
                </div>
                {s.toolId && (
                  <p className="mt-1 text-[11px] text-blue-200/60">Tool: {s.toolId}</p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className={className}>
      {/* Tabs */}
      <div className="mb-6">
        <div className="flex gap-1 p-1 rounded-lg bg-slate-800/50 border border-blue-400/10">
          {availableTabs.includes('overview') && (
            <button
              onClick={() => setActiveTab('overview')}
              className={`flex-1 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                activeTab === 'overview'
                  ? 'bg-blue-500/20 text-cyan-300 border border-blue-400/30'
                  : 'text-blue-200/60 hover:text-blue-200/80 hover:bg-slate-700/30'
              }`}
            >
              Details
            </button>
          )}
          <button
            onClick={() => setActiveTab('tools')}
            className={`flex-1 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
              activeTab === 'tools'
                ? 'bg-blue-500/20 text-cyan-300 border border-blue-400/30'
                : 'text-blue-200/60 hover:text-blue-200/80 hover:bg-slate-700/30'
            }`}
          >
            Tools{' '}
            {toolIds && toolIds.length > 0 && (
              <span className="ml-1 text-xs opacity-60">({toolIds.length})</span>
            )}
          </button>
          <button
            onClick={() => setActiveTab('memories')}
            className={`flex-1 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
              activeTab === 'memories'
                ? 'bg-blue-500/20 text-cyan-300 border border-blue-400/30'
                : 'text-blue-200/60 hover:text-blue-200/80 hover:bg-slate-700/30'
            }`}
          >
            Memories
          </button>
          <button
            onClick={() => setActiveTab('security')}
            className={`flex-1 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
              activeTab === 'security'
                ? 'bg-blue-500/20 text-cyan-300 border border-blue-400/30'
                : 'text-blue-200/60 hover:text-blue-200/80 hover:bg-slate-700/30'
            }`}
          >
            Security
          </button>
          {evaluations.length > 0 && (
            <button
              onClick={() => setActiveTab('evaluations')}
              className={`flex-1 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                activeTab === 'evaluations'
                  ? 'bg-blue-500/20 text-cyan-300 border border-blue-400/30'
                  : 'text-blue-200/60 hover:text-blue-200/80 hover:bg-slate-700/30'
              }`}
            >
              Evaluations
            </button>
          )}
          <button
            onClick={() => setActiveTab('scenarios')}
            className={`flex-1 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
              activeTab === 'scenarios'
                ? 'bg-blue-500/20 text-cyan-300 border border-blue-400/30'
                : 'text-blue-200/60 hover:text-blue-200/80 hover:bg-slate-700/30'
            }`}
          >
            Scenarios
          </button>
        </div>
      </div>

      {/* Tab Content */}
      <div className="rounded-xl border border-blue-400/10 bg-slate-900/30 backdrop-blur-sm overflow-hidden">
        <div className="p-4 sm:p-6">
          {/* Details Tab (formerly Overview) */}
          {activeTab === 'overview' && showOverview && (
            <OverviewTab
              systemPrompt={systemPrompt}
              examplePhrases={examplePhrases}
              provider={provider}
              model={model}
              visionProvider={visionProvider}
              visionModel={visionModel}
              categories={categories}
              assets={assets}
              sourceUrl={sourceUrl}
            />
          )}

          {/* Tools Tab */}
          {activeTab === 'tools' && (
            <ToolsTab
              toolIds={toolIds}
              perPage={toolsPerPage}
              onToolClick={onToolClick}
              executionCounts={toolExecutionCounts}
              autoExecuteToolIds={autoExecuteToolIds}
            />
          )}

          {/* Memories Tab */}
          {activeTab === 'memories' && (
            <MemoriesTab memories={memories} />
          )}

          {/* Security Tab */}
          {activeTab === 'security' && (
            <SecurityTab
              browserProfile={browserProfile}
              terminalProfile={terminalProfile}
              desktopAppProfile={desktopAppProfile}
            />
          )}

          {renderEvaluationsTab()}
          {renderScenariosTab()}
        </div>
      </div>
    </div>
  );
}

export default AgentPreviewTabs;
