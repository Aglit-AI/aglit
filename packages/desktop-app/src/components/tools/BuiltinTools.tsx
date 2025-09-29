import React, { useMemo, useState } from 'react';

import { Filter, Globe, Play, Search, Settings, Shield, Zap } from 'lucide-react';

import { useAllTools } from '../../hooks/useUser';
import { ToolCard } from './ui';

export function BuiltinTools() {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');

  // Get all tools and filter for first-party only
  const { tools: allTools = [], loading: isLoading, error } = useAllTools();

  // Filter for built-in tools (system tools and first-party integrations)
  const builtinTools = useMemo(() => {
    return allTools.filter(
      tool =>
        tool.providerId &&
        (tool.providerId.includes('system') ||
          tool.providerId.includes('google') ||
          tool.providerId.includes('oauth'))
    );
  }, [allTools]);

  // Get unique categories
  const categories = useMemo(() => {
    const cats = Array.from(new Set(builtinTools.flatMap(t => t.categories || []).filter(Boolean)));
    return ['all', ...cats.sort()];
  }, [builtinTools]);

  // Filter tools based on search and category
  const filteredTools = useMemo(() => {
    return builtinTools.filter(tool => {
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
      if (selectedCategory !== 'all' && !tool.categories?.includes(selectedCategory)) {
        return false;
      }

      return true;
    });
  }, [builtinTools, searchQuery, selectedCategory]);

  const getToolIcon = (providerId: string) => {
    if (providerId.includes('google')) return <Globe className="w-5 h-5 text-blue-600" />;
    if (providerId.includes('oauth')) return <Shield className="w-5 h-5 text-green-600" />;
    if (providerId.includes('system')) return <Zap className="w-5 h-5 text-purple-600" />;
    return <Zap className="w-5 h-5 text-yellow-600" />;
  };

  const getProviderName = (providerId: string) => {
    if (providerId.includes('google')) return 'Google Workspace';
    if (providerId.includes('oauth')) return 'OAuth Provider';
    if (providerId.includes('system')) return 'System Tools';
    return 'Built-in';
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-16">
        <div className="text-warm-600 dark:text-dark-surface-600">Loading tools...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center py-16">
        <div className="text-center max-w-md">
          <div className="text-red-600 font-medium mb-2">Error loading tools</div>
          <div className="text-sm text-warm-500">{error}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 p-8">
      {/* Header with search and filters */}
      <div className="mb-6">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="text-lg font-semibold text-warm-900 dark:text-dark-bg-800">
              Built-in Tools
            </h3>
            <p className="text-sm text-warm-600 dark:text-dark-surface-600">
              {filteredTools.length} tools available from integrated services
            </p>
          </div>
        </div>

        {/* Search and filters */}
        <div className="flex gap-4 mb-6">
          <div className="flex-1 relative">
            <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-warm-400 dark:text-dark-surface-500 w-4 h-4" />
            <input
              type="text"
              placeholder="Search tools..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-4 py-2 border border-warm-300 dark:border-dark-surface-400 rounded-lg focus:ring-2 focus:ring-yellow-500 focus:border-yellow-500 transition-colors bg-white dark:bg-dark-surface-50 text-warm-900 dark:text-dark-bg-800"
            />
          </div>

          <select
            value={selectedCategory}
            onChange={e => setSelectedCategory(e.target.value)}
            className="px-3 py-2 border border-warm-300 dark:border-dark-surface-400 rounded-lg focus:ring-2 focus:ring-yellow-500 focus:border-yellow-500 transition-colors bg-white dark:bg-dark-surface-50 text-warm-900 dark:text-dark-bg-800"
          >
            {categories.map(cat => (
              <option key={cat} value={cat}>
                {cat === 'all' ? 'All Categories' : cat}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Tools Grid */}
      {filteredTools.length === 0 ? (
        <div className="text-center py-16">
          <div className="text-warm-600 dark:text-dark-surface-600 mb-2">No tools found</div>
          <div className="text-sm text-warm-500 dark:text-dark-surface-500">
            Try adjusting your search or filters
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredTools.map(tool => (
            <ToolCard key={tool.id} hoverable className="p-4">
              <div className="flex items-start space-x-3">
                <div className="flex-shrink-0">{getToolIcon(tool.providerId || '')}</div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center space-x-2 mb-1">
                    <h4 className="text-sm font-medium text-warm-900 dark:text-dark-bg-800 truncate">
                      {tool.name}
                    </h4>
                  </div>

                  <p className="text-xs text-warm-600 dark:text-dark-surface-600 line-clamp-2 mb-2">
                    {tool.description || 'No description available'}
                  </p>

                  <div className="flex items-center justify-between">
                    <span className="text-xs px-2 py-1 bg-warm-100 dark:bg-dark-surface-200 text-warm-700 dark:text-dark-surface-700 rounded">
                      {getProviderName(tool.providerId || '')}
                    </span>

                    <div className="flex space-x-1">
                      <button
                        className="p-1 text-warm-500 hover:text-warm-700 dark:text-dark-surface-500 dark:hover:text-dark-surface-300 hover:bg-warm-100 dark:hover:bg-dark-surface-200 rounded transition-colors"
                        title="Test tool"
                      >
                        <Play className="w-3 h-3" />
                      </button>
                      <button
                        className="p-1 text-warm-500 hover:text-warm-700 dark:text-dark-surface-500 dark:hover:text-dark-surface-300 hover:bg-warm-100 dark:hover:bg-dark-surface-200 rounded transition-colors"
                        title="Configure tool"
                      >
                        <Settings className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </ToolCard>
          ))}
        </div>
      )}
    </div>
  );
}
