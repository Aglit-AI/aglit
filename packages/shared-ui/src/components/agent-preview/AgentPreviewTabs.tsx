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

export type AgentPreviewTabType = 'overview' | 'tools' | 'memories' | 'security';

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
}: AgentPreviewTabsProps) {
  // If overview is hidden and defaultTab is overview, default to tools
  const initialTab = !showOverview && defaultTab === 'overview' ? 'tools' : defaultTab;
  const [activeTab, setActiveTab] = useState<AgentPreviewTabType>(initialTab);

  const availableTabs: AgentPreviewTabType[] = showOverview
    ? ['overview', 'tools', 'memories', 'security']
    : ['tools', 'memories', 'security'];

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
        </div>
      </div>
    </div>
  );
}

export default AgentPreviewTabs;
