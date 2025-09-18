"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createSystemRouter = createSystemRouter;
const express_1 = require("express");
const electron_1 = require("electron");
const tsyringe_1 = require("tsyringe");
const browser_provider_1 = require("../tools/providers/browser/browser-provider");
const types_1 = require("@aglit-ai/types");
const domain_verification_service_1 = require("../services/domain-verification-service");
function createSystemRouter(deps) {
    const router = (0, express_1.Router)();
    // Handle traffic light hover for macOS window controls
    router.post('/traffic-light-hover', async (req, res) => {
        try {
            const { isHovered } = req.body;
            // Get the main window
            const mainWindow = electron_1.BrowserWindow.getAllWindows().find(win => !win.isDestroyed());
            if (mainWindow) {
                // Send the hover state to the main window
                if (typeof isHovered === 'boolean') {
                    // Handle traffic light visibility based on hover state
                    // This matches the IPC handler functionality in main.ts
                    console.log(`🎯 [System] Traffic light hover: ${isHovered}`);
                    // You can add any additional window styling logic here
                    // For now, we just acknowledge the request
                    res.json({
                        success: true,
                        message: `Traffic light hover state updated: ${isHovered}`
                    });
                }
                else {
                    res.status(400).json({
                        success: false,
                        error: 'isHovered must be a boolean'
                    });
                }
            }
            else {
                res.status(404).json({
                    success: false,
                    error: 'Main window not found'
                });
            }
        }
        catch (error) {
            console.error('Traffic light hover error:', error);
            res.status(500).json({
                success: false,
                error: 'Failed to handle traffic light hover'
            });
        }
    });
    // Health check endpoint for system router
    router.get('/health', (req, res) => {
        res.json({
            success: true,
            message: 'System router is healthy',
            timestamp: new Date().toISOString()
        });
    });
    // Global cleanup endpoint for background processes and browser sessions
    router.post('/cleanup', async (req, res) => {
        try {
            console.log('🧹 [System] Performing global cleanup...');
            // Cleanup browser provider background executions
            try {
                const browserProvider = tsyringe_1.container.resolve(browser_provider_1.BrowserProvider);
                await browserProvider.cleanup();
                console.log('✅ [System] Browser provider cleanup completed');
            }
            catch (error) {
                console.warn('⚠️ [System] Browser provider cleanup failed:', error);
            }
            res.json({
                success: true,
                message: 'Global cleanup completed',
                timestamp: new Date().toISOString()
            });
        }
        catch (error) {
            console.error('❌ [System] Cleanup failed:', error);
            res.status(500).json({
                success: false,
                error: 'Failed to perform cleanup',
                timestamp: new Date().toISOString()
            });
        }
    });
    // Remote MCP Security Control Endpoints
    // Note: These will be connected to main process functions via callbacks
    let remoteMCPControlCallbacks = {};
    // Method to register control callbacks from main process
    router.setRemoteMCPCallbacks = (callbacks) => {
        remoteMCPControlCallbacks = callbacks;
    };
    // Enable remote MCP access (SECURITY SENSITIVE)
    router.post('/enable-remote-mcp', async (req, res) => {
        try {
            console.log('🔐 [System] Remote MCP enable requested');
            if (!remoteMCPControlCallbacks.enable) {
                return res.status(503).json({
                    success: false,
                    error: 'Remote MCP control not available',
                    timestamp: new Date().toISOString()
                });
            }
            const result = await remoteMCPControlCallbacks.enable();
            console.log('🔐 [System] Remote MCP enable result:', result.success ? 'SUCCESS' : 'FAILED');
            res.json({
                ...result,
                timestamp: new Date().toISOString()
            });
        }
        catch (error) {
            console.error('❌ [System] Remote MCP enable failed:', error);
            res.status(500).json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to enable remote MCP',
                timestamp: new Date().toISOString()
            });
        }
    });
    // Disable remote MCP access (SECURITY CRITICAL)
    router.post('/disable-remote-mcp', async (req, res) => {
        try {
            console.log('🛑 [System] Remote MCP disable requested');
            if (!remoteMCPControlCallbacks.disable) {
                return res.status(503).json({
                    success: false,
                    error: 'Remote MCP control not available',
                    timestamp: new Date().toISOString()
                });
            }
            const result = await remoteMCPControlCallbacks.disable();
            console.log('🛑 [System] Remote MCP disable result:', result.success ? 'SUCCESS' : 'FAILED');
            res.json({
                ...result,
                timestamp: new Date().toISOString()
            });
        }
        catch (error) {
            console.error('❌ [System] Remote MCP disable failed:', error);
            res.status(500).json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to disable remote MCP',
                timestamp: new Date().toISOString()
            });
        }
    });
    // Emergency kill remote MCP (NUCLEAR OPTION)
    router.post('/emergency-kill-remote-mcp', async (req, res) => {
        try {
            console.log('🚨 [System] EMERGENCY: Remote MCP kill requested');
            if (!remoteMCPControlCallbacks.emergency) {
                return res.status(503).json({
                    success: false,
                    error: 'Remote MCP emergency control not available',
                    timestamp: new Date().toISOString()
                });
            }
            const result = await remoteMCPControlCallbacks.emergency();
            console.log('🚨 [System] EMERGENCY: Remote MCP kill result:', result.success ? 'SUCCESS' : 'FAILED');
            res.json({
                ...result,
                emergency: true,
                timestamp: new Date().toISOString()
            });
        }
        catch (error) {
            console.error('❌ [System] Emergency remote MCP kill failed:', error);
            res.status(500).json({
                success: false,
                error: error instanceof Error ? error.message : 'Emergency kill failed',
                emergency: true,
                timestamp: new Date().toISOString()
            });
        }
    });
    // Get remote MCP status
    router.get('/remote-mcp-status', (req, res) => {
        try {
            const status = remoteMCPControlCallbacks.status ? remoteMCPControlCallbacks.status() : {
                enabled: false,
                available: false
            };
            res.json({
                ...status,
                timestamp: new Date().toISOString()
            });
        }
        catch (error) {
            console.error('❌ [System] Remote MCP status check failed:', error);
            res.status(500).json({
                success: false,
                error: 'Failed to get remote MCP status',
                timestamp: new Date().toISOString()
            });
        }
    });
    // Configure agent for remote access (unified endpoint)
    router.post('/configure-agent-remote', async (req, res) => {
        try {
            const { agentId, userId = 'default-user' } = req.body;
            if (!agentId) {
                return res.status(400).json({
                    success: false,
                    error: 'agentId is required'
                });
            }
            console.log(`🔐 [System] Configure agent remote access requested for: ${agentId}`);
            // First enable Remote MCP if not already enabled
            if (!remoteMCPControlCallbacks.enable) {
                return res.status(500).json({
                    success: false,
                    error: 'Remote MCP control not available'
                });
            }
            // Enable Remote MCP Router if not already enabled
            await remoteMCPControlCallbacks.enable();
            // Initialize domain verification service
            const domainVerificationService = new domain_verification_service_1.DomainVerificationService({
                debugMode: process.env.NODE_ENV === 'development',
                verificationServiceUrl: process.env.SUBDOMAIN_VERIFICATION_URL || 'https://subdomain-verifier.aglit-ai.workers.dev'
            });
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
                    success: false,
                    error: registrationResult.error || 'Failed to register cryptographic subdomain'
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
                    success: false,
                    error: verificationResult.error || 'Cryptographic verification failed'
                });
            }
            // Step 6: Create tunnel via CloudflareService if available
            let tunnel = null;
            if (deps?.cloudflareService) {
                tunnel = await deps.cloudflareService.createUserTunnel(rsaKeypair.subdomainHash, agentId, {
                    publicKey: rsaKeypair.publicKey,
                    signature,
                    nonce: challenge.nonce
                }, 8081 // Default backend port
                );
            }
            console.log(`✅ [System] Remote access configured for agent: ${agentId}`);
            res.json({
                success: true,
                subdomain: rsaKeypair.subdomainHash,
                publicKey: rsaKeypair.publicKey,
                tunnel: tunnel ? {
                    id: tunnel.id,
                    url: tunnel.fullDomain,
                    status: tunnel.status
                } : null
            });
        }
        catch (error) {
            console.error('❌ [System] Configure agent remote failed:', error);
            res.status(500).json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to configure remote access'
            });
        }
    });
    // Get installation information for CLI configuration
    router.get('/installation-info', (req, res) => {
        try {
            const installationInfo = {
                appInstallationPath: types_1.PathManager.getAppInstallationPath(),
                mcpStandalonePath: types_1.PathManager.getMCPStandalonePath(),
                mcpStandaloneRelativePath: types_1.PathManager.getMCPStandaloneRelativePath(),
                environment: {
                    AGLIT_AI_PATH: process.env.AGLIT_AI_PATH || null,
                    NODE_ENV: process.env.NODE_ENV || 'production'
                }
            };
            console.log('📍 [System] Installation info requested:', installationInfo);
            res.json({
                success: true,
                installation: installationInfo,
                timestamp: new Date().toISOString()
            });
        }
        catch (error) {
            console.error('❌ [System] Failed to get installation info:', error);
            res.status(500).json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to get installation info',
                timestamp: new Date().toISOString()
            });
        }
    });
    return router;
}
