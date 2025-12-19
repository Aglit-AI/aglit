import { memo, useState } from 'react';

import { ChevronLeft, ChevronRight, Wrench } from 'lucide-react';

export interface ToolSummaryItem {
  name: string;
  displayName: string;
  icon: string | null;
  count: number;
  /** Whether this tool auto-executes without approval */
  autoExecute?: boolean;
}

/** Tools that should be filtered out from the tool summary display */
const FILTERED_TOOL_PATTERNS = [
  /^p1_terminal_open_terminal$/i,
  /^p1_browser_launch$/i,
  /^p1_system_finalize_message$/i,
];

/**
 * Check if a tool should be shown in the tool summary
 */
export function shouldShowToolInSummary(toolName: string): boolean {
  return !FILTERED_TOOL_PATTERNS.some(pattern => pattern.test(toolName));
}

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
  const RowContent = (
    <>
      <div className="flex items-center gap-2.5 min-w-0">
        {item.icon ? (
          <img src={item.icon} alt="" className="h-5 w-5 rounded object-cover flex-shrink-0" />
        ) : (
          <div className="h-5 w-5 rounded bg-slate-700/60 flex items-center justify-center flex-shrink-0">
            <Wrench className="h-3 w-3 text-slate-400" />
          </div>
        )}
        <span className="font-semibold text-slate-100 truncate">{item.displayName}</span>
        {/* Approval badge */}
        {item.autoExecute !== undefined && (
          <span
            className={`px-1.5 py-0.5 text-[10px] rounded font-medium whitespace-nowrap flex-shrink-0 ${
              item.autoExecute
                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/30'
                : 'bg-amber-500/20 text-amber-300 border border-amber-400/30'
            }`}
          >
            {item.autoExecute ? 'Auto' : 'Approval'}
          </span>
        )}
      </div>
      <span className="text-xs text-slate-400 flex-shrink-0">
        {item.count} run{item.count === 1 ? '' : 's'}
      </span>
    </>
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
        <div className="flex items-center justify-between px-1">
          <span className="text-xs text-slate-500">
            {startIndex + 1}–{endIndex} of {displayTools.length} tools
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={goToPrevPage}
              disabled={currentPage === 0}
              className="p-1 rounded hover:bg-slate-800/50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
              aria-label="Previous page"
            >
              <ChevronLeft className="h-4 w-4 text-slate-400" />
            </button>
            <span className="text-xs text-slate-400 min-w-[3rem] text-center">
              {currentPage + 1} / {totalPages}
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
        </div>
      )}
    </div>
  );
});
