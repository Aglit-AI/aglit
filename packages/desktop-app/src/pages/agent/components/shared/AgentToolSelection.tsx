import { useEffect, useMemo, useState } from 'react';

import { Filter, Search } from 'lucide-react';

import { AgentToolContext } from '@aglit-ai/types';
import { MCPTool } from '../../../../types/toolTypes';
import { CategoryFilter } from './CategoryFilter';
import { ToolCard } from './ToolCard';
import { ToolConfigureDialog } from './ToolConfigureDialog';
import { ToolsPagination } from './ToolsPagination';

// System tools that are mandatory and cannot be disabled
const SYSTEM_TOOLS = ['get_system_prompt', 'conversation_complete'];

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
}

export function AgentToolSelection({
  tools,
  selectedTools,
  toolIdToAgentSpecificToolContext,
  onToggleTool,
  onToolContextChange,
  onTestTool,
  showTestButtons = false,
  onConfigureTool,
  disabled = false,
  availableDelegationAgents = [],
  currentAgentId,
}: AgentToolSelectionProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [showOnlySelected, setShowOnlySelected] = useState(true); // Default to true to show selected tools
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 6;

  // Configure dialog state
  const [showConfigureDialog, setShowConfigureDialog] = useState(false);
  const [selectedConfigureTool, setSelectedConfigureTool] = useState<MCPTool | null>(null);

  // Hidden categories that should not appear as filters (none now that system tools are visible)
  const HIDDEN_CATEGORIES = new Set<string>([]);

  // Priority order for filter badges (these appear first)
  const PRIORITY_CATEGORIES = ['selected', 'all', 'terminal', 'filesystem', 'Browser Automation'];

  // Human-readable category names
  const CATEGORY_NAMES: Record<string, string> = {
    all: 'All',
    selected: 'Selected',
    terminal: 'Terminal',
    'agent-builder': 'Agent',
    'Browser Automation': 'Browser',
    google: 'Google',
    drive: 'Google Drive',
    gmail: 'Gmail',
    calendar: 'Calendar',
    filesystem: 'Filesystem',
    system: 'System',
  };

  // Human-readable tool names for technical IDs
  const TOOL_NAMES: Record<string, string> = {
    // Browser tools
    browse_website: 'Browse Website',
    search_network_logs: 'Search Network Logs',
    get_page_elements: 'Get Page Elements',
    click_element: 'Click Element',
    input_text: 'Input Text',
    scroll_actions: 'Scroll Actions',
    extract_page_content: 'Extract Page Content',
    execute_javascript: 'Execute JavaScript',
    get_console_logs: 'Get Console Logs',

    // Google tools
    google_drive_list: 'Google Drive Search',
    google_drive_read_file: 'Google Drive Read File',
    google_drive_write_file: 'Google Drive Write File',
    google_gmail_list: 'Gmail List',
    google_gmail_send: 'Gmail Send',
    google_find_contact: 'Google Find Contact',

    // Terminal tools
    open_terminal: 'Open Terminal',
    terminal_type: 'Type in Terminal',
    view_terminal: 'View Terminal Output',
    close_terminal: 'Close Terminal',
    terminal_snapshot: 'Terminal Snapshot',
    file_operations: 'File Operations',

    // Anthropic tools
    claude_code: 'Claude Code',

    // System tools
    get_system_prompt: 'Get System Prompt',
    conversation_complete: 'Mark Complete',
    delegate: 'Delegate Task',
    cite_document: 'Cite Document',
  };

  // Get display name for tool
  const getToolDisplayName = (tool: MCPTool): string => {
    return tool.displayName || tool.name || TOOL_NAMES[tool.id] || tool.id;
  };

  // Get unique categories and generate dynamic badges
  const { categories, categoryBadges } = useMemo(() => {
    const toolCategories = Array.from(new Set(tools.flatMap(t => t.categories || []).filter((cat): cat is string => Boolean(cat))));

    // Create category groups
    const allCategories = new Set(toolCategories);

    // Include all tools for counting (system tools are now visible)
    const visibleTools = tools;

    const visibleCategories = Array.from(allCategories).filter(cat => !HIDDEN_CATEGORIES.has(cat));

    // Calculate counts for each category
    const categoryCounts: Record<string, number> = {};

    // Count tools for each category
    visibleCategories.forEach(category => {
      categoryCounts[category] = visibleTools.filter(tool => tool.categories?.includes(category)).length;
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
        name: CATEGORY_NAMES[cat as string] || (cat as string).charAt(0).toUpperCase() + (cat as string).slice(1),
        count: categoryCounts[cat as string] || 0,
      })),
      ...remainingCategories.map(cat => ({
        id: cat as string,
        name: CATEGORY_NAMES[cat as string] || (cat as string).charAt(0).toUpperCase() + (cat as string).slice(1),
        count: categoryCounts[cat as string] || 0,
      })),
    ];

    return { categories: sortedCategories, categoryBadges: badges };
  }, [tools, selectedTools]);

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
      <div className="pb-4 space-y-3">
        {/* Search bar */}
        <div className="flex items-center gap-3">
          <div className="flex-1 relative">
            <Search
              size={14}
              className="absolute left-3 top-1/2 transform -translate-y-1/2 text-neutral-400"
            />
            <input
              type="text"
              placeholder="Search tools..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-4 py-2 bg-white dark:bg-neutral-800 rounded-lg border border-neutral-200 dark:border-neutral-600 shadow-sm focus:shadow-md focus:ring-2 focus:ring-neutral-500 transition-all duration-200 text-sm text-neutral-900 dark:text-neutral-100"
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

      {/* Tools list */}
      <div className="flex-1 flex flex-col min-h-0">
        {filteredTools.length === 0 ? (
          <div className="flex items-center justify-center py-12">
            <div className="text-center">
              <Filter size={20} className="mx-auto text-neutral-400 mb-2" />
              <p className="text-sm text-neutral-600 dark:text-neutral-400">
                No tools match your filters
              </p>
              <p className="text-xs text-neutral-500 dark:text-neutral-500 mt-1">
                Try adjusting your search or filters
              </p>
            </div>
          </div>
        ) : (
          <>
            {/* Tool count indicator */}
            <div className="flex items-center justify-between mb-2 text-xs text-neutral-600 dark:text-neutral-400">
              <span>
                Showing {Math.min(filteredTools.length, (currentPage - 1) * itemsPerPage + 1)}-
                {Math.min(filteredTools.length, currentPage * itemsPerPage)} of {filteredTools.length} tools
              </span>
              {totalPages > 1 && (
                <span>
                  Page {currentPage} of {totalPages}
                </span>
              )}
            </div>
            <div className="flex-1 overflow-auto">
              <div className="grid grid-cols-2 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {paginatedTools.map(tool => (
                  <ToolCard
                    key={tool.id}
                    tool={tool}
                    isSelected={selectedTools[tool.id]}
                    toolContext={toolIdToAgentSpecificToolContext[tool.id]}
                    showTestButtons={showTestButtons}
                    onToggle={() => onToggleTool(tool.id)}
                    onTestTool={() => handleTestTool(tool)}
                    onConfigureTool={() => handleConfigureTool(tool)}
                    onToolContextChange={context => onToolContextChange(tool.id, context)}
                    getToolDisplayName={getToolDisplayName}
                    isMandatory={SYSTEM_TOOLS.includes(tool.id) || SYSTEM_TOOLS.includes(tool.name)}
                    disabled={disabled}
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
          selectedConfigureTool ? toolIdToAgentSpecificToolContext[selectedConfigureTool.id] || {} : {}
        }
        onToolContextChange={context => {
          if (selectedConfigureTool) {
            onToolContextChange(selectedConfigureTool.id, context);
          }
        }}
        onSave={handleSaveConfiguration}
        availableDelegationAgents={availableDelegationAgents}
        currentAgentId={currentAgentId}
      />
    </div>
  );
}
