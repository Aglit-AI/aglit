import React, { useState, useMemo } from 'react';
import { Search, Filter, Plus, Minus, Check, X, Play } from 'lucide-react';
import { MCPTool } from '../../hooks/useTools';

interface ScalableToolSelectionProps {
  tools: MCPTool[];
  selectedTools: Record<string, boolean>;
  contexts: Record<string, string>;
  autoExecuteTools: Record<string, boolean>;
  onToggleTool: (toolId: string) => void;
  onContextChange: (toolId: string, context: string) => void;
  onToggleAutoExecute: (toolId: string) => void;
  onTestTool?: (tool: MCPTool) => Promise<any>;
  showTestButtons?: boolean;
}

export function ScalableToolSelection({
  tools,
  selectedTools,
  contexts,
  autoExecuteTools,
  onToggleTool,
  onContextChange,
  onToggleAutoExecute,
  onTestTool,
  showTestButtons = false
}: ScalableToolSelectionProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedProvider, setSelectedProvider] = useState<string>('all');
  const [showOnlySelected, setShowOnlySelected] = useState(false);
  const [expandedTool, setExpandedTool] = useState<string | null>(null);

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

  return (
    <div className="flex flex-col h-full">
      {/* Header with search and filters */}
      <div className="pb-6">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="text-lg font-semibold text-warm-900">Available Tools</h3>
            <p className="text-sm text-warm-600">
              {selectedCount} of {totalTools} tools selected
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setShowOnlySelected(!showOnlySelected)}
              className={`px-4 py-2 rounded-full text-sm font-medium transition-all duration-200 ${
                showOnlySelected
                  ? 'bg-yellow-600 text-white shadow-md'
                  : 'bg-white text-warm-700 hover:shadow-md border border-warm-200'
              }`}
            >
              {showOnlySelected ? 'Show All' : 'Show Selected'}
            </button>
          </div>
        </div>

        {/* Search and filters row */}
        <div className="flex items-center gap-4">
          <div className="flex-1 relative">
            <Search size={16} className="absolute left-4 top-1/2 transform -translate-y-1/2 text-warm-400" />
            <input
              type="text"
              placeholder="Search tools..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-12 pr-4 py-3 bg-white rounded-full border-0 shadow-sm focus:shadow-md focus:ring-2 focus:ring-yellow-500 transition-all duration-200"
            />
          </div>
          
          <select
            value={selectedCategory}
            onChange={(e) => setSelectedCategory(e.target.value)}
            className="px-4 py-3 bg-white rounded-full border-0 shadow-sm focus:shadow-md focus:ring-2 focus:ring-yellow-500 transition-all duration-200 appearance-none cursor-pointer"
          >
            {categories.map(cat => (
              <option key={cat} value={cat}>
                {cat === 'all' ? 'All Categories' : cat.charAt(0).toUpperCase() + cat.slice(1)}
              </option>
            ))}
          </select>

          <select
            value={selectedProvider}
            onChange={(e) => setSelectedProvider(e.target.value)}
            className="px-4 py-3 bg-white rounded-full border-0 shadow-sm focus:shadow-md focus:ring-2 focus:ring-yellow-500 transition-all duration-200 appearance-none cursor-pointer"
          >
            {providers.map(prov => (
              <option key={prov} value={prov}>
                {prov === 'all' ? 'All Providers' : prov.charAt(0).toUpperCase() + prov.slice(1)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Tools list */}
      <div className="flex-1 overflow-auto">
        {filteredTools.length === 0 ? (
          <div className="flex items-center justify-center py-12">
            <div className="text-center">
              <Filter size={24} className="mx-auto text-warm-400 mb-2" />
              <p className="text-warm-600">No tools match your filters</p>
              <p className="text-sm text-warm-500 mt-1">Try adjusting your search or filters</p>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredTools.map(tool => (
              <div 
                key={tool.id}
                className={`
                    rounded-2xl transition-all duration-200 hover:shadow-lg group cursor-pointer
                    ${selectedTools[tool.id] 
                      ? 'bg-yellow-600 text-white shadow-md transform hover:scale-[1.01]' 
                      : 'bg-white hover:shadow-md transform hover:scale-[1.01]'
                    }
                  `}
                >
                  {/* Tool header */}
                  <div 
                    className="flex items-center gap-4 p-5"
                    onClick={() => onToggleTool(tool.id)}
                  >
                    <div className={`
                      flex items-center justify-center w-6 h-6 rounded-full transition-all duration-200
                      ${selectedTools[tool.id]
                        ? 'bg-white text-yellow-600 shadow-sm'
                        : 'bg-yellow-100 text-yellow-600 group-hover:bg-yellow-200'
                      }
                    `}>
                      {selectedTools[tool.id] && <Check size={14} />}
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-3 mb-1">
                        <h4 className={`font-semibold truncate ${
                          selectedTools[tool.id] ? 'text-white' : 'text-warm-900'
                        }`}>
                          {tool.name || tool.id}
                        </h4>
                        {tool.category && (
                          <span className={`
                            inline-flex items-center px-3 py-1 rounded-full text-xs font-medium capitalize
                            ${selectedTools[tool.id] 
                              ? 'bg-white/20 text-white' 
                              : 'bg-warm-100 text-warm-700'
                            }
                          `}>
                            {tool.category}
                          </span>
                        )}
                      </div>
                      {tool.description && (
                        <p className={`text-sm line-clamp-2 ${
                          selectedTools[tool.id] ? 'text-white/80' : 'text-warm-600'
                        }`}>
                          {tool.description}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {showTestButtons && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleTestTool(tool);
                          }}
                          className={`
                            inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium transition-colors
                            ${selectedTools[tool.id]
                              ? 'bg-white/20 text-white hover:bg-white/30'
                              : 'bg-yellow-100 text-yellow-700 hover:bg-yellow-200'
                            }
                          `}
                          title="Test this tool"
                        >
                          <Play className="h-3 w-3" />
                          Test
                        </button>
                      )}

                      {selectedTools[tool.id] && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setExpandedTool(expandedTool === tool.id ? null : tool.id);
                          }}
                          className="p-2 rounded-full hover:bg-white/20 transition-colors text-white"
                          title="Configure tool"
                        >
                          {expandedTool === tool.id ? <Minus size={16} /> : <Plus size={16} />}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Expanded configuration */}
                  {selectedTools[tool.id] && expandedTool === tool.id && (
                    <div className="bg-white/10 backdrop-blur-sm p-5 space-y-4">
                      {/* Context input */}
                      <div>
                        <label className="block text-sm font-medium text-white/90 mb-3">
                          Context
                        </label>
                        <textarea
                          rows={2}
                          value={contexts[tool.id] || ''}
                          onChange={(e) => onContextChange(tool.id, e.target.value)}
                          placeholder="Provide context about when and how to use this tool..."
                          className="w-full px-4 py-3 bg-white/20 border-0 rounded-xl text-sm resize-none text-white placeholder-white/60 focus:ring-2 focus:ring-white/30 focus:bg-white/25 transition-all duration-200"
                        />
                      </div>

                      {/* Auto-execute toggle */}
                      <div>
                        <label className="flex items-center gap-3 cursor-pointer group">
                          <div className="relative">
                            <input
                              type="checkbox"
                              className="sr-only"
                              checked={!!autoExecuteTools[tool.id]}
                              onChange={() => onToggleAutoExecute(tool.id)}
                            />
                            <div className={`
                              w-11 h-6 rounded-full transition-all duration-200
                              ${autoExecuteTools[tool.id] ? 'bg-white/30' : 'bg-white/10'}
                            `}>
                              <div className={`
                                w-5 h-5 bg-white rounded-full shadow-sm transition-transform duration-200 mt-0.5
                                ${autoExecuteTools[tool.id] ? 'transform translate-x-5' : 'transform translate-x-0.5'}
                              `} />
                            </div>
                          </div>
                          <span className="text-sm font-medium text-white/90 group-hover:text-white transition-colors">
                            Auto-execute without approval
                          </span>
                        </label>
                      </div>
                    </div>
                  )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}