import React, { useEffect, useMemo, useState } from 'react';

import { Code, Globe, Play, Plus, Settings, Shield, Zap } from 'lucide-react';

import { ToolDetailTabs } from '../components/tools/ToolDetailTabs';
import { PlusIcon } from '../components/universal/CustomIcons';
import { GradientButton } from '../components/universal/GradientButton';
import { getApiUrl } from '../config/api';

interface CustomTool {
  id: string;
  name: string;
  description: string;
  type: 'script' | 'web_automation';
  category: string;
  toolCode: string;
  integrationInstructions: string;
  testCases: unknown[];
  metadata: {
    createdAt: string;
    updatedAt: string;
    maxTimeout?: number;
    language?: string;
    replayMode?: string;
    [key: string]: unknown;
  };
  inputSchema?: unknown;
  outputSchema?: unknown;
}

export interface AllTool {
  id: string;
  name: string;
  description?: string;
  category: string;
  providerId?: string;
  requiresAuth?: boolean;
  inputSchema?: any;
  outputSchema?: any;
  // Custom tool specific fields
  type?: 'script' | 'web_automation';
  toolCode?: string;
  integrationInstructions?: string;
  testCases?: any[];
  metadata?: any;
  isCustom?: boolean;
}

interface CategoryPill {
  id: string;
  name: string;
  count: number;
}

interface ToolCategory {
  name: string;
  tools: AllTool[];
  count: number;
}

export function ToolsPage() {
  const [customTools, setCustomTools] = useState<CustomTool[]>([]);
  const [allTools, setAllTools] = useState<AllTool[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeCategory, setActiveCategory] = useState<string>('all');
  const [selectedTool, setSelectedTool] = useState<AllTool | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);

  // Get built-in tools directly from API instead of useTools hook
  const [builtinTools, setBuiltinTools] = useState<
    {
      id: string;
      name: string;
      description?: string;
      category?: string;
      providerId?: string;
      requiresAuth?: boolean;
      inputSchema?: any;
      outputSchema?: any;
    }[]
  >([]);
  const [builtinLoading, setBuiltinLoading] = useState(false);
  const [builtinError, setBuiltinError] = useState<Error | null>(null);

  // Load all tools on component mount
  useEffect(() => {
    console.log('🔍 [TOOLS-PAGE] Component mounted, starting tool load...');
    loadAllTools();
  }, []);

  const loadAllTools = async () => {
    try {
      console.log('🔍 [TOOLS-PAGE] Starting loadAllTools...');
      setLoading(true);
      setBuiltinLoading(true);
      setError(null);
      setBuiltinError(null);

      // Load builtin tools from /user/tools endpoint
      const builtinUrl = getApiUrl('/user/tools');
      console.log('🔍 [TOOLS-PAGE] Fetching builtin tools from:', builtinUrl);
      const builtinResponse = await fetch(builtinUrl);
      console.log('🔍 [TOOLS-PAGE] Builtin response status:', builtinResponse.status);
      if (!builtinResponse.ok) {
        throw new Error(`HTTP error! status: ${builtinResponse.status}`);
      }
      const builtinData = await builtinResponse.json();
      const fetchedBuiltinTools = builtinData.tools || [];
      console.log('🔍 [TOOLS-PAGE] Fetched builtin tools:', fetchedBuiltinTools.length);
      setBuiltinTools(fetchedBuiltinTools);

      // Load custom tools
      const customResponse = await fetch(getApiUrl('/user/tools/custom'));
      if (!customResponse.ok) {
        throw new Error(`HTTP error! status: ${customResponse.status}`);
      }
      const customData = await customResponse.json();
      setCustomTools(customData.tools || []);

      // Combine builtin and custom tools
      const combined: AllTool[] = [];

      // Add builtin tools
      fetchedBuiltinTools.forEach(tool => {
        combined.push({
          id: tool.id,
          name: tool.name,
          description: tool.description,
          category: tool.category || 'uncategorized',
          providerId: tool.providerId,
          requiresAuth: tool.requiresAuth,
          inputSchema: tool.inputSchema,
          outputSchema: tool.outputSchema,
          isCustom: false,
        });
      });

      // Add custom tools
      (customData.tools || []).forEach((tool: CustomTool) => {
        combined.push({
          id: tool.id,
          name: tool.name,
          description: tool.description,
          category: tool.category || 'custom',
          type: tool.type,
          toolCode: tool.toolCode,
          integrationInstructions: tool.integrationInstructions,
          testCases: tool.testCases,
          metadata: tool.metadata,
          inputSchema: tool.inputSchema,
          outputSchema: tool.outputSchema,
          isCustom: true,
        });
      });

      setAllTools(combined);
      console.log(
        '📦 [ALL-TOOLS] Loaded tools:',
        combined.length,
        '(builtin:',
        fetchedBuiltinTools.length,
        ', custom:',
        (customData.tools || []).length,
        ')'
      );
    } catch (error) {
      console.error('Failed to load tools:', error);
      setError('Failed to load tools');
      setBuiltinError(error instanceof Error ? error : new Error('Unknown error'));
      setAllTools([]);
    } finally {
      setLoading(false);
      setBuiltinLoading(false);
    }
  };

  // Group all tools by category
  const toolCategories: ToolCategory[] = useMemo(() => {
    const categoryMap = new Map<string, AllTool[]>();

    allTools.forEach(tool => {
      const category = tool.category || 'Uncategorized';
      if (!categoryMap.has(category)) {
        categoryMap.set(category, []);
      }
      categoryMap.get(category)!.push(tool);
    });

    return Array.from(categoryMap.entries())
      .map(([name, tools]) => ({
        name: name.charAt(0).toUpperCase() + name.slice(1), // Capitalize category names
        tools,
        count: tools.length,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [allTools]);

  const categoryPills = useMemo(
    () => [
      {
        id: 'all',
        name: 'All Tools',
        count: allTools.length,
      },
      ...toolCategories.map((category, index) => ({
        id: `category-${category.name.toLowerCase()}-${index}`,
        name: category.name,
        count: category.count,
      })),
    ],
    [allTools, toolCategories]
  );

  const filteredTools = useMemo(() => {
    if (activeCategory === 'all') {
      return allTools;
    }
    const category = toolCategories.find(c => c.name === activeCategory);
    return category ? category.tools : [];
  }, [activeCategory, allTools, toolCategories]);

  useEffect(() => {
    if (filteredTools.length === 0) {
      setSelectedTool(null);
      return;
    }

    const isSelectedStillVisible = filteredTools.some(tool => tool.id === selectedTool?.id);
    if (!isSelectedStillVisible) {
      setSelectedTool(filteredTools[0]);
    }
  }, [filteredTools, selectedTool]);

  const handleCategorySelect = (categoryId: string) => {
    setActiveCategory(categoryId);
  };

  const handleToolSelect = (tool: AllTool) => {
    setSelectedTool(tool);
  };

  const handleDeleteTool = async (toolId: string) => {
    if (!selectedTool?.isCustom) {
      alert('Only custom tools can be deleted. Builtin tools are part of the system.');
      return;
    }

    if (!confirm('Are you sure you want to delete this custom tool?')) {
      return;
    }

    try {
      const response = await fetch(getApiUrl(`/user/tools/custom/${toolId}`), {
        method: 'DELETE',
      });

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      // Refresh the tools list
      await loadAllTools();
      // Clear selected tool if it was deleted
      if (selectedTool?.id === toolId) {
        setSelectedTool(null);
      }
      console.log('🗑️ [CUSTOM-TOOLS] Deleted tool:', toolId);
    } catch (error) {
      console.error('Failed to delete custom tool:', error);
      alert('Failed to delete custom tool');
    }
  };

  const handleTestTool = async (toolId: string) => {
    if (!selectedTool) return;

    try {
      if (selectedTool.isCustom) {
        // Test custom tool
        const response = await fetch(getApiUrl(`/user/tools/custom/${toolId}/test`), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}), // Empty test params for now
        });

        if (!response.ok) {
          throw new Error(`HTTP error! status: ${response.status}`);
        }

        const result = await response.json();
        console.log('🧪 [CUSTOM-TOOL] Test result:', result);
        alert(`Test completed:\n${result.result}`);
      } else {
        // For builtin tools, show a message about testing in agent configuration
        alert(
          `To test this builtin tool, configure it in an agent and test it within a chat conversation.`
        );
      }
    } catch (error) {
      console.error('Failed to test tool:', error);
      alert('Failed to test tool');
    }
  };

  // Helper functions for tool display
  const getToolIcon = (tool: AllTool) => {
    if (tool.isCustom) {
      return tool.type === 'web_automation' ? (
        <Globe className="w-5 h-5 text-green-600" aria-hidden="true" />
      ) : (
        <Code className="w-5 h-5 text-blue-600" aria-hidden="true" />
      );
    }
    if (tool.providerId?.includes('google'))
      return <Globe className="w-5 h-5 text-blue-600" aria-hidden="true" />;
    if (tool.providerId?.includes('browser') || tool.providerId?.includes('playwright'))
      return <Globe className="w-5 h-5 text-orange-600" aria-hidden="true" />;
    if (tool.category === 'system')
      return <Shield className="w-5 h-5 text-purple-600" aria-hidden="true" />;
    if (tool.category === 'agent-builder')
      return <Zap className="w-5 h-5 text-yellow-600" aria-hidden="true" />;
    return <Zap className="w-5 h-5 text-gray-600" aria-hidden="true" />;
  };

  const getProviderName = (tool: AllTool) => {
    if (tool.isCustom) return 'Custom Tool';
    if (tool.providerId?.includes('google')) return 'Google Workspace';
    if (tool.providerId?.includes('browser') || tool.providerId?.includes('playwright'))
      return 'Browser Automation';
    if (tool.category === 'system') return 'System Tools';
    if (tool.category === 'agent-builder') return 'Agent Builder';
    return 'Built-in Tool';
  };

  return (
    <div className="h-full flex min-h-0">
      {/* Tool Categories Sidebar */}
      <div
        className={
          'w-72 border-r border-primary-200/30 dark:border-primary-700/30 glass-light transition-all duration-300 h-full flex flex-col min-h-0'
        }
      >
        <div className="px-4 pt-8 pb-4 border-b border-primary-200/30 dark:border-primary-700/20">
          <div className="flex items-center">
            <div className="text-sm font-medium bg-gradient-to-r from-primary-500 via-cyan-500 to-blue-500 bg-clip-text text-transparent">
              Tools
            </div>
            <GradientButton
              onClick={() => setShowCreateModal(true)}
              variant="subtle"
              className="ml-auto"
            >
              <PlusIcon size={16} /> Create
            </GradientButton>
          </div>
        </div>

        <div className="flex-1 min-h-0 flex flex-col">
          {loading || builtinLoading ? (
            <div className="flex-1 flex items-center justify-center text-sm text-warm-600 dark:text-dark-surface-600">
              Loading tools...
            </div>
          ) : error || builtinError ? (
            <div className="flex-1 flex items-center justify-center text-center px-4">
              <div>
                <div className="text-red-600 text-sm mb-2">{error || builtinError?.message}</div>
                <button
                  onClick={loadAllTools}
                  className="text-xs px-2 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded transition-colors"
                >
                  Retry
                </button>
              </div>
            </div>
          ) : categoryPills.length <= 1 ? (
            <div className="flex-1 flex items-center justify-center text-center px-6">
              <div>
                <div className="text-warm-600 dark:text-dark-surface-600 text-sm mb-2">
                  No tools yet
                </div>
                <div className="text-xs text-warm-500 dark:text-dark-surface-500 mb-4">
                  Use the create_tool MCP command in Claude Desktop to generate custom tools
                </div>
                <GradientButton onClick={() => setShowCreateModal(true)} variant="subtle" size="sm">
                  <Plus size={14} aria-hidden="true" /> Create First Tool
                </GradientButton>
              </div>
            </div>
          ) : (
            <>
              <div className="px-4 pb-4">
                <div className="overflow-x-auto">
                  <div className="flex items-center gap-2 min-w-max">
                    {categoryPills.map(pill => {
                      const isActive = activeCategory === pill.id;
                      return (
                        <button
                          key={pill.id}
                          onClick={() => handleCategorySelect(pill.id)}
                          className={`flex-shrink-0 px-3 py-1.5 rounded-full text-xs font-medium transition-all duration-200 ${
                            isActive
                              ? 'sidebar-selected text-white shadow-sm'
                              : 'bg-neutral-100 dark:bg-neutral-700 text-neutral-700 dark:text-neutral-300 hover:bg-emerald-100 dark:hover:bg-emerald-800'
                          }`}
                        >
                          <span>{pill.name}</span>
                          <span className="ml-2 text-[10px] uppercase tracking-wide opacity-80">
                            {pill.count}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="space-y-2 overflow-y-auto flex-1 min-h-0 px-4 pb-6">
                {filteredTools.map(tool => {
                  const isSelected = selectedTool?.id === tool.id;
                  return (
                    <div
                      key={tool.id}
                      className={`px-4 py-3 rounded-xl text-sm transition-all duration-300 cursor-pointer ${
                        isSelected
                          ? 'sidebar-selected text-white shadow-lg'
                          : 'glass-light border border-primary-200/30 hover:bg-primary-50/80 dark:hover:bg-primary-900/20 text-neutral-700 dark:text-neutral-300'
                      }`}
                      onClick={() => handleToolSelect(tool)}
                    >
                      <div className="flex items-center gap-3">
                        <div
                          className={`p-2 rounded-lg ${
                            isSelected
                              ? 'bg-white/15 text-white'
                              : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300'
                          }`}
                        >
                          {getToolIcon(tool)}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className={`font-medium truncate ${isSelected ? 'text-white' : ''}`}>
                            {tool.name}
                          </div>
                          <div
                            className={`text-xs leading-relaxed line-clamp-2 ${
                              isSelected
                                ? 'text-white/80'
                                : 'text-neutral-500 dark:text-neutral-400'
                            }`}
                          >
                            {tool.description || 'No description available'}
                          </div>
                        </div>
                      </div>
                      <div className="mt-3 flex items-center gap-2 text-[11px] uppercase tracking-wide">
                        <span
                          className={`px-2 py-0.5 rounded-full font-semibold ${
                            isSelected
                              ? 'bg-white/20 text-white'
                              : 'bg-primary-100 dark:bg-primary-900/30 text-primary-600 dark:text-primary-300'
                          }`}
                        >
                          {getProviderName(tool)}
                        </span>
                        {tool.isCustom && (
                          <span
                            className={`px-2 py-0.5 rounded-full ${
                              isSelected
                                ? 'bg-white/20 text-white'
                                : 'bg-amber-100 dark:bg-amber-900/20 text-amber-600 dark:text-amber-300'
                            }`}
                          >
                            Custom
                          </span>
                        )}
                        {tool.requiresAuth && (
                          <span
                            className={`px-2 py-0.5 rounded-full ${
                              isSelected
                                ? 'bg-white/20 text-white'
                                : 'bg-rose-100 dark:bg-rose-900/20 text-rose-600 dark:text-rose-300'
                            }`}
                          >
                            Auth
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}

                {filteredTools.length === 0 && (
                  <div className="text-xs text-warm-600 px-2">No tools in this category yet</div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Tool Detail View */}
      <div className="flex-1 flex flex-col min-h-0">
        {selectedTool ? (
          <>
            {/* Tool Header */}
            <div className="flex items-center justify-between px-6 pt-6 pb-4 bg-white dark:bg-dark-surface-100 border-b border-neutral-200/60 dark:border-neutral-800/60">
              <div className="flex items-center gap-4 flex-1 min-w-0">
                <div className="p-3 rounded-xl bg-primary-100 dark:bg-primary-900/20 text-primary-600 dark:text-primary-200">
                  {getToolIcon(selectedTool)}
                </div>
                <div className="min-w-0">
                  <div className="text-xs uppercase tracking-wide text-neutral-500 dark:text-neutral-400 mb-1">
                    {selectedTool.category}
                  </div>
                  <h1 className="text-lg font-semibold text-warm-900 dark:text-dark-bg-800 truncate">
                    {selectedTool.name}
                  </h1>
                  <div className="flex flex-wrap items-center gap-2 mt-2 text-[11px] uppercase tracking-wide">
                    <span className="px-2 py-0.5 rounded-full bg-primary-100 dark:bg-primary-900/30 text-primary-700 dark:text-primary-300">
                      {getProviderName(selectedTool)}
                    </span>
                    {selectedTool.isCustom && (
                      <span className="px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/20 text-amber-700 dark:text-amber-300">
                        Custom Tool
                      </span>
                    )}
                    {selectedTool.requiresAuth && (
                      <span className="px-2 py-0.5 rounded-full bg-rose-100 dark:bg-rose-900/20 text-rose-700 dark:text-rose-300">
                        Auth Required
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <GradientButton
                  variant="light"
                  size="md"
                  onClick={() => handleTestTool(selectedTool.id)}
                >
                  <Play size={16} />
                  {selectedTool.isCustom ? 'Test' : 'Configure in Agent'}
                </GradientButton>
                {selectedTool.isCustom && (
                  <button
                    onClick={() => handleDeleteTool(selectedTool.id)}
                    className="flex items-center gap-2 px-3 py-2 bg-warm-100 dark:bg-dark-surface-200 hover:bg-warm-200 dark:hover:bg-dark-surface-300 text-warm-700 dark:text-dark-surface-700 rounded-lg transition-colors text-sm"
                    title="Delete tool"
                  >
                    Delete
                  </button>
                )}
                <button
                  className="flex items-center gap-2 px-3 py-2 bg-warm-100 dark:bg-dark-surface-200 hover:bg-warm-200 dark:hover:bg-dark-surface-300 text-warm-700 dark:text-dark-surface-700 rounded-lg transition-colors"
                  title="Tool settings"
                >
                  <Settings size={16} />
                  Settings
                </button>
              </div>
            </div>

            {/* Tool Detail Tabs */}
            <ToolDetailTabs
              tool={selectedTool}
              getToolIcon={getToolIcon}
              getProviderName={getProviderName}
              onTestTool={handleTestTool}
              onDeleteTool={handleDeleteTool}
            />
          </>
        ) : (
          <div className="flex-1 flex items-center justify-center">
            <div className="text-center">
              <div className="text-warm-600 dark:text-dark-surface-600 mb-2">
                Select a tool to view details
              </div>
              <div className="text-sm text-warm-500 dark:text-dark-surface-500">
                {categoryPills.length <= 1
                  ? 'No tools available - check your integrations'
                  : 'Choose a category and tool from the sidebar'}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Create Tool Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50">
          <div className="fixed inset-0 bg-black/80" onClick={() => setShowCreateModal(false)} />
          <div className="fixed inset-0 flex items-center justify-center p-4">
            <div className="w-full max-w-lg rounded-2xl border border-warm-300 bg-white shadow-2xl dark:bg-dark-surface-200 dark:border-dark-surface-400">
              <div className="px-5 py-4 border-b border-warm-200 dark:border-dark-surface-300 flex items-center justify-between">
                <div className="text-base font-semibold text-warm-900 dark:text-dark-bg-800">
                  Create Tool
                </div>
                <button
                  onClick={() => setShowCreateModal(false)}
                  className="p-1 rounded hover:bg-warm-200/60 dark:hover:bg-dark-surface-300/60"
                  aria-label="Close"
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 16 16"
                    fill="none"
                    xmlns="http://www.w3.org/2000/svg"
                  >
                    <path
                      d="M12 4L4 12M4 4l8 8"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
              </div>
              <div className="p-6 space-y-4">
                <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-4">
                  <h3 className="text-sm font-semibold text-blue-900 dark:text-blue-200 mb-2">
                    Use Claude Desktop MCP Command
                  </h3>
                  <p className="text-sm text-blue-800 dark:text-blue-300 mb-3">
                    The recommended way to create custom tools is using the{' '}
                    <code className="bg-blue-200 dark:bg-blue-800 px-1 rounded">create_tool</code>{' '}
                    MCP command in Claude Desktop.
                  </p>
                  <p className="text-xs text-blue-700 dark:text-blue-400">
                    Simply describe the tool you want to create and Claude will generate the code,
                    test cases, and integration instructions for you.
                  </p>
                </div>

                <div className="flex items-center justify-end gap-2 pt-4">
                  <button
                    onClick={() => setShowCreateModal(false)}
                    className="px-4 py-2 rounded-lg text-sm font-medium border border-warm-300 dark:border-dark-surface-400 hover:bg-warm-200/60 dark:hover:bg-dark-surface-300/60 transition-colors"
                  >
                    Got it
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
