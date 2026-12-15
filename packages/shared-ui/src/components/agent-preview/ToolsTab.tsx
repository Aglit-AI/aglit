/**
 * Tools tab component for displaying agent tools.
 * Ported verbatim from packages/web-app/src/pages/AgentPage.tsx
 */
import {
    Bot,
    FileText,
    Globe,
    Monitor,
    Paperclip,
    Terminal,
    Wrench,
} from 'lucide-react';
import { useState } from 'react';
import { isBuiltInTool, parseToolId, TOOL_CATEGORY_COLORS, TOOLS_PER_PAGE } from '../../utils/tool-utils';

function getSpecialSystemIcon(toolId: string): React.ReactNode | null {
  const normalized = toolId.toLowerCase();
  if (!normalized.startsWith('p1_system_')) {
    return null;
  }
  const iconClass = 'h-4 w-4 text-sky-300';
  if (
    normalized.includes('create_or_update_tool') ||
    normalized.includes('publish_local_agent_tool') ||
    normalized.includes('unpublish_local_agent_tool')
  ) {
    return <Wrench className={iconClass} />;
  }
  if (normalized.includes('browser_profile')) {
    return <Globe className={iconClass} />;
  }
  if (normalized.includes('terminal_profile') || normalized.includes('container_profile')) {
    return <Terminal className={iconClass} />;
  }
  if (normalized.includes('agent')) {
    return <Bot className={iconClass} />;
  }
  return null;
}

// Category icon component mapping
function getCategoryIcon(category: string): React.ReactNode {
  const colorClass = TOOL_CATEGORY_COLORS[category] || 'text-slate-400';
  const iconClass = `h-4 w-4 ${colorClass}`;

  switch (category) {
    case 'browser':
      return <Globe className={iconClass} />;
    case 'terminal':
      return <Terminal className={iconClass} />;
    case 'desktop':
      return <Monitor className={iconClass} />;
    case 'asset':
      return <Paperclip className={iconClass} />;
    case 'file':
      return <FileText className={iconClass} />;
    case 'image':
      return <FileText className={iconClass} />;
    case 'app':
      return <Monitor className={iconClass} />;
    default:
      return <Wrench className={iconClass} />;
  }
}

export interface ToolsTabProps {
  /** List of tool IDs */
  toolIds?: string[];
  /** Number of tools per page (default: 6) */
  perPage?: number;
  /** Callback when a tool is clicked */
  onToolClick?: (toolId: string) => void;
  /** Additional CSS class names */
  className?: string;
  /** Tool execution counts (toolId -> count) - for session dialogs */
  executionCounts?: Record<string, number>;
  /** Tool IDs that auto-execute without approval */
  isReadOnlyToolIds?: string[];
}

export function ToolsTab({
  toolIds,
  perPage = TOOLS_PER_PAGE,
  onToolClick,
  className = '',
  executionCounts,
  isReadOnlyToolIds,
}: ToolsTabProps) {
  // Create a Set for O(1) lookup of auto-execute tool IDs
  const isReadOnlySet = isReadOnlyToolIds ? new Set(isReadOnlyToolIds) : null;
  const [toolsPage, setToolsPage] = useState(0);

  return (
    <div className={`space-y-4 ${className}`}>
      <div className="flex items-center gap-2 text-blue-200/60 text-sm">
        <Wrench className="h-4 w-4" />
        <span>{toolIds?.length || 0} tools available</span>
      </div>
      {toolIds && toolIds.length > 0 ? (
        <div className="space-y-4">
          {/* Tools grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {toolIds
              .slice(toolsPage * perPage, (toolsPage + 1) * perPage)
              .map(toolId => {
                const { displayName, category } = parseToolId(toolId);
                const isBuiltin = isBuiltInTool(toolId);
                const count = executionCounts?.[toolId];
                // When isReadOnlySet is provided, show approval status
                const showApprovalBadge = isReadOnlySet !== null;
                const isAutoExecute = isReadOnlySet?.has(toolId) ?? false;
                const specialIcon = getSpecialSystemIcon(toolId);
                return (
                  <div
                    role={onToolClick ? 'button' : undefined}
                    tabIndex={onToolClick ? 0 : undefined}
                    onKeyDown={onToolClick ? e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onToolClick(toolId); } } : undefined}
                    key={toolId}
                    className={`rounded-lg border border-slate-700/50 bg-slate-800/30 p-3 hover:border-slate-600 hover:bg-slate-800/50 transition-colors ${onToolClick ? 'cursor-pointer' : ''}`}
                    onClick={() => onToolClick?.(toolId)}
                  >
                    <div className="flex items-center gap-3">
                      <div className="flex-shrink-0">
                        {specialIcon ?? getCategoryIcon(category)}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="text-sm font-medium text-white truncate">
                            {displayName}
                          </h3>
                          <span
                            className={`px-1.5 py-0.5 text-[10px] rounded font-medium whitespace-nowrap flex-shrink-0 ${
                              isBuiltin
                                ? 'bg-blue-500/20 text-blue-300 border border-blue-400/30'
                                : 'bg-purple-500/20 text-purple-300 border border-purple-400/30'
                            }`}
                          >
                            {isBuiltin ? 'Built-in' : 'Custom'}
                          </span>
                          {showApprovalBadge && (
                            <span
                              className={`px-1.5 py-0.5 text-[10px] rounded font-medium whitespace-nowrap flex-shrink-0 ${
                                isAutoExecute
                                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/30'
                                  : 'bg-amber-500/20 text-amber-300 border border-amber-400/30'
                              }`}
                            >
                              {isAutoExecute ? 'Auto' : 'Approval'}
                            </span>
                          )}
                          {count !== undefined && count > 0 && (
                            <span className="px-1.5 py-0.5 text-[10px] rounded font-medium whitespace-nowrap flex-shrink-0 bg-slate-700/50 text-slate-300">
                              {count}×
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
          </div>
          {/* Pagination */}
          {toolIds.length > perPage && (
            <div className="flex items-center justify-center gap-2 pt-2">
              <button
                onClick={() => setToolsPage(Math.max(0, toolsPage - 1))}
                disabled={toolsPage === 0}
                className="px-3 py-1.5 rounded-md text-sm font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed bg-slate-800/50 text-blue-200/70 hover:bg-slate-700/50 hover:text-blue-200"
              >
                Previous
              </button>
              <span className="text-xs text-blue-200/50">
                {toolsPage * perPage + 1}–{Math.min((toolsPage + 1) * perPage, toolIds.length)} of {toolIds.length} tools
              </span>
              <button
                onClick={() =>
                  setToolsPage(
                    Math.min(
                      Math.ceil(toolIds.length / perPage) - 1,
                      toolsPage + 1
                    )
                  )
                }
                disabled={
                  toolsPage >= Math.ceil(toolIds.length / perPage) - 1
                }
                className="px-3 py-1.5 rounded-md text-sm font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed bg-slate-800/50 text-blue-200/70 hover:bg-slate-700/50 hover:text-blue-200"
              >
                Next
              </button>
            </div>
          )}
        </div>
      ) : (
        <p className="text-sm text-blue-200/50">No tools configured for this agent.</p>
      )}
    </div>
  );
}

export default ToolsTab;
