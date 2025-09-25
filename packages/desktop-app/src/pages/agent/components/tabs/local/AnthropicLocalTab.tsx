import { Terminal } from 'lucide-react';

import { FlexibleTabs } from '../../../../../components/universal/FlexibleTabs';
import { GradientButton } from '../../../../../components/universal/GradientButton';
import { LocalTabProps } from './types';

interface AnthropicLocalTabProps extends LocalTabProps {
  activeProduct: 'claude-desktop' | 'claude-cli';
  onProductChange: (product: 'claude-desktop' | 'claude-cli') => void;
  claudeStatus?: {
    available: boolean;
    configured: boolean;
    serverName?: string;
    otherServers?: string[];
  };
  copyToClipboard?: (text: string) => void;
  command?: string;
}

export function AnthropicLocalTab({
  agent,
  activeProduct,
  onProductChange,
  onEnable,
  onDisable,
  configStatus,
  instructions,
  claudeStatus,
  copyToClipboard,
  command,
}: AnthropicLocalTabProps) {
  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
          Anthropic
        </h3>
        <p className="text-xs text-neutral-700 dark:text-neutral-300">
          Test this agent locally with Claude Desktop or Claude CLI.
        </p>
      </div>

      {/* Product Selection */}
      <FlexibleTabs
        tabs={[
          {
            id: 'claude-desktop',
            name: 'Claude Desktop',
            icon: <img src="/claude.png" alt="Claude Desktop" className="w-4 h-4 rounded" />,
          },
          {
            id: 'claude-cli',
            name: 'Claude CLI',
            icon: <Terminal className="w-4 h-4 text-orange-600 dark:text-orange-400" />,
          },
        ]}
        activeTab={activeProduct}
        onTabChange={tabId => onProductChange(tabId as 'claude-desktop' | 'claude-cli')}
        variant="pills"
      />

      {/* Claude Desktop Implementation */}
      {activeProduct === 'claude-desktop' && (
        <div className="space-y-4">
          <div>
            <h4 className="text-sm font-medium text-neutral-800 dark:text-neutral-200 mb-2">
              Claude Desktop
            </h4>
            <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
              MCP Server integration with Claude Desktop application
            </p>

            {/* Claude Desktop Status */}
            {claudeStatus && (
              <div className="mb-3">
                {!claudeStatus.available && (
                  <p className="text-xs text-amber-600 dark:text-amber-400 mb-2">
                    ⚠️ Claude Desktop configuration not found.
                    Install Claude Desktop from claude.ai
                  </p>
                )}
                {claudeStatus.available && claudeStatus.configured && (
                  <p className="text-xs text-green-600 dark:text-green-400 mb-2">
                    ✅ MCP server configured as "{claudeStatus.serverName}"
                    {claudeStatus.otherServers && claudeStatus.otherServers.length > 0 && (
                      <span className="text-neutral-600 dark:text-neutral-400">
                        {' '}
                        (other servers: {claudeStatus.otherServers.join(', ')})
                      </span>
                    )}
                  </p>
                )}
                {claudeStatus.available && !claudeStatus.configured && (
                  <p className="text-xs text-neutral-600 dark:text-neutral-400 mb-2">
                    Ready to configure MCP server for this agent
                  </p>
                )}
              </div>
            )}

            <div className="mb-4">
              <img
                src="/anthropic-local-guide.png"
                alt="Claude Desktop Tool Enable Guide"
                className="w-full rounded-lg border border-neutral-300 dark:border-neutral-600"
              />
            </div>

            {/* Status messages */}
            {configStatus === 'success' && (
              <div className="mb-3 p-3 bg-green-50 dark:bg-green-900/20 rounded-lg border border-green-200 dark:border-green-800">
                <p className="text-xs text-green-600 dark:text-green-400">
                  ✅ Published to Claude Desktop. Enable this agent
                  in Claude's Tool section.
                </p>
              </div>
            )}

            {configStatus === 'error' && (
              <div className="mb-3 p-3 bg-red-50 dark:bg-red-900/20 rounded-lg border border-red-200 dark:border-red-800">
                <p className="text-xs text-red-600 dark:text-red-400">
                  ❌ Configuration failed. Please try again.
                </p>
              </div>
            )}
          </div>

          {/* Action buttons */}
          <div className="flex gap-3">
            <button
              onClick={onDisable}
              disabled={configStatus === 'configuring'}
              className="px-4 py-2 text-sm font-medium text-neutral-700 dark:text-neutral-300 bg-neutral-100 dark:bg-neutral-700 hover:bg-neutral-200 dark:hover:bg-neutral-600 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {configStatus === 'configuring' ? 'Removing...' : 'Disable Agent'}
            </button>

            <GradientButton
              onClick={onEnable}
              disabled={configStatus === 'configuring' || !claudeStatus?.available}
              variant="primary-light"
              size="md"
              className="shine-button flex-1"
            >
              {configStatus === 'configuring' && 'Enabling...'}
              {configStatus === 'success' && '✅ Enabled'}
              {configStatus === 'error' && 'Enable for Claude Desktop'}
              {configStatus === 'idle' &&
                (!claudeStatus?.available
                  ? 'Install Claude Desktop'
                  : 'Enable for Claude Desktop')}
            </GradientButton>
          </div>
        </div>
      )}

      {/* Claude CLI Implementation */}
      {activeProduct === 'claude-cli' && (
        <div className="space-y-4">
          <div>
            <h4 className="text-sm font-medium text-neutral-800 dark:text-neutral-200 mb-2">
              Claude CLI
            </h4>
            <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
              Command line interface for Claude AI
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

            {instructions && (
              <div className="mb-4">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-semibold text-neutral-700 dark:text-neutral-300">
                    Setup Instructions
                  </span>
                  {copyToClipboard && (
                    <button
                      onClick={() => copyToClipboard(instructions)}
                      className="px-2 py-1 text-xs bg-blue-100 text-blue-700 rounded hover:bg-blue-200 transition-colors"
                    >
                      Copy
                    </button>
                  )}
                </div>
                <pre className="text-xs text-neutral-700 dark:text-neutral-300 bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 rounded-lg px-3 py-2 whitespace-pre-wrap max-h-32 overflow-y-auto">
                  {instructions}
                </pre>
              </div>
            )}
          </div>

          <GradientButton
            onClick={onEnable}
            disabled={false}
            variant="primary-light"
            size="md"
            className="shine-button w-full"
          >
            Enable for Claude CLI
          </GradientButton>
        </div>
      )}
    </div>
  );
}