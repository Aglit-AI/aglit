import React, { useState } from 'react';

import {
  Calendar,
  Code,
  Database,
  FileText,
  Github,
  Globe,
  MessageSquare,
  Plus,
  Search,
  Zap,
} from 'lucide-react';

import { IntegrationCard } from './IntegrationCard';
import { ToolCard } from './ui';

// Mock integration data - in a real app this would come from a service
const AVAILABLE_INTEGRATIONS = [
  {
    id: 'github',
    name: 'GitHub',
    description: 'Access repositories, issues, pull requests, and manage your GitHub workflow',
    icon: <Github className="w-8 h-8 text-gray-900" />,
    status: 'available' as const,
    category: 'development',
  },
  {
    id: 'slack',
    name: 'Slack',
    description: 'Send messages, read channels, and manage your Slack workspace',
    icon: <MessageSquare className="w-8 h-8 text-purple-600" />,
    status: 'connected' as const,
    toolCount: 8,
    lastConnected: 'Connected 2 days ago',
    category: 'communication',
  },
  {
    id: 'notion',
    name: 'Notion',
    description: 'Create pages, update databases, and manage your Notion workspace',
    icon: <FileText className="w-8 h-8 text-black" />,
    status: 'available' as const,
    category: 'productivity',
  },
  {
    id: 'linear',
    name: 'Linear',
    description: 'Manage issues, projects, and track development progress',
    icon: <Zap className="w-8 h-8 text-blue-600" />,
    status: 'error' as const,
    category: 'development',
  },
  {
    id: 'custom-api',
    name: 'Custom API',
    description: 'Connect to any REST API endpoint with custom authentication',
    icon: <Globe className="w-8 h-8 text-green-600" />,
    status: 'connected' as const,
    toolCount: 3,
    lastConnected: 'Connected 1 week ago',
    category: 'custom',
  },
];

const CATEGORIES = [
  { id: 'all', name: 'All Sources' },
  { id: 'development', name: 'Development' },
  { id: 'communication', name: 'Communication' },
  { id: 'productivity', name: 'Productivity' },
  { id: 'custom', name: 'Custom' },
];

export function ToolSources() {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [showAddCustom, setShowAddCustom] = useState(false);

  const filteredIntegrations = AVAILABLE_INTEGRATIONS.filter(integration => {
    const matchesSearch =
      !searchQuery ||
      integration.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      integration.description.toLowerCase().includes(searchQuery.toLowerCase());

    const matchesCategory = selectedCategory === 'all' || integration.category === selectedCategory;

    return matchesSearch && matchesCategory;
  });

  const connectedCount = AVAILABLE_INTEGRATIONS.filter(i => i.status === 'connected').length;
  const totalToolCount = AVAILABLE_INTEGRATIONS.filter(i => i.status === 'connected').reduce(
    (sum, i) => sum + (i.toolCount || 0),
    0
  );

  const handleConnect = (integrationId: string) => {
    console.log('Connecting to:', integrationId);
    // In a real app, this would trigger the OAuth flow or connection setup
  };

  const handleConfigure = (integrationId: string) => {
    console.log('Configuring:', integrationId);
    // Open configuration modal
  };

  const handleDisconnect = (integrationId: string) => {
    console.log('Disconnecting:', integrationId);
    // Confirm and disconnect
  };

  return (
    <div className="flex-1 p-8">
      {/* Header */}
      <div className="mb-6">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="text-lg font-semibold text-warm-900 dark:text-dark-bg-800">
              Tool Sources
            </h3>
            <p className="text-sm text-warm-600 dark:text-dark-surface-600">
              {connectedCount} connected • {totalToolCount} tools available
            </p>
          </div>

          <button
            onClick={() => setShowAddCustom(true)}
            className="inline-flex items-center space-x-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>Add Custom Source</span>
          </button>
        </div>

        {/* Search and filters */}
        <div className="flex gap-4 mb-6">
          <div className="flex-1 relative">
            <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-warm-400 dark:text-dark-surface-500 w-4 h-4" />
            <input
              type="text"
              placeholder="Search integrations..."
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
            {CATEGORIES.map(category => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Integration Grid */}
      {filteredIntegrations.length === 0 ? (
        <div className="text-center py-16">
          <div className="text-warm-600 dark:text-dark-surface-600 mb-2">No integrations found</div>
          <div className="text-sm text-warm-500 dark:text-dark-surface-500">
            Try adjusting your search or add a custom source
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredIntegrations.map(integration => (
            <IntegrationCard
              key={integration.id}
              integration={integration}
              onConnect={handleConnect}
              onConfigure={handleConfigure}
              onDisconnect={handleDisconnect}
            />
          ))}
        </div>
      )}

      {/* Add Custom Source Modal */}
      {showAddCustom && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-dark-surface-200 rounded-xl shadow-xl w-96 max-w-[90vw]">
            <div className="p-6">
              <h3 className="text-lg font-semibold text-warm-900 dark:text-dark-bg-800 mb-4">
                Add Custom Integration
              </h3>

              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-warm-700 dark:text-dark-surface-700 mb-2">
                    Integration Name
                  </label>
                  <input
                    type="text"
                    placeholder="My API Service"
                    className="w-full px-3 py-2 border border-warm-300 dark:border-dark-surface-400 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors bg-white dark:bg-dark-surface-50 text-warm-900 dark:text-dark-bg-800"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-warm-700 dark:text-dark-surface-700 mb-2">
                    API Endpoint URL
                  </label>
                  <input
                    type="url"
                    placeholder="https://api.example.com"
                    className="w-full px-3 py-2 border border-warm-300 dark:border-dark-surface-400 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors bg-white dark:bg-dark-surface-50 text-warm-900 dark:text-dark-bg-800"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-warm-700 dark:text-dark-surface-700 mb-2">
                    Authentication Type
                  </label>
                  <select className="w-full px-3 py-2 border border-warm-300 dark:border-dark-surface-400 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-colors bg-white dark:bg-dark-surface-50 text-warm-900 dark:text-dark-bg-800">
                    <option value="api-key">API Key</option>
                    <option value="bearer">Bearer Token</option>
                    <option value="oauth">OAuth 2.0</option>
                    <option value="none">None</option>
                  </select>
                </div>
              </div>

              <div className="flex justify-end space-x-3 mt-6">
                <button
                  onClick={() => setShowAddCustom(false)}
                  className="px-4 py-2 text-warm-700 dark:text-dark-surface-700 hover:text-warm-900 dark:hover:text-dark-bg-800 transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={() => {
                    setShowAddCustom(false);
                    // Handle add custom integration
                  }}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors"
                >
                  Add Integration
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
