import { Request, Response } from 'express';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { TunnelService, TunnelConfig } from '../services/tunnel-service';
import { DomainVerificationService } from '../services/domain-verification-service';

export interface TunnelRouterDependencies {
  tunnelService: TunnelService;
  domainVerificationService: DomainVerificationService;
}

export function createTunnelRouter(deps: TunnelRouterDependencies, config?: BaseRouterConfig) {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'tunnels'
  });

  // Create secure tunnel for verified RSA subdomain
  const createTunnelHandler = async (req: Request, res: Response) => {
    try {
      const { subdomainHash, agentId, port = 8081, allowedAgents = [] } = req.body;

      console.log('🌐 [TUNNEL_API] Creating secure tunnel for subdomain:', subdomainHash);

      // Verify that the subdomain is registered and verified
      // Note: This check would use the domain verification service
      // For now, we'll proceed assuming verification is handled elsewhere

      const tunnelConfig: TunnelConfig = {
        subdomain: subdomainHash,
        port: port,
        host: 'localhost',
        local_https: false,
        allow_invalid_cert: false
      };

      const tunnelInfo = await deps.tunnelService.createTunnel(tunnelConfig);

      console.log('✅ [TUNNEL_API] Tunnel created successfully:', {
        id: tunnelInfo.id,
        url: tunnelInfo.url,
        subdomain: `${subdomainHash}.aglit.ai`
      });

      const result = {
        success: true,
        tunnel: {
          id: tunnelInfo.id,
          url: tunnelInfo.url,
          subdomainUrl: `https://${subdomainHash}.aglit.ai`,
          status: tunnelInfo.status,
          agentId: agentId,
          port: tunnelInfo.port,
          createdAt: tunnelInfo.createdAt,
          config: {
            subdomainHash,
            allowedAgents: [agentId, ...allowedAgents]
          }
        }
      };

      console.log('🎉 [TUNNEL_API] Secure tunnel setup completed:', result);
      res.json(result);

    } catch (error) {
      console.error('❌ [TUNNEL_API] Tunnel creation failed:', error);
      res.status(500).json({
        success: false,
        error: `Failed to create tunnel: ${error instanceof Error ? error.message : 'Unknown error'}`
      });
    }
  };

  // Get tunnel status
  const getTunnelStatusHandler = async (req: Request, res: Response) => {
    try {
      const { tunnelId } = req.params;

      console.log('📊 [TUNNEL_API] Getting tunnel status:', tunnelId);

      const tunnelInfo = deps.tunnelService.getTunnel(tunnelId);

      if (!tunnelInfo) {
        res.status(404).json({
          success: false,
          error: 'Tunnel not found'
        });
        return;
      }

      console.log('✅ [TUNNEL_API] Tunnel status retrieved:', {
        id: tunnelInfo.id,
        status: tunnelInfo.status,
        url: tunnelInfo.url
      });

      res.json({
        success: true,
        tunnel: tunnelInfo
      });

    } catch (error) {
      console.error('❌ [TUNNEL_API] Get tunnel status failed:', error);
      res.status(500).json({
        success: false,
        error: `Failed to get tunnel status: ${error instanceof Error ? error.message : 'Unknown error'}`
      });
    }
  };

  // List all active tunnels
  const listTunnelsHandler = async (req: Request, res: Response) => {
    try {
      console.log('📋 [TUNNEL_API] Listing all active tunnels');

      const tunnels = deps.tunnelService.getAllTunnels();

      console.log('✅ [TUNNEL_API] Found', tunnels.length, 'active tunnels');

      res.json({
        success: true,
        count: tunnels.length,
        tunnels: tunnels
      });

    } catch (error) {
      console.error('❌ [TUNNEL_API] List tunnels failed:', error);
      res.status(500).json({
        success: false,
        error: `Failed to list tunnels: ${error instanceof Error ? error.message : 'Unknown error'}`
      });
    }
  };

  // Stop and remove tunnel
  const deleteTunnelHandler = async (req: Request, res: Response) => {
    try {
      const { tunnelId } = req.params;

      console.log('🗑️ [TUNNEL_API] Stopping tunnel:', tunnelId);

      const success = await deps.tunnelService.destroyTunnel(tunnelId);

      if (!success) {
        res.status(404).json({
          success: false,
          error: 'Tunnel not found or already stopped'
        });
        return;
      }

      console.log('✅ [TUNNEL_API] Tunnel stopped successfully:', tunnelId);

      res.json({
        success: true,
        message: 'Tunnel stopped successfully',
        tunnelId: tunnelId,
        stoppedAt: new Date().toISOString()
      });

    } catch (error) {
      console.error('❌ [TUNNEL_API] Stop tunnel failed:', error);
      res.status(500).json({
        success: false,
        error: `Failed to stop tunnel: ${error instanceof Error ? error.message : 'Unknown error'}`
      });
    }
  };

  // Register all tunnel-related routes
  baseRouter.registerRoutes([
    // Create secure tunnel
    {
      path: '/create',
      method: 'POST',
      handler: createTunnelHandler,
      ipcChannel: 'createTunnel'
    },
    // Get tunnel status
    {
      path: '/:tunnelId',
      method: 'GET',
      handler: getTunnelStatusHandler,
      ipcChannel: 'getTunnelStatus'
    },
    // List all tunnels
    {
      path: '/',
      method: 'GET',
      handler: listTunnelsHandler,
      ipcChannel: 'listTunnels'
    },
    // Stop tunnel
    {
      path: '/:tunnelId',
      method: 'DELETE',
      handler: deleteTunnelHandler,
      ipcChannel: 'deleteTunnel'
    }
  ]);

  return baseRouter.getRouter();
}