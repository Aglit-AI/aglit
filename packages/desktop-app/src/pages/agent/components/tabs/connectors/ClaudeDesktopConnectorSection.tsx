import { Sparkles } from 'lucide-react';

import { GradientButton } from '../../../../../components/GradientButton';
import { McpConfigManager } from '../../shared/McpConfigManager';

interface ClaudeDesktopConnectorSectionProps {
  status: 'idle' | 'configuring' | 'success' | 'error';
  onConfigure: () => void;
  theme: string;
}

export const ClaudeDesktopConnectorSection = ({
  status,
  onConfigure,
  theme,
}: ClaudeDesktopConnectorSectionProps) => {
  const statusLabel =
    status === 'configuring'
      ? 'Configuring...'
      : status === 'success'
        ? '✅ Configured'
        : status === 'error'
          ? 'Try Again'
          : 'Configure';

  return (
    <div>
      <div className="text-xs text-neutral-600 dark:text-neutral-400 mb-3">
        <p className="mb-2 font-medium">Setup Instructions:</p>
        <ol className="list-decimal list-inside space-y-1 ml-2">
          <li>Press the Configure button below.</li>
          <li>This will automatically configure Claude Desktop with this agent.</li>
          <li>Launch Claude Desktop to start using this agent.</li>
          <br />
          <i>Note: Disable other connectors to avoid confusing the LLM.</i>
        </ol>
      </div>

      {status === 'success' && (
        <div className="p-3 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg mb-3">
          <div className="flex items-center space-x-2">
            <div className="w-2 h-2 bg-green-500 rounded-full"></div>
            <span className="text-sm font-medium text-green-800 dark:text-green-300">
              ✅ Successfully configured for Claude Desktop
            </span>
          </div>
        </div>
      )}

      {status === 'error' && (
        <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg mb-3">
          <span className="text-sm text-red-800 dark:text-red-300">
            ❌ Configuration failed. Use the Configure button below to try again.
          </span>
        </div>
      )}

      <div className="mb-4">
        <McpConfigManager provider="claude-desktop" />
      </div>
      <div className="mb-4">
        <img
          src={`/anthropic-local-guide-${theme}.png`}
          alt="Claude Desktop Guide"
          className="w-full rounded-lg border border-neutral-200 dark:border-neutral-600 shadow-sm"
        />
      </div>

      <div className="flex justify-end">
        <GradientButton variant="primary" onClick={onConfigure} disabled={status === 'configuring'}>
          <Sparkles className="h-4 w-4" />
          <span>{statusLabel}</span>
        </GradientButton>
      </div>
    </div>
  );
};
