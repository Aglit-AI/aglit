import { Sparkles } from 'lucide-react';

import { GradientButton } from '../../../../../components/GradientButton';
import { TerminalPreview } from './TerminalPreview';

interface CliConnectorSectionProps {
  displayCommands: string[];
  loading: boolean;
  onCopyCommands: () => void;
  onLaunch: () => void;
  status: 'idle' | 'configuring' | 'success' | 'error';
  launchDisabled: boolean;
  emptyMessage: string;
  requiresMcpPublish?: boolean;
  isMcpPublished?: boolean;
  onPublishMcp?: () => void;
  publishingMcp?: boolean;
}

export const CliConnectorSection = ({
  displayCommands,
  loading,
  onCopyCommands,
  onLaunch,
  status,
  launchDisabled,
  emptyMessage,
  requiresMcpPublish = false,
  isMcpPublished = true,
  onPublishMcp,
  publishingMcp = false,
}: CliConnectorSectionProps) => {
  const statusLabel =
    status === 'configuring'
      ? 'Enabling…'
      : status === 'success'
        ? '✅ MCP Enabled'
        : status === 'error'
          ? 'Try Again'
          : 'Enable MCP Server';


  return (
    <div>
      <div className="text-xs text-neutral-600 dark:text-neutral-400 mb-3 space-y-2">
        <p className="font-medium">Setup Instructions:</p>
        <ol className="list-decimal list-inside space-y-1 ml-2">
          {requiresMcpPublish && (
            <li className={isMcpPublished ? 'text-green-500' : ''}>
              {isMcpPublished ? (
                '✓ MCP URL published'
              ) : (
                <span>
                  Publish your MCP URL first.{' '}
                  <button
                    onClick={onPublishMcp}
                    disabled={publishingMcp}
                    className="text-blue-400 hover:text-blue-300 underline"
                  >
                    {publishingMcp ? 'Publishing...' : 'Publish now'}
                  </button>
                </span>
              )}
            </li>
          )}
          <li>Review the commands below. They remove the server and add this agent.</li>
          <li>Click Launch to run them automatically.</li>
          <li>Or copy and paste them into your terminal.</li>
        </ol>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-neutral-700 dark:text-neutral-200">
            Commands we run
          </span>
          <button
            onClick={onCopyCommands}
            className={`ml-2 p-1 text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200 ${displayCommands.length ? '' : 'cursor-not-allowed opacity-50'}`}
            title="Copy commands"
            disabled={!displayCommands.length}
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
              />
            </svg>
          </button>
        </div>
        <TerminalPreview commands={displayCommands} loading={loading} emptyMessage={emptyMessage} />
      </div>

      <div className="flex justify-end mt-4">
        <GradientButton
          variant="primary"
          onClick={onLaunch}
          disabled={launchDisabled || status === 'configuring'}
        >
          <Sparkles className="h-4 w-4" />
          <span>{statusLabel}</span>
        </GradientButton>
      </div>
    </div>
  );
};
