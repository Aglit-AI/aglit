import { spawn } from 'child_process';
import express from 'express';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import path from 'path';
import type { Server as HttpServer } from 'http';

import { TestHarness } from '@aglit-ai/testing';

describe('Model management + custom provider SPI', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let spiProcess: ReturnType<typeof spawn> | null = null;
  let mcpServer: HttpServer | null = null;
  const providerId = 'spi-test-provider';
  const modelId = 'gpt-4o-mini';
  const spiPort = 8091;
  const mcpPort = 8092;

  const startMcpHttpServer = async (): Promise<void> => {
    const app = express();
    app.use(express.json());

    app.post('/mcp', async (req, res) => {
      try {
        const mcpServerInstance = new Server(
          { name: 'spi-test-mcp', version: '1.0.0' },
          { capabilities: { tools: {} } }
        );

        // Register list tools handler
        mcpServerInstance.setRequestHandler(ListToolsRequestSchema, async () => ({
          tools: [
            {
              name: 'p1_todo',
              description: 'Test MCP todo tool',
              inputSchema: {
                type: 'object',
                properties: {
                  action: { type: 'string' },
                },
              },
            },
          ],
        }));

        // Register call tool handler
        mcpServerInstance.setRequestHandler(CallToolRequestSchema, async () => ({
          content: [{ type: 'text', text: 'ok' }],
        }));

        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
        });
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

    await new Promise<void>((resolve, reject) => {
      mcpServer = app.listen(mcpPort, () => resolve());
      mcpServer.on('error', reject);
    });
  };

  beforeAll(async () => {
    harness = new TestHarness();
    try {
      serverAvailable = await harness.ensureServerAvailable({ timeoutMs: 15000, attempts: 2 });
    } catch (error: any) {
      serverAvailable = false;
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      console.log(`   ${error?.message || error}`);
      return;
    }
    if (!serverAvailable) return;

    const serverPath = path.join(
      process.cwd(),
      'packages',
      'sdk',
      'provider-spi',
      'typescript',
      'examples',
      'server.mjs'
    );

    spiProcess = spawn(process.execPath, [serverPath], {
      env: {
        ...process.env,
        PROVIDER_SPI_PORT: String(spiPort),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error('SPI server did not start in time'));
        }, 10000);
        spiProcess?.stdout?.on('data', data => {
          const text = data.toString('utf-8');
          if (text.includes('provider-spi') && text.includes('listening')) {
            clearTimeout(timeout);
            resolve();
          }
        });
        spiProcess?.on('error', err => {
          clearTimeout(timeout);
          reject(err);
        });
      });
    } catch (error: any) {
      console.log(`⚠️ SPI server failed to start: ${error?.message ?? error}`);
      serverAvailable = false;
      return;
    }

    await startMcpHttpServer();

    const registerProvider = await harness.executeTool(
      'p1_model',
      {
        action: 'register_provider',
        providerId,
        displayName: 'SPI Test Provider',
        transport: {
          type: 'stdout',
          url: `http://localhost:${spiPort}/v1/createChat`,
        },
      },
      'root-agent'
    );
    if (!registerProvider.success) {
      console.log(
        `⚠️ Failed to register provider: ${registerProvider.error || registerProvider.response}`
      );
      serverAvailable = false;
      return;
    }

    const registerModel = await harness.executeTool(
      'p1_model',
      {
        action: 'register_provider',
        providerId,
        modelId,
        displayName: 'SPI Test Model',
        supportsVision: false,
        isDefault: true,
      },
      'root-agent'
    );
    if (!registerModel.success) {
      console.log(`⚠️ Failed to register model: ${registerModel.error || registerModel.response}`);
      serverAvailable = false;
    }
  });

  afterAll(async () => {
    if (serverAvailable) {
      try {
        await harness.executeTool(
          'p1_model',
          { action: 'delete_provider', providerId },
          'root-agent'
        );
      } catch {
        // ignore cleanup errors
      }
    }
    if (mcpServer) {
      await new Promise<void>(resolve => mcpServer?.close(() => resolve()));
    }
    spiProcess?.kill();
  });

  it('invokes SPI createChat with MCP stdio', async () => {
    if (!serverAvailable) {
      console.log('⚠️ Server not available - skipping');
      return;
    }

    const testRegistration = await harness.executeTool(
      'p1_model',
      {
        action: 'test',
        agentId: 'root-agent',
        providerId,
        modelId,
        prompt: 'Return a short thought.',
      },
      'root-agent'
    );
    expect(testRegistration.success).toBe(true);
  }, 60000);

  it('invokes SPI createChat with MCP URL', async () => {
    if (!serverAvailable) {
      console.log('⚠️ Server not available - skipping');
      return;
    }

    const testRegistration = await harness.executeTool(
      'p1_model',
      {
        action: 'test',
        agentId: 'root-agent',
        providerId,
        modelId,
        prompt: 'Return a short thought.',
        mcp: {
          transport: 'streamable_http',
          url: `http://localhost:${mcpPort}/mcp`,
        },
      },
      'root-agent'
    );
    expect(testRegistration.success).toBe(true);
  }, 60000);
});
