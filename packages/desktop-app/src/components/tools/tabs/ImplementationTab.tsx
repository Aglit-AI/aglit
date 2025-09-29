import { useState } from 'react';

import { Globe, Terminal } from 'lucide-react';

import type { ToolListItem } from '../types';
import { AutocompleteTextarea } from '../../universal/AutocompleteTextarea';

interface ImplementationTabProps {
  tool: ToolListItem;
}

export function ImplementationTab({ tool }: ImplementationTabProps) {
  const [implementationType, setImplementationType] = useState<'terminal' | 'browser'>('terminal');
  const [terminalScript, setTerminalScript] = useState('');
  const [browserScript, setBrowserScript] = useState('');

  if (!tool.isCustom) {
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

  return (
    <div className="bg-neutral-100 dark:bg-neutral-800 min-h-full">
      <div className="max-w-2xl mx-auto py-8 px-8 space-y-8">
        {/* Implementation Type Selector */}
        <div className="space-y-4">
          <div>
            <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
              Implementation Type
            </h4>
            <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-3">
              Choose how this tool will be implemented
            </p>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setImplementationType('terminal')}
                className={`flex items-center gap-2 px-4 py-2 rounded-lg border transition-colors ${
                  implementationType === 'terminal'
                    ? 'border-sky-500 bg-sky-50 dark:bg-sky-900/20 text-sky-700 dark:text-sky-300'
                    : 'border-neutral-300 dark:border-neutral-600 bg-white dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-700'
                }`}
              >
                <Terminal size={16} />
                Terminal Script
              </button>
              <button
                type="button"
                onClick={() => setImplementationType('browser')}
                className={`flex items-center gap-2 px-4 py-2 rounded-lg border transition-colors ${
                  implementationType === 'browser'
                    ? 'border-sky-500 bg-sky-50 dark:bg-sky-900/20 text-sky-700 dark:text-sky-300'
                    : 'border-neutral-300 dark:border-neutral-600 bg-white dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-700'
                }`}
              >
                <Globe size={16} />
                Browser Script
              </button>
            </div>
          </div>
        </div>

        {/* Terminal Script Implementation */}
        {implementationType === 'terminal' && (
          <div className="space-y-4">
            <div>
              <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                Terminal Command
              </h4>
              <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-3">
                Enter the terminal command to run. Use <code className="bg-neutral-200 dark:bg-neutral-700 px-1 rounded text-xs">${`{variableName}`}</code> notation to reference input schema variables. Type <code className="bg-neutral-200 dark:bg-neutral-700 px-1 rounded text-xs">${`{`}</code> to see autocomplete suggestions.
              </p>
              <AutocompleteTextarea
                className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 font-mono resize-none"
                rows={4}
                value={terminalScript}
                onChange={setTerminalScript}
                placeholder="git clone ${repositoryUrl} /tmp/project && cd /tmp/project && npm install"
                inputSchema={tool.inputSchema}
              />
            </div>

            <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-4">
              <h5 className="text-sm font-medium text-blue-800 dark:text-blue-200 mb-2">Template Variables</h5>
              <p className="text-sm text-blue-700 dark:text-blue-300">
                Reference input parameters using <code className="bg-blue-200 dark:bg-blue-800 px-1 rounded">${`{parameterName}`}</code>.
                For example: <code className="bg-blue-200 dark:bg-blue-800 px-1 rounded">curl -X GET "${`{apiUrl}`}/users/${`{userId}`}"</code>
              </p>
            </div>
          </div>
        )}

        {/* Browser Script Implementation */}
        {implementationType === 'browser' && (
          <div className="space-y-4">
            <div>
              <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                Browser Script
              </h4>
              <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-3">
                JavaScript code to run in the browser page. Use <code className="bg-neutral-200 dark:bg-neutral-700 px-1 rounded text-xs">${`{variableName}`}</code> notation to reference input schema variables. Type <code className="bg-neutral-200 dark:bg-neutral-700 px-1 rounded text-xs">${`{`}</code> to see autocomplete suggestions.
              </p>
              <AutocompleteTextarea
                className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 font-mono resize-none"
                rows={8}
                value={browserScript}
                onChange={setBrowserScript}
                placeholder={`// Navigate to the URL and perform actions
await page.goto('${`{targetUrl}`}');
await page.waitForSelector('${`{selector}`}');
await page.click('${`{selector}`}');
const result = await page.textContent('.result');
return { result };`}
                inputSchema={tool.inputSchema}
              />
            </div>

            <div>
              <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                Starting URL (Optional)
              </h4>
              <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-3">
                Initial URL to navigate to before running the script
              </p>
              <input
                type="text"
                className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800"
                placeholder="https://example.com"
              />
            </div>

            <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg p-4">
              <h5 className="text-sm font-medium text-green-800 dark:text-green-200 mb-2">Browser API</h5>
              <p className="text-sm text-green-700 dark:text-green-300">
                Available browser APIs: <code className="bg-green-200 dark:bg-green-800 px-1 rounded">page.goto()</code>,
                <code className="bg-green-200 dark:bg-green-800 px-1 rounded">page.click()</code>,
                <code className="bg-green-200 dark:bg-green-800 px-1 rounded">page.type()</code>,
                <code className="bg-green-200 dark:bg-green-800 px-1 rounded">page.waitForSelector()</code>,
                <code className="bg-green-200 dark:bg-green-800 px-1 rounded">page.textContent()</code>
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
