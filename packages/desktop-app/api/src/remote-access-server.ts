/**
 * Remote Access Server
 *
 * Dedicated Express server for published agents (MCP + Chat).
 * This server is tunneled to the internet via Cloudflare.
 *
 * ONLY exposes:
 * - /chat - Published chat pages
 * - / - MCP protocol endpoints (via subdomain routing)
 * - /.well-known/* - OAuth discovery
 * - OAuth callbacks - Per-agent OAuth flows
 * - /assets/* - Static resources
 * - /health - Health check
 *
 * Does NOT expose any internal routes like /agents, /tasks, /system, etc.
 */

import express, { Application, Request, Response, NextFunction } from 'express';
import * as path from 'path';
import * as os from 'os';
import { container } from 'tsyringe';
import { createSubdomainResolver } from './middleware/subdomain-resolver.js';
import { RemoteAccessService } from './services/remote/remote-access-service.js';
import { ApiKeyService } from './services/auth/api-key-service.js';

export interface RemoteAccessServerConfig {
  port?: number;
  host?: string;
}

/**
 * Create and configure the remote access Express server
 */
export function createRemoteAccessServer(config: RemoteAccessServerConfig = {}) {
  const app = express();

  // Basic middleware
  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ extended: true, limit: '50mb' }));

  // CORS for all remote access endpoints
  app.use((req, res, next) => {
    res.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, mcp-protocol-version, Mcp-Session-Id, x-requested-with, accept',
      'Access-Control-Expose-Headers': 'Mcp-Session-Id, mcp-protocol-version',
      'Access-Control-Allow-Credentials': 'false'
    });
    if (req.method === 'OPTIONS') {
      return res.sendStatus(200);
    }
    next();
  });

  // Mount subdomain resolver middleware at app level BEFORE all routes
  console.log('🔧 [RemoteAccess] Mounting subdomain resolver middleware...');
  const subdomainResolver = createSubdomainResolver({
    allowLocalhost: true
  });
  app.use(subdomainResolver);
  console.log('✅ [RemoteAccess] Subdomain resolver middleware mounted');

  // Get services from DI container
  const remoteAccessSvc = container.resolve<RemoteAccessService>('RemoteAccessService');
  const apiKeyService = container.resolve<ApiKeyService>('ApiKeyService');

  // API Key authentication middleware for published agents
  const requireApiKey = async (req: any, res: Response, next: NextFunction) => {
    const agentId = req.resolvedAgent?.agentId;

    if (!agentId) {
      return res.status(400).json({
        error: 'Bad Request',
        message: 'Agent ID could not be determined from subdomain'
      });
    }

    // Extract API key from x-api-key header
    const apiKey = req.headers['x-api-key'] as string;

    if (!apiKey) {
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'API key is required. Please provide an x-api-key header.'
      });
    }

    // Validate API key
    try {
      const isValid = await apiKeyService.validateApiKey(agentId, apiKey);

      if (!isValid) {
        console.log(`❌ [RemoteAccess] Invalid API key for agent: ${agentId}`);
        return res.status(401).json({
          error: 'Unauthorized',
          message: 'Invalid API key'
        });
      }

      console.log(`✅ [RemoteAccess] API key validated for agent: ${agentId}`);
      next();
    } catch (error) {
      console.error('❌ [RemoteAccess] API key validation error:', error);
      return res.status(500).json({
        error: 'Internal Server Error',
        message: 'Failed to validate API key'
      });
    }
  };

  // Mount dynamic OAuth routing at root FIRST (as required by MCP SDK)
  // This middleware will skip MCP paths and let them pass through to MCP handler below
  app.use('/', (req: any, res: any, next: any) => {
    const agentId = req.resolvedAgent?.agentId;
    if (!agentId) {
      return next(); // Continue to other routes if no agent resolved
    }

    const handled = remoteAccessSvc.handleOAuthRequest(agentId, req, res, next);
    if (!handled) {
      console.log(`❌ [RemoteAccess] OAuth router could not handle: ${req.method} ${req.path} for agent: ${agentId}`);
      next(); // Continue to other routes if OAuth not configured
    }
  });

  // Mount dynamic MCP routing at root AFTER OAuth (but OAuth skips MCP paths)
  app.use('/', (req: any, res: any, next: any) => {
    const agentId = req.resolvedAgent?.agentId;

    // Only handle MCP protocol requests and OAuth discovery endpoints for agent-resolved requests
    const mcpRoutes = ['/', '/.well-known/oauth-protected-resource', '/.well-known/oauth-authorization-server'];
    const isMCPRoute = mcpRoutes.includes(req.path);

    if (!agentId && !isMCPRoute) {
      return next(); // Continue to system routes if no agent resolved and not MCP
    }

    if (!agentId) {
      return next(); // Continue to system routes if no agent resolved
    }

    // Only handle MCP protocol and OAuth discovery requests
    if (!isMCPRoute) {
      return next(); // Let other routes pass through to system routers
    }

    const handled = remoteAccessSvc.handleMCPRequest(agentId, req, res, next);
    if (handled) {
      return; // Request was handled by MCP router
    }

    res.status(404).json({ error: 'MCP endpoint not found' });
  });

  // Add robots.txt endpoint for subdomain privacy
  app.get('/robots.txt', (req: any, res: any) => {
    const host = req.get('Host') || '';
    const hostWithoutPort = host.split(':')[0];

    // Only allow indexing on aglit.ai domain, block all others (including tunnels)
    if (!hostWithoutPort.endsWith('.aglit.ai') && hostWithoutPort !== 'aglit.ai') {
      res.type('text/plain');
      res.send('User-agent: *\nDisallow: /');
    } else {
      res.type('text/plain');
      res.send('User-agent: *\nAllow: /');
    }
  });

  // Health check endpoint
  app.get('/health', (req, res) => {
    res.json({
      status: 'ok',
      server: 'remote-access',
      timestamp: new Date().toISOString()
    });
  });

  // Mount public chat interface handler
  // Import the chat handler from remote-access-router
  const { chatHandler } = require('./routers/remote-access-router.js').createRemoteAccessRouter();
  console.log('🔧 [RemoteAccess] Mounting /chat route...');
  app.get('/chat', chatHandler);
  console.log('✅ [RemoteAccess] /chat route mounted successfully');

  // Proxy agent session and provider invocation endpoints to main server for published chat agents
  // These endpoints are needed for the chat to function
  const MAIN_SERVER_PORT = process.env.SERVER_PORT || '49117';
  const MAIN_SERVER_URL = `http://localhost:${MAIN_SERVER_PORT}`;

  // Proxy /provider-invocations/* endpoints (agent ID derived from subdomain)
  // Requires API key authentication
  app.use('/provider-invocations', requireApiKey, async (req: any, res: any) => {
    // Get agent ID from resolved subdomain (set by subdomain resolver middleware)
    const agentId = req.resolvedAgent?.agentId;

    if (!agentId) {
      return res.status(400).json({
        error: 'Bad Request',
        message: 'Agent ID could not be determined from subdomain'
      });
    }

    const path = req.path;
    const fullPath = `/provider-invocations/${agentId}${path}`;

    console.log(`🔄 [RemoteAccess] Proxying provider invocation for ${agentId}: ${req.method} ${fullPath}`);

    try {
      const url = `${MAIN_SERVER_URL}${fullPath}`;
      const response = await fetch(url, {
        method: req.method,
        headers: {
          'Content-Type': 'application/json',
          ...(req.headers.authorization ? { 'Authorization': req.headers.authorization } : {}),
        },
        body: req.method !== 'GET' && req.method !== 'HEAD' ? JSON.stringify(req.body) : undefined,
      });

      const contentType = response.headers.get('content-type');

      // Copy response headers
      response.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });

      res.status(response.status);

      if (contentType?.includes('application/json')) {
        const data = await response.json();
        res.json(data);
      } else if (contentType?.includes('text/event-stream')) {
        // Stream SSE responses
        const reader = response.body?.getReader();
        if (reader) {
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              res.write(value);
            }
            res.end();
          } catch (streamError) {
            console.error('Stream error:', streamError);
            res.end();
          }
        }
      } else {
        const text = await response.text();
        res.send(text);
      }
    } catch (error) {
      console.error(`❌ [RemoteAccess] Proxy error for ${fullPath}:`, error);
      res.status(500).json({
        error: 'Proxy Error',
        message: error instanceof Error ? error.message : 'Failed to proxy request'
      });
    }
  });

  // Proxy /sessions/* endpoints (agent ID derived from subdomain)
  // Requires API key authentication
  app.use('/sessions', requireApiKey, async (req: any, res: any) => {
    // Get agent ID from resolved subdomain (set by subdomain resolver middleware)
    const agentId = req.resolvedAgent?.agentId;

    if (!agentId) {
      return res.status(400).json({
        error: 'Bad Request',
        message: 'Agent ID could not be determined from subdomain'
      });
    }

    const path = req.path;
    const fullPath = `/agents/${agentId}/sessions${path}`;

    console.log(`🔄 [RemoteAccess] Proxying session request for ${agentId}: ${req.method} ${fullPath}`);

    try {
      const url = `${MAIN_SERVER_URL}${fullPath}`;
      const response = await fetch(url, {
        method: req.method,
        headers: {
          'Content-Type': 'application/json',
          ...(req.headers.authorization ? { 'Authorization': req.headers.authorization } : {}),
        },
        body: req.method !== 'GET' && req.method !== 'HEAD' ? JSON.stringify(req.body) : undefined,
      });

      const contentType = response.headers.get('content-type');

      // Copy response headers
      response.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });

      res.status(response.status);

      if (contentType?.includes('application/json')) {
        const data = await response.json();
        res.json(data);
      } else if (contentType?.includes('text/event-stream')) {
        // Stream SSE responses
        response.body?.pipeTo(new WritableStream({
          write(chunk) {
            res.write(chunk);
          },
          close() {
            res.end();
          },
          abort(err) {
            console.error('Stream aborted:', err);
            res.end();
          }
        }));
      } else {
        const text = await response.text();
        res.send(text);
      }
    } catch (error) {
      console.error(`❌ [RemoteAccess] Proxy error for ${fullPath}:`, error);
      res.status(500).json({
        error: 'Proxy Error',
        message: error instanceof Error ? error.message : 'Failed to proxy request'
      });
    }
  });

  // Serve screenshots statically
  const screenshotDir = path.join(os.tmpdir(), 'aglit-ai-screenshots');
  app.use('/screenshots', express.static(screenshotDir, {
    maxAge: '1h',
    setHeaders: (res: any) => {
      res.set('Access-Control-Allow-Origin', '*');
      res.set('Access-Control-Allow-Methods', 'GET');
      res.set('Access-Control-Allow-Headers', 'Content-Type');
    }
  }));

  // Serve built frontend assets statically (images, CSS, JS)
  // Always serve static files - needed for published chat pages
  const distDir = path.join(__dirname, '../../../dist');
  console.log(`📁 [RemoteAccess] Serving static assets from: ${distDir}`);
  app.use('/', express.static(distDir, {
    maxAge: '1h',
    setHeaders: (res: any) => {
      res.set('Access-Control-Allow-Origin', '*');
      res.set('Access-Control-Allow-Methods', 'GET');
      res.set('Access-Control-Allow-Headers', 'Content-Type');
    }
  }));

  // 404 handler for unknown routes
  app.use((req, res) => {
    console.log(`❌ [RemoteAccess] 404 Not Found: ${req.method} ${req.path}`);
    res.status(404).json({
      error: 'Not Found',
      message: 'This endpoint is not available on the remote access server',
      path: req.path
    });
  });

  return app;
}

/**
 * Start the remote access server
 */
export async function startRemoteAccessServer(config: RemoteAccessServerConfig = {}): Promise<any> {
  const port = config.port || parseInt(process.env.REMOTE_ACCESS_PORT || '49118', 10);
  const host = config.host || process.env.SERVER_HOST || '0.0.0.0';

  const app = createRemoteAccessServer(config);

  return new Promise<any>((resolve, reject) => {
    const server = app.listen(port, host, () => {
      console.log(`🌐 Remote Access Server running on http://${host}:${port}`);
      console.log(`📊 Health check: http://${host}:${port}/health`);
      console.log(`💬 Chat endpoint: http://${host}:${port}/chat`);
      console.log(`🔒 MCP endpoints: http://${host}:${port}/ (via subdomain routing)`);
      console.log('⚠️  This server is exposed to the internet via Cloudflare tunnel');
      resolve(server);
    });

    server.on('error', (error) => {
      console.error(`❌ Remote Access Server failed to start:`, error);
      reject(error);
    });
  });
}
