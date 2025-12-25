import { memo, useState } from 'react';

import { Bot, ChevronLeft, ChevronRight, Globe, Settings, Terminal, Wrench } from 'lucide-react';

export interface ToolSummaryItem {
  name: string;
  displayName: string;
  icon: string | null;
  count: number;
  /** Whether this tool auto-executes without approval */
  autoExecute?: boolean;
  operations?: Array<{
    name: string;
    label: string;
    autoExecute: boolean;
    description?: string;
    count?: number;
  }>;
}

/** Tools that should be filtered out from the tool summary display */
const FILTERED_TOOL_PATTERNS = [/^p1_browser_launch$/i, /^p1_system_finalize_message$/i];

/**
 * Check if a tool should be shown in the tool summary
 */
export function shouldShowToolInSummary(toolName: string): boolean {
  return !FILTERED_TOOL_PATTERNS.some(pattern => pattern.test(toolName));
}

const getSpecialSystemIcon = (toolId: string): React.ReactNode | null => {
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
  // Default settings icon for all other system tools (e.g., finalize, view_live_streams)
  return <Settings className={iconClass} />;
};

/**
 * Filter tools to only show valid ones
 */
export function filterToolSummary(tools: ToolSummaryItem[]): ToolSummaryItem[] {
  return tools.filter(item => shouldShowToolInSummary(item.name));
}

interface ToolSummaryRowProps {
  item: ToolSummaryItem;
  onClick?: () => void;
}

/**
 * A single row in the tool summary list.
 * Can be clicked to show tool details.
 */
export const ToolSummaryRow = memo(function ToolSummaryRow({ item, onClick }: ToolSummaryRowProps) {
  const specialSystemIcon = getSpecialSystemIcon(item.name);
  const RowContent = (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          {specialSystemIcon ? (
            <div className="h-5 w-5 rounded bg-slate-900/60 flex items-center justify-center flex-shrink-0">
              {specialSystemIcon}
            </div>
          ) : item.icon ? (
            <img src={item.icon} alt="" className="h-5 w-5 rounded object-cover flex-shrink-0" />
          ) : (
            <div className="h-5 w-5 rounded bg-slate-700/60 flex items-center justify-center flex-shrink-0">
              <Wrench className="h-3 w-3 text-slate-400" />
            </div>
          )}
          <span className="font-semibold text-slate-100 truncate">{item.displayName}</span>
        </div>
      </div>
      {item.operations && item.operations.length > 0 && (
        <div className="pl-7">
          <ul className="mt-1.5 space-y-1.5">
            {item.operations.map(operation => (
              <li key={operation.name} className="flex items-start gap-2">
                <span className="mt-2 h-1.5 w-1.5 rounded-full bg-slate-500/60" />
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-medium border border-slate-700/60 bg-slate-900/60 text-slate-200">
                    {operation.label}
                  </span>
                  {!operation.autoExecute && (
                    <span className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/20 text-amber-300 border border-amber-400/30">
                      Approval Required
                    </span>
                  )}
                  {operation.description && (
                    <span className="text-xs text-slate-400">{operation.description}</span>
                  )}
                  <span className="text-[10px] text-slate-400">
                    {operation.count ?? 0} run{operation.count === 1 ? '' : 's'}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="w-full flex items-center justify-between px-3 py-2 hover:bg-slate-800/40 transition-colors"
      >
        {RowContent}
      </button>
    );
  }

  return <div className="flex items-center justify-between px-3 py-2">{RowContent}</div>;
});

interface ToolSummaryListProps {
  tools: ToolSummaryItem[];
  onToolClick?: (tool: ToolSummaryItem) => void;
  emptyMessage?: string;
  /** Whether to filter out internal tools */
  filterInternal?: boolean;
  /** Number of tools per page (default: 5) */
  pageSize?: number;
}

/**
 * A list of tool summary rows with pagination.
 * Automatically filters out internal/invalid tools when filterInternal is true.
 */
export const ToolSummaryList = memo(function ToolSummaryList({
  tools,
  onToolClick,
  emptyMessage = 'No tools have run in this session yet.',
  filterInternal = true,
  pageSize = 5,
}: ToolSummaryListProps) {
  const [currentPage, setCurrentPage] = useState(0);
  const displayTools = filterInternal ? filterToolSummary(tools) : tools;

  if (displayTools.length === 0) {
    return <p className="text-slate-400 text-sm">{emptyMessage}</p>;
  }

  const totalPages = Math.ceil(displayTools.length / pageSize);
  const startIndex = currentPage * pageSize;
  const endIndex = Math.min(startIndex + pageSize, displayTools.length);
  const paginatedTools = displayTools.slice(startIndex, endIndex);

  const goToPrevPage = () => setCurrentPage(p => Math.max(0, p - 1));
  const goToNextPage = () => setCurrentPage(p => Math.min(totalPages - 1, p + 1));

  return (
    <div className="space-y-2">
      <div className="rounded-lg border border-slate-800/70 bg-slate-900/70">
        <ul className="divide-y divide-slate-800/70">
          {paginatedTools.map(item => (
            <li key={item.name}>
              <ToolSummaryRow
                item={item}
                onClick={onToolClick ? () => onToolClick(item) : undefined}
              />
            </li>
          ))}
        </ul>
      </div>
      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-1 px-1">
          <button
            type="button"
            onClick={goToPrevPage}
            disabled={currentPage === 0}
            className="p-1 rounded hover:bg-slate-800/50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            aria-label="Previous page"
          >
            <ChevronLeft className="h-4 w-4 text-slate-400" />
          </button>
          <span className="text-xs text-slate-500 min-w-[7rem] text-center">
            {startIndex + 1}–{endIndex} of {displayTools.length} tools
          </span>
          <button
            type="button"
            onClick={goToNextPage}
            disabled={currentPage === totalPages - 1}
            className="p-1 rounded hover:bg-slate-800/50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            aria-label="Next page"
          >
            <ChevronRight className="h-4 w-4 text-slate-400" />
          </button>
        </div>
      )}
    </div>
  );
});
