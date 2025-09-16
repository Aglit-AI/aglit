import React from 'react';

import { AllTool } from '../../../pages/ToolsPage';

interface InputParametersTabProps {
  tool: AllTool;
}

export function InputParametersTab({ tool }: InputParametersTabProps) {
  return (
    <div className="flex-1 p-8 overflow-y-auto">
      <div className="max-w-4xl space-y-6">
        <div>
          <h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100 mb-3">
            Input Parameters
          </h3>
          <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-4">
            This tool accepts the following input parameters:
          </p>
        </div>

        {tool.inputSchema ? (
          <div className="space-y-4">
            {/* Schema Overview */}
            <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-4">
              <h4 className="text-sm font-semibold text-blue-900 dark:text-blue-200 mb-2">
                Schema Overview
              </h4>
              <div className="text-xs text-blue-800 dark:text-blue-300 space-y-1">
                <div>Type: {tool.inputSchema.type || 'object'}</div>
                {tool.inputSchema.required && tool.inputSchema.required.length > 0 && (
                  <div>Required fields: {tool.inputSchema.required.join(', ')}</div>
                )}
                {tool.inputSchema.properties && (
                  <div>Total properties: {Object.keys(tool.inputSchema.properties).length}</div>
                )}
              </div>
            </div>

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

            {/* Raw Schema */}
            <div>
              <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-3">
                Full JSON Schema
              </h4>
              <div className="bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 rounded-lg p-4 overflow-x-auto">
                <pre className="text-sm text-neutral-800 dark:text-neutral-200 whitespace-pre-wrap">
                  {JSON.stringify(tool.inputSchema, null, 2)}
                </pre>
              </div>
            </div>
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
