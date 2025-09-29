
import React, { useState } from 'react';
import { Edit, Eye } from 'lucide-react';

import { SchemaEditor } from '../schema/SchemaEditor';
import type { ToolListItem, ToolFormState } from '../types';

interface InputParametersTabProps {
  tool: ToolListItem;
  formState?: ToolFormState | null;
  onFormChange?: (field: keyof ToolFormState, value: string) => void;
}

export function InputParametersTab({ tool, formState, onFormChange }: InputParametersTabProps) {
  const [viewMode, setViewMode] = useState<'view' | 'edit'>('view');
  const isCustomTool = tool.isCustom && formState && onFormChange;

  // If not a custom tool, just show the view mode
  if (!isCustomTool) {
    return (
      <div className="bg-neutral-100 dark:bg-neutral-800 min-h-full">
        <div className="max-w-4xl mx-auto py-8 px-8 space-y-6">
          {tool.inputSchema ? (
            <div className="space-y-4">
              {/* Properties Details */}
              {tool.inputSchema.properties && (
                <div>
                  <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-3">
                    Properties
                  </h4>
                  <div className="space-y-3">
                    {Object.entries(tool.inputSchema.properties).map(
                      ([key, value]: [string, any]) => (
                        <div
                          key={`input-param-${key}`}
                          className="border border-neutral-200 dark:border-neutral-700 rounded-lg p-4 bg-white dark:bg-neutral-800/50"
                        >
                          <div className="flex items-start justify-between mb-2">
                            <div className="flex items-center gap-2">
                              <code className="text-sm font-mono bg-neutral-100 dark:bg-neutral-700 px-2 py-1 rounded">
                                {key}
                              </code>
                              {tool.inputSchema.required?.includes(key) && (
                                <span className="text-xs px-2 py-1 bg-red-100 dark:bg-red-900/20 text-red-700 dark:text-red-400 rounded">
                                  Required
                                </span>
                              )}
                            </div>
                            {value.type && (
                              <span className="text-xs px-2 py-1 bg-purple-100 dark:bg-purple-900/20 text-purple-700 dark:text-purple-400 rounded">
                                {value.type}
                              </span>
                            )}
                          </div>
                          {value.description && (
                            <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-2">
                              {value.description}
                            </p>
                          )}
                          {value.enum && (
                            <div className="text-xs text-neutral-500 dark:text-neutral-400">
                              <span className="font-medium">Allowed values:</span>{' '}
                              {value.enum.join(', ')}
                            </div>
                          )}
                          {value.default !== undefined && (
                            <div className="text-xs text-neutral-500 dark:text-neutral-400">
                              <span className="font-medium">Default:</span>{' '}
                              {JSON.stringify(value.default)}
                            </div>
                          )}
                        </div>
                      )
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="text-center py-12">
              <div className="text-neutral-500 dark:text-neutral-400 mb-2">
                No input schema available
              </div>
              <div className="text-sm text-neutral-400 dark:text-neutral-500">
                This tool may not require any input parameters or the schema is not defined.
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // For custom tools, show view/edit toggle and appropriate content
  return (
    <div className="bg-neutral-100 dark:bg-neutral-800 min-h-full">
      <div className="max-w-4xl mx-auto py-8 px-8 space-y-6">
        {/* View/Edit Toggle */}
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
              Input Schema
            </h3>
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              {viewMode === 'view' ? 'View input parameters structure' : 'Edit input schema JSON'}
            </p>
          </div>
          <div className="flex bg-neutral-200 dark:bg-neutral-700 rounded-lg p-1">
            <button
              onClick={() => setViewMode('view')}
              className={`px-3 py-1 text-sm rounded-md transition-colors flex items-center gap-2 ${
                viewMode === 'view'
                  ? 'bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 shadow-sm'
                  : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100'
              }`}
            >
              <Eye size={14} />
              View
            </button>
            <button
              onClick={() => setViewMode('edit')}
              className={`px-3 py-1 text-sm rounded-md transition-colors flex items-center gap-2 ${
                viewMode === 'edit'
                  ? 'bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 shadow-sm'
                  : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100'
              }`}
            >
              <Edit size={14} />
              Edit
            </button>
          </div>
        </div>

        {viewMode === 'edit' ? (
          <SchemaEditor
            value={formState.inputSchemaText}
            onChange={(value) => onFormChange('inputSchemaText', value)}
            title="Input Schema Editor"
            description="Define the input parameters that this tool accepts. Users will provide these parameters when executing the tool."
            placeholder={`{
  "type": "object",
  "properties": {
    "url": {
      "type": "string",
      "description": "The URL to process",
      "format": "uri"
    },
    "options": {
      "type": "object",
      "properties": {
        "timeout": {
          "type": "number",
          "description": "Request timeout in seconds",
          "default": 30
        }
      }
    }
  },
  "required": ["url"]
}`}
          />
        ) : (
          // View mode - show parsed schema
          tool.inputSchema ? (
            <div className="space-y-4">
              {/* Properties Details */}
              {tool.inputSchema.properties && (
                <div>
                  <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-3">
                    Properties
                  </h4>
                  <div className="space-y-3">
                    {Object.entries(tool.inputSchema.properties).map(
                      ([key, value]: [string, any]) => (
                        <div
                          key={`input-param-${key}`}
                          className="border border-neutral-200 dark:border-neutral-700 rounded-lg p-4 bg-white dark:bg-neutral-800/50"
                        >
                          <div className="flex items-start justify-between mb-2">
                            <div className="flex items-center gap-2">
                              <code className="text-sm font-mono bg-neutral-100 dark:bg-neutral-700 px-2 py-1 rounded">
                                {key}
                              </code>
                              {tool.inputSchema.required?.includes(key) && (
                                <span className="text-xs px-2 py-1 bg-red-100 dark:bg-red-900/20 text-red-700 dark:text-red-400 rounded">
                                  Required
                                </span>
                              )}
                            </div>
                            {value.type && (
                              <span className="text-xs px-2 py-1 bg-purple-100 dark:bg-purple-900/20 text-purple-700 dark:text-purple-400 rounded">
                                {value.type}
                              </span>
                            )}
                          </div>
                          {value.description && (
                            <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-2">
                              {value.description}
                            </p>
                          )}
                          {value.enum && (
                            <div className="text-xs text-neutral-500 dark:text-neutral-400">
                              <span className="font-medium">Allowed values:</span>{' '}
                              {value.enum.join(', ')}
                            </div>
                          )}
                          {value.default !== undefined && (
                            <div className="text-xs text-neutral-500 dark:text-neutral-400">
                              <span className="font-medium">Default:</span>{' '}
                              {JSON.stringify(value.default)}
                            </div>
                          )}
                        </div>
                      )
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="text-center py-12">
              <div className="text-neutral-500 dark:text-neutral-400 mb-2">
                No input schema defined
              </div>
              <div className="text-sm text-neutral-400 dark:text-neutral-500">
                Switch to edit mode to define input parameters for this tool.
              </div>
            </div>
          )
        )}
      </div>
    </div>
  );
}
