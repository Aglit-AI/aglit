import { Terminal } from 'lucide-react';

import { GradientButton } from '../../../../../components/universal/GradientButton';
import { LocalTabProps } from './types';

interface OpenAILocalTabProps extends LocalTabProps {
  activeProduct: 'codex-cli';
  copyToClipboard?: (text: string) => void;
  command?: string;
}

export function OpenAILocalTab({
  agent,
  onEnable,
  configStatus,
  instructions,
  copyToClipboard,
  command,
}: OpenAILocalTabProps) {
  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
          OpenAI
        </h3>
        <p className="text-xs text-neutral-700 dark:text-neutral-300">
          Test this agent locally with OpenAI CLI tools.
        </p>
      </div>

      {/* ChatGPT/OpenAI CLI Implementation */}
      <div className="space-y-4">
        <div className="flex items-center space-x-2">
          <Terminal className="w-4 h-4 text-green-600 dark:text-green-400" />
          <h4 className="text-sm font-medium text-neutral-800 dark:text-neutral-200">
            ChatGPT (Custom Instructions)
          </h4>
        </div>

        <p className="text-xs text-neutral-700 dark:text-neutral-300">
          Generate custom GPT instructions that you can copy and paste into ChatGPT to create
          a custom GPT with this agent's capabilities.
        </p>

        {command && (
          <div className="mb-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold text-neutral-700 dark:text-neutral-300">
                Command
              </span>
              {copyToClipboard && (
                <button
                  onClick={() => copyToClipboard(command)}
                  className="px-2 py-1 text-xs bg-blue-100 text-blue-700 rounded hover:bg-blue-200 transition-colors"
                >
                  Copy
                </button>
              )}
            </div>
            <pre className="text-xs text-neutral-800 dark:text-neutral-200 bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 rounded-lg px-3 py-2 whitespace-pre overflow-x-auto">
              {command}
            </pre>
          </div>
        )}

        <GradientButton
          onClick={onEnable}
          disabled={configStatus === 'configuring'}
          variant="primary-light"
          size="md"
          className="shine-button w-full"
        >
          {configStatus === 'configuring' && 'Generating Instructions...'}
          {configStatus === 'success' && '✅ Instructions Generated'}
          {configStatus === 'error' && 'Generation Failed - Try Again'}
          {configStatus === 'idle' && 'Generate ChatGPT Instructions'}
        </GradientButton>

        {/* Show instructions when generated */}
        {configStatus === 'success' && instructions && (
          <div className="p-4 bg-neutral-50 dark:bg-neutral-900 rounded-lg">
            <div className="flex items-center justify-between mb-2">
              <h4 className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                Custom GPT Instructions
              </h4>
              {copyToClipboard && (
                <button
                  onClick={() => copyToClipboard(instructions)}
                  className="px-2 py-1 text-xs bg-sky-100 dark:bg-sky-900/20 text-sky-700 dark:text-sky-300 rounded hover:bg-sky-200 dark:hover:bg-sky-900/40 transition-colors"
                >
                  Copy
                </button>
              )}
            </div>
            <pre className="text-xs text-neutral-700 dark:text-neutral-300 whitespace-pre-wrap max-h-32 overflow-y-auto">
              {instructions}
            </pre>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-2">
              Copy these instructions and paste them into a new Custom GPT in ChatGPT.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}