import React from 'react';

import { Play } from 'lucide-react';

import type { ToolListItem } from '../types';

interface DescriptionTabProps {
  tool: ToolListItem;
  getToolIcon: (tool: ToolListItem) => React.ReactNode;
  getProviderName: (tool: ToolListItem) => string;
  onTestTool: (toolId: string) => void;
  onDeleteTool: (toolId: string) => void;
}

export function DescriptionTab({
  tool,
  getToolIcon,
  getProviderName,
  onTestTool,
  onDeleteTool,
}: DescriptionTabProps) {
  const securityNotes =
    typeof tool.security === 'string'
      ? tool.security
      : tool.security
        ? JSON.stringify(tool.security, null, 2)
        : null;

  return (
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
                {tool.description || 'No description available'}
              </p>
            </div>

            <div className="flex gap-4">
              {tool.isCustom && tool.type && (
                <div>
                  <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-1">
                    Type
                  </h3>
                  <span className="text-xs px-2 py-1 bg-blue-100 dark:bg-blue-900/20 text-blue-700 dark:text-blue-400 rounded capitalize">
                    {tool.type === 'browser' ? 'Browser Automation' : 'Code'}
                  </span>
                </div>
              )}

              <div>
                <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-1">
                  Category
                </h3>
                <span className="text-xs px-2 py-1 bg-purple-100 dark:bg-purple-900/20 text-purple-700 dark:text-purple-400 rounded">
                  {tool.categories?.[0] || 'Uncategorized'}
                </span>
              </div>

              <div>
                <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-1">
                  Provider
                </h3>
                <div className="flex items-center gap-2">
                  {getToolIcon(tool)}
                  <span className="text-xs px-2 py-1 bg-green-100 dark:bg-green-900/20 text-green-700 dark:text-green-400 rounded">
                    {getProviderName(tool)}
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div className="space-y-4">
            {tool.isCustom && tool.metadata?.createdAt && (
              <div>
                <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-1">
                  Created
                </h3>
                <p className="text-sm text-neutral-600 dark:text-neutral-400">
                  {new Date(tool.metadata.createdAt).toLocaleDateString()}
                </p>
              </div>
            )}

            {tool.requiresAuth && (
              <div>
                <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-1">
                  Authentication
                </h3>
                <span className="text-xs px-2 py-1 bg-orange-100 dark:bg-orange-900/20 text-orange-700 dark:text-orange-400 rounded">
                  Required
                </span>
              </div>
            )}

            {tool.isCustom && tool.metadata?.language && (
              <div>
                <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-1">
                  Language
                </h3>
                <span className="text-xs px-2 py-1 bg-gray-100 dark:bg-gray-900/20 text-gray-700 dark:text-gray-400 rounded">
                  {tool.metadata.language}
                </span>
              </div>
            )}

            {tool.isCustom && tool.metadata?.maxTimeout && (
              <div>
                <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-1">
                  Timeout
                </h3>
                <p className="text-sm text-neutral-600 dark:text-neutral-400">
                  {tool.metadata.maxTimeout}ms
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-4 pt-4 border-t border-neutral-200 dark:border-neutral-700">
          <button
            onClick={() => onTestTool(tool.id)}
            className="flex items-center gap-2 px-4 py-2 bg-green-100 dark:bg-green-900/20 hover:bg-green-200 dark:hover:bg-green-900/30 text-green-700 dark:text-green-400 rounded-lg transition-colors"
            title={tool.isCustom ? 'Test tool' : 'Test in agent'}
          >
            <Play size={16} />
            {tool.isCustom ? 'Test Tool' : 'Configure in Agent'}
          </button>

          {tool.isCustom && (
            <button
              onClick={() => onDeleteTool(tool.id)}
              className="flex items-center gap-2 px-4 py-2 bg-red-100 dark:bg-red-900/20 hover:bg-red-200 dark:hover:bg-red-900/30 text-red-700 dark:text-red-400 rounded-lg transition-colors"
              title="Delete tool"
            >
              Delete Tool
            </button>
          )}
        </div>

        {/* Integration Instructions - Only for custom tools */}
        {tool.integrationInstructions && (
          <div>
            <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-3">
              Integration Instructions
            </h3>
            <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-4">
              <p className="text-sm text-blue-800 dark:text-blue-200 whitespace-pre-wrap">
                {tool.integrationInstructions}
              </p>
            </div>
          </div>
        )}

        {securityNotes && (
          <div>
            <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-3">
              Security Considerations
            </h3>
            <div className="bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 rounded-lg p-4">
              <p className="text-sm text-emerald-800 dark:text-emerald-200 whitespace-pre-wrap">
                {securityNotes}
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
