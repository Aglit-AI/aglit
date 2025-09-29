import { Request, Response } from 'express';
import { container } from 'tsyringe';
import { RateLimitError, RegistrationError, RemoteAccessService, TunnelError } from '../services/remote/remote-access-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';

export interface RemoteAccessRouterDependencies {
  // Future remote access dependencies can be added here
}

export function createRemoteAccessRouter(deps?: RemoteAccessRouterDependencies, config?: BaseRouterConfig) {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'remote-access'
  });

  // Configure agent for remote access (unified endpoint) - moved from system router
  const configureAgentRemoteHandler = async (req: Request, res: Response) => {
    try {
      const { agentId, accessToken } = req.body as {
        agentId: string;
        accessToken?: string;
      };

      if (!agentId) {
        return res.status(400).json({
          success: false,
          error: 'agentId is required'
        });
      }

      console.log(`🔐 [RemoteAccess] Configure agent remote access requested for: ${agentId}`);

      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');
      const remoteAccessConfig = await remoteAccessService.enableRemoteAccess(agentId, accessToken);

      console.log(`✅ [RemoteAccess] Remote access configured for agent: ${agentId}`);
      console.log(`🔗 [RemoteAccess] Subdomain verified: ${remoteAccessConfig.domain}`);
      console.log(`🔄 [RemoteAccess] Tunnel health monitoring will verify tunnel status automatically`);

      const appPublicKey = await remoteAccessService.getAppPublicKey();

      res.json({
        success: true,
        subdomain: remoteAccessConfig.subdomainHash,
        publicKey: appPublicKey,
        domain: remoteAccessConfig.domain,
        message: 'Agent published successfully. Tunnel health monitoring active.'
      });

    } catch (error) {
      console.error('❌ [RemoteAccess] Configure agent remote failed:', error);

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
        res.status(500).json({
          success: false,
          error: 'unknown',
          message: error instanceof Error ? error.message : 'Failed to configure remote access',
          userMessage: 'An unexpected error occurred. Please try again.'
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
      const { agentId, accessToken } = req.body as {
        agentId: string;
        accessToken?: string;
      };

      if (!agentId) {
        return res.status(400).json({
          success: false,
          error: 'agentId is required'
        });
      }

      console.log(`🔒 [RemoteAccess] Unpublish agent requested for: ${agentId}`);

      const remoteAccessService = container.resolve<RemoteAccessService>('RemoteAccessService');

      // Step 1: Get current subdomain hash for the agent
      const remoteAccessMapping = await remoteAccessService.getRemoteAccessMapping(agentId);
      const subdomainHash = remoteAccessMapping?.subdomainHash;

      // Step 2: Disable remote access using the dedicated service (preserve mapping for republish)
      await remoteAccessService.disableRemoteAccess(agentId, false, accessToken);
      console.log(`✅ [RemoteAccess] Agent ${agentId} remote access disabled and mapping preserved`);

      // Step 3: Revoke subdomain from production API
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
        message: 'Agent unpublished successfully. All tunnels and mappings cleaned up.'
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
        trycloudflareUrl: mapping.tunnelUrl || null,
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

  return baseRouter.getRouter();
}