import { RemoteTabProps } from './types';

export function AnthropicTab({
  agent,
  displayUrl,
  isTemporary,
  activeImplementation,
  subscription,
  copyToClipboard,
  truncateUrl,
}: RemoteTabProps) {
  if (!displayUrl) {
    return (
      <div className="text-center text-gray-500">
        <p>
          {subscription.tier === 'free'
            ? 'Generating temporary endpoint... This may take a moment.'
            : 'No endpoint available yet. Please try publishing again.'
          }
        </p>
      </div>
    );
  }

  // Temporary MCP endpoint component
  const TemporaryEndpointSection = () => {
    if (!isTemporary || subscription.tier !== 'free') return null;

    return (
      <div className="mb-4 p-3 bg-neutral-50 border border-neutral-200 rounded-lg">
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs font-medium text-neutral-700">Temporary MCP Endpoint</span>
          <button
            onClick={() => copyToClipboard(displayUrl!)}
            className="px-2 py-1 text-xs bg-neutral-100 text-neutral-700 rounded hover:bg-neutral-200 transition-colors"
          >
            Copy
          </button>
        </div>
        <div className="text-xs text-neutral-600 bg-white border rounded px-2 py-1 font-mono break-all">
          {truncateUrl(displayUrl!, 60)}
        </div>
        <p className="text-xs text-neutral-500 mt-2">
          Upgrade to Pro for permanent endpoints and enhanced features.
        </p>
      </div>
    );
  };

  if (activeImplementation === 'website') {
    return (
      <div className="space-y-3">
        <h3 className="text-sm font-semibold text-gray-900">
          Claude MCP Integration
        </h3>
        <TemporaryEndpointSection />
        <p className="text-sm text-gray-600">
          Go to{' '}
          <a
            href="https://claude.ai/settings/connectors"
            target="_blank"
            rel="noopener noreferrer"
            className="text-blue-600 hover:text-blue-800 underline"
          >
            claude.ai/settings/connectors
          </a>
          , click "Add custom connector", enter the MCP endpoint above and complete OAuth.
        </p>
      </div>
    );
  }

  // SDK implementation
  const agentIdSanitized = agent.id.replace(/[^a-zA-Z0-9_]/g, '-');
  const installCmd = 'npm install @anthropic-ai/sdk';
  const codeExample = `import Anthropic from '@anthropic-ai/sdk';
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY! });
const response = await client.beta.tools.messages.create({
  model: 'claude-3-7-sonnet-20250219',
  betas: ['mcp-tool-use-2025-02-12'],
  tools: [{ type: 'mcp', name: '${agentIdSanitized}', server: { type: 'http', url: '${displayUrl}' } }],
  messages: [{ role: 'user', content: 'List your tools.' }],
});`;

  return (
    <div className="space-y-3">
      <h3 className="text-sm font-semibold text-gray-900">
        Anthropic SDK Integration
      </h3>

      <TemporaryEndpointSection />

      {/* SDK Code Example */}
      <div>
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs font-semibold text-gray-700">
            {installCmd}
          </span>
          <button
            onClick={() => copyToClipboard(installCmd)}
            className="px-2 py-1 text-xs bg-blue-100 text-blue-700 rounded hover:bg-blue-200 transition-colors"
          >
            Copy
          </button>
        </div>

        <div className="flex items-center justify-between mb-2">
          <span className="text-xs font-semibold text-gray-700">Node.js Example</span>
          <button
            onClick={() => copyToClipboard(codeExample)}
            className="px-2 py-1 text-xs bg-blue-100 text-blue-700 rounded hover:bg-blue-200 transition-colors"
          >
            Copy
          </button>
        </div>

        <pre className={`text-xs text-gray-800 border border-gray-200 rounded-lg px-3 py-2 whitespace-pre overflow-x-auto max-h-32 ${
          isTemporary ? 'bg-yellow-50' : 'bg-gray-50'
        }`}>
          {codeExample}
        </pre>

        <p className={`text-xs mt-2 ${
          isTemporary ? 'text-yellow-600' : 'text-gray-600'
        }`}>
          Enable the Claude MCP beta for your workspace before using this sample.
          {isTemporary && ' Note: This endpoint is temporary and will change when your agent restarts.'}
        </p>
      </div>
    </div>
  );
}