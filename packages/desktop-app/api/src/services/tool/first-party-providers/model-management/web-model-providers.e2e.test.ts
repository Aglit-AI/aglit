/// <reference types="jest" />
/**
 * web-model-providers.e2e.test.ts
 *
 * E2E coverage for the web-model-providers SPI using fake web responses
 * and a local MCP server to validate tool calls.
 */

import { spawn } from 'child_process';
import express from 'express';
import fs from 'fs';
import path from 'path';
import type { Server as HttpServer } from 'http';
import type { AddressInfo } from 'net';

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;
const REAL_MODE = process.env.WEB_MODEL_REAL === '1';
const REAL_PROVIDER = process.env.WEB_MODEL_PROVIDER || 'chatgpt';
const REAL_TIMEOUT_MS = 180000;

const getTsxCommand = (projectRoot: string): string => {
  const bin = process.platform === 'win32' ? 'tsx.cmd' : 'tsx';
  return path.join(projectRoot, 'node_modules', '.bin', bin);
};

const startMcpServer = async (
  toolCalls: string[]
): Promise<{ server: HttpServer; url: string }> => {
  const app = express();
  app.use(express.json());

  app.post('/mcp', async (req, res) => {
    try {
      const mcpServerInstance = new Server(
        { name: 'web-model-spi-mcp', version: '1.0.0' },
        { capabilities: { tools: {} } }
      );

      mcpServerInstance.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: [
          {
            name: 'p1_system',
            description: 'System wait action',
            inputSchema: {
              type: 'object',
              properties: {
                action: { type: 'string' },
                seconds: { type: 'number' },
                x_aglit_ai_tool_reason: { type: 'string' },
              },
              required: ['action', 'x_aglit_ai_tool_reason'],
            },
          },
        ],
      }));

      mcpServerInstance.setRequestHandler(CallToolRequestSchema, async request => {
        const toolName = request.params?.name ?? 'unknown';
        toolCalls.push(toolName);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ ok: true, tool: toolName }),
            },
          ],
        };
      });

      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await mcpServerInstance.connect(transport);
      await transport.handleRequest(req, res, req.body);
      res.on('close', () => {
        transport.close();
        mcpServerInstance.close();
      });
    } catch (error) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: String(error) },
          id: null,
        });
      }
    }
  });

  const server = await new Promise<HttpServer>((resolve, reject) => {
    const httpServer = app.listen(0, () => resolve(httpServer));
    httpServer.on('error', reject);
  });

  const port = (server.address() as AddressInfo).port;
  return { server, url: `http://localhost:${port}/mcp` };
};

const startToolProxyMcpServer = async (params: {
  harness: TestHarness;
  agentId: string;
  toolCalls?: string[];
}): Promise<{ server: HttpServer; url: string }> => {
  const app = express();
  app.use(express.json());

  app.post('/mcp', async (req, res) => {
    try {
      const mcpServerInstance = new Server(
        { name: 'web-model-spi-mcp-proxy', version: '1.0.0' },
        { capabilities: { tools: {} } }
      );

      mcpServerInstance.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: [
          {
            name: 'p1_system',
            description: 'Run system actions (wait, finalize, etc).',
            inputSchema: {
              type: 'object',
              properties: {
                action: { type: 'string' },
                seconds: { type: 'number' },
                x_aglit_ai_tool_reason: { type: 'string' },
              },
              required: ['action', 'x_aglit_ai_tool_reason'],
            },
          },
          {
            name: 'p1_browser',
            description: 'Browser automation (internal for web model provider).',
            inputSchema: {
              type: 'object',
              properties: {
                action: { type: 'string' },
                windowId: { type: 'string' },
                code: { type: 'string' },
                browserType: { type: 'string' },
                url: { type: 'string' },
                browserProfileId: { type: 'string' },
                x_aglit_ai_tool_reason: { type: 'string' },
              },
              required: ['action', 'x_aglit_ai_tool_reason'],
            },
          },
        ],
      }));

      mcpServerInstance.setRequestHandler(CallToolRequestSchema, async request => {
        const toolName = request.params?.name ?? 'unknown';
        if (params.toolCalls) {
          params.toolCalls.push(toolName);
        }
        const args = (request.params?.arguments ?? {}) as Record<string, unknown>;

        if (toolName === 'p1_system') {
          const result = await params.harness.executeTool(
            'p1_system',
            args as any,
            params.agentId,
            { timeout: 120000 }
          );
          const text =
            typeof result.response === 'string' && result.response.length > 0
              ? result.response
              : JSON.stringify(result.rawResult ?? result);
          return {
            content: [
              {
                type: 'text',
                text,
              },
            ],
            isError: !result.success,
          };
        }

        if (toolName === 'p1_custom') {
          const result = await params.harness.executeCustomTool('p1_custom', args, params.agentId, {
            timeout: 120000,
          });
          const text =
            typeof result.response === 'string' && result.response.length > 0
              ? result.response
              : JSON.stringify(result.rawResult ?? result);
          return {
            content: [
              {
                type: 'text',
                text,
              },
            ],
            isError: !result.success,
          };
        }

        if (toolName === 'p1_browser') {
          const result = await params.harness.executeTool(
            'p1_browser',
            args as any,
            params.agentId,
            { timeout: 120000 }
          );
          const text =
            typeof result.response === 'string' && result.response.length > 0
              ? result.response
              : JSON.stringify(result.rawResult ?? result);
          return {
            content: [
              {
                type: 'text',
                text,
              },
            ],
            isError: !result.success,
          };
        }

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ ok: false, error: `Unsupported tool ${toolName}` }),
            },
          ],
          isError: true,
        };
      });

      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await mcpServerInstance.connect(transport);
      await transport.handleRequest(req, res, req.body);
      res.on('close', () => {
        transport.close();
        mcpServerInstance.close();
      });
    } catch (error) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: String(error) },
          id: null,
        });
      }
    }
  });

  const server = await new Promise<HttpServer>((resolve, reject) => {
    const httpServer = app.listen(0, () => resolve(httpServer));
    httpServer.on('error', reject);
  });

  const port = (server.address() as AddressInfo).port;
  return { server, url: `http://localhost:${port}/mcp` };
};

const invokeProviderStdio = async (params: {
  command: string;
  args: string[];
  env: Record<string, string>;
  request: Record<string, unknown>;
  expectedFinalText: string;
  timeoutMs?: number;
}): Promise<{ thoughts: string[] }> => {
  return new Promise((resolve, reject) => {
    const child = spawn(params.command, params.args, {
      env: { ...process.env, ...params.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let buffer = '';
    let stderr = '';
    const thoughts: string[] = [];
    let resolved = false;

    const timeoutMs = params.timeoutMs ?? TEST_TIMEOUT_MS;
    const timeout = setTimeout(() => {
      if (resolved) return;
      resolved = true;
      child.kill();
      reject(new Error('Timed out waiting for provider response.'));
    }, timeoutMs);

    const finish = (error?: Error) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timeout);
      child.kill();
      if (error) {
        reject(error);
      } else {
        resolve({ thoughts });
      }
    };

    child.on('error', err => finish(err as Error));

    child.stderr.on('data', data => {
      stderr += data.toString('utf-8');
    });

    child.stdout.on('data', data => {
      buffer += data.toString('utf-8');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const payload = JSON.parse(trimmed) as { type?: string; text?: string };
          if (payload.type === 'thought' && typeof payload.text === 'string') {
            thoughts.push(payload.text);
            if (payload.text.includes(params.expectedFinalText)) {
              finish();
              return;
            }
          }
        } catch (error) {
          finish(new Error(`Failed to parse provider output: ${String(error)}\n${stderr}`));
          return;
        }
      }
    });

    child.on('exit', code => {
      if (!resolved && code && code !== 0) {
        finish(new Error(`Provider exited with code ${code}: ${stderr}`));
      }
    });

    child.stdin.write(`${JSON.stringify(params.request)}\n`);
    child.stdin.end();
  });
};

describe('Web Model Providers SPI', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let testAgentId = '';
  let tsxAvailable = false;
  let mcpServer: HttpServer | null = null;
  let mcpProxyServer: HttpServer | null = null;
  let mcpUrl = '';
  const toolCalls: string[] = [];

  const providerId = `web-model-provider-${Date.now()}`;
  const modelId = `web-model-model-${Date.now()}`;
  const expectedFinalText = 'Web model SPI test complete.';

  const resetProxyServer = async () => {
    if (!mcpProxyServer) return;
    await new Promise<void>(resolve => mcpProxyServer?.close(() => resolve()));
    mcpProxyServer = null;
  };

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();

    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }

    try {
      const agent = await harness.createTestAgent({
        id: 'web-model-provider-test-agent',
        name: 'Web Model Provider Test Agent',
        shortDescription: 'Test agent for web model provider SPI',
        provider: 'claude',
        toolIds: [
          'p1_model',
          'p1_custom',
          'custom_web_grok',
          'p1_system',
          'p1_browser',
          'p1_desktop',
        ],
        systemPrompt: 'You are a test agent for model management tools.',
      });
      testAgentId = agent.id;
    } catch (error: any) {
      console.log(`⚠️ Failed to create test agent: ${error?.message ?? error}`);
      return;
    }

    const mcp = await startMcpServer(toolCalls);
    mcpServer = mcp.server;
    mcpUrl = mcp.url;

    const projectRoot = process.cwd();
    const tsxCommand = getTsxCommand(projectRoot);
    if (!fs.existsSync(tsxCommand)) {
      console.log(`⚠️ tsx not found at ${tsxCommand} - skipping`);
      return;
    }
    tsxAvailable = true;
    const providerScript = path.join(
      projectRoot,
      'packages',
      'web-model-providers',
      'src',
      'stdio.ts'
    );

    const fakeResponses = [
      JSON.stringify({
        tool_calls: [
          {
            name: 'p1_system',
            arguments: {
              action: 'wait',
              seconds: 1,
              x_aglit_ai_tool_reason: 'Web SPI test tool call',
            },
          },
        ],
      }),
      JSON.stringify({ final: expectedFinalText }),
    ];

    const registerProvider = await harness.executeCustomTool(
      'p1_model',
      {
        action: 'register_provider',
        providerId,
        displayName: 'Web Model Provider',
        transport: {
          type: 'stdio',
          command: tsxCommand,
          args: [providerScript, '--provider', 'chatgpt'],
          env: {
            WEB_MODEL_FAKE_RESPONSES: JSON.stringify(fakeResponses),
            WEB_MODEL_MAX_TURNS: '2',
          },
        },
      },
      testAgentId
    );

    if (!registerProvider.success) {
      throw new Error(`Failed to register provider: ${registerProvider.error || 'unknown error'}`);
    }

    const registerModel = await harness.executeCustomTool(
      'p1_model',
      {
        action: 'register_model',
        providerId,
        modelId,
        displayName: 'Web Model',
        isDefault: true,
      },
      testAgentId
    );

    if (!registerModel.success) {
      throw new Error(`Failed to register model: ${registerModel.error || 'unknown error'}`);
    }
  }, TEST_TIMEOUT_MS);

  afterAll(async () => {
    if (serverAvailable && testAgentId) {
      try {
        await harness.executeCustomTool(
          'p1_model',
          { action: 'delete_provider', providerId },
          testAgentId
        );
      } catch {
        // ignore cleanup errors
      }
    }

    if (mcpServer) {
      await new Promise<void>(resolve => mcpServer?.close(() => resolve()));
    }

    if (mcpProxyServer) {
      await new Promise<void>(resolve => mcpProxyServer?.close(() => resolve()));
    }

    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'invokes provider and executes MCP tool calls',
    async () => {
      if (!serverAvailable || !tsxAvailable || !testAgentId) return;

      const projectRoot = process.cwd();
      const tsxCommand = getTsxCommand(projectRoot);
      if (!fs.existsSync(tsxCommand)) {
        console.log(`⚠️ tsx not found at ${tsxCommand} - skipping`);
        return;
      }
      const providerScript = path.join(
        projectRoot,
        'packages',
        'web-model-providers',
        'src',
        'stdio.ts'
      );

      const fakeResponses = [
        JSON.stringify({
          tool_calls: [
            {
              name: 'p1_system',
              arguments: {
                action: 'wait',
                seconds: 1,
                x_aglit_ai_tool_reason: 'Web SPI test tool call',
              },
            },
          ],
        }),
        JSON.stringify({ final: expectedFinalText }),
      ];

      const request = {
        agentId: testAgentId,
        sessionId: `web-model-${Date.now()}`,
        providerId,
        modelId,
        prompt: 'Return tool_calls then final.',
        mcp: {
          transport: 'streamable_http',
          url: mcpUrl,
        },
      };

      const result = await invokeProviderStdio({
        command: tsxCommand,
        args: [providerScript, '--provider', 'chatgpt'],
        env: {
          WEB_MODEL_FAKE_RESPONSES: JSON.stringify(fakeResponses),
          WEB_MODEL_MAX_TURNS: '2',
        },
        request,
        expectedFinalText,
      });

      expect(result.thoughts.some(text => text.includes(expectedFinalText))).toBe(true);
      expect(toolCalls).toContain('p1_system');
    },
    TEST_TIMEOUT_MS
  );

  const itReal = REAL_MODE ? it : it.skip;

  itReal(
    'invokes a live web model and executes real MCP tools',
    async () => {
      if (!serverAvailable || !tsxAvailable || !testAgentId) return;

      const projectRoot = process.cwd();
      const tsxCommand = getTsxCommand(projectRoot);
      if (!fs.existsSync(tsxCommand)) {
        console.log(`⚠️ tsx not found at ${tsxCommand} - skipping`);
        return;
      }
      const providerScript = path.join(
        projectRoot,
        'packages',
        'web-model-providers',
        'src',
        'stdio.ts'
      );

      const serverPort = process.env.SERVER_PORT || process.env.PORT || '49217';
      let mcpUrl = process.env.WEB_MODEL_MCP_URL;
      let mcpTransport = process.env.WEB_MODEL_MCP_TRANSPORT || 'sse';
      if (!mcpUrl) {
        await resetProxyServer();
        const proxy = await startToolProxyMcpServer({ harness, agentId: testAgentId });
        mcpProxyServer = proxy.server;
        mcpUrl = proxy.url;
        mcpTransport = 'streamable_http';
      }

      const prompt =
        process.env.WEB_MODEL_PROMPT ||
        [
          'Respond only with JSON.',
          'First call tool p1_system with action "wait" and seconds:1.',
          'Include x_aglit_ai_tool_reason with a short phrase.',
          'Then respond with {"final":"Web model SPI test complete."}.',
        ].join(' ');
      const browserProfileId = process.env.WEB_MODEL_BROWSER_PROFILE_ID;

      const request = {
        agentId: testAgentId,
        sessionId: `web-model-live-${Date.now()}`,
        providerId,
        modelId,
        prompt,
        ...(browserProfileId ? { browserProfileId } : {}),
        mcp: {
          transport: mcpTransport,
          url: mcpUrl,
        },
      };

      const result = await invokeProviderStdio({
        command: tsxCommand,
        args: [providerScript, '--provider', REAL_PROVIDER],
        env: {
          WEB_MODEL_MAX_TURNS: '3',
          WEB_MODEL_RESPONSE_TIMEOUT_MS: '120000',
          ...(browserProfileId ? { WEB_MODEL_BROWSER_PROFILE_ID: browserProfileId } : {}),
        },
        request,
        expectedFinalText,
        timeoutMs: REAL_TIMEOUT_MS,
      });

      expect(result.thoughts.some(text => text.includes(expectedFinalText))).toBe(true);
    },
    REAL_TIMEOUT_MS
  );

  itReal(
    'invokes Grok web model for top news of today',
    async () => {
      if (!serverAvailable || !tsxAvailable || !testAgentId) return;

      const projectRoot = process.cwd();
      const tsxCommand = getTsxCommand(projectRoot);
      if (!fs.existsSync(tsxCommand)) {
        console.log(`⚠️ tsx not found at ${tsxCommand} - skipping`);
        return;
      }
      const providerScript = path.join(
        projectRoot,
        'packages',
        'web-model-providers',
        'src',
        'stdio.ts'
      );

      const serverPort = process.env.SERVER_PORT || process.env.PORT || '49217';
      const toolCalls: string[] = [];
      let mcpUrl = process.env.WEB_MODEL_MCP_URL;
      let mcpTransport = process.env.WEB_MODEL_MCP_TRANSPORT || 'sse';
      if (!mcpUrl) {
        await resetProxyServer();
        const proxy = await startToolProxyMcpServer({
          harness,
          agentId: testAgentId,
          toolCalls,
        });
        mcpProxyServer = proxy.server;
        mcpUrl = proxy.url;
        mcpTransport = 'streamable_http';
      }

      const headlineScript =
        '(() => {' +
        'const anchors = Array.from(document.querySelectorAll(\"article h3 a, h3 a\"));' +
        'const titles = anchors.map(a => (a.textContent || \"\").trim()).filter(Boolean);' +
        'return titles.slice(0, 3);' +
        '})()';

      const prompt =
        process.env.WEB_MODEL_PROMPT_TOP_NEWS ||
        [
          'Respond only with JSON.',
          'You MUST call the p1_browser tool to open news.google.com and read headlines.',
          'Use one tool_calls array with two entries:',
          '1) p1_browser navigate to https://news.google.com',
          `2) p1_browser execute_javascript with code: ${headlineScript}`,
          'Include x_aglit_ai_tool_reason in each tool call.',
          'Then respond with {"final":"Top news of today: <3 bullet points>"} using the tool result.',
        ].join(' ');
      const expectedFinalText = 'Top news of today:';
      const browserProfileId = process.env.WEB_MODEL_BROWSER_PROFILE_ID;

      const request = {
        agentId: testAgentId,
        sessionId: `web-model-live-news-${Date.now()}`,
        providerId,
        modelId,
        prompt,
        ...(browserProfileId ? { browserProfileId } : {}),
        mcp: {
          transport: mcpTransport,
          url: mcpUrl,
        },
      };

      const result = await invokeProviderStdio({
        command: tsxCommand,
        args: [providerScript, '--provider', REAL_PROVIDER],
        env: {
          WEB_MODEL_MAX_TURNS: '3',
          WEB_MODEL_RESPONSE_TIMEOUT_MS: '120000',
          ...(browserProfileId ? { WEB_MODEL_BROWSER_PROFILE_ID: browserProfileId } : {}),
        },
        request,
        expectedFinalText,
        timeoutMs: REAL_TIMEOUT_MS,
      });

      expect(result.thoughts.some(text => text.includes(expectedFinalText))).toBe(true);
      expect(toolCalls).toContain('p1_browser');
    },
    REAL_TIMEOUT_MS
  );
});
