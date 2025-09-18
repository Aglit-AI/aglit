"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.CloudflareTunnelService = void 0;
const events_1 = __importDefault(require("events"));
class CloudflareTunnelService extends events_1.default {
    constructor(options) {
        super();
        this.tunnels = new Map();
        this.debugMode = false;
        this.domain = '';
        this.tunnelName = '';
        this.verificationServiceUrl = '';
        this.debugMode = options?.debugMode || process.env.NODE_ENV === 'development';
        this.domain = options?.domain || process.env.CLOUDFLARE_DOMAIN || '';
        this.tunnelName = options?.tunnelName || process.env.CLOUDFLARE_TUNNEL_NAME || 'subdomain-verifier';
        this.verificationServiceUrl = options?.verificationServiceUrl || process.env.SUBDOMAIN_VERIFICATION_URL || 'https://subdomain-verifier.aglit-ai.workers.dev';
    }
    async initialize() {
        this.log('🌐 Initializing CloudflareTunnelService (API-based verification)...');
        if (!this.domain) {
            throw new Error('Domain not configured. Please set CLOUDFLARE_DOMAIN environment variable.');
        }
        if (!this.verificationServiceUrl) {
            throw new Error('Verification service URL not configured. Please set SUBDOMAIN_VERIFICATION_URL environment variable.');
        }
        this.log(`✅ CloudflareTunnelService initialized for domain: ${this.domain}`);
        this.log(`🔗 Using verification service: ${this.verificationServiceUrl}`);
    }
    /**
     * Create user tunnel via API-based verification service
     * This method integrates with the RSA cryptographic verification flow
     */
    async createUserTunnel(subdomainHash, agentId, rsaProof, port = 8081) {
        if (!this.domain) {
            throw new Error('Domain not configured. Please set CLOUDFLARE_DOMAIN environment variable.');
        }
        const tunnelInfoId = `tunnel_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
        const fullDomain = `${subdomainHash}.${this.domain}`;
        const targetPath = `/${agentId}/mcp`;
        const tunnelInfo = {
            id: tunnelInfoId,
            tunnelId: '', // Will be populated by verification service
            subdomain: subdomainHash,
            fullDomain,
            targetPath,
            status: 'pending',
            config: {
                domain: this.domain,
                tunnelName: this.tunnelName,
                verificationServiceUrl: this.verificationServiceUrl
            },
            createdAt: new Date().toISOString()
        };
        this.tunnels.set(tunnelInfoId, tunnelInfo);
        this.emit('tunnel-created', tunnelInfo);
        try {
            // Call verification service API to create tunnel
            const verificationResult = await this.callVerificationServiceForTunnel(subdomainHash, agentId, rsaProof, port);
            if (verificationResult.success && verificationResult.tunnelId) {
                tunnelInfo.tunnelId = verificationResult.tunnelId;
                tunnelInfo.status = 'active';
                tunnelInfo.verificationResult = verificationResult;
                this.log(`✅ [Tunnel ${tunnelInfoId}] Created via verification service: ${tunnelInfo.fullDomain}`);
                this.emit('tunnel-established', tunnelInfo);
            }
            else {
                throw new Error(verificationResult.error || 'Verification service failed to create tunnel');
            }
            return tunnelInfo;
        }
        catch (error) {
            this.updateTunnelStatus(tunnelInfoId, 'error', error instanceof Error ? error.message : 'Unknown error');
            throw error;
        }
    }
    /**
     * Call the verification service API to create tunnel
     */
    async callVerificationServiceForTunnel(subdomainHash, agentId, rsaProof, port) {
        try {
            this.log(`🔐 [API] Calling verification service for subdomain: ${subdomainHash}.${this.domain}`);
            // Dynamic import for node-fetch
            const fetch = (await Promise.resolve().then(() => __importStar(require('node-fetch')))).default;
            const response = await fetch(`${this.verificationServiceUrl}/api/v1/tunnel/create`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'User-Agent': 'Enterprise-Desktop-App/1.0'
                },
                body: JSON.stringify({
                    subdomain: subdomainHash,
                    agentId,
                    domain: this.domain,
                    targetPort: port,
                    rsaProof,
                    tunnelName: this.tunnelName
                })
            });
            if (!response.ok) {
                throw new Error(`Verification service error: ${response.status} ${response.statusText}`);
            }
            const result = await response.json();
            this.log(`🔐 [API] Verification service response: ${result.success ? 'success' : 'failed'}`);
            return result;
        }
        catch (error) {
            this.log(`❌ [API] Verification service call failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
            return {
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error'
            };
        }
    }
    /**
     * Close a tunnel via verification service API
     */
    async closeTunnel(tunnelInfoId) {
        const tunnelInfo = this.tunnels.get(tunnelInfoId);
        if (!tunnelInfo) {
            throw new Error(`Tunnel ${tunnelInfoId} not found`);
        }
        this.log(`🛑 [Tunnel ${tunnelInfoId}] Closing tunnel via verification service...`);
        try {
            // Call verification service to revoke tunnel
            const result = await this.callVerificationServiceRevoke(tunnelInfo.subdomain, 'user_requested');
            if (result.success) {
                this.tunnels.delete(tunnelInfoId);
                this.log(`✅ [Tunnel ${tunnelInfoId}] Successfully closed via verification service`);
                this.emit('tunnel-closed', tunnelInfo);
            }
            else {
                throw new Error(result.error || 'Failed to revoke tunnel via verification service');
            }
        }
        catch (error) {
            this.log(`❌ [Tunnel ${tunnelInfoId}] Error closing: ${error}`);
            throw error;
        }
    }
    /**
     * Call verification service to revoke tunnel
     */
    async callVerificationServiceRevoke(subdomainHash, reason) {
        try {
            const fetch = (await Promise.resolve().then(() => __importStar(require('node-fetch')))).default;
            const response = await fetch(`${this.verificationServiceUrl}/api/v1/tunnel/revoke`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'User-Agent': 'Enterprise-Desktop-App/1.0'
                },
                body: JSON.stringify({
                    subdomain: subdomainHash,
                    reason
                })
            });
            if (!response.ok) {
                throw new Error(`Verification service error: ${response.status} ${response.statusText}`);
            }
            return await response.json();
        }
        catch (error) {
            return {
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error'
            };
        }
    }
    /**
     * Close all tunnels via verification service
     */
    async closeAllTunnels() {
        this.log('🛑 Closing all tunnels via verification service...');
        const tunnelIds = Array.from(this.tunnels.keys());
        const errors = [];
        // Close each tunnel via verification service
        for (const tunnelId of tunnelIds) {
            try {
                await this.closeTunnel(tunnelId);
            }
            catch (error) {
                errors.push(`Tunnel ${tunnelId}: ${error instanceof Error ? error.message : 'Unknown error'}`);
            }
        }
        if (errors.length > 0) {
            this.log(`⚠️ Some tunnels failed to close: ${errors.join(', ')}`);
        }
        else {
            this.log(`✅ All ${tunnelIds.length} tunnels closed successfully`);
        }
    }
    listTunnels() {
        return Array.from(this.tunnels.values());
    }
    getTunnel(tunnelInfoId) {
        return this.tunnels.get(tunnelInfoId) || undefined;
    }
    getTunnelBySubdomain(subdomain) {
        for (const tunnel of this.tunnels.values()) {
            if (tunnel.subdomain === subdomain) {
                return tunnel;
            }
        }
        return undefined;
    }
    getStats() {
        const tunnels = Array.from(this.tunnels.values());
        const uptime = {};
        tunnels.forEach(tunnel => {
            if (tunnel.status === 'active' && tunnel.createdAt) {
                uptime[tunnel.id] = Date.now() - new Date(tunnel.createdAt).getTime();
            }
        });
        return {
            totalTunnels: tunnels.length,
            activeTunnels: tunnels.filter(t => t.status === 'active').length,
            failedTunnels: tunnels.filter(t => t.status === 'error').length,
            pendingTunnels: tunnels.filter(t => t.status === 'pending').length,
            uptime
        };
    }
    /**
     * Test tunnel connectivity via verification service
     */
    async testTunnel(tunnelInfoId) {
        const tunnel = this.tunnels.get(tunnelInfoId);
        if (!tunnel) {
            return { success: false, error: 'Tunnel not found' };
        }
        if (tunnel.status !== 'active') {
            return { success: false, error: `Tunnel status is ${tunnel.status}` };
        }
        try {
            const startTime = Date.now();
            const fetch = (await Promise.resolve().then(() => __importStar(require('node-fetch')))).default;
            const response = await fetch(`https://${tunnel.fullDomain}/health`, {
                method: 'GET'
                // Note: timeout is not a standard fetch option, consider using AbortController for timeout
            });
            const latency = Date.now() - startTime;
            if (response.ok) {
                this.updateTunnelHeartbeat(tunnelInfoId);
                return { success: true, latency };
            }
            else {
                return { success: false, error: `HTTP ${response.status}` };
            }
        }
        catch (error) {
            return {
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error'
            };
        }
    }
    /**
     * Update tunnel status
     */
    updateTunnelStatus(tunnelInfoId, status, error) {
        const tunnel = this.tunnels.get(tunnelInfoId);
        if (tunnel) {
            tunnel.status = status;
            tunnel.error = error;
            this.emit('tunnel-status-changed', { tunnelInfoId, status, error });
        }
    }
    /**
     * Update tunnel heartbeat timestamp
     */
    updateTunnelHeartbeat(tunnelInfoId) {
        const tunnel = this.tunnels.get(tunnelInfoId);
        if (tunnel) {
            tunnel.lastHeartbeat = new Date().toISOString();
        }
    }
    /**
     * Get domain configuration
     */
    getDomainConfiguration() {
        return {
            domain: this.domain,
            tunnelName: this.tunnelName,
            verificationServiceUrl: this.verificationServiceUrl
        };
    }
    /**
     * Set domain configuration
     */
    async setDomainConfiguration(domain, tunnelName) {
        this.domain = domain;
        if (tunnelName) {
            this.tunnelName = tunnelName;
        }
        this.emit('domain-configured', { domain: this.domain, tunnelName: this.tunnelName });
    }
    /**
     * Set debug mode
     */
    setDebugMode(enabled) {
        this.debugMode = enabled;
        this.log(`Debug mode ${enabled ? 'enabled' : 'disabled'}`);
    }
    /**
     * Log message if debug mode is enabled
     */
    log(message) {
        if (this.debugMode) {
            console.log(`[CloudflareTunnelService] ${message}`);
        }
    }
}
exports.CloudflareTunnelService = CloudflareTunnelService;
