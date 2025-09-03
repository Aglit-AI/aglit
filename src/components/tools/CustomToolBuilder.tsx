import React, { useState } from 'react';

import { Code, Download, Edit, Globe, Play, Plus, Settings, Trash2, Upload } from 'lucide-react';

import { ToolCard } from './ui';

interface CustomTool {
  id: string;
  name: string;
  description: string;
  type: 'code' | 'browser';
  createdAt: string;
  lastModified: string;
  isPublic: boolean;
}

// Mock custom tools data
const MOCK_CUSTOM_TOOLS: CustomTool[] = [
  {
    id: 'api-health-check',
    name: 'API Health Check',
    description: 'Monitor API endpoints and get status reports',
    type: 'code',
    createdAt: '2024-01-15',
    lastModified: '2024-01-20',
    isPublic: false,
  },
  {
    id: 'form-filler',
    name: 'Form Auto-filler',
    description: 'Automatically fill web forms with predefined data',
    type: 'browser',
    createdAt: '2024-01-10',
    lastModified: '2024-01-18',
    isPublic: true,
  },
  {
    id: 'data-scraper',
    name: 'Product Price Scraper',
    description: 'Extract product prices from e-commerce websites',
    type: 'browser',
    createdAt: '2024-01-08',
    lastModified: '2024-01-16',
    isPublic: false,
  },
];

const TOOL_TEMPLATES = [
  {
    id: 'api-client',
    name: 'REST API Client',
    description: 'Make HTTP requests to any REST API',
    type: 'code' as const,
    icon: <Code className="w-8 h-8 text-blue-600" />,
  },
  {
    id: 'web-scraper',
    name: 'Web Scraper',
    description: 'Extract data from web pages',
    type: 'browser' as const,
    icon: <Globe className="w-8 h-8 text-green-600" />,
  },
  {
    id: 'form-automation',
    name: 'Form Automation',
    description: 'Automate web form interactions',
    type: 'browser' as const,
    icon: <Globe className="w-8 h-8 text-purple-600" />,
  },
  {
    id: 'data-processor',
    name: 'Data Processor',
    description: 'Process and transform data',
    type: 'code' as const,
    icon: <Code className="w-8 h-8 text-orange-600" />,
  },
];

export function CustomToolBuilder() {
  const [activeTab, setActiveTab] = useState<'tools' | 'templates'>('tools');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [selectedTemplate, setSelectedTemplate] = useState<string | null>(null);

  const handleCreateTool = (templateId?: string) => {
    console.log('Creating tool from template:', templateId);
    setShowCreateModal(true);
    if (templateId) {
      setSelectedTemplate(templateId);
    }
  };

  const handleEditTool = (toolId: string) => {
    console.log('Editing tool:', toolId);
    // Open tool editor
  };

  const handleDeleteTool = (toolId: string) => {
    console.log('Deleting tool:', toolId);
    // Confirm and delete
  };

  const handleTestTool = (toolId: string) => {
    console.log('Testing tool:', toolId);
    // Open test modal
  };

  return (
    <div className="flex-1 p-8">
      {/* Header */}
      <div className="mb-6">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="text-lg font-semibold text-warm-900 dark:text-dark-bg-800">
              Custom Tools
            </h3>
            <p className="text-sm text-warm-600 dark:text-dark-surface-600">
              Create and manage your custom automation tools
            </p>
          </div>

          <div className="flex space-x-3">
            <button className="inline-flex items-center space-x-2 px-4 py-2 bg-warm-100 dark:bg-dark-surface-200 hover:bg-warm-200 dark:hover:bg-dark-surface-300 text-warm-700 dark:text-dark-surface-700 rounded-lg transition-colors">
              <Upload className="w-4 h-4" />
              <span>Import</span>
            </button>
            <button
              onClick={() => handleCreateTool()}
              className="inline-flex items-center space-x-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors"
            >
              <Plus className="w-4 h-4" />
              <span>Create Tool</span>
            </button>
          </div>
        </div>

        {/* Tab Navigation */}
        <div className="border-b border-warm-200 dark:border-dark-surface-400">
          <nav className="flex space-x-8">
            <button
              onClick={() => setActiveTab('tools')}
              className={`pb-2 border-b-2 font-medium text-sm transition-colors ${
                activeTab === 'tools'
                  ? 'border-yellow-500 text-yellow-600 dark:text-yellow-400'
                  : 'border-transparent text-warm-600 dark:text-dark-surface-600 hover:text-warm-900 dark:hover:text-dark-bg-800'
              }`}
            >
              My Tools ({MOCK_CUSTOM_TOOLS.length})
            </button>
            <button
              onClick={() => setActiveTab('templates')}
              className={`pb-2 border-b-2 font-medium text-sm transition-colors ${
                activeTab === 'templates'
                  ? 'border-yellow-500 text-yellow-600 dark:text-yellow-400'
                  : 'border-transparent text-warm-600 dark:text-dark-surface-600 hover:text-warm-900 dark:hover:text-dark-bg-800'
              }`}
            >
              Templates
            </button>
          </nav>
        </div>
      </div>

      {/* Tab Content */}
      {activeTab === 'tools' && (
        <div>
          {MOCK_CUSTOM_TOOLS.length === 0 ? (
            <div className="text-center py-16">
              <div className="text-warm-600 dark:text-dark-surface-600 mb-2">
                No custom tools yet
              </div>
              <div className="text-sm text-warm-500 dark:text-dark-surface-500 mb-4">
                Create your first tool to get started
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
              {MOCK_CUSTOM_TOOLS.map(tool => (
                <ToolCard key={tool.id} hoverable className="p-4">
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex items-center space-x-2">
                      {tool.type === 'code' ? (
                        <Code className="w-5 h-5 text-blue-600" />
                      ) : (
                        <Globe className="w-5 h-5 text-green-600" />
                      )}
                      <span className="text-xs px-2 py-1 bg-warm-100 dark:bg-dark-surface-200 text-warm-700 dark:text-dark-surface-700 rounded capitalize">
                        {tool.type}
                      </span>
                    </div>

                    {tool.isPublic && (
                      <span className="text-xs px-2 py-1 bg-green-100 dark:bg-green-900/20 text-green-700 dark:text-green-400 rounded">
                        Public
                      </span>
                    )}
                  </div>

                  <h4 className="text-sm font-medium text-warm-900 dark:text-dark-bg-800 mb-1">
                    {tool.name}
                  </h4>

                  <p className="text-xs text-warm-600 dark:text-dark-surface-600 line-clamp-2 mb-3">
                    {tool.description}
                  </p>

                  <div className="text-xs text-warm-500 dark:text-dark-surface-500 mb-3">
                    Modified {new Date(tool.lastModified).toLocaleDateString()}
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
      )}

      {activeTab === 'templates' && (
        <div>
          <div className="mb-4">
            <p className="text-sm text-warm-600 dark:text-dark-surface-600">
              Start with a template to quickly create common automation tools
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {TOOL_TEMPLATES.map(template => (
              <ToolCard key={template.id} hoverable className="p-4">
                <div className="flex items-start space-x-3 mb-3">
                  <div className="flex-shrink-0">{template.icon}</div>

                  <div className="flex-1 min-w-0">
                    <h4 className="text-sm font-medium text-warm-900 dark:text-dark-bg-800 mb-1">
                      {template.name}
                    </h4>
                    <p className="text-xs text-warm-600 dark:text-dark-surface-600 line-clamp-2">
                      {template.description}
                    </p>
                  </div>
                </div>

                <div className="flex justify-between items-center">
                  <span className="text-xs px-2 py-1 bg-warm-100 dark:bg-dark-surface-200 text-warm-700 dark:text-dark-surface-700 rounded capitalize">
                    {template.type}
                  </span>

                  <button
                    onClick={() => handleCreateTool(template.id)}
                    className="inline-flex items-center space-x-1 px-3 py-1.5 text-xs bg-blue-600 hover:bg-blue-700 text-white rounded-md transition-colors"
                  >
                    <Plus className="w-3 h-3" />
                    <span>Use Template</span>
                  </button>
                </div>
              </ToolCard>
            ))}
          </div>
        </div>
      )}

      {/* Create Tool Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-dark-surface-200 rounded-xl shadow-xl w-[600px] max-w-[90vw] max-h-[90vh] overflow-y-auto">
            <div className="p-6">
              <h3 className="text-lg font-semibold text-warm-900 dark:text-dark-bg-800 mb-4">
                Create Custom Tool
              </h3>

              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-warm-700 dark:text-dark-surface-700 mb-2">
                    Tool Name
                  </label>
                  <input
                    type="text"
                    placeholder="My Custom Tool"
                    className="w-full px-3 py-2 border border-warm-300 dark:border-dark-surface-400 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors bg-white dark:bg-dark-surface-50 text-warm-900 dark:text-dark-bg-800"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-warm-700 dark:text-dark-surface-700 mb-2">
                    Description
                  </label>
                  <textarea
                    placeholder="Describe what this tool does..."
                    rows={3}
                    className="w-full px-3 py-2 border border-warm-300 dark:border-dark-surface-400 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors bg-white dark:bg-dark-surface-50 text-warm-900 dark:text-dark-bg-800"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-warm-700 dark:text-dark-surface-700 mb-2">
                    Tool Type
                  </label>
                  <select className="w-full px-3 py-2 border border-warm-300 dark:border-dark-surface-400 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors bg-white dark:bg-dark-surface-50 text-warm-900 dark:text-dark-bg-800">
                    <option value="code">Code Tool (API, Scripts, Data Processing)</option>
                    <option value="browser">Browser Tool (Web Automation, Scraping)</option>
                  </select>
                </div>
              </div>

              <div className="flex justify-end space-x-3 mt-6">
                <button
                  onClick={() => {
                    setShowCreateModal(false);
                    setSelectedTemplate(null);
                  }}
                  className="px-4 py-2 text-warm-700 dark:text-dark-surface-700 hover:text-warm-900 dark:hover:text-dark-bg-800 transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={() => {
                    setShowCreateModal(false);
                    setSelectedTemplate(null);
                    // Handle create tool
                  }}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors"
                >
                  Create Tool
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
