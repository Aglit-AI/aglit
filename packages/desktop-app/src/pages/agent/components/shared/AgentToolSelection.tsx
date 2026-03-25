import { useTypedTranslation } from '@/i18n';

import { useEffect, useMemo, useState } from 'react';

import { ALWAYS_ENABLED_TOOL_IDS, isAlwaysEnabledTool } from '@aglit-ai/types';
import { Filter, Search } from 'lucide-react';

import type { AgentToolContext } from '../../../../stores/agentStore';
import { MCPTool } from '../../../../types/toolTypes';
import { CategoryFilter } from './CategoryFilter';
import { ToolCard } from './ToolCard';
import { ToolConfigureDialog } from './ToolConfigureDialog';
import { ToolsPagination } from './ToolsPagination';

// System tools that are mandatory and cannot be disabled
const MANDATORY_TOOL_IDS = new Set<string>([...ALWAYS_ENABLED_TOOL_IDS]);

const isWorkspaceManagedTool = (tool: MCPTool): boolean => {
  const metadata =
    tool.metadata && typeof tool.metadata === 'object'
      ? (tool.metadata as Record<string, unknown>)
      : null;
  const managedSource =
    metadata?.managedSource && typeof metadata.managedSource === 'object'
      ? (metadata.managedSource as Record<string, unknown>)
      : null;
  return Boolean(managedSource);
};

interface AgentToolSelectionProps {
  tools: MCPTool[];
  selectedTools: Record<string, boolean>;
  toolIdToAgentSpecificToolContext: Partial<Record<string, AgentToolContext>>;
  onToggleTool: (toolId: string) => void;
  onToolContextChange: (toolId: string, context: Partial<AgentToolContext>) => void;
  onTestTool?: (tool: MCPTool) => Promise<any>;
  showTestButtons?: boolean;
  onConfigureTool?: (tool: MCPTool) => void;
  disabled?: boolean;
  availableDelegationAgents?: Array<{ id: string; name: string }>;
  currentAgentId?: string;
  requireApproval?: boolean;
  requireReason?: boolean;
  onViewTool?: (tool: MCPTool) => void;
}

export function AgentToolSelection({
  tools,
  selectedTools,
  toolIdToAgentSpecificToolContext,
  onToggleTool,
  onToolContextChange,
  onTestTool,
  showTestButtons = false,
  onConfigureTool: _onConfigureTool,
  disabled = false,
  availableDelegationAgents = [],
  currentAgentId,
  requireApproval = false,
  requireReason = false,
  onViewTool,
}: AgentToolSelectionProps) {
  const { t } = useTypedTranslation();
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [showOnlySelected, setShowOnlySelected] = useState(true); // Default to true to show selected tools
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 4;

  // Configure dialog state
  const [showConfigureDialog, setShowConfigureDialog] = useState(false);
  const [selectedConfigureTool, setSelectedConfigureTool] = useState<MCPTool | null>(null);

  // Hidden categories that should not appear as filters (none now that system tools are visible)
  const HIDDEN_CATEGORIES = new Set<string>([]);

  // Priority order for filter badges (these appear first)
  const PRIORITY_CATEGORIES = ['selected', 'all', 'System', 'Browser', 'Desktop', 'Terminal'];

  // Get display name for tool
  const getToolDisplayName = (tool: MCPTool): string => {
    return tool.displayName || '';
  };

  // Get unique categories and generate dynamic badges
  const { categoryBadges } = useMemo(() => {
    const toolCategories = Array.from(
      new Set(tools.flatMap(t => t.categories || []).filter((cat): cat is string => Boolean(cat)))
    );

    // Create category groups
    const allCategories = new Set(toolCategories);

    // Include all tools for counting (system tools are now visible)
    const visibleTools = tools;

    const visibleCategories = Array.from(allCategories).filter(cat => !HIDDEN_CATEGORIES.has(cat));

    // Calculate counts for each category
    const categoryCounts: Record<string, number> = {};

    // Count tools for each category
    visibleCategories.forEach(category => {
      categoryCounts[category] = visibleTools.filter(tool =>
        tool.categories?.includes(category)
      ).length;
    });

    // Special counts
    categoryCounts['all'] = visibleTools.length;
    // Only count selected tools that actually exist in the tools array
    categoryCounts['selected'] = visibleTools.filter(tool => selectedTools[tool.id]).length;

    // Separate priority and remaining categories
    const priorityCategories = PRIORITY_CATEGORIES.filter(
      cat => cat === 'selected' || cat === 'all' || visibleCategories.includes(cat as string)
    );
    const remainingCategories = visibleCategories
      .filter(cat => !PRIORITY_CATEGORIES.includes(cat as any))
      .sort();

    const sortedCategories = ['all', ...visibleCategories.sort()];

    // Generate badges with priority order and counts
    const badges = [
      ...priorityCategories.map(cat => ({
        id: cat as string,
        name:
          cat === 'all'
            ? t('common.filter.all')
            : cat === 'selected'
              ? t('agents.toolSelection.filters.selected')
              : (cat as string).charAt(0).toUpperCase() + (cat as string).slice(1),
        count: categoryCounts[cat as string] || 0,
      })),
      ...remainingCategories.map(cat => ({
        id: cat as string,
        name: (cat as string).charAt(0).toUpperCase() + (cat as string).slice(1),
        count: categoryCounts[cat as string] || 0,
      })),
    ];

    return { categories: sortedCategories, categoryBadges: badges };
  }, [t, tools, selectedTools]);

  // Filter tools based on search and filters
  const filteredTools = useMemo(() => {
    return tools.filter(tool => {
      // System tools are now visible but marked as mandatory

      // Search filter
      if (searchQuery) {
        const query = searchQuery.toLowerCase();
        const matchesSearch =
          tool.displayName?.toLowerCase().includes(query) ||
          tool.name?.toLowerCase().includes(query) ||
          tool.id.toLowerCase().includes(query) ||
          tool.description?.toLowerCase().includes(query);
        if (!matchesSearch) return false;
      }

      // Category filter - exact category match
      if (selectedCategory !== 'all') {
        if (!tool.categories?.includes(selectedCategory)) {
          return false;
        }
      }

      // Show only selected filter
      if (showOnlySelected && !selectedTools[tool.id]) {
        return false;
      }

      return true;
    });
  }, [tools, searchQuery, selectedCategory, showOnlySelected, selectedTools]);

  // Pagination
  const totalPages = Math.ceil(filteredTools.length / itemsPerPage);
  const paginatedTools = useMemo(() => {
    const startIndex = (currentPage - 1) * itemsPerPage;
    return filteredTools.slice(startIndex, startIndex + itemsPerPage);
  }, [filteredTools, currentPage, itemsPerPage]);

  // Reset to first page when filters change
  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, selectedCategory, showOnlySelected]);

  const handleTestTool = async (tool: MCPTool) => {
    if (onTestTool) {
      try {
        await onTestTool(tool);
      } catch (error) {
        console.error('Tool test failed:', error);
      }
    }
  };

  const handleConfigureTool = (tool: MCPTool) => {
    setSelectedConfigureTool(tool);
    setShowConfigureDialog(true);
  };

  const handleCloseConfigureDialog = () => {
    setShowConfigureDialog(false);
    setSelectedConfigureTool(null);
  };

  const handleSaveConfiguration = () => {
    // Configuration is already saved via context and flags handlers
    setShowConfigureDialog(false);
    setSelectedConfigureTool(null);
  };

  const handleCategoryBadgeClick = (categoryId: string) => {
    if (categoryId === 'selected') {
      setShowOnlySelected(true);
      setSelectedCategory('all');
    } else {
      setShowOnlySelected(false);
      setSelectedCategory(categoryId);
    }
  };

  return (
    <div className="flex flex-col">
      {/* Header with search and category badges */}
      <div className="pb-4">
        <div className="rounded-2xl border border-slate-800/60 bg-slate-950/30 p-4 space-y-3 shadow-inner shadow-black/20">
          {/* Search bar */}
          <div className="flex items-center gap-3">
            <div className="flex-1 relative">
              <Search
                size={14}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-sky-400/80"
              />
              <input
                type="text"
                placeholder={t('agents.toolSelection.searchPlaceholder')}
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="w-full rounded-xl border border-slate-800/70 bg-slate-950/70 px-10 py-2 text-sm text-slate-100 placeholder-slate-500 shadow-sm transition-all duration-200 focus:border-sky-400 focus:outline-none focus:ring-2 focus:ring-sky-500/50"
              />
            </div>
          </div>

          {/* Category badges */}
          <CategoryFilter
            categoryBadges={categoryBadges}
            selectedCategory={selectedCategory}
            showOnlySelected={showOnlySelected}
            onCategoryBadgeClick={handleCategoryBadgeClick}
          />
        </div>
      </div>

      {/* Tools list */}
      <div className="flex-1 flex flex-col min-h-0">
        {filteredTools.length === 0 ? (
          <div className="flex items-center justify-center py-12">
            <div className="text-center">
              <Filter size={20} className="mx-auto text-slate-500 mb-2" />
              <p className="text-sm text-slate-400">{t('agents.toolSelection.emptyState.title')}</p>
              <p className="text-xs text-slate-500 mt-1">
                {t('agents.toolSelection.emptyState.description')}
              </p>
            </div>
          </div>
        ) : (
          <>
            {/* Tool count indicator */}
            <div className="flex items-center justify-between mb-2 text-xs text-slate-400">
              <span>
                {t('agents.toolSelection.showingRange', {
                  start: Math.min(filteredTools.length, (currentPage - 1) * itemsPerPage + 1),
                  end: Math.min(filteredTools.length, currentPage * itemsPerPage),
                  total: filteredTools.length,
                })}
              </span>
              {totalPages > 1 && (
                <span>
                  {t('agents.toolSelection.pageOf', { page: currentPage, total: totalPages })}
                </span>
              )}
            </div>
            <div className="flex-1 overflow-auto">
              <div className="grid grid-cols-2 gap-3">
                {paginatedTools.map(tool => (
                  <ToolCard
                    key={tool.id}
                    tool={tool}
                    isSelected={selectedTools[tool.id]}
                    toolContext={toolIdToAgentSpecificToolContext[tool.id]}
                    showTestButtons={showTestButtons}
                    showConfigureButton={!isWorkspaceManagedTool(tool)}
                    onToggle={() => onToggleTool(tool.id)}
                    onTestTool={() => {
                      if (showTestButtons) {
                        void handleTestTool(tool);
                      }
                    }}
                    onConfigureTool={() => {
                      handleConfigureTool(tool);
                    }}
                    onToolContextChange={context => onToolContextChange(tool.id, context)}
                    getToolDisplayName={getToolDisplayName}
                    isMandatory={
                      MANDATORY_TOOL_IDS.has(tool.id) ||
                      MANDATORY_TOOL_IDS.has(tool.name) ||
                      isAlwaysEnabledTool(tool.id)
                    }
                    disabled={disabled}
                    requireApproval={requireApproval}
                    onViewTool={onViewTool ? () => onViewTool(tool) : undefined}
                  />
                ))}
              </div>
            </div>

            {/* Pagination */}
            <ToolsPagination
              currentPage={currentPage}
              totalPages={totalPages}
              onPageChange={setCurrentPage}
            />
          </>
        )}
      </div>

      {/* Configure Dialog */}
      <ToolConfigureDialog
        isOpen={showConfigureDialog}
        onClose={handleCloseConfigureDialog}
        tool={selectedConfigureTool}
        toolContext={
          selectedConfigureTool
            ? toolIdToAgentSpecificToolContext[selectedConfigureTool.id] || {}
            : {}
        }
        onToolContextChange={context => {
          if (selectedConfigureTool) {
            onToolContextChange(selectedConfigureTool.id, context);
          }
        }}
        onSave={handleSaveConfiguration}
        availableDelegationAgents={availableDelegationAgents}
        currentAgentId={currentAgentId}
        defaultRequireApproval={requireApproval}
        defaultRequireReason={requireReason}
        readOnly={disabled}
      />
    </div>
  );
}
