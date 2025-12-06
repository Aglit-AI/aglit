import { memo } from 'react';

import { Wrench } from 'lucide-react';

export interface ToolSummaryItem {
  name: string;
  displayName: string;
  icon: string | null;
  count: number;
}

/** Tools that should be filtered out from the tool summary display */
const FILTERED_TOOL_PATTERNS = [
  /^p1_terminal_open_terminal$/i,
  /^p1_browser_launch$/i,
  /^p1_system_finalize_task$/i,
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
      <div className="flex items-center gap-2.5">
        {item.icon ? (
          <img src={item.icon} alt="" className="h-5 w-5 rounded object-cover" />
        ) : (
          <div className="h-5 w-5 rounded bg-slate-700/60 flex items-center justify-center">
            <Wrench className="h-3 w-3 text-slate-400" />
          </div>
        )}
        <span className="font-semibold text-slate-100">{item.displayName}</span>
      </div>
      <span className="text-xs text-slate-400">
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
}

/**
 * A list of tool summary rows.
 * Automatically filters out internal/invalid tools when filterInternal is true.
 */
export const ToolSummaryList = memo(function ToolSummaryList({
  tools,
  onToolClick,
  emptyMessage = 'No tools have run in this session yet.',
  filterInternal = true,
}: ToolSummaryListProps) {
  const displayTools = filterInternal ? filterToolSummary(tools) : tools;

  if (displayTools.length === 0) {
    return <p className="text-slate-400 text-sm">{emptyMessage}</p>;
  }

  return (
    <div className="rounded-lg border border-slate-800/70 bg-slate-900/70">
      <ul className="divide-y divide-slate-800/70">
        {displayTools.map(item => (
          <li key={item.name}>
            <ToolSummaryRow item={item} onClick={onToolClick ? () => onToolClick(item) : undefined} />
          </li>
        ))}
      </ul>
    </div>
  );
});
