import React from 'react';

import { AllTool } from '../../../pages/ToolsPage';

interface OutputStructureTabProps {
  tool: AllTool;
}

export function OutputStructureTab({ tool }: OutputStructureTabProps) {
  return (
    <div className="flex-1 p-8 overflow-y-auto">
      <div className="max-w-4xl space-y-6">
        <div>
          <h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100 mb-3">
            Output Structure
          </h3>
          <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-4">
            This tool returns data in the following format:
          </p>
        </div>

        {tool.outputSchema ? (
          <div className="space-y-4">
            {/* Schema Overview */}
            <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg p-4">
              <h4 className="text-sm font-semibold text-green-900 dark:text-green-200 mb-2">
                Schema Overview
              </h4>
              <div className="text-xs text-green-800 dark:text-green-300 space-y-1">
                <div>Type: {tool.outputSchema.type || 'object'}</div>
                {tool.outputSchema.required && tool.outputSchema.required.length > 0 && (
                  <div>Required fields: {tool.outputSchema.required.join(', ')}</div>
                )}
                {tool.outputSchema.properties && (
                  <div>Total properties: {Object.keys(tool.outputSchema.properties).length}</div>
                )}
              </div>
            </div>

            {/* Properties Details */}
            {tool.outputSchema.properties && (
              <div>
                <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-3">
                  Properties
                </h4>
                <div className="space-y-3">
                  {Object.entries(tool.outputSchema.properties).map(
                    ([key, value]: [string, any]) => (
                      <div
                        key={`output-param-${key}`}
                        className="border border-neutral-200 dark:border-neutral-700 rounded-lg p-4 bg-white dark:bg-neutral-800/50"
                      >
                        <div className="flex items-start justify-between mb-2">
                          <div className="flex items-center gap-2">
                            <code className="text-sm font-mono bg-neutral-100 dark:bg-neutral-700 px-2 py-1 rounded">
                              {key}
                            </code>
                            {tool.outputSchema.required?.includes(key) && (
                              <span className="text-xs px-2 py-1 bg-red-100 dark:bg-red-900/20 text-red-700 dark:text-red-400 rounded">
                                Always Present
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
                            <span className="font-medium">Possible values:</span>{' '}
                            {value.enum.join(', ')}
                          </div>
                        )}
                        {value.example !== undefined && (
                          <div className="text-xs text-neutral-500 dark:text-neutral-400">
                            <span className="font-medium">Example:</span>{' '}
                            {JSON.stringify(value.example)}
                          </div>
                        )}
                        {value.format && (
                          <div className="text-xs text-neutral-500 dark:text-neutral-400">
                            <span className="font-medium">Format:</span> {value.format}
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
                  {JSON.stringify(tool.outputSchema, null, 2)}
                </pre>
              </div>
            </div>
          </div>
        ) : (
          <div className="text-center py-12">
            <div className="text-neutral-500 dark:text-neutral-400 mb-2">
              No output schema available
            </div>
            <div className="text-sm text-neutral-400 dark:text-neutral-500">
              This tool may return unstructured data or the output schema is not defined.
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
