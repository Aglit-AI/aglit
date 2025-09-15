import React, { useEffect, useMemo, useRef, useState } from 'react';

import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Filter,
  Play,
  Search,
  Settings,
} from 'lucide-react';

import { MCPTool } from '../../hooks/useTools';

interface ScalableToolSelectionProps {
  tools: MCPTool[];
  selectedTools: Record<string, boolean>;
  contexts: Record<string, string>;
  autoExecuteTools: Record<string, boolean>;
  toolFlags: Record<string, Record<string, any>>;
  onToggleTool: (toolId: string) => void;
  onContextChange: (toolId: string, context: string) => void;
  onToggleAutoExecute: (toolId: string) => void;
  onToolFlagsChange: (toolId: string, flags: Record<string, any>) => void;
  onTestTool?: (tool: MCPTool) => Promise<any>;
  showTestButtons?: boolean;
}

export function ScalableToolSelection({
  tools,
  selectedTools,
  contexts,
  autoExecuteTools,
  toolFlags,
  onToggleTool,
  onContextChange,
  onToggleAutoExecute,
  onToolFlagsChange,
  onTestTool,
  showTestButtons = false,
}: ScalableToolSelectionProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedProvider, setSelectedProvider] = useState<string>('all');
  const [showOnlySelected, setShowOnlySelected] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 4;
  const filterDropdownRef = useRef<HTMLDivElement>(null);
  const [expandedFlags, setExpandedFlags] = useState<Record<string, boolean>>({});

  // Get unique categories and providers
  const categories = useMemo(() => {
    const cats = Array.from(new Set(tools.map(t => t.category).filter(Boolean)));
    return ['all', ...cats.sort()];
  }, [tools]);

  const providers = useMemo(() => {
    const provs = Array.from(new Set(tools.map(t => t.providerId).filter(Boolean)));
    return ['all', ...provs.sort()];
  }, [tools]);

  // Filter tools based on search and filters
  const filteredTools = useMemo(() => {
    return tools.filter(tool => {
      // Search filter
      if (searchQuery) {
        const query = searchQuery.toLowerCase();
        const matchesSearch =
          tool.name?.toLowerCase().includes(query) ||
          tool.id.toLowerCase().includes(query) ||
          tool.description?.toLowerCase().includes(query);
        if (!matchesSearch) return false;
      }

      // Category filter
      if (selectedCategory !== 'all' && tool.category !== selectedCategory) {
        return false;
      }

      // Provider filter
      if (selectedProvider !== 'all' && tool.providerId !== selectedProvider) {
        return false;
      }

      // Show only selected filter
      if (showOnlySelected && !selectedTools[tool.id]) {
        return false;
      }

      return true;
    });
  }, [tools, searchQuery, selectedCategory, selectedProvider, showOnlySelected, selectedTools]);

  // Pagination
  const totalPages = Math.ceil(filteredTools.length / itemsPerPage);
  const paginatedTools = useMemo(() => {
    const startIndex = (currentPage - 1) * itemsPerPage;
    return filteredTools.slice(startIndex, startIndex + itemsPerPage);
  }, [filteredTools, currentPage, itemsPerPage]);

  // Reset to first page when filters change
  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, selectedCategory, selectedProvider, showOnlySelected]);

  // Close filter dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (filterDropdownRef.current && !filterDropdownRef.current.contains(event.target as Node)) {
        setShowFilters(false);
      }
    };

    if (showFilters) {
      document.addEventListener('mousedown', handleClickOutside);
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [showFilters]);

  const selectedCount = Object.values(selectedTools).filter(Boolean).length;
  const totalTools = tools.length;

  const handleTestTool = async (tool: MCPTool) => {
    if (onTestTool) {
      try {
        await onTestTool(tool);
      } catch (error) {
        console.error('Tool test failed:', error);
      }
    }
  };

  const renderFlagInput = (
    toolId: string,
    flagName: string,
    flagSchema: any,
    currentValue: any
  ) => {
    const handleFlagChange = (value: any) => {
      const currentFlags = toolFlags[toolId] || {};
      const updatedFlags = { ...currentFlags, [flagName]: value };
      onToolFlagsChange(toolId, updatedFlags);
    };

    switch (flagSchema.type) {
      case 'boolean':
        return (
          <label key={flagName} className="flex items-center justify-between py-1">
            <span className="text-xs text-white/80 flex-1">
              {flagSchema.description || flagName}
            </span>
            <div className="relative ml-2">
              <input
                type="checkbox"
                className="sr-only"
                checked={currentValue || flagSchema.default || false}
                onChange={e => handleFlagChange(e.target.checked)}
              />
              <div
                className={`w-6 h-3 rounded-full transition-all duration-200 flex items-center cursor-pointer ${
                  currentValue || flagSchema.default ? 'bg-white/30' : 'bg-white/10'
                }`}
                onClick={() => handleFlagChange(!(currentValue || flagSchema.default))}
              >
                <div
                  className={`w-2 h-2 bg-white rounded-full shadow-sm transition-transform duration-200 ${
                    currentValue || flagSchema.default
                      ? 'transform translate-x-3'
                      : 'transform translate-x-0.5'
                  }`}
                />
              </div>
            </div>
          </label>
        );

      case 'number': {
        // Show blank field if value is 0, null, or undefined (unless 0 is explicitly set by user)
        const displayValue =
          currentValue !== null && currentValue !== undefined && currentValue !== 0
            ? currentValue.toString()
            : '';

        return (
          <div key={flagName} className="py-1">
            <label className="block text-xs text-white/80 mb-1">
              {flagSchema.description || flagName}
            </label>
            <input
              type="number"
              value={displayValue}
              onChange={e => {
                const value = e.target.value === '' ? null : Number(e.target.value);
                handleFlagChange(value);
              }}
              className="w-full px-2 py-1 bg-white/20 border-0 rounded text-xs text-white placeholder-white/60 focus:ring-1 focus:ring-white/30 focus:bg-white/25"
              placeholder={flagSchema.description?.includes('leave blank') ? '' : '0'}
            />
          </div>
        );
      }

      case 'array': {
        const arrayValue = currentValue || flagSchema.default || [];
        return (
          <div key={flagName} className="py-1">
            <label className="block text-xs text-white/80 mb-1">
              {flagSchema.description || flagName}
            </label>
            <textarea
              rows={2}
              value={Array.isArray(arrayValue) ? arrayValue.join(', ') : ''}
              onChange={e => {
                const value = e.target.value
                  .split(',')
                  .map(v => v.trim())
                  .filter(v => v);
                handleFlagChange(value);
              }}
              className="w-full px-2 py-1 bg-white/20 border-0 rounded text-xs resize-none text-white placeholder-white/60 focus:ring-1 focus:ring-white/30 focus:bg-white/25"
              placeholder="Enter comma-separated values"
            />
          </div>
        );
      }

      default:
        return (
          <div key={flagName} className="py-1">
            <label className="block text-xs text-white/80 mb-1">
              {flagSchema.description || flagName}
            </label>
            <input
              type="text"
              value={currentValue || flagSchema.default || ''}
              onChange={e => handleFlagChange(e.target.value)}
              className="w-full px-2 py-1 bg-white/20 border-0 rounded text-xs text-white placeholder-white/60 focus:ring-1 focus:ring-white/30 focus:bg-white/25"
              placeholder={flagSchema.default || ''}
            />
          </div>
        );
    }
  };

  return (
    <div className="flex flex-col h-full">
      {/* Header with search and filters */}
      <div className="pb-4">
        {/* Search and filter row */}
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
              className="w-full pl-10 pr-4 py-2 bg-white dark:bg-neutral-800 rounded-lg border border-neutral-200 dark:border-neutral-600 shadow-sm focus:shadow-md focus:ring-2 focus:ring-emerald-500 transition-all duration-200 text-sm text-neutral-900 dark:text-neutral-100"
            />
          </div>

          {/* Filter dropdown */}
          <div className="relative">
            <button
              onClick={() => setShowFilters(!showFilters)}
              className="flex items-center gap-2 px-3 py-2 bg-white dark:bg-neutral-800 rounded-lg border border-neutral-200 dark:border-neutral-600 shadow-sm hover:shadow-md transition-all duration-200 text-sm text-neutral-900 dark:text-neutral-100"
            >
              <Filter size={14} />
              Filters
              <ChevronDown
                size={14}
                className={`transition-transform ${showFilters ? 'rotate-180' : ''}`}
              />
            </button>

            {showFilters && (
              <div className="absolute right-0 top-full mt-2 bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-600 rounded-lg shadow-xl p-3 min-w-[200px] z-20">
                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                      Category
                    </label>
                    <select
                      value={selectedCategory}
                      onChange={e => setSelectedCategory(e.target.value)}
                      className="w-full px-2 py-1 bg-white dark:bg-neutral-700 rounded border border-neutral-200 dark:border-neutral-600 text-xs"
                    >
                      {categories.map(cat => (
                        <option key={cat} value={cat}>
                          {cat === 'all'
                            ? 'All Categories'
                            : cat.charAt(0).toUpperCase() + cat.slice(1)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                      Provider
                    </label>
                    <select
                      value={selectedProvider}
                      onChange={e => setSelectedProvider(e.target.value)}
                      className="w-full px-2 py-1 bg-white dark:bg-neutral-700 rounded border border-neutral-200 dark:border-neutral-600 text-xs"
                    >
                      {providers.map(prov => (
                        <option key={prov} value={prov}>
                          {prov === 'all'
                            ? 'All Providers'
                            : prov.charAt(0).toUpperCase() + prov.slice(1)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={showOnlySelected}
                        onChange={e => setShowOnlySelected(e.target.checked)}
                        className="w-3 h-3 text-emerald-600 bg-white dark:bg-neutral-700 border-neutral-300 dark:border-neutral-600 rounded focus:ring-emerald-500"
                      />
                      <span className="text-xs text-neutral-700 dark:text-neutral-300">
                        Show only selected
                      </span>
                    </label>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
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
            <div className="flex-1 overflow-auto">
              <div className="grid grid-cols-2 gap-3">
                {paginatedTools.map(tool => (
                  <div
                    key={tool.id}
                    className={`
                    min-w-56 rounded-lg transition-all duration-200 hover:shadow-md group cursor-pointer border
                    ${
                      selectedTools[tool.id]
                        ? 'sidebar-selected text-white shadow-md border-emerald-500'
                        : 'bg-white dark:bg-neutral-800 hover:shadow-md border-neutral-200 dark:border-neutral-600'
                    }
                  `}
                  >
                    {/* Tool header */}
                    <div
                      className="flex items-start justify-between p-3"
                      onClick={() => onToggleTool(tool.id)}
                    >
                      <div className="flex-1 min-w-0 pr-3">
                        <h4
                          className={`text-sm font-semibold ${
                            selectedTools[tool.id]
                              ? 'text-white'
                              : 'text-neutral-900 dark:text-neutral-100'
                          }`}
                        >
                          {tool.name || tool.id}
                        </h4>
                      </div>

                      <div
                        className={`
                      flex items-center justify-center w-5 h-5 rounded-full transition-all duration-200 shrink-0
                      ${
                        selectedTools[tool.id]
                          ? 'bg-white text-emerald-600 shadow-sm'
                          : 'bg-emerald-100 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 group-hover:bg-emerald-200 dark:group-hover:bg-emerald-900/50'
                      }
                    `}
                      >
                        {selectedTools[tool.id] && <Check size={12} />}
                      </div>
                    </div>

                    {/* Tool content */}
                    <div className="px-3 pb-3">
                      <div className="mb-2">
                        {selectedTools[tool.id] ? (
                          <textarea
                            rows={3}
                            value={contexts[tool.id] || tool.description || ''}
                            onChange={e => {
                              e.stopPropagation();
                              onContextChange(tool.id, e.target.value);
                            }}
                            onClick={e => e.stopPropagation()}
                            placeholder={tool.description || 'Context for this tool...'}
                            className="w-full px-2 py-1 bg-white/20 border-0 rounded text-xs resize-none text-white placeholder-white/60 focus:ring-1 focus:ring-white/30 focus:bg-white/25 transition-all duration-200 mb-2"
                          />
                        ) : (
                          tool.description && (
                            <p
                              className={`text-xs leading-relaxed mb-2 text-neutral-600 dark:text-neutral-400`}
                            >
                              {tool.description}
                            </p>
                          )
                        )}

                        {/* Tool Configuration Flags */}
                        {selectedTools[tool.id] &&
                          tool.flagsSchema &&
                          tool.flagsSchema.properties && (
                            <div className="mb-2">
                              <button
                                onClick={e => {
                                  e.stopPropagation();
                                  setExpandedFlags(prev => ({
                                    ...prev,
                                    [tool.id]: !prev[tool.id],
                                  }));
                                }}
                                className="flex items-center gap-2 w-full py-1 text-white/90 hover:text-white transition-colors"
                              >
                                <Settings size={10} />
                                <span className="text-xs font-medium">Configuration</span>
                                <ChevronDown
                                  size={10}
                                  className={`transition-transform ${
                                    expandedFlags[tool.id] ? 'rotate-180' : ''
                                  }`}
                                />
                              </button>

                              {expandedFlags[tool.id] && (
                                <div className="mt-2 p-2 bg-white/10 rounded border border-white/20">
                                  <div className="space-y-2">
                                    {Object.entries(tool.flagsSchema.properties || {}).map(
                                      ([flagName, flagSchema]) =>
                                        renderFlagInput(
                                          tool.id,
                                          flagName,
                                          flagSchema,
                                          toolFlags[tool.id]?.[flagName]
                                        )
                                    )}
                                  </div>
                                </div>
                              )}
                            </div>
                          )}

                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            {showTestButtons && (
                              <button
                                onClick={e => {
                                  e.stopPropagation();
                                  handleTestTool(tool);
                                }}
                                className={`
                                flex items-center gap-1 px-2 py-1 rounded text-xs font-medium transition-colors
                                ${
                                  selectedTools[tool.id]
                                    ? 'bg-white/20 text-white hover:bg-white/30'
                                    : 'bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-200 dark:hover:bg-emerald-900/50'
                                }
                              `}
                                title="Test this tool"
                              >
                                <Play className="h-3 w-3" />
                                Test
                              </button>
                            )}
                          </div>
                          {selectedTools[tool.id] && (
                            <label className="flex items-center gap-2 cursor-pointer group">
                              <span className="text-xs font-medium text-white/90 group-hover:text-white transition-colors">
                                Autoapprove
                              </span>
                              <div className="relative">
                                <input
                                  type="checkbox"
                                  className="sr-only"
                                  checked={!!autoExecuteTools[tool.id]}
                                  onChange={e => {
                                    e.stopPropagation();
                                    onToggleAutoExecute(tool.id);
                                  }}
                                />
                                <div
                                  className={`
                                w-8 h-4 rounded-full transition-all duration-200 flex items-center
                                ${autoExecuteTools[tool.id] ? 'bg-white/30' : 'bg-white/10'}
                              `}
                                >
                                  <div
                                    className={`
                                  w-3 h-3 bg-white rounded-full shadow-sm transition-transform duration-200
                                  ${autoExecuteTools[tool.id] ? 'transform translate-x-4' : 'transform translate-x-0.5'}
                                `}
                                  />
                                </div>
                              </div>
                            </label>
                          )}
                        </div>
                        {(tool.category || tool.providerId) && (
                          <div className="mt-1">
                            <p
                              className={`text-xs opacity-60 ${
                                selectedTools[tool.id]
                                  ? 'text-white'
                                  : 'text-neutral-500 dark:text-neutral-400'
                              }`}
                            >
                              {[tool.category, tool.providerId].filter(Boolean).join(', ')}
                            </p>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Pagination */}
            {totalPages > 1 && (
              <div className="flex items-center justify-end py-2">
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => setCurrentPage(currentPage - 1)}
                    disabled={currentPage === 1}
                    className="p-1 text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  >
                    <ChevronLeft size={12} />
                  </button>

                  {Array.from({ length: totalPages }, (_, i) => i + 1).map(page => (
                    <button
                      key={page}
                      onClick={() => setCurrentPage(page)}
                      className={`w-6 h-6 flex items-center justify-center text-xs font-medium rounded transition-colors ${
                        page === currentPage
                          ? 'bg-emerald-600 text-white'
                          : 'text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-700'
                      }`}
                    >
                      {page}
                    </button>
                  ))}

                  <button
                    onClick={() => setCurrentPage(currentPage + 1)}
                    disabled={currentPage === totalPages}
                    className="p-1 text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  >
                    <ChevronRight size={12} />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
