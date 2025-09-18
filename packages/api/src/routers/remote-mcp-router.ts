import { Router } from 'express';
import { CloudflareTunnelService } from '../services/cloudflare-tunnel-service';
import { DomainVerificationService } from '../services/domain-verification-service';

const domainVerificationService = new DomainVerificationService();

/**
 * Remote MCP Router
 *
 * Simplified router for remote MCP access via Cloudflare tunnels.
 * Security is always at the highest level - no configurable security levels.
 * Cloudflare handles DDoS, SSL, and infrastructure security.
 */

interface RemoteConfig {
  subdomain: string;
  allowedPlatforms: ('claude-desktop' | 'openai-custom-actions')[];
}

// Store active tunnel configurations
const activeTunnels = new Map<string, {
  agentId: string;
  tunnelInfo: any;
  config: RemoteConfig;
  domain: string;
  createdAt: string;
}>();

// Initialize Cloudflare service
const cloudflareService = new CloudflareTunnelService({
  debugMode: process.env.NODE_ENV === 'development'
});

export function createRemoteMCPRouter(): Router {
  const router = Router();

  // Initialize Cloudflare service on first use
  let serviceInitialized = false;
  const ensureServiceInitialized = async () => {
    if (!serviceInitialized) {
      await cloudflareService.initialize();
      serviceInitialized = true;
    }
  };

  /**
   * POST /system/verify-domain
   * Verify domain ownership for remote access
   */
  router.post('/system/verify-domain', async (req, res) => {
    try {
      const { domain } = req.body;

      if (!domain || typeof domain !== 'string') {
        return res.status(400).json({
          error: 'Invalid Request',
          message: 'Domain is required and must be a string'
        });
      }

      // Verify domain ownership using the domain verification service
      const verification = await domainVerificationService.verifyDomainOwnership(domain);

      res.json({ verification });
    } catch (error) {
      console.error('Domain verification error:', error);
      res.status(500).json({
        error: 'Verification Failed',
        message: error instanceof Error ? error.message : 'Unknown error occurred'
      });
    }
  });

  /**
   * POST /system/configure-agent-remote
   * Configure an agent for remote access
   */
  router.post('/system/configure-agent-remote', async (req, res) => {
    try {
      await ensureServiceInitialized();

      const { agentId, domain, config } = req.body as {
        agentId: string;
        domain: string;
        config: RemoteConfig;
      };

      if (!agentId || !domain || !config) {
        return res.status(400).json({
          error: 'Invalid Request',
          message: 'agentId, domain, and config are required'
        });
      }

      // Check if agent already has remote access
      const existingTunnel = Array.from(activeTunnels.values()).find(t => t.agentId === agentId);
      if (existingTunnel) {
        return res.status(409).json({
          error: 'Agent Already Remote',
          message: `Agent ${agentId} already has remote access configured`
        });
      }

      // Configure Cloudflare tunnel service with domain
      await cloudflareService.setDomainConfiguration(domain);

      // Validate subdomain
      if (!config.subdomain || !/^[a-z0-9-]+$/.test(config.subdomain)) {
        return res.status(400).json({
          error: 'Invalid Subdomain',
          message: 'Subdomain must contain only lowercase letters, numbers, and hyphens'
        });
      }

      // Create tunnel configuration
      const tunnelInfo = await cloudflareService.createUserTunnel(
        config.subdomain,
        agentId,
        8081 // Default backend port
      );

      // Store the configuration
      activeTunnels.set(agentId, {
        agentId,
        tunnelInfo,
        config,
        domain,
        createdAt: new Date().toISOString()
      });

      res.json({
        success: true,
        tunnelId: tunnelInfo.id,
        subdomain: config.subdomain,
        fullDomain: tunnelInfo.fullDomain,
        status: tunnelInfo.status
      });

    } catch (error) {
      console.error('Agent configuration error:', error);
      res.status(500).json({
        error: 'Configuration Failed',
        message: error instanceof Error ? error.message : 'Unknown error occurred'
      });
    }
  });

  /**
   * GET /system/dns-instructions/:agentId
   * Get DNS setup instructions for an agent
   */
  router.get('/system/dns-instructions/:agentId', async (req, res) => {
    try {
      const { agentId } = req.params;
      const { provider = 'generic' } = req.query;

      const tunnelConfig = activeTunnels.get(agentId);
      if (!tunnelConfig) {
        return res.status(404).json({
          error: 'Agent Not Found',
          message: `No remote configuration found for agent ${agentId}`
        });
      }

      const { subdomain } = tunnelConfig.config;
      const { domain } = tunnelConfig;
      const tunnelId = cloudflareService.getDomainConfiguration().tunnelId;

      const instructions = generateDNSInstructions(subdomain, domain, tunnelId, provider as string);

      res.json({ instructions });

    } catch (error) {
      console.error('DNS instructions error:', error);
      res.status(500).json({
        error: 'Instructions Failed',
        message: error instanceof Error ? error.message : 'Unknown error occurred'
      });
    }
  });

  /**
   * GET /remote-mcp/:agentId/:platform-config
   * Generate platform-specific configuration files
   */
  router.get('/remote-mcp/:agentId/:platformConfig', async (req, res) => {
    try {
      const { agentId, platformConfig } = req.params;

      const tunnelConfig = activeTunnels.get(agentId);
      if (!tunnelConfig) {
        return res.status(404).json({
          error: 'Agent Not Found',
          message: `No remote configuration found for agent ${agentId}`
        });
      }

      const platform = platformConfig.replace('-config', '');
      const config = generatePlatformConfig(platform, tunnelConfig);

      res.json({ config });

    } catch (error) {
      console.error('Platform config error:', error);
      res.status(500).json({
        error: 'Config Generation Failed',
        message: error instanceof Error ? error.message : 'Unknown error occurred'
      });
    }
  });

  /**
   * POST /system/activate-remote-agent
   * Activate remote access for an agent
   */
  router.post('/system/activate-remote-agent', async (req, res) => {
    try {
      const { agentId } = req.body;

      const tunnelConfig = activeTunnels.get(agentId);
      if (!tunnelConfig) {
        return res.status(404).json({
          error: 'Agent Not Found',
          message: `No remote configuration found for agent ${agentId}`
        });
      }

      // Update tunnel status to active
      tunnelConfig.tunnelInfo.status = 'active';

      res.json({
        success: true,
        agentId,
        fullDomain: tunnelConfig.tunnelInfo.fullDomain,
        status: 'active',
        activatedAt: new Date().toISOString()
      });

    } catch (error) {
      console.error('Agent activation error:', error);
      res.status(500).json({
        error: 'Activation Failed',
        message: error instanceof Error ? error.message : 'Unknown error occurred'
      });
    }
  });

  /**
   * POST /system/emergency-kill-remote-mcp
   * Emergency shutdown of all remote access
   */
  router.post('/system/emergency-kill-remote-mcp', async (req, res) => {
    try {
      await cloudflareService.emergencyKillAll();

      // Clear all active tunnels
      activeTunnels.clear();

      res.json({
        success: true,
        message: 'Emergency shutdown completed. All remote access disabled.',
        timestamp: new Date().toISOString()
      });

    } catch (error) {
      console.error('Emergency kill error:', error);
      res.status(500).json({
        error: 'Emergency Shutdown Failed',
        message: error instanceof Error ? error.message : 'Emergency shutdown encountered an error'
      });
    }
  });

  /**
   * GET /system/remote-status
   * Get status of all remote tunnels
   */
  router.get('/system/remote-status', async (req, res) => {
    try {
      const tunnelStats = cloudflareService.getStats();
      const activeConfigs = Array.from(activeTunnels.values()).map(config => ({
        agentId: config.agentId,
        subdomain: config.config.subdomain,
        fullDomain: config.tunnelInfo.fullDomain,
        status: config.tunnelInfo.status,
        createdAt: config.createdAt
      }));

      res.json({
        stats: tunnelStats,
        activeTunnels: activeConfigs,
        cloudflareConfig: cloudflareService.getDomainConfiguration()
      });

    } catch (error) {
      console.error('Status check error:', error);
      res.status(500).json({
        error: 'Status Check Failed',
        message: error instanceof Error ? error.message : 'Unknown error occurred'
      });
    }
  });

  /**
   * DELETE /system/remote-agent/:agentId
   * Remove remote access for a specific agent
   */
  router.delete('/system/remote-agent/:agentId', async (req, res) => {
    try {
      const { agentId } = req.params;

      const tunnelConfig = activeTunnels.get(agentId);
      if (!tunnelConfig) {
        return res.status(404).json({
          error: 'Agent Not Found',
          message: `No remote configuration found for agent ${agentId}`
        });
      }

      // Close the tunnel
      await cloudflareService.closeTunnel(tunnelConfig.tunnelInfo.id);

      // Remove from active tunnels
      activeTunnels.delete(agentId);

      res.json({
        success: true,
        agentId,
        message: 'Remote access removed successfully'
      });

    } catch (error) {
      console.error('Remove agent error:', error);
      res.status(500).json({
        error: 'Remove Failed',
        message: error instanceof Error ? error.message : 'Unknown error occurred'
      });
    }
  });

  return router;
}

/**
 * Generate DNS setup instructions
 */
function generateDNSInstructions(subdomain: string, domain: string, tunnelId: string, provider: string): string {
  const target = tunnelId ? `${tunnelId}.cfargotunnel.com` : 'YOUR_TUNNEL_ID.cfargotunnel.com';

  return `# DNS Configuration for ${subdomain}.${domain}

## Required DNS Record

**Type:** CNAME
**Name:** ${subdomain}
**Value:** ${target}
**TTL:** 300 (5 minutes)

## Step-by-Step Instructions

1. Log into your DNS provider (${provider})
2. Navigate to DNS management for ${domain}
3. Add a new CNAME record:
   - Type: CNAME
   - Name/Host: ${subdomain}
   - Value/Target: ${target}
   - TTL: 300 seconds (5 minutes)
4. Save the record

## Verification

After adding the DNS record, verify with:

\`\`\`bash
nslookup ${subdomain}.${domain}
dig ${subdomain}.${domain} @8.8.8.8
\`\`\`

The record should resolve to the Cloudflare tunnel target.

## Notes

- DNS propagation typically takes 5-30 minutes
- You can increase TTL to 3600 (1 hour) once confirmed working
- Contact support if propagation takes longer than 2 hours
`;
}

/**
 * Generate platform-specific configurations
 */
function generatePlatformConfig(platform: string, tunnelConfig: any) {
  const { fullDomain } = tunnelConfig.tunnelInfo;
  const { agentId } = tunnelConfig;

  switch (platform) {
    case 'claude-desktop':
      return {
        mcpServers: {
          [agentId]: {
            command: "node",
            args: ["/path/to/remote-mcp-client.js"],
            env: {
              MCP_SERVER_URL: `https://${fullDomain}/mcp`,
              AGENT_ID: agentId
            }
          }
        }
      };

    case 'openai-custom-actions':
      return {
        openapi: "3.1.0",
        info: {
          title: `${agentId} Remote MCP`,
          description: `Remote access to ${agentId} agent via MCP`,
          version: "1.0.0"
        },
        servers: [
          {
            url: `https://${fullDomain}/mcp`
          }
        ],
        paths: {
          "/tools": {
            get: {
              operationId: "getTools",
              summary: "Get available tools",
              responses: {
                "200": {
                  description: "List of available tools"
                }
              }
            }
          },
          "/tools/{toolName}/call": {
            post: {
              operationId: "callTool",
              summary: "Execute a tool",
              parameters: [
                {
                  name: "toolName",
                  in: "path",
                  required: true,
                  schema: { type: "string" }
                }
              ],
              requestBody: {
                required: true,
                content: {
                  "application/json": {
                    schema: { type: "object" }
                  }
                }
              },
              responses: {
                "200": {
                  description: "Tool execution result"
                }
              }
            }
          }
        }
      };

    default:
      throw new Error(`Unsupported platform: ${platform}`);
  }
}