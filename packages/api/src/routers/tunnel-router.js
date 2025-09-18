"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createTunnelRouter = createTunnelRouter;
const base_router_1 = require("../utils/base-router");
function createTunnelRouter(deps, config) {
    const baseRouter = new base_router_1.BaseRouter({
        ...config,
        prefix: 'tunnels'
    });
    // Create secure tunnel for verified RSA subdomain
    const createTunnelHandler = async (req, res) => {
        try {
            const { subdomainHash, agentId, port = 8081, allowedAgents = [] } = req.body;
            console.log('🌐 [TUNNEL_API] Creating secure tunnel for subdomain:', subdomainHash);
            // Verify that the subdomain is registered and verified
            // Note: This check would use the domain verification service
            // For now, we'll proceed assuming verification is handled elsewhere
            const tunnelInfo = await deps.cloudflareService.createUserTunnel(subdomainHash, agentId, port);
            console.log('✅ [TUNNEL_API] Tunnel created successfully:', {
                id: tunnelInfo.id,
                fullDomain: tunnelInfo.fullDomain,
                status: tunnelInfo.status
            });
            const result = {
                success: true,
                tunnel: {
                    id: tunnelInfo.id,
                    url: `https://${tunnelInfo.fullDomain}`,
                    subdomainUrl: `https://${tunnelInfo.fullDomain}`,
                    status: tunnelInfo.status,
                    agentId: agentId,
                    port: port,
                    createdAt: tunnelInfo.createdAt,
                    config: {
                        subdomainHash,
                        allowedAgents: [agentId, ...allowedAgents]
                    }
                }
            };
            console.log('🎉 [TUNNEL_API] Secure tunnel setup completed:', result);
            res.json(result);
        }
        catch (error) {
            console.error('❌ [TUNNEL_API] Tunnel creation failed:', error);
            res.status(500).json({
                success: false,
                error: `Failed to create tunnel: ${error instanceof Error ? error.message : 'Unknown error'}`
            });
        }
    };
    // Get tunnel status
    const getTunnelStatusHandler = async (req, res) => {
        try {
            const { tunnelId } = req.params;
            console.log('📊 [TUNNEL_API] Getting tunnel status:', tunnelId);
            const tunnelInfo = deps.cloudflareService.getTunnel(tunnelId);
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
                url: `https://${tunnelInfo.fullDomain}`
            });
            res.json({
                success: true,
                tunnel: tunnelInfo
            });
        }
        catch (error) {
            console.error('❌ [TUNNEL_API] Get tunnel status failed:', error);
            res.status(500).json({
                success: false,
                error: `Failed to get tunnel status: ${error instanceof Error ? error.message : 'Unknown error'}`
            });
        }
    };
    // List all active tunnels
    const listTunnelsHandler = async (req, res) => {
        try {
            console.log('📋 [TUNNEL_API] Listing all active tunnels');
            const tunnels = deps.cloudflareService.listTunnels();
            console.log('✅ [TUNNEL_API] Found', tunnels.length, 'active tunnels');
            res.json({
                success: true,
                count: tunnels.length,
                tunnels: tunnels
            });
        }
        catch (error) {
            console.error('❌ [TUNNEL_API] List tunnels failed:', error);
            res.status(500).json({
                success: false,
                error: `Failed to list tunnels: ${error instanceof Error ? error.message : 'Unknown error'}`
            });
        }
    };
    // Stop and remove tunnel
    const deleteTunnelHandler = async (req, res) => {
        try {
            const { tunnelId } = req.params;
            console.log('🗑️ [TUNNEL_API] Stopping tunnel:', tunnelId);
            await deps.cloudflareService.closeTunnel(tunnelId);
            console.log('✅ [TUNNEL_API] Tunnel stopped successfully:', tunnelId);
            res.json({
                success: true,
                message: 'Tunnel stopped successfully',
                tunnelId: tunnelId,
                stoppedAt: new Date().toISOString()
            });
        }
        catch (error) {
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
