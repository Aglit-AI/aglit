import React, { useState, useEffect } from 'react';

import { Settings, Plus, Globe, Shield, Zap, Code, Play } from 'lucide-react';

import { getApiUrl } from '../config/api';
import { GradientButton } from '../components/universal/GradientButton';
import { PlusIcon } from '../components/universal/CustomIcons';
import { ToolCategoryDropdown } from '../components/tools/ToolCategoryDropdown';

interface CustomTool {
  id: string;
  name: string;
  description: string;
  type: 'script' | 'web_automation';
  category: string;
  toolCode: string;
  integrationInstructions: string;
  testCases: any[];
  metadata: {
    createdAt: string;
    updatedAt: string;
    maxTimeout?: number;
    language?: string;
    replayMode?: string;
    [key: string]: any;
  };
  inputSchema?: any;
  outputSchema?: any;
}

interface AllTool {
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
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [selectedTool, setSelectedTool] = useState<AllTool | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  
  // Get built-in tools directly from API instead of useTools hook
  const [builtinTools, setBuiltinTools] = useState<any[]>([]);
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
      fetchedBuiltinTools.forEach((tool: any) => {
        combined.push({
          id: tool.id,
          name: tool.name || tool.id,
          description: tool.description,
          category: tool.category || 'uncategorized',
          providerId: tool.providerId,
          requiresAuth: tool.requiresAuth,
          inputSchema: tool.inputSchema,
          outputSchema: tool.outputSchema,
          isCustom: false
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
          isCustom: true
        });
      });
      
      setAllTools(combined);
      console.log('📦 [ALL-TOOLS] Loaded tools:', combined.length, '(builtin:', fetchedBuiltinTools.length, ', custom:', (customData.tools || []).length, ')');
      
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
  const toolCategories: ToolCategory[] = React.useMemo(() => {
    const categoryMap = new Map<string, AllTool[]>();
    
    allTools.forEach(tool => {
      const category = tool.category || 'Uncategorized';
      if (!categoryMap.has(category)) {
        categoryMap.set(category, []);
      }
      categoryMap.get(category)!.push(tool);
    });

    return Array.from(categoryMap.entries()).map(([name, tools]) => ({
      name: name.charAt(0).toUpperCase() + name.slice(1), // Capitalize category names
      tools,
      count: tools.length
    })).sort((a, b) => a.name.localeCompare(b.name));
  }, [allTools]);

  // Auto-select first category and tool when data loads
  useEffect(() => {
    if (toolCategories.length > 0 && !selectedCategory) {
      const firstCategory = toolCategories[0];
      setSelectedCategory(firstCategory.name);
      if (firstCategory.tools.length > 0) {
        setSelectedTool(firstCategory.tools[0]);
      }
    }
  }, [toolCategories, selectedCategory]);

  const handleCategorySelect = (categoryName: string) => {
    // Toggle category - if already selected, collapse it
    if (selectedCategory === categoryName) {
      setSelectedCategory(null);
      setSelectedTool(null);
    } else {
      setSelectedCategory(categoryName);
      const category = toolCategories.find(c => c.name === categoryName);
      if (category && category.tools.length > 0) {
        setSelectedTool(category.tools[0]);
      } else {
        setSelectedTool(null);
      }
    }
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
        method: 'DELETE'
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
          body: JSON.stringify({}) // Empty test params for now
        });
        
        if (!response.ok) {
          throw new Error(`HTTP error! status: ${response.status}`);
        }
        
        const result = await response.json();
        console.log('🧪 [CUSTOM-TOOL] Test result:', result);
        alert(`Test completed:\n${result.result}`);
      } else {
        // For builtin tools, show a message about testing in agent configuration
        alert(`To test this builtin tool, configure it in an agent and test it within a chat conversation.`);
      }
    } catch (error) {
      console.error('Failed to test tool:', error);
      alert('Failed to test tool');
    }
  };
  
  // Helper functions for tool display
  const getToolIcon = (tool: AllTool) => {
    if (tool.isCustom) {
      return tool.type === 'web_automation' ? <Globe className="w-5 h-5 text-green-600" /> : <Code className="w-5 h-5 text-blue-600" />;
    }
    if (tool.providerId?.includes('google')) return <Globe className="w-5 h-5 text-blue-600" />;
    if (tool.providerId?.includes('browser') || tool.providerId?.includes('playwright')) return <Globe className="w-5 h-5 text-orange-600" />;
    if (tool.category === 'system') return <Shield className="w-5 h-5 text-purple-600" />;
    if (tool.category === 'agent-builder') return <Zap className="w-5 h-5 text-yellow-600" />;
    return <Zap className="w-5 h-5 text-gray-600" />;
  };
  
  const getProviderName = (tool: AllTool) => {
    if (tool.isCustom) return 'Custom Tool';
    if (tool.providerId?.includes('google')) return 'Google Workspace';
    if (tool.providerId?.includes('browser') || tool.providerId?.includes('playwright')) return 'Browser Automation';
    if (tool.category === 'system') return 'System Tools';
    if (tool.category === 'agent-builder') return 'Agent Builder';
    return 'Built-in Tool';
  };

  return (
    <div className="h-full flex min-h-0">
      {/* Tool Categories Sidebar */}
      <div className={"pt-8 w-72 border-r border-primary-200/30 dark:border-primary-700/30 p-4 glass-light transition-all duration-300 h-full flex flex-col min-h-0"}>
        <div className="flex items-center mb-4">
          <div className="text-sm font-medium bg-gradient-to-r from-primary-500 via-cyan-500 to-blue-500 bg-clip-text text-transparent">
            Tools
          </div>
          <GradientButton onClick={() => setShowCreateModal(true)} variant="subtle" className="ml-auto">
            <PlusIcon size={16} /> Create
          </GradientButton>
        </div>
        
        <div className="space-y-4 overflow-y-auto flex-1 min-h-0 pr-1">
          {(loading || builtinLoading) ? (
            <div className="text-sm text-warm-600 dark:text-dark-surface-600">Loading tools...</div>
          ) : (error || builtinError) ? (
            <div className="text-center">
              <div className="text-red-600 text-sm mb-2">{error || builtinError?.message}</div>
              <button
                onClick={loadAllTools}
                className="text-xs px-2 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded transition-colors"
              >
                Retry
              </button>
            </div>
          ) : toolCategories.length === 0 ? (
            <div className="text-center py-8">
              <div className="text-warm-600 dark:text-dark-surface-600 text-sm mb-2">
                No custom tools yet
              </div>
              <div className="text-xs text-warm-500 dark:text-dark-surface-500 mb-4">
                Use the create_tool MCP command in Claude Desktop to generate custom tools
              </div>
              <GradientButton onClick={() => setShowCreateModal(true)} variant="subtle" size="sm">
                <Plus size={14} /> Create First Tool
              </GradientButton>
            </div>
          ) : (
            toolCategories.map(category => (
              <ToolCategoryDropdown
                key={category.name}
                category={category}
                isSelected={selectedCategory === category.name}
                isExpanded={selectedCategory === category.name}
                selectedTool={selectedTool}
                onCategoryClick={handleCategorySelect}
                onToolSelect={handleToolSelect}
                getToolIcon={getToolIcon}
                getProviderName={getProviderName}
              />
            ))
          )}
        </div>
      </div>

      {/* Tool Detail View */}
      <div className="flex-1 flex flex-col min-h-0">
        {selectedTool ? (
          <>
            {/* Tool Header */}
            <div className="flex items-center justify-between px-4 pt-4 pb-2 bg-white dark:bg-dark-surface-100">
              <div className="flex items-center gap-4 flex-1 min-w-0">
                <h1 className="text-lg font-semibold text-warm-900 dark:text-dark-bg-800 truncate">
                  {selectedTool.name}
                </h1>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => handleTestTool(selectedTool.id)}
                  className="flex items-center gap-2 px-3 py-2 bg-green-100 dark:bg-green-900/20 hover:bg-green-200 dark:hover:bg-green-900/30 text-green-700 dark:text-green-400 rounded-lg transition-colors"
                  title={selectedTool.isCustom ? "Test tool" : "Test in agent"}
                >
                  <Play size={16} />
                  {selectedTool.isCustom ? 'Test' : 'Configure'}
                </button>
                {selectedTool.isCustom && (
                  <button
                    onClick={() => handleDeleteTool(selectedTool.id)}
                    className="flex items-center gap-2 px-3 py-2 bg-red-100 dark:bg-red-900/20 hover:bg-red-200 dark:hover:bg-red-900/30 text-red-700 dark:text-red-400 rounded-lg transition-colors"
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

            {/* Tool Details Content */}
            <div className="flex-1 p-8 overflow-y-auto">
              <div className="max-w-4xl space-y-6">
                {/* Tool Info */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="space-y-4">
                    <div>
                      <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-1">
                        Description
                      </h3>
                      <p className="text-sm text-neutral-600 dark:text-neutral-400">
                        {selectedTool.description}
                      </p>
                    </div>
                    
                    <div className="flex gap-4">
                      {selectedTool.isCustom && selectedTool.type && (
                        <div>
                          <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-1">
                            Type
                          </h3>
                          <span className="text-xs px-2 py-1 bg-blue-100 dark:bg-blue-900/20 text-blue-700 dark:text-blue-400 rounded capitalize">
                            {selectedTool.type === 'web_automation' ? 'Web Automation' : selectedTool.type}
                          </span>
                        </div>
                      )}
                      
                      <div>
                        <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-1">
                          Category
                        </h3>
                        <span className="text-xs px-2 py-1 bg-purple-100 dark:bg-purple-900/20 text-purple-700 dark:text-purple-400 rounded">
                          {selectedTool.category}
                        </span>
                      </div>
                      
                      <div>
                        <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-1">
                          Provider
                        </h3>
                        <span className="text-xs px-2 py-1 bg-green-100 dark:bg-green-900/20 text-green-700 dark:text-green-400 rounded">
                          {getProviderName(selectedTool)}
                        </span>
                      </div>
                    </div>
                  </div>
                  
                  <div className="space-y-4">
                    {selectedTool.isCustom && selectedTool.metadata?.createdAt && (
                      <div>
                        <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-1">
                          Created
                        </h3>
                        <p className="text-sm text-neutral-600 dark:text-neutral-400">
                          {new Date(selectedTool.metadata.createdAt).toLocaleDateString()}
                        </p>
                      </div>
                    )}
                    
                    {selectedTool.requiresAuth && (
                      <div>
                        <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-1">
                          Authentication
                        </h3>
                        <span className="text-xs px-2 py-1 bg-orange-100 dark:bg-orange-900/20 text-orange-700 dark:text-orange-400 rounded">
                          Required
                        </span>
                      </div>
                    )}
                    
                    {selectedTool.isCustom && selectedTool.metadata?.language && (
                      <div>
                        <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-1">
                          Language
                        </h3>
                        <span className="text-xs px-2 py-1 bg-gray-100 dark:bg-gray-900/20 text-gray-700 dark:text-gray-400 rounded">
                          {selectedTool.metadata.language}
                        </span>
                      </div>
                    )}
                    
                    {selectedTool.isCustom && selectedTool.metadata?.maxTimeout && (
                      <div>
                        <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-1">
                          Timeout
                        </h3>
                        <p className="text-sm text-neutral-600 dark:text-neutral-400">
                          {selectedTool.metadata.maxTimeout}ms
                        </p>
                      </div>
                    )}
                  </div>
                </div>

                {/* Input Schema */}
                {selectedTool.inputSchema && (
                  <div>
                    <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-3">
                      Input Parameters
                    </h3>
                    <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-4 overflow-x-auto">
                      <pre className="text-sm text-blue-800 dark:text-blue-200 whitespace-pre-wrap">
                        {JSON.stringify(selectedTool.inputSchema, null, 2)}
                      </pre>
                    </div>
                  </div>
                )}
                
                {/* Output Schema */}
                {selectedTool.outputSchema && (
                  <div>
                    <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-3">
                      Output Structure
                    </h3>
                    <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg p-4 overflow-x-auto">
                      <pre className="text-sm text-green-800 dark:text-green-200 whitespace-pre-wrap">
                        {JSON.stringify(selectedTool.outputSchema, null, 2)}
                      </pre>
                    </div>
                  </div>
                )}

                {/* Tool Code - Only for custom tools */}
                {selectedTool.isCustom && selectedTool.toolCode && (
                  <div>
                    <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-3">
                      Tool Code
                    </h3>
                    <div className="bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-lg p-4 overflow-x-auto">
                      <pre className="text-sm text-gray-800 dark:text-gray-200 whitespace-pre-wrap">
                        {selectedTool.toolCode}
                      </pre>
                    </div>
                  </div>
                )}

                {/* Integration Instructions - Only for custom tools */}
                {selectedTool.isCustom && selectedTool.integrationInstructions && (
                  <div>
                    <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-3">
                      Integration Instructions
                    </h3>
                    <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-4">
                      <p className="text-sm text-blue-800 dark:text-blue-200 whitespace-pre-wrap">
                        {selectedTool.integrationInstructions}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </>
        ) : (
          <div className="flex-1 flex items-center justify-center">
            <div className="text-center">
              <div className="text-warm-600 dark:text-dark-surface-600 mb-2">
                Select a tool to view details
              </div>
              <div className="text-sm text-warm-500 dark:text-dark-surface-500">
                {toolCategories.length === 0 
                  ? 'No tools available - check your integrations'
                  : 'Choose a category and tool from the sidebar'
                }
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
                <div className="text-base font-semibold text-warm-900 dark:text-dark-bg-800">Create Tool</div>
                <button onClick={() => setShowCreateModal(false)} className="p-1 rounded hover:bg-warm-200/60 dark:hover:bg-dark-surface-300/60" aria-label="Close">
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
                    <path d="M12 4L4 12M4 4l8 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              </div>
              <div className="p-6 space-y-4">
                <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-4">
                  <h3 className="text-sm font-semibold text-blue-900 dark:text-blue-200 mb-2">
                    Use Claude Desktop MCP Command
                  </h3>
                  <p className="text-sm text-blue-800 dark:text-blue-300 mb-3">
                    The recommended way to create custom tools is using the <code className="bg-blue-200 dark:bg-blue-800 px-1 rounded">create_tool</code> MCP command in Claude Desktop.
                  </p>
                  <p className="text-xs text-blue-700 dark:text-blue-400">
                    Simply describe the tool you want to create and Claude will generate the code, test cases, and integration instructions for you.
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