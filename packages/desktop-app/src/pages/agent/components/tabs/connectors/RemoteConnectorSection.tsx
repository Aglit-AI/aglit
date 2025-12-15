import { Sparkles } from 'lucide-react';

import { GradientButton } from '../../../../../components/GradientButton';
import { MCPEndpointSection } from '../../shared/MCPEndpointSection';

interface RemoteConnectorSectionProps {
  variant: 'claude-web' | 'chatgpt' | 'mcp';
  remoteMcpEnabled: boolean;
  remoteEndpointUrl: string;
  agentId: string;
  subscription: { tier?: string | null };
  isLoadingSubscription: boolean;
  copyToClipboard: (value: string) => void;
  truncateUrl: (value: string, maxLength?: number) => string;
  theme: string;
  onPublish: () => void;
  onDisable: () => void;
  domainStatus: string;
}

const AnthropicInstructions = () => (
  <div className="text-xs text-neutral-600 dark:text-neutral-400">
    <p className="mb-2 font-medium">Setup Instructions:</p>
    <ol className="list-decimal list-inside space-y-1 ml-2">
      <li>
        Go to{' '}
        <a
          href="https://claude.ai/settings/connectors"
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 underline"
        >
          claude.ai/settings/connectors
        </a>
      </li>
      <li>Click "Add custom connector"</li>
      <li>Enter the MCP endpoint above</li>
      <br />
      <i>Note: We recommend disabling your other connectors to avoid confusing the LLM.</i>
    </ol>
  </div>
);

const ChatGPTInstructions = () => (
  <div className="text-xs text-neutral-600 dark:text-neutral-400">
    <p className="mb-2 font-medium">Setup Instructions:</p>
    <ol className="list-decimal list-inside space-y-1 ml-2">
      <li>Open ChatGPT and create or edit a Custom GPT.</li>
      <li>In the Configure tab, open the Actions section and choose &quot;Add action&quot;.</li>
      <li>Use the MCP endpoint above with a generated API key to connect your agent.</li>
      <br />
      <i>Tip: Use the Generate Instructions button below to finish the Custom GPT setup.</i>
    </ol>
    <div className="mt-4 space-y-3">
      <img
        src="/openai-connector.png"
        alt="OpenAI connectors panel showing how to add an MCP endpoint"
        className="w-full rounded-lg border border-neutral-200 dark:border-neutral-600 shadow-sm"
      />
      <img
        src="/openai-dev-mode.png"
        alt="OpenAI dev mode instructions for configuring custom GPT actions"
        className="w-full rounded-lg border border-neutral-200 dark:border-neutral-600 shadow-sm"
      />
    </div>
  </div>
);

const GenericInstructions = () => (
  <div className="space-y-3 text-xs text-neutral-600 dark:text-neutral-400">
    <div>
      <p className="mb-2 font-medium">Setup Instructions:</p>
      <ol className="list-decimal list-inside space-y-1 ml-2">
        <li>Copy the MCP endpoint above and generate an API key.</li>
        <li>Add a new MCP server in clients like Cursor, Windsurf, or Claude Desktop.</li>
        <li>Use the copied endpoint URL and API key when prompted.</li>
      </ol>
    </div>
  </div>
);

export const RemoteConnectorSection = ({
  variant,
  remoteMcpEnabled,
  remoteEndpointUrl,
  agentId,
  subscription,
  isLoadingSubscription,
  copyToClipboard,
  truncateUrl,
  theme,
  onPublish,
  onDisable,
  domainStatus,
}: RemoteConnectorSectionProps) => {
  const normalizedSubscription = { tier: subscription?.tier ?? 'free' };
  const renderInstructions = () => {
    if (variant === 'claude-web') return <AnthropicInstructions />;
    if (variant === 'chatgpt') return <ChatGPTInstructions />;
    return <GenericInstructions />;
  };

  // For the MCP card (variant='mcp'), show publish/unpublish flow
  // For connectors (claude-web, chatgpt), always show instructions
  const isMcpCard = variant === 'mcp';

  if (isMcpCard) {
    return (
      <div>
        {remoteMcpEnabled ? (
          <div className="space-y-3">
            <MCPEndpointSection
              displayUrl={remoteEndpointUrl}
              agentId={agentId}
              subscription={normalizedSubscription}
              copyToClipboard={copyToClipboard}
              truncateUrl={truncateUrl}
              variant="openai"
              isLoadingSubscription={isLoadingSubscription}
            />

            {renderInstructions()}

            <div className="flex justify-end pt-4">
              <button
                onClick={onDisable}
                className="px-4 py-2 rounded-lg border border-slate-600/60 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/50 transition-colors duration-300 text-sm"
              >
                Unpublish
              </button>
            </div>
          </div>
        ) : (
          <div>
            <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
              Publish your agent to get a secure MCP endpoint compatible with Cursor, Windsurf, Claude Desktop, and other MCP clients.
            </p>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mb-4">
              Use the &quot;Publish&quot; button below to create an MCP endpoint.
            </p>
            <div className="flex justify-end">
              <GradientButton variant="primary" onClick={onPublish} disabled={domainStatus === 'running'}>
                <Sparkles className="h-4 w-4" />
                <span>{domainStatus === 'running' ? 'Publishing...' : 'Publish'}</span>
              </GradientButton>
            </div>
          </div>
        )}
      </div>
    );
  }

  // For connectors (claude-web, chatgpt), always show instructions with endpoint
  return (
    <div className="space-y-3">
      <MCPEndpointSection
        displayUrl={remoteEndpointUrl}
        agentId={agentId}
        subscription={normalizedSubscription}
        copyToClipboard={copyToClipboard}
        truncateUrl={truncateUrl}
        variant={variant === 'claude-web' ? 'anthropic' : 'openai'}
        isLoadingSubscription={isLoadingSubscription}
      />

      {renderInstructions()}

      {variant === 'claude-web' && (
        <div className="mt-4">
          <img
            src={`/anthropic-remote-guide-${theme}.png`}
            alt="Anthropic Remote Guide - How to add MCP connector in Claude.ai"
            className="w-full rounded-lg border border-neutral-200 dark:border-neutral-600 shadow-sm"
          />
        </div>
      )}
    </div>
  );
};
