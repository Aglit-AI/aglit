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

// Configuration
const SERVER_HOST = process.env.SERVER_HOST || '127.0.0.1'; // Use IPv4 explicitly
const SERVER_PORT = process.env.SERVER_PORT || '8081';
const DEFAULT_AGENT_ID = 'executive-assistant-default';

// Parse command line arguments
const args = process.argv.slice(2);
let agentId = DEFAULT_AGENT_ID;

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--agent-id' && i + 1 < args.length) {
    agentId = args[i + 1];
    break;
  }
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
let agentName = 'Enterprise Desktop';
let agentConfig: any = null;

async function getAgentConfig() {
  try {
    // Try to fetch agent config from the backend
    const url = `http://${SERVER_HOST}:${SERVER_PORT}/agents/${agentId}`;
    const response = await makeHttpRequest(url);
    agentConfig = response;
    agentName = response.name || 'Executive Assistant';
    process.stderr.write(`✅ [MCP Stdio] Loaded agent config: ${agentName}\n`);
  } catch (error) {
    process.stderr.write(`⚠️  [MCP Stdio] Could not load agent config, using default name: ${error}\n`);
    // Default to Executive Assistant for executive-assistant-default
    if (agentId === 'executive-assistant-default') {
      agentName = 'Executive Assistant';
    }
  }
}

// Server will be created after loading agent config
let server: Server | null = null;

// Setup MCP handlers function
function setupMCPHandlers(server: Server) {
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    try {
      process.stderr.write(`🔍 [MCP Stdio] Fetching tools for agent: ${agentId}\n`);
      
      // Make request to our HTTP endpoint
      const url = `http://${SERVER_HOST}:${SERVER_PORT}/${agentId}/mcp/tools`;
      const response = await makeHttpRequest(url);
      
      process.stderr.write(`✅ [MCP Stdio] Retrieved ${response.tools?.length || 0} tools\n`);
      
      return {
        tools: response.tools || [],
      };
    } catch (error) {
      process.stderr.write(`❌ [MCP Stdio] Failed to fetch tools: ${error}\n`);
      throw new Error(`Failed to fetch tools: ${error instanceof Error ? error.message : error}`);
    }
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
      const toolName = request.params.name;
      const args = request.params.arguments || {};
      
      process.stderr.write(`🔧 [MCP Stdio] Executing tool: ${toolName} with args: ${JSON.stringify(args)}\n`);
      
      // Call the agent tool execution endpoint
      const url = `http://${SERVER_HOST}:${SERVER_PORT}/agents/${agentId}/tools/execute`;
      const response = await makeHttpRequest(url, {
        method: 'POST',
        body: {
          jsonrpc: '2.0',
          id: 1,
          params: {
            name: toolName,
            arguments: args,
          },
          _meta: {
            userId: 'claude-desktop-user', // Default user for Claude Desktop
          }
        },
      });
      
      process.stderr.write(`✅ [MCP Stdio] Tool execution completed: ${toolName}\n`);
      
      // Return the response in MCP format
      // Extract just the formatted text content, not the entire JSON structure
      let textContent = '';
      
      if (response.result && response.result.content && Array.isArray(response.result.content)) {
        // Extract text from the content array
        textContent = response.result.content
          .filter((item: any) => item.type === 'text')
          .map((item: any) => item.text)
          .join('\n');
      } else if (typeof response.result === 'string') {
        textContent = response.result;
      } else {
        // Fallback to JSON string if we can't extract text
        textContent = JSON.stringify(response.result, null, 2);
      }
      
      return {
        content: [
          {
            type: 'text',
            text: textContent,
            mimeType: 'text/markdown',
          },
        ],
        isError: response.result?.is_error || false,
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
    process.stderr.write(`🚀 [MCP Stdio] Starting MCP server for agent: ${agentId}\n`);
    process.stderr.write(`🔗 [MCP Stdio] Backend URL: http://${SERVER_HOST}:${SERVER_PORT}\n`);
    
    // Test connection to backend
    try {
      const healthUrl = `http://${SERVER_HOST}:${SERVER_PORT}/health`;
      await makeHttpRequest(healthUrl);
      process.stderr.write(`✅ [MCP Stdio] Backend health check passed\n`);
    } catch (error) {
      process.stderr.write(`⚠️  [MCP Stdio] Backend health check failed, but continuing: ${error}\n`);
    }
    
    // Load agent configuration
    await getAgentConfig();
    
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
    process.stderr.write(`📋 [MCP Stdio] Agent: ${agentName} (${agentId})\n`);
    process.stderr.write(`🔧 [MCP Stdio] Use this server with Claude Desktop by adding it to your config\n`);
    
  } catch (error) {
    process.stderr.write(`❌ [MCP Stdio] Failed to start server: ${error}\n`);
    process.exit(1);
  }
}

// Handle graceful shutdown
process.on('SIGINT', () => {
  process.stderr.write(`\n🛑 [MCP Stdio] Shutting down MCP server...\n`);
  process.exit(0);
});

process.on('SIGTERM', () => {
  process.stderr.write(`\n🛑 [MCP Stdio] Shutting down MCP server...\n`);
  process.exit(0);
});

// Start the server
if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`❌ [MCP Stdio] Startup failed: ${error}\n`);
    process.exit(1);
  });
}