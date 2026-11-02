import { useTypedTranslation } from '@/i18n';

import { memo, useState } from 'react';

import {
  Bot,
  CalendarClock,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Globe,
  Hourglass,
  ListChecks,
  Settings,
  Terminal,
  Wrench,
} from 'lucide-react';

import { ToolPillIcon } from './ToolPillIcon';
import { isTaskToolName, isTodoToolName } from './toolPresentationModel';

export interface ToolSummaryItem {
  name: string;
  displayName: string;
  icon: string | null;
  count: number;
  /** Whether this tool auto-executes without approval */
  isReadOnly?: boolean;
  operations?: Array<{
    name: string;
    label: string;
    isReadOnly: boolean;
    description?: string;
    count?: number;
  }>;
}

/** Tools that should be filtered out from the tool summary display */
const FILTERED_TOOL_PATTERNS = [/^p1_browser_launch$/i];

/**
 * Check if a tool should be shown in the tool summary
 */
export function shouldShowToolInSummary(toolName: string): boolean {
  return !FILTERED_TOOL_PATTERNS.some(pattern => pattern.test(toolName));
}

type SpecialSystemIcon = {
  icon: React.ReactNode;
  bare?: boolean;
};

const getSpecialSystemIcon = (toolId: string): SpecialSystemIcon | null => {
  const normalized = toolId.toLowerCase();
  if (isTodoToolName(normalized)) {
    return { icon: <ListChecks className="h-4 w-4" />, bare: true };
  }
  if (isTaskToolName(normalized)) {
    return { icon: <CalendarClock className="h-4 w-4" />, bare: true };
  }
  if (normalized === 'p1_wait') {
    return { icon: <Hourglass className="h-4 w-4 text-sky-300" /> };
  }
  if (!normalized.startsWith('p1_system_')) {
    return null;
  }
  const iconClass = 'h-4 w-4 text-sky-300';
  if (normalized === 'p1_system_wait') {
    return { icon: <Hourglass className={iconClass} /> };
  }
  if (
    normalized.includes('create_or_update_tool') ||
    normalized.includes('publish_local_agent_tool') ||
    normalized.includes('unpublish_local_agent_tool')
  ) {
    return { icon: <Wrench className={iconClass} /> };
  }
  if (normalized.includes('browser_profile')) {
    return { icon: <Globe className={iconClass} /> };
  }
  if (normalized.includes('terminal_profile') || normalized.includes('container_profile')) {
    return { icon: <Terminal className={iconClass} /> };
  }
  if (normalized.includes('agent')) {
    return { icon: <Bot className={iconClass} /> };
  }
  // Default settings icon for all other system tools (for example, finalize).
  return { icon: <Settings className={iconClass} /> };
};

/**
 * Filter tools to only show valid ones
 */
export function filterToolSummary(tools: ToolSummaryItem[]): ToolSummaryItem[] {
  return tools.filter(item => shouldShowToolInSummary(item.name));
}

interface ToolCardProps {
  item: ToolSummaryItem;
  onClick?: () => void;
  onExpandChange?: (item: ToolSummaryItem, expanded: boolean) => void;
}

/**
 * An expandable card for a tool in the tool summary list.
 * Shows tool name, icon, and total count when collapsed.
 * Expands to show individual operations/actions.
 */
export const ToolCard = memo(function ToolCard({ item, onClick, onExpandChange }: ToolCardProps) {
  const [isExpanded, setIsExpanded] = useState(false);
  const specialSystemIcon = getSpecialSystemIcon(item.name);
  const hasOperations = item.operations && item.operations.length > 0;
  const isInteractive = hasOperations || Boolean(onClick);

  // Calculate total count from operations if available, otherwise use item.count
  const totalCount =
    hasOperations && item.operations
      ? item.operations.reduce((sum, op) => sum + (op.count ?? 0), 0)
      : item.count;

  const handleToggle = (e: React.MouseEvent) => {
    if (hasOperations) {
      e.stopPropagation();
      const nextExpanded = !isExpanded;
      setIsExpanded(nextExpanded);
      onExpandChange?.(item, nextExpanded);
    }
  };

  const handleCardClick = () => {
    onClick?.();
  };

  return (
    <div className="rounded-lg border border-slate-700/60 bg-slate-800/40 overflow-hidden">
      {/* Card Header - Always visible */}
      <div
        role={isInteractive ? 'button' : undefined}
        tabIndex={isInteractive ? 0 : undefined}
        onClick={hasOperations ? handleToggle : isInteractive ? handleCardClick : undefined}
        onKeyDown={
          isInteractive
            ? e => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  if (hasOperations) {
                    const nextExpanded = !isExpanded;
                    setIsExpanded(nextExpanded);
                    onExpandChange?.(item, nextExpanded);
                  } else {
                    onClick?.();
                  }
                }
              }
            : undefined
        }
        className={`flex items-center justify-between px-3 py-2.5 ${isInteractive ? 'cursor-pointer hover:bg-slate-700/30' : ''} transition-colors`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          {specialSystemIcon ? (
            specialSystemIcon.bare ? (
              <div className="h-6 w-6 flex items-center justify-center flex-shrink-0">
                {specialSystemIcon.icon}
              </div>
            ) : (
              <div className="h-6 w-6 rounded-md bg-slate-900/60 flex items-center justify-center flex-shrink-0">
                {specialSystemIcon.icon}
              </div>
            )
          ) : item.icon ? (
            <div className="h-6 w-6 rounded-md bg-slate-900/60 flex items-center justify-center flex-shrink-0">
              <ToolPillIcon
                src={item.icon}
                sizeClassName="h-5 w-5"
                className="rounded-md"
                fallback={<Wrench className="h-3.5 w-3.5 text-slate-400" />}
              />
            </div>
          ) : (
            <div className="h-6 w-6 rounded-md bg-slate-700/60 flex items-center justify-center flex-shrink-0">
              <Wrench className="h-3.5 w-3.5 text-slate-400" />
            </div>
          )}
          <span className="font-semibold text-slate-100 truncate text-sm">{item.displayName}</span>
        </div>

        <div className="flex items-center gap-2">
          <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-700/60 text-slate-300">
            {totalCount} use{totalCount === 1 ? '' : 's'}
          </span>
          {hasOperations && (
            <ChevronDown
              className={`h-4 w-4 text-slate-400 transition-transform duration-200 ${isExpanded ? 'rotate-180' : ''}`}
            />
          )}
        </div>
      </div>

      {/* Expanded Operations */}
      {isExpanded && hasOperations && (
        <div className="border-t border-slate-700/40 bg-slate-900/30 px-3 py-2 space-y-1.5">
          {item.operations!.map(operation => (
            <div
              key={operation.name}
              className="rounded-md border border-slate-800/70 bg-slate-800/50 px-2.5 py-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold border border-slate-600/60 bg-slate-700/80 text-slate-100">
                    {operation.label}
                  </span>
                  {!operation.isReadOnly && (
                    <span className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/20 text-amber-300 border border-amber-400/30">
                      Approval required
                    </span>
                  )}
                </div>
                <span className="text-[11px] text-slate-400 tabular-nums">
                  {operation.count ?? 0}×
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
});

// Keep backwards compatibility alias
export const ToolSummaryRow = ToolCard;

interface ToolSummaryListProps {
  tools: ToolSummaryItem[];
  onToolClick?: (tool: ToolSummaryItem) => void;
  onToolExpandChange?: (tool: ToolSummaryItem, expanded: boolean) => void;
  onPageChange?: (page: number, direction: 'next' | 'prev') => void;
  emptyMessage?: string;
  /** Whether to filter out internal tools */
  filterInternal?: boolean;
  /** Number of tools per page (default: 5) */
  pageSize?: number;
}

/**
 * A list of tool cards with pagination.
 * Each tool is displayed as an expandable card showing total uses.
 * Automatically filters out internal/invalid tools when filterInternal is true.
 */
export const ToolSummaryList = memo(function ToolSummaryList({
  tools,
  onToolClick,
  onToolExpandChange,
  onPageChange,
  emptyMessage = 'No tools have run in this session yet.',
  filterInternal = true,
  pageSize = 5,
}: ToolSummaryListProps) {
  const { t } = useTypedTranslation();
  const [currentPage, setCurrentPage] = useState(0);
  const displayTools = filterInternal ? filterToolSummary(tools) : tools;

  if (displayTools.length === 0) {
    return <p className="text-slate-400 text-sm">{emptyMessage}</p>;
  }

  const totalPages = Math.ceil(displayTools.length / pageSize);
  const startIndex = currentPage * pageSize;
  const endIndex = Math.min(startIndex + pageSize, displayTools.length);
  const paginatedTools = displayTools.slice(startIndex, endIndex);

  const goToPrevPage = () =>
    setCurrentPage(p => {
      const nextPage = Math.max(0, p - 1);
      if (nextPage !== p) {
        onPageChange?.(nextPage, 'prev');
      }
      return nextPage;
    });
  const goToNextPage = () =>
    setCurrentPage(p => {
      const nextPage = Math.min(totalPages - 1, p + 1);
      if (nextPage !== p) {
        onPageChange?.(nextPage, 'next');
      }
      return nextPage;
    });

  return (
    <div className="space-y-2">
      {/* Tool Cards */}
      <div className="space-y-2">
        {paginatedTools.map(item => (
          <ToolCard
            key={item.name}
            item={item}
            onClick={onToolClick ? () => onToolClick(item) : undefined}
            onExpandChange={onToolExpandChange}
          />
        ))}
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-1 px-1 pt-1">
          <button
            type="button"
            onClick={goToPrevPage}
            disabled={currentPage === 0}
            className="p-1 rounded hover:bg-slate-800/50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            aria-label={t('common.action.previous')}
          >
            <ChevronLeft className="h-4 w-4 text-slate-400" />
          </button>
          <span className="text-xs text-slate-500 min-w-[7rem] text-center">
            {startIndex + 1}–{endIndex} / {displayTools.length}
          </span>
          <button
            type="button"
            onClick={goToNextPage}
            disabled={currentPage === totalPages - 1}
            className="p-1 rounded hover:bg-slate-800/50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            aria-label={t('common.action.next')}
          >
            <ChevronRight className="h-4 w-4 text-slate-400" />
          </button>
        </div>
      )}
    </div>
  );
});
