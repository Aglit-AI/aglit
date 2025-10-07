#!/usr/bin/env node

/**
 * Standalone MCP Server for Claude Desktop Integration
 *
 * This server acts as a bridge between Claude Desktop (stdio MCP protocol)
 * and your existing HTTP-based MCP implementation. It allows Claude Desktop
 * to access your tools while keeping your existing frontend/backend architecture.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import * as http from 'http';
import { URL } from 'url';
import * as fs from 'fs';
import * as path from 'path';
import { initializeCliEnvironment, type CliBootstrapServices } from '../bootstrap/cli-environment';
import { PathManager } from '@aglit-ai/types';

// Configuration
const SERVER_HOST = process.env.SERVER_HOST || 'localhost'; // Use localhost to support both IPv4/IPv6
const SERVER_PORT = process.env.SERVER_PORT || '49117';
const DEFAULT_AGENT_ID = 'executive-assistant-default';

// Parse command line arguments
const args = process.argv.slice(2);
let agentId = DEFAULT_AGENT_ID;
let agentVersion: string | undefined;
let sessionPath: string | undefined;
let sessionIdArg: string | undefined;

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--agent-id' && i + 1 < args.length) {
    agentId = args[i + 1];
  } else if (args[i] === '--version' && i + 1 < args.length) {
    agentVersion = args[i + 1];
  } else if (args[i] === '--session-path' && i + 1 < args.length) {
    sessionPath = args[i + 1];
  } else if (args[i] === '--session-id' && i + 1 < args.length) {
    sessionIdArg = args[i + 1];
  }
}

const USE_LOCAL_SERVICES = process.env.AGLIT_MCP_USE_LOCAL_SERVICES === '1';
let cliServices: CliBootstrapServices | null = null;
let cachedAgentConfig: any = null;

async function ensureLocalServices(): Promise<CliBootstrapServices> {
  if (!cliServices) {
    cliServices = await initializeCliEnvironment();
  }
  return cliServices;
}

// HTTP client helper function
function makeHttpRequest(url: string, options: any = {}): Promise<any> {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(url);
    const requestOptions = {
      hostname: parsedUrl.hostname,
      port: parsedUrl.port || (parsedUrl.protocol === 'https:' ? 443 : 80),
      path: parsedUrl.pathname + parsedUrl.search,
      method: options.method || 'GET',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...options.headers,
      },
    };

    const req = http.request(requestOptions, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });

      res.on('end', () => {
        try {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            const result = data ? JSON.parse(data) : {};
            resolve(result);
          } else {
            reject(new Error(`HTTP ${res.statusCode}: ${data}`));
          }
        } catch (error) {
          reject(new Error(`Failed to parse response: ${error}`));
        }
      });
    });

    req.on('error', (error) => {
      reject(error);
    });

    if (options.body) {
      req.write(JSON.stringify(options.body));
    }

    req.end();
  });
}

// Get agent configuration for proper naming
let agentName = 'Aglit AI';
let agentConfig: any = null;

async function getAgentConfig() {
  if (USE_LOCAL_SERVICES) {
    try {
      const { agentManagementService } = await ensureLocalServices();
      const config = await agentManagementService.getAgent(agentId);
      if (!config) {
        throw new Error(`Agent ${agentId} not found in local storage`);
      }
      agentConfig = config;
      cachedAgentConfig = config;
      agentName = config.name || agentName;
      process.stderr.write(`✅ [MCP Stdio] Loaded agent config locally: ${agentName}\n`);
      return;
    } catch (error) {
      process.stderr.write(`❌ [MCP Stdio] Failed to load local agent config: ${error}\n`);
      throw error;
    }
  }

  try {
    // Try to fetch agent config from the backend
    const url = `http://${SERVER_HOST}:${SERVER_PORT}/agents/${agentId}`;
    const response = await makeHttpRequest(url);
    agentConfig = response;
    agentName = response.name || 'Executive Assistant';
    process.stderr.write(`✅ [MCP Stdio] Loaded agent config: ${agentName}\n`);
  } catch (error) {
    process.stderr.write(`⚠️  [MCP Stdio] Could not load agent config, using default name: ${error}\n`);
  }
}

// Server will be created after loading agent config
let server: Server | null = null;

// Use AGLIT_SESSION_ID from environment if available, otherwise generate random UUID
// This allows sessions to persist across conversation resumes
const crypto = require('crypto');
const mcpSessionId = sessionIdArg
  || process.env.AGLIT_SESSION_ID
  || sessionPath?.split('/').pop()
  || crypto.randomUUID();
process.stderr.write(`📝 [MCP Stdio] Session ID: ${mcpSessionId}${process.env.AGLIT_SESSION_ID ? ' (from AGLIT_SESSION_ID env)' : sessionPath ? ' (from session path)' : ' (random UUID)'}\n`);

let resolvedSessionPath: string | null = sessionPath ?? null;
let resolvingSessionPath: Promise<string | undefined> | null = null;

async function ensureSessionPath(): Promise<string | undefined> {
  if (resolvedSessionPath !== null) {
    return resolvedSessionPath || undefined;
  }

  if (!resolvingSessionPath) {
    resolvingSessionPath = (async () => {
      const fallback = process.env.AGLIT_SESSION_PATH;
      const candidateSessionId = sessionIdArg || mcpSessionId;

      if (!candidateSessionId) {
        return fallback;
      }

      try {
        if (USE_LOCAL_SERVICES) {
          const services = await ensureLocalServices();
          const derivedPath = services.sessionManager.getSessionPath(agentId, candidateSessionId);
          resolvedSessionPath = derivedPath;
          return derivedPath;
        }

        const userData = PathManager.getUserDataPath();
        const derivedPath = path.join(userData, 'agents', agentId, 'sessions', candidateSessionId);
        await fs.promises.mkdir(derivedPath, { recursive: true });
        resolvedSessionPath = derivedPath;
        return derivedPath;
      } catch (error) {
        process.stderr.write(`⚠️  [MCP Stdio] Failed to resolve session path from session ID: ${error}\n`);
        resolvedSessionPath = fallback ?? null;
        return fallback;
      }
    })();
  }

  return resolvingSessionPath;
}

// Setup MCP handlers function
function setupMCPHandlers(server: Server) {
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    try {
      process.stderr.write(`🔍 [MCP Stdio] Fetching tools for agent: ${agentId}${agentVersion ? ` version: ${agentVersion}` : ''}\n`);
      let tools: any[] = [];

      if (USE_LOCAL_SERVICES) {
        const services = await ensureLocalServices();
        const localAgent = cachedAgentConfig || (await services.agentManagementService.getAgent(agentId));
        if (!localAgent) {
          throw new Error(`Agent ${agentId} not found locally`);
        }
        cachedAgentConfig = localAgent;
        const toolIds: string[] = localAgent.toolIds || [];
        const toolContexts = localAgent.toolIdToAgentSpecificToolContext || {};
        const allTools = await services.toolsProviderService.getAllProviderTools();

        tools = toolIds.map((stableId: string) => {
          const context = toolContexts[stableId] || {};
          const toolMetadata = allTools.find(tool => {
            if (tool.id === stableId || tool.name === stableId) {
              return true;
            }
            return tool.name?.endsWith(`_${stableId}`);
          });

          const fullToolName = toolMetadata?.name || stableId;
          return {
            name: fullToolName,
            description: context.customDescription || toolMetadata?.description || `Tool: ${fullToolName}`,
            inputSchema: toolMetadata?.inputSchema || {
              type: 'object',
              properties: {},
              required: []
            }
          };
        });
      } else {
        // Get agent details from the agents endpoint to retrieve tool list
        const url = `http://${SERVER_HOST}:${SERVER_PORT}/agents/${agentId}`;
        const agentResponse = await makeHttpRequest(url);

        // Extract tools from agent configuration
        const toolIds = agentResponse.toolIds || [];
        const toolContexts = agentResponse.toolIdToAgentSpecificToolContext || {};

        // Fetch full tool metadata from the tools registry
        const toolsUrl = `http://${SERVER_HOST}:${SERVER_PORT}/user/tools`;
        const allToolsResponse = await makeHttpRequest(toolsUrl);
        const allTools = allToolsResponse.tools || [];

        tools = toolIds.map((stableId: string) => {
          const context = toolContexts[stableId] || {};
          const toolMetadata = allTools.find((t: any) => {
            if (t.id === stableId || t.name === stableId) return true;
            if (t.name?.endsWith(`_${stableId}`)) return true;
            return false;
          });

          const fullToolName = toolMetadata?.name || stableId;

          return {
            name: fullToolName,
            description: context.customDescription || toolMetadata?.description || `Tool: ${fullToolName}`,
            inputSchema: toolMetadata?.inputSchema || {
              type: 'object',
              properties: {},
              required: []
            }
          };
        });
      }

      process.stderr.write(`✅ [MCP Stdio] Retrieved ${tools.length} tools for agent ${agentId}\n`);

      return {
        tools: tools,
      };
    } catch (error) {
      process.stderr.write(`❌ [MCP Stdio] Failed to fetch tools: ${error}\n`);
      throw new Error(`Failed to fetch tools: ${error instanceof Error ? error.message : error}`);
    }
  });

  server.setRequestHandler(CallToolRequestSchema, async (request: any) => {
    try {
      const toolId = request.params.name;  // Tool ID is now the full ID (e.g., "1p_open_browser")
      const args = request.params.arguments || {};

      process.stderr.write(`🔧 [MCP Stdio] Executing tool: ${toolId} with args: ${JSON.stringify(args)}${agentVersion ? ` (version: ${agentVersion})` : ''}\n`);

      if (USE_LOCAL_SERVICES) {
        const services = await ensureLocalServices();
        const localAgent = cachedAgentConfig || (await services.agentManagementService.getAgent(agentId));
        if (!localAgent) {
          throw new Error(`Agent ${agentId} not found locally`);
        }
        cachedAgentConfig = localAgent;
        const toolContexts = localAgent.toolIdToAgentSpecificToolContext || {};
        const contextKeys = new Set<string>();
        contextKeys.add(toolId);
        const segments = toolId.split('_');
        if (segments.length >= 3 && segments[0] === '1p') {
          contextKeys.add(segments.slice(2).join('_'));
        }
        contextKeys.add(segments[segments.length - 1] || '');
        let toolContext: any = null;
        for (const key of contextKeys) {
          if (key && toolContexts[key]) {
            toolContext = toolContexts[key];
            break;
          }
        }
        const result = await services.toolsProviderService.executeTool(toolId, args, {
          agentId,
          sessionId: mcpSessionId,
          toolContext,
        });

        return {
          content: result.content,
          isError: result.isError || false,
        };
      }

      // Note: Tool approval is handled by the desktop app via SSE streaming for desktop sessions.
      // MCP clients (like Claude CLI) execute tools directly without approval checks.
      // The desktop app's AgentSessionDialog detects tool_start events and shows approval UI when needed.

      // Call the agent tool execution endpoint with version support
      const versionPath = agentVersion ? `/${agentVersion}` : '';
      const url = `http://${SERVER_HOST}:${SERVER_PORT}/agents/${agentId}${versionPath}/tools/execute`;
      const effectiveSessionPath = await ensureSessionPath();

      const response = await makeHttpRequest(url, {
        method: 'POST',
        body: {
          jsonrpc: '2.0',
          id: 1,
          params: {
            name: toolId,
            arguments: args,
          },
          context: {
            sessionId: mcpSessionId,
            agentId: agentId
          },
          _meta: {
            userId: '3p-integration',
            sessionId: mcpSessionId,
            conversationSessionId: mcpSessionId,
            sessionPath: effectiveSessionPath,
            conversationSessionPath: effectiveSessionPath,
          }
        },
      });

      process.stderr.write(`🔍 [MCP Stdio] Session path from args/env resolved to: ${effectiveSessionPath || 'NONE'}\n`);

      process.stderr.write(`✅ [MCP Stdio] Tool execution completed: ${toolId}\n`);

      if (response.result && response.result.content && Array.isArray(response.result.content)) {
        return {
          content: response.result.content,
          isError: response.result.isError || false,
        };
      }

      let textContent = '';
      if (typeof response.result === 'string') {
        textContent = response.result;
      } else if (response.result && typeof response.result === 'object') {
        textContent = JSON.stringify(response.result, null, 2);
      } else {
        textContent = String(response.result || 'No content');
      }

      return {
        content: [
          {
            type: 'text',
            text: textContent,
            mimeType: 'text/markdown',
          },
        ],
        isError: response.result?.isError || false,
      };

    } catch (error) {
      process.stderr.write(`❌ [MCP Stdio] Tool execution failed: ${error}\n`);

      // Return error in MCP format
      return {
        content: [
          {
            type: 'text',
            text: `Tool execution failed: ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
      };
    }
  });

  server.setRequestHandler(ListResourcesRequestSchema, async () => {
    return { resources: [] };
  });

  server.setRequestHandler(ReadResourceRequestSchema, async () => {
    throw new Error('Resource reading not implemented');
  });
}

// Start the server
async function main() {
  try {
    process.stderr.write(`🚀 [MCP Stdio] Starting MCP server for agent: ${agentId}${agentVersion ? ` (version: ${agentVersion})` : ' (latest)'}\n`);
    process.stderr.write(`🔗 [MCP Stdio] Backend URL: http://${SERVER_HOST}:${SERVER_PORT}\n`);
    process.stderr.write(`🆔 [MCP Stdio] Session ID: ${mcpSessionId}\n`);

    if (!USE_LOCAL_SERVICES) {
      // Test connection to backend
      try {
        const healthUrl = `http://${SERVER_HOST}:${SERVER_PORT}/health`;
        await makeHttpRequest(healthUrl);
        process.stderr.write(`✅ [MCP Stdio] Backend health check passed\n`);
      } catch (error) {
        process.stderr.write(`⚠️  [MCP Stdio] Backend health check failed, but continuing: ${error}\n`);
      }
    }

    // Load agent configuration
    await getAgentConfig();

    // Validate version if specified
    if (!USE_LOCAL_SERVICES && agentVersion && agentVersion !== 'latest') {
      try {
        const versionsUrl = `http://${SERVER_HOST}:${SERVER_PORT}/agents/${agentId}/versions`;
        const versionsResponse = await makeHttpRequest(versionsUrl);

        const availableVersions = versionsResponse.availableVersions?.map((v: any) => v.version) || [];
        if (!availableVersions.includes(agentVersion)) {
          process.stderr.write(`⚠️  [MCP Stdio] Warning: Version ${agentVersion} not found for agent ${agentId}\n`);
          process.stderr.write(`📋 [MCP Stdio] Available versions: ${availableVersions.join(', ')}\n`);
          process.stderr.write(`🔄 [MCP Stdio] Falling back to latest version\n`);
        } else {
          process.stderr.write(`✅ [MCP Stdio] Version ${agentVersion} validated for agent ${agentId}\n`);
        }
      } catch (error) {
        process.stderr.write(`⚠️  [MCP Stdio] Could not validate version, continuing: ${error}\n`);
      }
    }

    // Create server with proper agent name
    const serverName = agentName.toLowerCase().replace(/\s+/g, '-');
    server = new Server(
      {
        name: serverName,
        version: '1.0.0',
        description: `${agentName} - MCP Server for Claude Desktop`,
      },
      {
        capabilities: {
          tools: {},
          resources: {},
        },
      }
    );

    // Setup handlers
    setupMCPHandlers(server);

    const transport = new StdioServerTransport();
    await server.connect(transport);

    process.stderr.write(`✅ [MCP Stdio] MCP server connected via stdio\n`);
    process.stderr.write(`📋 [MCP Stdio] Agent: ${agentName} (${agentId}${agentVersion ? ` v${agentVersion}` : ' latest'})\n`);
    process.stderr.write(`🔧 [MCP Stdio] Use this server with Claude Desktop by adding it to your config\n`);

  } catch (error) {
    process.stderr.write(`❌ [MCP Stdio] Failed to start server: ${error}\n`);
    process.exit(1);
  }
}

// Handle graceful shutdown
process.on('SIGINT', async () => {
  process.stderr.write(`\n🛑 [MCP Stdio] Shutting down MCP server...\n`);

  // Cleanup background processes and browser sessions
  if (!USE_LOCAL_SERVICES) {
    try {
      const cleanupUrl = `http://${SERVER_HOST}:${SERVER_PORT}/cleanup`;
      await makeHttpRequest(cleanupUrl, { method: 'POST' });
      process.stderr.write(`✅ [MCP Stdio] Background cleanup completed\n`);
    } catch (error) {
      process.stderr.write(`⚠️ [MCP Stdio] Cleanup failed: ${error}\n`);
    }
  }

  process.exit(0);
});

process.on('SIGTERM', async () => {
  process.stderr.write(`\n🛑 [MCP Stdio] Shutting down MCP server...\n`);

  // Cleanup background processes and browser sessions
  if (!USE_LOCAL_SERVICES) {
    try {
      const cleanupUrl = `http://${SERVER_HOST}:${SERVER_PORT}/cleanup`;
      await makeHttpRequest(cleanupUrl, { method: 'POST' });
      process.stderr.write(`✅ [MCP Stdio] Background cleanup completed\n`);
    } catch (error) {
      process.stderr.write(`⚠️ [MCP Stdio] Cleanup failed: ${error}\n`);
    }
  }

  process.exit(0);
});

// Start the server
if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`❌ [MCP Stdio] Startup failed: ${error}\n`);
    process.exit(1);
  });
}
