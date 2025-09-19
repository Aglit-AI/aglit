import React, { useState, useEffect } from 'react';

import { Code, Download, Edit, Globe, Play, Plus, Settings, Trash2, Upload } from 'lucide-react';

import api from '../../services/api';
import { getApiUrl } from '../../config/api';
import { ToolCard } from './ui';
import type { CustomToolType } from './types';

interface CustomTool {
  id: string;
  name: string;
  description: string;
  type: CustomToolType;
  category: string;
  toolCode: string;
  codeFilePath?: string;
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

// Templates removed - tools are now created via create_tool MCP command

export function CustomToolBuilder() {
  // Removed templates and create modal - tools created via create_tool MCP command only
  const [customTools, setCustomTools] = useState<CustomTool[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Load custom tools on component mount
  useEffect(() => {
    loadCustomTools();
  }, []);

  const loadCustomTools = async () => {
    try {
      setLoading(true);
      setError(null);
      // Call the new custom tools API endpoint
      const response = await fetch(getApiUrl('/user/tools/custom'));
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      const data = await response.json();
      setCustomTools(data.tools || []);
      console.log('📦 [CUSTOM-TOOLS] Loaded tools:', data.tools?.length || 0);
    } catch (error) {
      console.error('Failed to load custom tools:', error);
      setError('Failed to load custom tools');
      setCustomTools([]);
    } finally {
      setLoading(false);
    }
  };

  // handleCreateTool removed - use create_tool MCP command instead

  const handleEditTool = (toolId: string) => {
    console.log('Editing tool:', toolId);
    // TODO: Open tool editor with code view
  };

  const handleDeleteTool = async (toolId: string) => {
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
      await loadCustomTools();
      console.log('🗑️ [CUSTOM-TOOLS] Deleted tool:', toolId);
    } catch (error) {
      console.error('Failed to delete custom tool:', error);
      alert('Failed to delete custom tool');
    }
  };

  const handleTestTool = async (toolId: string) => {
    try {
      const response = await fetch(getApiUrl(`/user/tools/custom/${toolId}/test`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}) // Empty test params for now
      });
      
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      
      const result = await response.json();
      console.log('🧪 [CUSTOM-TOOLS] Test result:', result);
      alert(`Test completed:\n${result.result}`);
    } catch (error) {
      console.error('Failed to test custom tool:', error);
      alert('Failed to test custom tool');
    }
  };

  return (
    <div className="flex-1 p-8">
      {/* Header */}
      <div className="mb-6">
        <div className="mb-4">
          <h3 className="text-lg font-semibold text-warm-900 dark:text-dark-bg-800">
            Custom Tools ({customTools.length})
          </h3>
          <p className="text-sm text-warm-600 dark:text-dark-surface-600">
            View and manage tools created via the create_tool MCP command in Claude Desktop
          </p>
        </div>

        {/* Tab navigation removed - single tools view only */}
      </div>

      {/* Tools Content */}
        <div>
          {loading ? (
            <div className="flex items-center justify-center py-16">
              <div className="text-warm-600 dark:text-dark-surface-600">Loading custom tools...</div>
            </div>
          ) : error ? (
            <div className="flex items-center justify-center py-16">
              <div className="text-center max-w-md">
                <div className="text-red-600 font-medium mb-2">Error loading tools</div>
                <div className="text-sm text-warm-500 mb-4">{error}</div>
                <button
                  onClick={loadCustomTools}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors"
                >
                  Retry
                </button>
              </div>
            </div>
          ) : customTools.length === 0 ? (
            <div className="text-center py-16">
              <div className="text-warm-600 dark:text-dark-surface-600 mb-2">
                No custom tools yet
              </div>
              <div className="text-sm text-warm-500 dark:text-dark-surface-500 mb-4">
                Use the create_tool MCP command in Claude Desktop to generate custom tools that will appear here
              </div>
              <button
                onClick={() => handleCreateTool()}
                className="inline-flex items-center space-x-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors"
              >
                <Plus className="w-4 h-4" />
                <span>Create First Tool</span>
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {customTools.map(tool => (
                <ToolCard key={tool.id} hoverable className="p-4">
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex items-center space-x-2">
                      {tool.type === 'code' ? (
                        <Code className="w-5 h-5 text-blue-600" />
                      ) : (
                        <Globe className="w-5 h-5 text-green-600" />
                      )}
                      <span className="text-xs px-2 py-1 bg-warm-100 dark:bg-dark-surface-200 text-warm-700 dark:text-dark-surface-700 rounded capitalize">
                        {tool.type === 'browser' ? 'web' : tool.type}
                      </span>
                    </div>

                    <span className="text-xs px-2 py-1 bg-purple-100 dark:bg-purple-900/20 text-purple-700 dark:text-purple-400 rounded">
                      {tool.category}
                    </span>
                  </div>

                  <h4 className="text-sm font-medium text-warm-900 dark:text-dark-bg-800 mb-1">
                    {tool.name}
                  </h4>

                  <p className="text-xs text-warm-600 dark:text-dark-surface-600 line-clamp-2 mb-3">
                    {tool.description}
                  </p>

                  <div className="text-xs text-warm-500 dark:text-dark-surface-500 mb-3">
                    Created {new Date(tool.metadata.createdAt).toLocaleDateString()}
                    {tool.metadata.maxTimeout && (
                      <span className="ml-2">• Timeout: {tool.metadata.maxTimeout}ms</span>
                    )}
                  </div>

                  <div className="flex justify-between items-center">
                    <div className="flex space-x-1">
                      <button
                        onClick={() => handleTestTool(tool.id)}
                        className="p-1 text-warm-500 hover:text-warm-700 dark:text-dark-surface-500 dark:hover:text-dark-surface-300 hover:bg-warm-100 dark:hover:bg-dark-surface-200 rounded transition-colors"
                        title="Test tool"
                      >
                        <Play className="w-3 h-3" />
                      </button>
                      <button
                        onClick={() => handleEditTool(tool.id)}
                        className="p-1 text-warm-500 hover:text-warm-700 dark:text-dark-surface-500 dark:hover:text-dark-surface-300 hover:bg-warm-100 dark:hover:bg-dark-surface-200 rounded transition-colors"
                        title="Edit tool"
                      >
                        <Edit className="w-3 h-3" />
                      </button>
                    </div>

                    <div className="flex space-x-1">
                      <button
                        className="p-1 text-warm-500 hover:text-warm-700 dark:text-dark-surface-500 dark:hover:text-dark-surface-300 hover:bg-warm-100 dark:hover:bg-dark-surface-200 rounded transition-colors"
                        title="Export tool"
                      >
                        <Download className="w-3 h-3" />
                      </button>
                      <button
                        onClick={() => handleDeleteTool(tool.id)}
                        className="p-1 text-warm-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 rounded transition-colors"
                        title="Delete tool"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                </ToolCard>
              ))}
            </div>
          )}
        </div>
    </div>
  );
}
