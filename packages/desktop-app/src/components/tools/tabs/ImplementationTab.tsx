import { Code, FolderOpen } from 'lucide-react';
import { useState } from 'react';

import api from '../../../hooks/api';
import type { ToolFormState, ToolListItem } from '../types';

interface ImplementationTabProps {
  tool: ToolListItem;
  formState?: ToolFormState | null;
  onFormChange?: (field: keyof ToolFormState, value: string) => void;
}

export function ImplementationTab({ tool, formState, onFormChange }: ImplementationTabProps) {
  const isCustomTool = tool.isCustom && formState && onFormChange;
  const [isOpeningDirectory, setIsOpeningDirectory] = useState(false);

  const handleViewCode = async () => {
    try {
      setIsOpeningDirectory(true);
      await api.call({
        method: 'POST',
        path: '/system/open-tool-directory',
        body: { toolId: tool.id }
      });
    } catch (error) {
      console.error('Failed to open tool directory:', error);
      alert('Failed to open tool directory. The tool may not have filesystem code.');
    } finally {
      setIsOpeningDirectory(false);
    }
  };

  if (!isCustomTool) {
    return (
      <div className="bg-neutral-100 dark:bg-neutral-800 min-h-full">
        <div className="max-w-2xl mx-auto py-8 px-8">
          <div className="text-center py-12">
            <div className="text-neutral-500 dark:text-neutral-400 mb-2">
              Implementation not available
            </div>
            <div className="text-sm text-neutral-400 dark:text-neutral-500">
              This is a built-in tool and its implementation is not accessible.
            </div>
          </div>
        </div>
      </div>
    );
  }

  const isCodeTool = formState.type === 'code';
  const isBrowserTool = formState.type === 'browser';

  return (
    <div className="bg-neutral-100 dark:bg-neutral-800 min-h-full">
      <div className="max-w-2xl mx-auto py-8 px-8 space-y-8">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <Code size={20} className="text-neutral-600 dark:text-neutral-400" />
            <h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
              {isCodeTool ? 'Shell Command Implementation' : 'Browser Workflow'}
            </h3>
          </div>
          <button
            onClick={handleViewCode}
            disabled={isOpeningDirectory}
            className="flex items-center gap-2 px-3 py-2 text-sm bg-sky-500 hover:bg-sky-600 text-white rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <FolderOpen size={16} />
            {isOpeningDirectory ? 'Opening...' : 'View Code'}
          </button>
        </div>

        {isCodeTool && (
          <div>
            <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
              Shell Command <span className="text-red-500">*</span>
            </h4>
            <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-3">
              Write the shell command to execute for this tool. Use standard bash/shell syntax. (required)
            </p>
            <textarea
              className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 font-mono resize-none"
              rows={20}
              value={formState.code}
              onChange={(e) => onFormChange('code', e.target.value)}
              placeholder="#!/bin/bash&#10;# Your shell command here&#10;echo 'Hello World'"
              required
            />
            <div className="mt-3 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-4">
              <h5 className="text-sm font-medium text-blue-800 dark:text-blue-200 mb-2">Examples</h5>
              <div className="text-sm text-blue-700 dark:text-blue-300 space-y-2">
                <p><code className="bg-blue-200 dark:bg-blue-800 px-1 rounded">ls -la</code> - List files</p>
                <p><code className="bg-blue-200 dark:bg-blue-800 px-1 rounded">curl https://api.example.com</code> - Make HTTP request</p>
                <p><code className="bg-blue-200 dark:bg-blue-800 px-1 rounded">git status</code> - Run git commands</p>
              </div>
            </div>
          </div>
        )}

        {isBrowserTool && (
          <div>
            <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
              Browser Workflow <span className="text-red-500">*</span>
            </h4>
            <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-3">
              Describe the browser workflow for this tool (required)
            </p>
            <textarea
              className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 font-mono resize-none"
              rows={20}
              value={formState.browserWorkflow}
              onChange={(e) => onFormChange('browserWorkflow', e.target.value)}
              placeholder="// Browser workflow goes here"
              required
            />
          </div>
        )}
      </div>
    </div>
  );
}