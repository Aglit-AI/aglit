import React from 'react';
import { Settings } from 'lucide-react';

import type { ToolListItem } from '../types';

interface SetupTabProps {
  tool: ToolListItem;
}

export function SetupTab({ tool }: SetupTabProps) {
  return (
    <div className="bg-neutral-100 dark:bg-neutral-800 min-h-full">
      <div className="max-w-2xl mx-auto py-8 px-8 space-y-8">
        <div className="flex items-center gap-3 mb-6">
          <Settings size={20} className="text-neutral-600 dark:text-neutral-400" />
          <h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
            Tool Setup
          </h3>
        </div>

        {/* Environment Configuration */}
        <div className="space-y-6">
          <div>
            <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
              Environment Requirements
            </h4>
            <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-3">
              Specify any environment setup, dependencies, or prerequisites for this tool
            </p>
            <textarea
              className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 disabled:opacity-50 disabled:cursor-not-allowed resize-none"
              rows={4}
              disabled={tool.isDefault}
              placeholder="e.g., npm install required-package, environment variables needed, system requirements..."
            />
          </div>

          <div>
            <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
              Installation Instructions
            </h4>
            <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-3">
              Step-by-step instructions for setting up this tool
            </p>
            <textarea
              className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 disabled:opacity-50 disabled:cursor-not-allowed resize-none"
              rows={6}
              disabled={tool.isDefault}
              placeholder="1. Download the required files from...&#10;2. Run the installation command...&#10;3. Configure the environment..."
            />
          </div>

          <div>
            <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
              Configuration Notes
            </h4>
            <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-3">
              Additional configuration details and usage notes
            </p>
            <textarea
              className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 disabled:opacity-50 disabled:cursor-not-allowed resize-none"
              rows={4}
              disabled={tool.isDefault}
              placeholder="Special configuration, troubleshooting tips, limitations..."
            />
          </div>
        </div>

        {tool.isDefault && (
          <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg p-4">
            <p className="text-sm text-amber-800 dark:text-amber-200">
              This is a built-in tool. Setup configuration is managed by the system and cannot be modified.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}