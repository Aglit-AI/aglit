/**
 * @deprecated This router has been superseded by the unified remote-access-router.ts
 * which consolidates both MCP and Chat routing with consistent security enforcement.
 *
 * This file is kept temporarily for rollback capability and will be removed in a future release.
 *
 * See: packages/desktop-app/api/src/routers/remote-access-router.ts
 * See: docs/remote-access-router-consolidation.md
 */

import { Request, Response } from 'express';
import { container } from 'tsyringe';
import { AgentManagementService } from '../services/agent/agent-management-service';
import { ApiKeyService } from '../services/auth/api-key-service';
import {
  RateLimitError,
  RegistrationError,
  RemoteAccessChatConfig,
  RemoteAccessService,
  TunnelError,
  PUBLIC_CHAT_SESSION_COOKIE,
} from '../services/remote/remote-access-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';

export interface RemoteAccessRouterDependencies {
  // Future remote access dependencies can be added here
}

export function createRemoteAccessChatRouter(deps?: RemoteAccessRouterDependencies, config?: BaseRouterConfig) {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'remote-access'
  });

  // Configure agent for remote access (unified endpoint) - moved from system router
  const configureAgentRemoteHandler = async (req: Request, res: Response) => {
    try {
      const { agentId, accessToken, type } = req.body as {
        agentId: string;
        accessToken?: string;
        type?: 'mcp' | 'chat';
      };

      if (!agentId) {
        return res.status(400).json({
          success: false,
          error: 'agentId is required'
        });
      }

      const normalizedType = type === 'chat' ? 'public-chat' : type;

      if (!normalizedType || !['mcp', 'public-chat'].includes(normalizedType)) {
        return res.status(400).json({
          success: false,
          error: 'type is required and must be "mcp" or "public-chat"'
        });
      }

      console.log(`🔐 [RemoteAccess] Configure agent remote access requested for: ${agentId} (type: ${normalizedType})`);

      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');

      // Call the appropriate enable method based on type
      let remoteAccessConfig;
      if (normalizedType === 'mcp') {
        remoteAccessConfig = await remoteAccessService.enableRemoteMCP(agentId, accessToken);
      } else {
        remoteAccessConfig = await remoteAccessService.enableRemotePublicChat(agentId, accessToken);
      }

      console.log(`✅ [RemoteAccess] Remote ${normalizedType} configured for agent: ${agentId}`);
      if (remoteAccessConfig.domain) {
        console.log(`🔗 [RemoteAccess] Domain mapped: ${remoteAccessConfig.domain}`);
      }
      if (remoteAccessConfig.tunnelUrl) {
        console.log(`🔄 [RemoteAccess] Active tunnel: ${remoteAccessConfig.tunnelUrl}`);
      }

      const appPublicKey = await remoteAccessService.getAppPublicKey();

      res.json({
        success: true,
        subdomain: remoteAccessConfig.subdomainHash,
        publicKey: appPublicKey,
        domain: remoteAccessConfig.domain,
        message: `Agent ${normalizedType} published successfully. Tunnel health monitoring active.`
      });

    } catch (error) {
      console.error('❌ [RemoteAccess] Configure agent remote failed:', error);
      console.error('❌ [RemoteAccess] Error type:', error?.constructor?.name);
      console.error('❌ [RemoteAccess] Error message:', error instanceof Error ? error.message : String(error));
      console.error('❌ [RemoteAccess] Error stack:', error instanceof Error ? error.stack : 'No stack trace');

      // Provide specific error handling for different failure types
      if (error instanceof RateLimitError) {
        res.status(429).json({
          success: false,
          error: 'rate_limit',
          message: error.message,
          retryAfter: error.retryAfter,
          userMessage: 'Too many requests. Please wait before trying again.'
        });
      } else if (error instanceof RegistrationError) {
        res.status(error.isTemporary ? 503 : 400).json({
          success: false,
          error: 'registration_failed',
          message: error.message,
          isTemporary: error.isTemporary,
          userMessage: error.isTemporary
            ? 'Service temporarily unavailable. Please try again later.'
            : 'Registration failed. Please check your configuration.'
        });
      } else if (error instanceof TunnelError) {
        res.status(500).json({
          success: false,
          error: 'tunnel_failed',
          message: error.message,
          agentId: error.agentId,
          userMessage: 'Tunnel setup failed. The agent may still be published but not accessible externally.'
        });
      } else {
        const errorMessage = error instanceof Error ? error.message : String(error);
        res.status(500).json({
          success: false,
          error: 'unknown',
          message: errorMessage,
          userMessage: `An unexpected error occurred: ${errorMessage}`
        });
      }
    }
  };

  baseRouter.registerRoute({
    path: '/configure',
    method: 'POST',
    handler: configureAgentRemoteHandler
  });

  // Unpublish agent and clean up tunnel - moved from system router
  const unpublishAgentHandler = async (req: Request, res: Response) => {
    try {
      const { agentId, accessToken, type } = req.body as {
        agentId: string;
        accessToken?: string;
        type?: 'mcp' | 'public-chat' | 'chat';
      };

      if (!agentId) {
        return res.status(400).json({
          success: false,
          error: 'agentId is required'
        });
      }

      const normalizedType = type === 'chat' ? 'public-chat' : type ?? 'public-chat';

      if (!['mcp', 'public-chat'].includes(normalizedType)) {
        return res.status(400).json({
          success: false,
          error: 'type must be "mcp" or "public-chat"'
        });
      }

      console.log(`🔒 [RemoteAccess] Unpublish agent requested for: ${agentId} (type: ${normalizedType})`);

      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');

      if (normalizedType === 'public-chat') {
        await remoteAccessService.disableRemotePublicChat(agentId);
        return res.json({
          success: true,
          agentId,
          message: 'Remote remote chat disabled successfully.',
        });
      }

      // Fallback: disable full remote access (legacy MCP unpublish)
      const remoteAccessMapping = await remoteAccessService.getRemoteAccessMapping(agentId);
      const subdomainHash = remoteAccessMapping?.subdomainHash;

      await remoteAccessService.disableRemoteAccess(agentId, false, accessToken);
      console.log(`✅ [RemoteAccess] Agent ${agentId} remote MCP access disabled and mapping preserved`);

      if (subdomainHash) {
        try {
          const managementServiceUrl = process.env.AGLIT_DOMAIN_URL || 'https://subdomain-manager.aglit-ai.workers.dev';
          const revokeUrl = `${managementServiceUrl}/api/subdomains/revoke`;

          console.log(`🔄 [RemoteAccess] Attempting to revoke subdomain hash: ${subdomainHash}`);

          const response = await fetch(revokeUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              subdomainHash: subdomainHash
            })
          });

          if (response.ok) {
            const responseData = await response.json();
            console.log(`✅ [RemoteAccess] Subdomain ${subdomainHash} successfully revoked from Cloudflare`);
            console.log(`📊 [RemoteAccess] Revocation response:`, responseData);

            // Domain fields already cleared by disableRemoteAccess() call above
            console.log(`🧹 [RemoteAccess] Subdomain successfully revoked and mapping updated`);
          } else {
            const errorText = await response.text();
            console.error(`❌ [RemoteAccess] Subdomain revocation failed: ${response.status} ${response.statusText}`);
            console.error(`❌ [RemoteAccess] Error details: ${errorText}`);

            // Don't fail the entire unpublish process, but log the issue
            console.warn(`⚠️ [RemoteAccess] Continuing with unpublish despite revocation failure`);
          }
        } catch (revokeError) {
          console.error(`❌ [RemoteAccess] Subdomain revocation network error:`, revokeError);
          console.warn(`⚠️ [RemoteAccess] Continuing with unpublish despite revocation error`);
        }

        // Step 5: Local subdomain mapping preserved for republish
        try {
          // Mapping is disabled but preserved by remoteAccessService.disableRemoteAccess() call above
          console.log(`✅ [RemoteAccess] Local subdomain mapping preserved for republish: ${agentId}`);
        } catch (mappingError) {
          console.warn(`⚠️ [RemoteAccess] Mapping cleanup failed:`, mappingError);
        }
      }

      console.log(`✅ [RemoteAccess] Agent ${agentId} unpublished successfully`);

      res.json({
        success: true,
        agentId: agentId,
        message: 'Remote MCP access disabled successfully. Tunnels cleaned up.'
      });

    } catch (error) {
      console.error('❌ [RemoteAccess] Unpublish agent failed:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to unpublish agent'
      });
    }
  };

  baseRouter.registerRoute({
    path: '/unpublish',
    method: 'POST',
    handler: unpublishAgentHandler
  });

  // Rate limiting for cloudflare URL requests (prevent spam)
  const lastCloudflareRequest = new Map<string, number>();
  const CLOUDFLARE_REQUEST_COOLDOWN = 2000; // 2 seconds

  // Get temporary cloudflare URL for an agent
  const getTempCloudflareUrlHandler = async (req: Request, res: Response) => {
    try {
      const { agentId } = req.params;

      if (!agentId) {
        return res.status(400).json({
          success: false,
          error: 'agentId is required'
        });
      }

      // Rate limiting to prevent spam
      const now = Date.now();
      const lastRequest = lastCloudflareRequest.get(agentId) || 0;
      const timeSinceLastRequest = now - lastRequest;

      if (timeSinceLastRequest < CLOUDFLARE_REQUEST_COOLDOWN) {
        // Too frequent - just return existing mapping without logging
        const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
        const mapping = await remoteAccessService.getRemoteAccessMapping(agentId);
        return res.json({
          success: true,
          mapping: mapping || null,
          status: 'cached'
        });
      }

      lastCloudflareRequest.set(agentId, now);
      console.log(`🌐 [RemoteAccess] Getting temporary cloudflare URL for agent: ${agentId}`);

      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      const mapping = await remoteAccessService.getRemoteAccessMapping(agentId);

      if (!mapping) {
        return res.status(404).json({
          success: false,
          error: 'Agent not found or not published'
        });
      }

      res.json({
        success: true,
        agentId,
        tunnelUrl: mapping.tunnelUrl || null,
        isActive: mapping.isActive || false,
        tunnelStatus: mapping.tunnelStatus || null,
        message: mapping.tunnelUrl
          ? 'Temporary URL available'
          : 'Temporary URL not ready yet'
      });

    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to get temporary cloudflare URL:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get temporary cloudflare URL'
      });
    }
  };

  baseRouter.registerRoute({
    path: '/agent/:agentId/temp-url',
    method: 'GET',
    handler: getTempCloudflareUrlHandler
  });

  // Remote chat interface route
  const getChatPageHandler = async (req: Request, res: Response) => {
    const host = req.get('Host');
    console.log('\n\n========================================');
    console.log('🚨🚨🚨 CHAT PAGE HANDLER CALLED 🚨🚨🚨');
    console.log(`Host: ${host}`);
    console.log('========================================\n');

    try {
      // Get agent ID from subdomain resolution (same as MCP endpoint)
      const { getResolvedAgentId } = await import('../middleware/subdomain-resolver-middleware.js');
      console.log(`🔍 [ChatPage] Resolved agent from middleware: ${(req as any).resolvedAgent?.agentId || 'none'}`);

      let agentId: string;
      try {
        agentId = await getResolvedAgentId(req as any);
        console.log(`✅ [ChatPage] Agent ID resolved: ${agentId}`);
      } catch (resolveError) {
        console.error(`❌ [ChatPage] Failed to resolve agent ID:`, resolveError);
        throw resolveError;
      }

      // Get services
      const agentManagementService = container.resolve(AgentManagementService);
      const apiKeyService = container.resolve<ApiKeyService>('ApiKeyService');

      // Verify the agent exists
      console.log(`🔍 [ChatPage] Looking up agent: ${agentId}`);

      // Debug: List all available agents
      const allAgents = await agentManagementService.getAllAgents(true);
      console.log(`🔍 [ChatPage] Available agents (${allAgents.length}):`, allAgents.map(a => a.id).join(', '));

      const agent = await agentManagementService.getAgent(agentId);
      console.log(`🔍 [ChatPage] Agent lookup result:`, agent ? `Found: ${agent.name}` : 'NOT FOUND');
      console.log(`🔍 [ChatPage] Agent remotePublicChatEnabled:`, agent?.remotePublicChatEnabled);

      if (!agent) {
        return res.status(404).send(`
          <!DOCTYPE html>
          <html lang="en">
            <head>
              <meta charset="UTF-8" />
              <meta name="viewport" content="width=device-width, initial-scale=1.0" />
              <title>Agent Not Found</title>
              <style>
                * { margin: 0; padding: 0; box-sizing: border-box; }
                body {
                  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Roboto', 'Oxygen', 'Ubuntu', 'Cantarell', 'Fira Sans', 'Droid Sans', 'Helvetica Neue', sans-serif;
                  -webkit-font-smoothing: antialiased;
                  -moz-osx-font-smoothing: grayscale;
                  background: linear-gradient(135deg, #f5f7fa 0%, #e3f2fd 100%);
                  height: 100vh;
                  display: flex;
                  align-items: center;
                  justify-content: center;
                }
                .container {
                  text-align: center;
                  padding: 3rem;
                  background: white;
                  border-radius: 12px;
                  box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06);
                  max-width: 600px;
                }
                h1 { font-size: 2.5rem; margin-bottom: 1rem; color: #1e293b; }
                p { font-size: 1.125rem; color: #64748b; line-height: 1.75; margin-bottom: 0.5rem; }
                .debug { font-size: 0.875rem; color: #94a3b8; font-family: monospace; margin-top: 1rem; padding: 1rem; background: #f8fafc; border-radius: 8px; text-align: left; }
              </style>
            </head>
            <body>
              <div class="container">
                <h1>⚠️</h1>
                <h1 style="font-size: 1.875rem; margin-top: 0.5rem;">Agent Not Found</h1>
                <p>The requested agent could not be found.</p>
                <div class="debug">
                  <strong>Debug Info:</strong><br/>
                  Host: ${host}<br/>
                  Resolved Agent ID: ${agentId}<br/>
                  Middleware Agent: ${(req as any).resolvedAgent?.agentId || 'none'}
                </div>
              </div>
            </body>
          </html>
        `);
      }

      // Check if remotePublicChatEnabled is true
      if (!agent.remotePublicChatEnabled) {
        return res.status(403).send(`
          <!DOCTYPE html>
          <html lang="en">
            <head>
              <meta charset="UTF-8" />
              <meta name="viewport" content="width=device-width, initial-scale=1.0" />
              <title>Chat Not Enabled</title>
              <style>
                * { margin: 0; padding: 0; box-sizing: border-box; }
                body {
                  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Roboto', 'Oxygen', 'Ubuntu', 'Cantarell', 'Fira Sans', 'Droid Sans', 'Helvetica Neue', sans-serif;
                  -webkit-font-smoothing: antialiased;
                  -moz-osx-font-smoothing: grayscale;
                  background: linear-gradient(135deg, #f5f7fa 0%, #e3f2fd 100%);
                  height: 100vh;
                  display: flex;
                  align-items: center;
                  justify-content: center;
                }
                .container {
                  text-align: center;
                  padding: 3rem;
                  background: white;
                  border-radius: 12px;
                  box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06);
                  max-width: 500px;
                }
                h1 { font-size: 2.5rem; margin-bottom: 1rem; color: #1e293b; }
                p { font-size: 1.125rem; color: #64748b; line-height: 1.75; }
              </style>
            </head>
            <body>
              <div class="container">
                <h1>🔒</h1>
                <h1 style="font-size: 1.875rem; margin-top: 0.5rem;">Chat Not Enabled</h1>
                <p>Remote chat is not enabled for this agent.</p>
              </div>
            </body>
          </html>
        `);
      }

      // API key validation strategy:
      // 1. If no API key provided → serve React app (will show login dialog)
      // 2. If API key provided but invalid → return 401 JSON error
      // 3. If API key provided and valid → serve React app with config
      const apiKey = req.headers['x-api-key'] as string;

      // If API key is provided, validate it
      if (apiKey) {
        const isValid = await apiKeyService.validateApiKey(agentId, apiKey);
        if (!isValid) {
          return res.status(401).json({
            error: 'Unauthorized',
            message: 'Invalid API key'
          });
        }
        // Valid API key - continue to serve app
      }
      // If no API key provided, serve app anyway (React will show login dialog)

      // Serve the HTML that loads the React app in remote chat mode
      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      const agentService = container.resolve<AgentManagementService>('AgentManagementService');
      const chatConfig = await remoteAccessService.getChatConfig(agentId);
      const cookieSessionIdRaw = req.cookies?.[PUBLIC_CHAT_SESSION_COOKIE];
      if (typeof cookieSessionIdRaw === 'string' && cookieSessionIdRaw.trim().length > 0) {
        const trimmedSessionId = cookieSessionIdRaw.trim();
        const validated = remoteAccessService.validatePublicChatSession(agentId, trimmedSessionId);
        if (validated) {
          (chatConfig as RemoteAccessChatConfig).activeSessionId = trimmedSessionId;
        }
      }
      const fullAgentConfig = await agentService.getAgent(agentId);
      const serializedChatConfig = JSON.stringify(chatConfig ?? null).replace(/</g, '\\u003c');
      const baseAgent = fullAgentConfig ?? agent;
      const agentPayload = {
        id: agentId,
        name: typeof baseAgent?.name === 'string' ? baseAgent.name : agentId,
        shortDescription:
          typeof baseAgent?.shortDescription === 'string'
            ? baseAgent.shortDescription
            : typeof agent.shortDescription === 'string'
              ? agent.shortDescription
              : null,
        description:
          typeof baseAgent?.description === 'string'
            ? baseAgent.description
            : typeof agent.description === 'string'
              ? agent.description
              : null,
        examplePhrases: Array.isArray(baseAgent?.examplePhrases)
          ? baseAgent.examplePhrases
          : Array.isArray(agent.examplePhrases)
            ? agent.examplePhrases
            : [],
        toolIds: Array.isArray(baseAgent?.toolIds)
          ? baseAgent.toolIds
          : Array.isArray(agent.toolIds)
            ? agent.toolIds
            : [],
        remotePublicChatEnabled: baseAgent?.remotePublicChatEnabled ?? agent.remotePublicChatEnabled ?? true,
        isPublicChat: true,
      };
      const serializedAgentPayload = JSON.stringify(agentPayload).replace(/</g, '\\u003c');

      // Read the built index.html and inject agent-specific data
      const fs = await import('fs');
      const path = await import('path');

      // Find the dist directory (relative to the API package)
      // __dirname is typically: /path/to/packages/desktop-app/api/dist/routers
      // We want: /path/to/packages/desktop-app/dist
      const distPath = path.join(__dirname, '../../../dist/index.html');

      let html: string;
      try {
        html = fs.readFileSync(distPath, 'utf-8');

        // Inject agent-specific data before the closing body tag
        const injectedScript = `
    <script>
      // Set flags so the React app knows to render in remote chat mode
      window.__PUBLIC_CHAT_MODE__ = true;
      window.__AGENT_ID__ = '${agentId}';
      // Override API config to use relative URLs (same origin as chat page)
      window.__API_BASE_URL__ = '';
      // API key is stored in sessionStorage by the login page
      // Provide standalone agent config to avoid /agents API calls
      window.__AGENT_CONFIG__ = ${serializedAgentPayload};
      window.__PUBLIC_CHAT_CONFIG__ = ${serializedChatConfig};
    </script>
  </body>`;

        html = html.replace('</body>', injectedScript);

        // Update the title and description
        html = html.replace(/<title>.*?<\/title>/, `<title>${agent.name || 'AI Chat'}</title>`);
        if (html.includes('<meta name="description"')) {
          html = html.replace(/<meta name="description" content=".*?"/, `<meta name="description" content="Chat with ${agent.name}"`);
        } else {
          html = html.replace('</head>', `    <meta name="description" content="Chat with ${agent.name}" />\n  </head>`);
        }

      } catch (readError) {
        console.error('❌ [ChatPage] Failed to read dist/index.html:', readError);
        console.error('❌ [ChatPage] Attempted path:', distPath);
        console.error('❌ [ChatPage] Falling back to inline HTML');

        // Fallback to inline HTML (though this won't work in production)
        html = `
          <!DOCTYPE html>
          <html lang="en">
            <head>
              <meta charset="UTF-8" />
              <meta name="viewport" content="width=device-width, initial-scale=1.0" />
              <meta name="description" content="Chat with ${agent.name}" />
              <title>${agent.name || 'AI Chat'}</title>
              <link rel="icon" type="image/svg+xml" href="/vite.svg" />
            </head>
            <body>
              <div id="root"></div>
              <script>
                // Set flags so the React app knows to render in remote chat mode
                window.__PUBLIC_CHAT_MODE__ = true;
                window.__AGENT_ID__ = '${agentId}';
                window.__API_BASE_URL__ = '';
                window.__AGENT_CONFIG__ = ${serializedAgentPayload};
                window.__PUBLIC_CHAT_CONFIG__ = ${serializedChatConfig};
              </script>
              <script type="module" src="/src/main.tsx"></script>
            </body>
          </html>
        `;
      }

      res.setHeader('Content-Type', 'text/html');
      res.send(html);
    } catch (error) {
      console.error('❌ [ChatPage] Error serving chat page:', error);
      console.error('❌ [ChatPage] Error details:', error instanceof Error ? error.message : String(error));
      console.error('❌ [ChatPage] Stack:', error instanceof Error ? error.stack : 'No stack');
      res.status(500).send(`
        <!DOCTYPE html>
        <html lang="en">
          <head>
            <meta charset="UTF-8" />
            <meta name="viewport" content="width=device-width, initial-scale=1.0" />
            <title>Error</title>
            <style>
              * { margin: 0; padding: 0; box-sizing: border-box; }
              body {
                font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Roboto', 'Oxygen', 'Ubuntu', 'Cantarell', 'Fira Sans', 'Droid Sans', 'Helvetica Neue', sans-serif;
                -webkit-font-smoothing: antialiased;
                -moz-osx-font-smoothing: grayscale;
                background: linear-gradient(135deg, #f5f7fa 0%, #e3f2fd 100%);
                height: 100vh;
                display: flex;
                align-items: center;
                justify-content: center;
              }
              .container {
                text-align: center;
                padding: 3rem;
                background: white;
                border-radius: 12px;
                box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06);
                max-width: 500px;
              }
              h1 { font-size: 2.5rem; margin-bottom: 1rem; color: #1e293b; }
              p { font-size: 1.125rem; color: #64748b; line-height: 1.75; }
            </style>
          </head>
          <body>
            <div class="container">
              <h1>⚠️</h1>
              <h1 style="font-size: 1.875rem; margin-top: 0.5rem;">Error</h1>
              <p>Failed to load the chat interface.</p>
            </div>
          </body>
        </html>
      `);
    }
  };

  // Don't register /chat here - it's registered at root level
  // to be accessible at /chat instead of /remote-access/chat

  return {
    router: baseRouter.getRouter(),
    chatHandler: getChatPageHandler
  };
}
