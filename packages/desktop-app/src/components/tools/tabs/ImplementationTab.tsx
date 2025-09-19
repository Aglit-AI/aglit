import React from 'react';

import { Code, FileText, Globe, TestTube } from 'lucide-react';

import type { ToolListItem } from '../types';

interface ImplementationTabProps {
  tool: ToolListItem;
}

export function ImplementationTab({ tool }: ImplementationTabProps) {
  if (!tool.isCustom) {
    return (
      <div className="flex-1 p-8 overflow-y-auto">
        <div className="text-center py-12">
          <div className="text-neutral-500 dark:text-neutral-400 mb-2">
            Implementation not available
          </div>
          <div className="text-sm text-neutral-400 dark:text-neutral-500">
            This is a built-in tool and its implementation is not accessible.
          </div>
        </div>
      </div>
    );
  }

  const body: any = tool.body || {};
  const isCodeTool = tool.type === 'code' && body.kind === 'code';

  return (
    <div className="flex-1 p-8 overflow-y-auto">
      <div className="max-w-4xl space-y-6">
        <div>
          <h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100 mb-3">
            Tool Implementation
          </h3>
          <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-4">
            Source code and implementation details for this custom tool.
          </p>
        </div>

        {/* Tool Code */}
        {isCodeTool && tool.toolCode && (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <Code size={16} />
              <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                Source Code
              </h4>
              {body.language && (
                <span className="text-xs px-2 py-1 bg-blue-100 dark:bg-blue-900/20 text-blue-700 dark:text-blue-400 rounded">
                  {body.language}
                </span>
              )}
            </div>
            <div className="bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-lg p-4 overflow-x-auto">
              <pre className="text-sm text-gray-800 dark:text-gray-200 whitespace-pre-wrap">
                {tool.toolCode}
              </pre>
            </div>
            {tool.codeFilePath && (
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                Stored at: {tool.codeFilePath}
              </p>
            )}
            {body.maxTimeout && (
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                Max timeout: {body.maxTimeout}ms
              </p>
            )}
          </div>
        )}

        {/* Browser workflow */}
        {tool.type === 'browser' && body.workflow && (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <Globe size={16} />
              <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                Browser Workflow
              </h4>
            </div>
            <div className="bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 rounded-lg p-4">
              <pre className="text-sm text-neutral-800 dark:text-neutral-200 whitespace-pre-wrap">
                {body.workflow}
              </pre>
            </div>
            {body.startUrl && (
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                Starting URL: {body.startUrl}
              </p>
            )}
            {body.replayMode && (
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                Replay mode: {body.replayMode}
              </p>
            )}
          </div>
        )}

        {/* Integration Instructions */}
        {tool.integrationInstructions && (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <FileText size={16} />
              <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                Integration Instructions
              </h4>
            </div>
            <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-4">
              <p className="text-sm text-blue-800 dark:text-blue-200 whitespace-pre-wrap">
                {tool.integrationInstructions}
              </p>
            </div>
          </div>
        )}

        {/* Test Cases */}
        {tool.testCases && tool.testCases.length > 0 && (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <TestTube size={16} />
              <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                Test Cases
              </h4>
              <span className="text-xs px-2 py-1 bg-green-100 dark:bg-green-900/20 text-green-700 dark:text-green-400 rounded">
                {tool.testCases.length} test{tool.testCases.length !== 1 ? 's' : ''}
              </span>
            </div>
            <div className="space-y-3">
              {tool.testCases.map((testCase: any, index: number) => (
                <div
                  key={`test-case-${testCase.name || index}`}
                  className="border border-neutral-200 dark:border-neutral-700 rounded-lg p-4 bg-white dark:bg-neutral-800/50"
                >
                  <div className="flex items-center justify-between mb-2">
                    <h5 className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
                      Test Case {index + 1}
                      {testCase.name && `: ${testCase.name}`}
                    </h5>
                    {testCase.type && (
                      <span className="text-xs px-2 py-1 bg-purple-100 dark:bg-purple-900/20 text-purple-700 dark:text-purple-400 rounded">
                        {testCase.type}
                      </span>
                    )}
                  </div>

                  {testCase.description && (
                    <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-3">
                      {testCase.description}
                    </p>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {testCase.input && (
                      <div>
                        <div className="text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                          Input
                        </div>
                        <div className="bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 rounded p-2">
                          <pre className="text-xs text-neutral-800 dark:text-neutral-200 whitespace-pre-wrap overflow-x-auto">
                            {JSON.stringify(testCase.input, null, 2)}
                          </pre>
                        </div>
                      </div>
                    )}

                    {testCase.expectedOutput && (
                      <div>
                        <div className="text-xs font-medium text-neutral-700 dark:text-neutral-300 mb-1">
                          Expected Output
                        </div>
                        <div className="bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 rounded p-2">
                          <pre className="text-xs text-neutral-800 dark:text-neutral-200 whitespace-pre-wrap overflow-x-auto">
                            {JSON.stringify(testCase.expectedOutput, null, 2)}
                          </pre>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* No implementation data */}
        {!tool.toolCode &&
          !tool.integrationInstructions &&
          (!tool.testCases || tool.testCases.length === 0) && (
            <div className="text-center py-12">
              <div className="text-neutral-500 dark:text-neutral-400 mb-2">
                No implementation details available
              </div>
              <div className="text-sm text-neutral-400 dark:text-neutral-500">
                This custom tool doesn't have source code, integration instructions, or test cases
                defined.
              </div>
            </div>
          )}
      </div>
    </div>
  );
}
