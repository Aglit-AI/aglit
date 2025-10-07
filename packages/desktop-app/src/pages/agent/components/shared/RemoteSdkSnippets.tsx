import { useMemo, useState } from 'react';
import { getAssetPath } from '@/utils/assets';

import { FlexibleTabs, Tab } from '../../../../components/layouts/FlexibleTabs';
import { TabContent } from '../../../../components/layouts/TabContent';

interface RemoteSdkSnippetsProps {
  agentId: string;
  domain: string;
  subdomain: string;
}

type RemoteProvider = 'anthropic' | 'openai' | 'google' | 'xai';

interface RemoteSdkSnippet {
  install: string;
  code: string;
  docs: string;
  docsLabel: string;
  notes: string[];
}

export function RemoteSdkSnippets({ agentId, domain, subdomain }: RemoteSdkSnippetsProps) {
  const remoteBaseUrl = useMemo(() => {
    const cleanDomain = domain.trim();
    const cleanSubdomain = subdomain.trim();

    if (!cleanDomain || !cleanSubdomain) {
      return null;
    }

    return `https://${cleanSubdomain}.${cleanDomain}`;
  }, [domain, subdomain]);

  const sdkSnippets = useMemo<Record<RemoteProvider, RemoteSdkSnippet> | null>(() => {
    if (!remoteBaseUrl) return null;

    const sanitizedAgentId = agentId.replace(/[^a-zA-Z0-9_-]/g, '-');
    const mcpUrl = `${remoteBaseUrl}/mcp`;
    const executeUrl = `${remoteBaseUrl}/agents/${agentId}/tools/execute`;

    const anthropicCode = [
      "import Anthropic from '@anthropic-ai/sdk';",
      'const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY! });',
      `const MCP_SERVER_URL = '${mcpUrl}';`,
      'const response = await client.beta.tools.messages.create({',
      "  model: 'claude-3-7-sonnet-20250219',",
      "  betas: ['mcp-tool-use-2025-02-12'],",
      `  tools: [{ type: 'mcp', name: '${sanitizedAgentId}', server: { type: 'http', url: MCP_SERVER_URL } }],`,
      "  messages: [{ role: 'user', content: 'List your tools.' }],",
      '});',
      'console.log(response.output_text);',
    ].join('\n');

    const openaiCode = [
      "import OpenAI from 'openai';",
      'const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY! });',
      `const MCP_SERVER_URL = '${mcpUrl}';`,
      'const response = await client.responses.create({',
      "  model: 'gpt-4.1-mini',",
      "  input: 'List your tools.',",
      `  tools: [{ type: 'mcp', name: '${sanitizedAgentId}', server: { url: MCP_SERVER_URL, transport: 'http' } }],`,
      '});',
      'console.log(response.output_text);',
    ].join('\n');

    const googleCode = [
      "import { GoogleGenerativeAI } from '@google-ai/generative-ai';",
      'const genAI = new GoogleGenerativeAI(process.env.GOOGLE_API_KEY!);',
      `const MCP_SERVER_URL = '${mcpUrl}';`,
      'const model = genAI.getGenerativeModel({',
      "  model: 'gemini-2.0-flash',",
      `  tools: [{ type: 'mcp', name: '${sanitizedAgentId}', server: { url: MCP_SERVER_URL, transport: 'http' } }],`,
      '});',
      "const result = await model.generateContent('List your tools.');",
      'console.log(result.response?.text());',
    ].join('\n');

    const xaiCode = [
      "import Xai from 'xai';",
      'const client = new Xai({ apiKey: process.env.XAI_API_KEY! });',
      `const MCP_SERVER_URL = '${mcpUrl}';`,
      'const response = await client.responses.create({',
      "  model: 'grok-2-latest',",
      "  input: 'List your tools.',",
      `  tools: [{ type: 'mcp', name: '${sanitizedAgentId}', server: { url: MCP_SERVER_URL, transport: 'http' } }],`,
      '});',
      'console.log(response.output_text);',
    ].join('\n');

    return {
      anthropic: {
        install: 'npm install @anthropic-ai/sdk',
        code: anthropicCode,
        docs: 'https://docs.anthropic.com/en/docs/build-with-mcp',
        docsLabel: 'Anthropic MCP guide',
        notes: [
          'Enable the Claude MCP beta (client.beta.tools) for your workspace before using this sample.',
          `Manual fallback: POST JSON-RPC payloads to ${executeUrl}.`,
        ],
      },
      openai: {
        install: 'npm install openai',
        code: openaiCode,
        docs: 'https://platform.openai.com/docs/guides/model-context-protocol',
        docsLabel: 'OpenAI MCP docs',
        notes: [
          'Requires openai@4.56.0+ for Responses API MCP support with OPENAI_API_KEY set.',
          `Manual fallback: POST JSON-RPC payloads to ${executeUrl}.`,
        ],
      },
      google: {
        install: 'npm install @google-ai/generative-ai',
        code: googleCode,
        docs: 'https://ai.google.dev/gemini-api/docs/model-context-protocol',
        docsLabel: 'Gemini MCP docs',
        notes: [
          'Gemini MCP bindings are in preview; confirm the SDK release you install.',
          `Manual fallback: POST JSON-RPC payloads to ${executeUrl}.`,
        ],
      },
      xai: {
        install: 'npm install @xai/sdk',
        code: xaiCode,
        docs: 'https://docs.x.ai/docs/model-context-protocol',
        docsLabel: 'xAI MCP docs',
        notes: [
          'Grok MCP support is evolving; adjust method names to the SDK build you use.',
          `Manual fallback: POST JSON-RPC payloads to ${executeUrl}.`,
        ],
      },
    } satisfies Record<RemoteProvider, RemoteSdkSnippet>;
  }, [agentId, remoteBaseUrl]);

  const handleCopy = (value: string) => {
    if (!value) return;
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(value).catch(error => {
        console.error('Failed to copy text:', error);
      });
    }
  };

  const providerLabels: Record<RemoteProvider, string> = {
    anthropic: 'Anthropic SDK',
    openai: 'OpenAI SDK',
    google: 'Gemini SDK',
    xai: 'xAI SDK',
  };

  const [activeProvider, setActiveProvider] = useState<RemoteProvider>('anthropic');

  if (!sdkSnippets || !remoteBaseUrl) {
    return null;
  }

  const tabConfig: Tab[] = [
    {
      id: 'anthropic',
      name: 'Anthropic',
      icon: <img src={getAssetPath('anthropic.png')} alt="Anthropic" className="w-5 h-5 rounded" />,
    },
    {
      id: 'openai',
      name: 'OpenAI',
      icon: <img src={getAssetPath('chat-gpt.png')} alt="OpenAI" className="w-5 h-5 rounded" />,
    },
    {
      id: 'google',
      name: 'Google',
      icon: <img src={getAssetPath('google.png')} alt="Google" className="w-5 h-5 rounded" />,
    },
    {
      id: 'xai',
      name: 'xAI',
      icon: <img src={getAssetPath('xai.png')} alt="xAI" className="w-5 h-5 rounded" />,
    },
  ] as const;

  const current = sdkSnippets[activeProvider];

  return (
    <div className="space-y-4">
      <div>
        <h4 className="text-md font-semibold">SDK Integration Snippets</h4>
        <p className="text-neutral-600 dark:text-neutral-400 text-sm mt-1">
          Connect provider SDKs to the published MCP endpoint at <code>{remoteBaseUrl}/mcp</code>.
        </p>
      </div>

      <FlexibleTabs
        tabs={tabConfig}
        activeTab={activeProvider}
        onTabChange={tabId => setActiveProvider(tabId as RemoteProvider)}
        variant="pills"
      />

      <TabContent className="border border-neutral-200 dark:border-neutral-700 rounded-lg p-4 space-y-3">
        <h5 className="font-medium text-neutral-800 dark:text-neutral-200">
          {tabConfig.find(tab => tab.id === activeProvider)?.name}
        </h5>

        <div>
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-neutral-700 dark:text-neutral-300">
              Install command
            </span>
            <button
              onClick={() => handleCopy(current.install)}
              className="px-2 py-1 text-xs bg-blue-100 text-blue-700 rounded hover:bg-blue-200 transition-colors"
            >
              Copy
            </button>
          </div>
          <pre className="text-xs text-neutral-800 dark:text-neutral-200 bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 rounded-lg px-3 py-2 whitespace-pre overflow-x-auto">
            {current.install}
          </pre>
        </div>

        <div>
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-neutral-700 dark:text-neutral-300">
              Node example
            </span>
            <button
              onClick={() => handleCopy(current.code)}
              className="px-2 py-1 text-xs bg-blue-100 text-blue-700 rounded hover:bg-blue-200 transition-colors"
            >
              Copy
            </button>
          </div>
          <pre className="text-xs text-neutral-800 dark:text-neutral-200 bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 rounded-lg px-3 py-2 whitespace-pre overflow-x-auto">
            {current.code}
          </pre>
        </div>

        <div className="text-xs text-neutral-600 dark:text-neutral-400 space-y-1">
          {current.notes.map((note, index) => (
            <p key={`${activeProvider}-note-${index}`}>{note}</p>
          ))}
          <a
            href={current.docs}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-sky-600 dark:text-sky-300 hover:underline"
          >
            {current.docsLabel}
            <span aria-hidden>→</span>
          </a>
        </div>
      </TabContent>
    </div>
  );
}
