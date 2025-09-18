"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createRemoteMCPRouter = createRemoteMCPRouter;
const express_1 = require("express");
const domain_verification_service_1 = require("../services/domain-verification-service");
// Initialize domain verification service
const domainVerificationService = new domain_verification_service_1.DomainVerificationService({
    debugMode: process.env.NODE_ENV === 'development',
    verificationServiceUrl: process.env.SUBDOMAIN_VERIFICATION_URL || 'https://subdomain-verifier.aglit-ai.workers.dev'
});
// Store active tunnel configurations
const activeTunnels = new Map();
function createRemoteMCPRouter(cloudflareService) {
    const router = (0, express_1.Router)();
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
        }
        catch (error) {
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
            const { agentId, domain, userId = 'default-user' } = req.body;
            if (!agentId || !domain) {
                return res.status(400).json({
                    error: 'Invalid Request',
                    message: 'agentId and domain are required'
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
            // Step 1: Generate RSA keypair for cryptographic verification
            const rsaKeypair = await domainVerificationService.generateSecureRSAKeypair();
            // Step 2: Register cryptographic subdomain
            const cryptographicSubdomain = {
                subdomain: rsaKeypair.subdomainHash,
                subdomainHash: rsaKeypair.subdomainHash,
                publicKey: rsaKeypair.publicKey,
                publicKeyFingerprint: rsaKeypair.fingerprint,
                userId,
                registeredAt: new Date().toISOString(),
                allowedAgents: [agentId],
                verificationService: 'cloudflare_workers',
                status: 'pending'
            };
            const registrationResult = await domainVerificationService.registerCryptographicSubdomain(cryptographicSubdomain, userId);
            if (!registrationResult.success) {
                return res.status(400).json({
                    error: 'Registration Failed',
                    message: registrationResult.error || 'Failed to register cryptographic subdomain'
                });
            }
            // Step 3: Create verification challenge
            const challenge = await domainVerificationService.createVerificationChallenge(rsaKeypair.subdomainHash);
            // Step 4: Sign challenge with private key
            const crypto = require('crypto');
            const signature = crypto.sign('RSA-SHA256', Buffer.from(challenge.challengeData, 'utf8'), {
                key: rsaKeypair.privateKey,
                padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
                saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST
            }).toString('hex');
            // Step 5: Verify signature (this should succeed)
            const verificationResult = await domainVerificationService.verifyCryptographicSignature(challenge.nonce, signature, userId);
            if (!verificationResult.verified) {
                return res.status(400).json({
                    error: 'Verification Failed',
                    message: verificationResult.error || 'Cryptographic verification failed'
                });
            }
            // Step 6: Create tunnel via verification service
            const tunnelInfo = await cloudflareService.createUserTunnel(rsaKeypair.subdomainHash, agentId, {
                publicKey: rsaKeypair.publicKey,
                signature,
                nonce: challenge.nonce
            }, 8081 // Default backend port
            );
            // Store the configuration
            activeTunnels.set(agentId, {
                agentId,
                tunnelInfo,
                config: {
                    subdomain: rsaKeypair.subdomainHash,
                    allowedPlatforms: ['claude-desktop', 'openai-custom-actions']
                },
                domain,
                createdAt: new Date().toISOString()
            });
            res.json({
                success: true,
                tunnelId: tunnelInfo.id,
                subdomain: rsaKeypair.subdomainHash,
                fullDomain: tunnelInfo.fullDomain,
                status: tunnelInfo.status,
                rsaFingerprint: rsaKeypair.fingerprint,
                verificationMethod: 'rsa_cryptographic'
            });
        }
        catch (error) {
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
            // Use tunnel info from the stored configuration
            const tunnelId = tunnelConfig.tunnelInfo?.tunnelId || 'unknown';
            const instructions = generateDNSInstructions(subdomain, domain, tunnelId, provider);
            res.json({ instructions });
        }
        catch (error) {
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
        }
        catch (error) {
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
        }
        catch (error) {
            console.error('Agent activation error:', error);
            res.status(500).json({
                error: 'Activation Failed',
                message: error instanceof Error ? error.message : 'Unknown error occurred'
            });
        }
    });
    /**
     * POST /kill/:agentId
     * Kill remote access for a specific agent
     */
    router.post('/kill/:agentId', async (req, res) => {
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
                message: 'Remote access killed successfully',
                timestamp: new Date().toISOString()
            });
        }
        catch (error) {
            console.error('Kill agent error:', error);
            res.status(500).json({
                error: 'Kill Failed',
                message: error instanceof Error ? error.message : 'Unknown error occurred'
            });
        }
    });
    /**
     * POST /kill
     * Emergency shutdown of all remote access
     */
    router.post('/kill', async (req, res) => {
        try {
            await cloudflareService.closeAllTunnels();
            // Clear all active tunnels
            activeTunnels.clear();
            res.json({
                success: true,
                message: 'Emergency shutdown completed. All remote access disabled.',
                timestamp: new Date().toISOString()
            });
        }
        catch (error) {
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
        }
        catch (error) {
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
        }
        catch (error) {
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
function generateDNSInstructions(subdomain, domain, tunnelId, provider) {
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
function generatePlatformConfig(platform, tunnelConfig) {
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
