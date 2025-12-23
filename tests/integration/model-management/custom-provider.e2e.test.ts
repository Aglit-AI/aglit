import { spawn } from 'child_process';
import express from 'express';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import path from 'path';
import { z } from 'zod';
import type { Server as HttpServer } from 'http';

import { TestHarness } from '../helpers/tool-test-harness';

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
        mcpServerInstance.registerTool(
          'p1_system_todo',
          {
            title: 'Todo Tool',
            description: 'Test MCP todo tool',
            inputSchema: z
              .object({
                action: z.string().optional(),
                x_aglit_ai_tool_reason: z.string().optional(),
              })
              .passthrough(),
          },
          async () => ({
            content: [{ type: 'text', text: 'ok' }],
          })
        );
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
    serverAvailable = await harness.ensureServerAvailable();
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

    await startMcpHttpServer();

    const registerProvider = await harness.executeTool(
      'p1_model_management_provider',
      {
        action: 'register',
        providerId,
        displayName: 'SPI Test Provider',
        transport: {
          type: 'stdout',
          url: `http://localhost:${spiPort}/v1/createChat`,
        },
        x_aglit_ai_tool_reason: 'Test: register SPI provider',
      },
      'root-agent'
    );
    expect(registerProvider.success).toBe(true);

    const registerModel = await harness.executeTool(
      'p1_model_management_model',
      {
        action: 'register',
        providerId,
        modelId,
        displayName: 'SPI Test Model',
        supportsVision: false,
        isDefault: true,
        x_aglit_ai_tool_reason: 'Test: register SPI model',
      },
      'root-agent'
    );
    expect(registerModel.success).toBe(true);
  });

  afterAll(async () => {
    if (serverAvailable) {
      try {
        await harness.executeTool(
          'p1_model_management_provider',
          { action: 'delete', providerId },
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
      throw new Error('Server not available. Start with "pnpm run dev".');
    }

    const testRegistration = await harness.executeTool(
      'p1_model_management_test_registration',
      {
        agentId: 'root-agent',
        providerId,
        modelId,
        prompt: 'Return a short thought.',
        x_aglit_ai_tool_reason: 'Test: invoke SPI provider with MCP',
      },
      'root-agent'
    );
    expect(testRegistration.success).toBe(true);
  }, 60000);

  it('invokes SPI createChat with MCP URL', async () => {
    if (!serverAvailable) {
      throw new Error('Server not available. Start with "pnpm run dev".');
    }

    const testRegistration = await harness.executeTool(
      'p1_model_management_test_registration',
      {
        agentId: 'root-agent',
        providerId,
        modelId,
        prompt: 'Return a short thought.',
        mcp: {
          transport: 'streamable_http',
          url: `http://localhost:${mcpPort}/mcp`,
        },
        x_aglit_ai_tool_reason: 'Test: invoke SPI provider with MCP URL',
      },
      'root-agent'
    );
    expect(testRegistration.success).toBe(true);
  }, 60000);
});
