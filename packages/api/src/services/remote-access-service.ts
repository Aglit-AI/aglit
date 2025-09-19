import { ChildProcess, spawn } from 'child_process';
import EventEmitter from 'events';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { inject, injectable } from 'tsyringe';
import { StorageManager } from './storage-manager';
import { RSAKeypair as RSAKeypairType, RSAOperations, deriveSubdomainHash, derivePublicKeyFingerprint } from '@aglit-ai/crypto';
import { getFetch } from '../utils/fetch';

export interface RemoteAccessMapping {
  agentId: string;
  subdomainHash: string;
  publicKey: string;
  tunnelUrl?: string;
  domain: string;  // full domain like "hash.aglit.ai"
  enabled: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  lastUsed?: string;
}

export interface TunnelInfo {
  url: string;
  localPort: number;
  startedAt: string;
  lastHeartbeat?: string;
  status: 'starting' | 'active' | 'inactive' | 'error';
  error?: string;
}

export interface TunnelStatusEvent {
  url: string;
  status: TunnelInfo['status'];
  error?: string;
  timestamp: Date;
}

interface TryCloudflareConfig {
  localPort: number;
  debug?: boolean;
  autoRestart?: boolean;
  // Agent-specific routing support
  agentMappings?: Map<string, string>; // subdomain hash -> agent ID
  useIngressRules?: boolean; // Use config file with ingress rules vs simple --url
  tunnelName?: string; // Named tunnel for ingress rules
  credentialsFile?: string; // Path to tunnel credentials
}

// Domain verification types
export interface RegistrationResult {
  success: boolean;
  subdomainHash?: string;
  domain?: string;
  registrationId?: string;
  error?: string;
}

// Cryptographic constants for RSA subdomain verification
const RSA_KEY_SIZE = 4096;
const RSA_PUBLIC_EXPONENT = 65537;

/**
 * RemoteAccessService
 *
 * Unified service that manages both subdomain mappings and remote access configuration.
 * Also manages TryCloudflare tunnels for secure MCP connections.
 * Consolidates what was previously split between SubdomainMappingService and RemoteAccessService.
 */
@injectable()
export class RemoteAccessService extends EventEmitter {
  private remoteAccessMappings: Map<string, RemoteAccessMapping> = new Map(); // keyed by agentId
  private storagePath: string;

  // Tunnel management properties
  private tunnelProcess: ChildProcess | null = null;
  private tunnel: TunnelInfo | null = null;
  private tunnelConfig: TryCloudflareConfig;
  private heartbeatInterval: NodeJS.Timeout | null = null;
  private restartAttempts = 0;
  private maxRestartAttempts = 3;
  private configFilePath: string | null = null;

  // Domain verification properties
  private verificationServiceUrl: string;
  private verificationServiceAdminKey: string;

  constructor(@inject('StorageManager') private storageManager: StorageManager) {
    super();
    this.storagePath = this.storageManager.getRemoteAccessPath();

    // Initialize tunnel configuration
    this.tunnelConfig = {
      localPort: 8081,
      debug: process.env.NODE_ENV === 'development',
      autoRestart: true
    };

    // Initialize domain verification configuration
    this.verificationServiceUrl = process.env.SUBDOMAIN_VERIFICATION_URL ||
      'https://subdomain-verifier.aglit-ai.workers.dev';
    this.verificationServiceAdminKey = process.env.SUBDOMAIN_VERIFICATION_ADMIN_KEY || '';

    this.loadMappingsFromDisk();
    this.initializeTunnelEventHandlers();
  }

  /**
   * Enable remote access for an agent
   * This is the main public API - handles everything: keypair generation, domain registration, tunnel setup
   */
  async enableRemoteAccess(agentId: string): Promise<RemoteAccessMapping> {
    try {
      console.log(`🚀 [RemoteAccess] Enabling remote access for agent: ${agentId}`);

      // Step 1: Generate RSA keypair for cryptographic verification
      const rsaKeypair = await this.generateSecureRSAKeypair();

      // Step 2: Register cryptographic subdomain with verification
      const registrationResult = await this.registerCryptographicSubdomain(
        rsaKeypair,
        [agentId], // allowedAgents
        agentId
      );

      if (!registrationResult.success) {
        throw new Error(registrationResult.error || 'Failed to register cryptographic subdomain');
      }

      // Step 3: Create the mapping with tunnel URL
      const domain = `${rsaKeypair.subdomainHash}.aglit.ai`;
      const tunnelUrl = this.getTunnelUrl() || undefined; // Get current tunnel URL
      const now = new Date().toISOString();
      const existing = this.remoteAccessMappings.get(agentId);

      const mapping: RemoteAccessMapping = {
        agentId,
        subdomainHash: rsaKeypair.subdomainHash,
        publicKey: rsaKeypair.publicKey,
        tunnelUrl,
        domain,
        enabled: true,
        isActive: true,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        lastUsed: existing?.lastUsed
      };

      this.remoteAccessMappings.set(agentId, mapping);
      this.saveMappingsToDisk();

      console.log(`✅ [RemoteAccess] Enabled remote access for agent: ${agentId}`);
      console.log(`🔗 [RemoteAccess] Domain: ${domain}`);
      console.log(`🔍 [RemoteAccess] Subdomain hash: ${rsaKeypair.subdomainHash}`);

      // Emit event for UI updates
      this.emit('remote-access-enabled', mapping);

      return mapping;
    } catch (error) {
      console.error(`❌ [RemoteAccess] Failed to enable remote access for agent ${agentId}:`, error);
      throw error;
    }
  }

  /**
   * Disable remote access for an agent
   */
  async disableRemoteAccess(agentId: string): Promise<void> {
    const existing = this.remoteAccessMappings.get(agentId);
    if (existing) {
      const mapping: RemoteAccessMapping = {
        ...existing,
        enabled: false,
        isActive: false,
        updatedAt: new Date().toISOString()
      };

      this.remoteAccessMappings.set(agentId, mapping);
      this.saveMappingsToDisk();

      console.log(`🔒 [RemoteAccess] Disabled remote access for agent: ${agentId}`);

      // Emit event for UI updates
      this.emit('remote-access-disabled', mapping);
    }
  }

  /**
   * Get agents with enabled remote access (stream for UI updates)
   */
  getAgentsWithEnabledAccess(): RemoteAccessMapping[] {
    return this.getEnabledRemoteAccessMappings();
  }

  // ===============================
  // INTERNAL METHODS (used by middleware and routing)
  // ===============================

  /**
   * Internal: Get remote access mapping for an agent (used by middleware)
   */
  getRemoteAccessMapping(agentId: string): RemoteAccessMapping | null {
    return this.remoteAccessMappings.get(agentId) || null;
  }

  /**
   * Internal: Check if an agent has remote access enabled (used by middleware)
   */
  isRemoteAccessEnabled(agentId: string): boolean {
    const mapping = this.remoteAccessMappings.get(agentId);
    return mapping ? mapping.enabled : false;
  }

  /**
   * Internal: Find agent by Cloudflare tunnel URL (used by subdomain resolver)
   */
  cloudflareURLToAgent(tunnelUrl: string): { id: string; publicKey: string } | null {
    console.log(`🔍 [RemoteAccess] Looking up agent for Cloudflare URL: ${tunnelUrl}`);
    console.log(`🔍 [RemoteAccess] Available mappings:`, Array.from(this.remoteAccessMappings.values()).map(m => ({ agentId: m.agentId, tunnelUrl: m.tunnelUrl, enabled: m.enabled })));

    // Direct string matching on tunnelUrl for temporary Cloudflare URLs
    for (const mapping of this.remoteAccessMappings.values()) {
      if (mapping.enabled && mapping.tunnelUrl === tunnelUrl) {
        console.log(`✅ [RemoteAccess] Found agent ${mapping.agentId} for tunnel URL: ${tunnelUrl}`);
        return { id: mapping.agentId, publicKey: mapping.publicKey };
      }
    }

    console.log(`❌ [RemoteAccess] No agent found for tunnel URL: ${tunnelUrl}`);
    return null;
  }

  /**
   * Internal: Update last used timestamp for an agent (used by middleware)
   */
  async updateLastUsed(agentId: string): Promise<void> {
    const mapping = this.remoteAccessMappings.get(agentId);
    if (mapping) {
      mapping.lastUsed = new Date().toISOString();
      mapping.updatedAt = new Date().toISOString();
      this.saveMappingsToDisk();
    }
  }

  // ===============================
  // PRIVATE HELPER METHODS
  // ===============================

  /**
   * Get all enabled remote access mappings
   */
  private getEnabledRemoteAccessMappings(): RemoteAccessMapping[] {
    return Array.from(this.remoteAccessMappings.values()).filter(mapping => mapping.enabled);
  }

  /**
   * Update tunnel URL for an agent
   */
  private async updateTunnelUrl(agentId: string, tunnelUrl: string): Promise<void> {
    const mapping = this.remoteAccessMappings.get(agentId);
    if (mapping && mapping.enabled) {
      mapping.tunnelUrl = tunnelUrl;
      mapping.updatedAt = new Date().toISOString();
      this.saveMappingsToDisk();
      console.log(`🔗 [RemoteAccess] Updated tunnel URL for agent ${agentId}: ${tunnelUrl}`);
    }
  }

  /**
   * Update tunnel URL for all enabled agents
   */
  private async updateTunnelUrlForAllEnabledAgents(tunnelUrl: string): Promise<void> {
    const enabledMappings = this.getEnabledRemoteAccessMappings();
    for (const mapping of enabledMappings) {
      await this.updateTunnelUrl(mapping.agentId, tunnelUrl);
    }
    console.log(`🔗 [RemoteAccess] Updated tunnel URL for ${enabledMappings.length} enabled agents: ${tunnelUrl}`);
  }

  // ===============================
  // PRIVATE DOMAIN VERIFICATION METHODS
  // ===============================

  /**
   * Generate cryptographically secure RSA keypair for subdomain verification
   */
  private async generateSecureRSAKeypair(): Promise<RSAKeypairType> {
    try {
      this.log('🔐 [RSA] Generating secure 4096-bit RSA keypair...');

      const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
        modulusLength: RSA_KEY_SIZE,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicExponent: RSA_PUBLIC_EXPONENT
      });

      const subdomainHash = deriveSubdomainHash(publicKey);
      const fingerprint = derivePublicKeyFingerprint(publicKey);

      const keypair: RSAKeypairType = {
        publicKey,
        privateKey,
        subdomainHash,
        fingerprint,
        createdAt: new Date().toISOString(),
        keySize: RSA_KEY_SIZE
      };

      this.log(`✅ [RSA] Generated keypair with subdomain hash: ${subdomainHash}`);
      return keypair;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown RSA generation error';
      this.log(`❌ [RSA] Keypair generation failed: ${errorMessage}`);
      throw new Error(`RSA keypair generation failed: ${errorMessage}`);
    }
  }

  /**
   * Register cryptographic subdomain with immediate ownership verification
   */
  private async registerCryptographicSubdomain(
    keypair: RSAKeypairType,
    allowedAgents: string[] = [],
    agentId: string = 'unknown'
  ): Promise<RegistrationResult> {
    const timestamp = Date.now();

    try {
      this.log(`🔐 [RSA] Registering subdomain with verification: ${keypair.subdomainHash}.aglit.ai`);

      // Generate signature using consolidated method
      const signatureResult = RSAOperations.signForSubdomainRegistration(
        keypair.publicKey,
        timestamp,
        keypair.privateKey
      );
      const signature = signatureResult.signature;

      // Ensure TryCloudflare tunnel is active
      const tunnelUrl = await this.ensureTunnelActive();

      const registrationPayload = {
        publicKey: keypair.publicKey,
        fingerprint: keypair.fingerprint,
        allowedAgents,
        signature,
        timestamp,
        mcpServerInfo: {
          localPort: 8081,
          trycloudflareUrl: tunnelUrl,
          tunnelStartedAt: new Date().toISOString(),
          tunnelStatus: 'active' as const
        }
      };

      const response = await this.callVerificationService<{
        registrationId: string;
        subdomainHash: string;
        subdomain: string;
        status: string;
      }>('api/v1/subdomain/register', registrationPayload);

      this.log(`✅ [RSA] Successfully registered subdomain: ${keypair.subdomainHash}.aglit.ai`);

      return {
        success: true,
        subdomainHash: response.subdomainHash,
        domain: `${response.subdomainHash}.aglit.ai`,
        registrationId: response.registrationId
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown registration error';
      this.log(`❌ [RSA] Registration failed: ${errorMessage}`);
      return {
        success: false,
        error: `Registration failed: ${errorMessage}`
      };
    }
  }

  /**
   * Call verification service with proper error handling
   */
  private async callVerificationService<T>(endpoint: string, payload: any): Promise<T> {
    const fetch = await getFetch();
    const url = `${this.verificationServiceUrl}/${endpoint}`;

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.verificationServiceAdminKey}`,
        'User-Agent': 'aglit-ai-desktop/1.0.0'
      },
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Verification service error (${response.status}): ${errorText}`);
    }

    return response.json() as T;
  }

  // ===============================
  // PRIVATE STORAGE AND MIGRATION METHODS
  // ===============================

  /**
   * Load mappings from disk
   */
  private loadMappingsFromDisk(): void {
    try {
      // Clear existing mappings
      this.remoteAccessMappings.clear();

      // Load mappings if file exists
      if (fs.existsSync(this.storagePath)) {
        const mappingsData = fs.readFileSync(this.storagePath, 'utf8');
        const mappingsArray: RemoteAccessMapping[] = JSON.parse(mappingsData);

        // Clear existing and load from file
        this.remoteAccessMappings.clear();

        mappingsArray.forEach(mapping => {
          this.remoteAccessMappings.set(mapping.agentId, mapping);
        });

        console.log(`📖 [RemoteAccess] Loaded ${mappingsArray.length} remote access mappings from disk`);
      } else {
        console.log('📖 [RemoteAccess] No existing remote access mappings found, starting fresh');
      }
    } catch (error) {
      console.error('⚠️ [RemoteAccess] Failed to load mappings from disk:', error);
      this.remoteAccessMappings.clear();
    }
  }

  /**
   * Save mappings to disk
   */
  private saveMappingsToDisk(): void {
    try {
      const mappingsArray = Array.from(this.remoteAccessMappings.values());

      // Save to file (directory already created by StorageManager)
      fs.writeFileSync(this.storagePath, JSON.stringify(mappingsArray, null, 2));
      console.log(`💾 [RemoteAccess] Saved ${mappingsArray.length} remote access mappings to disk`);
    } catch (error) {
      console.error('⚠️ [RemoteAccess] Failed to save mappings to disk:', error);
    }
  }

  /**
   * Initialize tunnel event handlers that automatically update agent mappings
   */
  private initializeTunnelEventHandlers(): void {
    this.on('tunnel-started', (tunnel: TunnelInfo) => {
      console.log(`🌐 [RemoteAccess] TryCloudflare tunnel started: ${tunnel.url}`);
      this.updateTunnelUrlForAllEnabledAgents(tunnel.url);
    });

    this.on('tunnel-stopped', (tunnel: TunnelInfo) => {
      console.log(`🛑 [RemoteAccess] TryCloudflare tunnel stopped: ${tunnel.url}`);
    });

    this.on('tunnel-error', (event: TunnelStatusEvent) => {
      console.log(`⚠️ [RemoteAccess] TryCloudflare tunnel error: ${event.error}`);
    });
  }

  /**
   * Ensure TryCloudflare tunnel is active (public method for domain verification)
   */
  async ensureTunnelActive(): Promise<string> {
    // Check if tunnel is already active
    if (this.isTunnelActive()) {
      const tunnelUrl = this.getTunnelUrl();
      if (tunnelUrl) {
        this.log(`✅ Using existing TryCloudflare tunnel: ${tunnelUrl}`);
        return tunnelUrl;
      }
    }

    // Start new tunnel
    this.log('🚀 Starting TryCloudflare tunnel for MCP server...');
    try {
      const tunnel = await this.startTunnel();
      this.log(`✅ TryCloudflare tunnel started: ${tunnel.url}`);
      return tunnel.url;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown tunnel error';
      this.log(`❌ Failed to start TryCloudflare tunnel: ${errorMessage}`);
      throw new Error(`Failed to start TryCloudflare tunnel: ${errorMessage}`);
    }
  }

  /**
   * Start TryCloudflare tunnel
   */
  private async startTunnel(): Promise<TunnelInfo> {
    if (this.tunnelProcess) {
      throw new Error('Tunnel is already running');
    }

    await this.ensureCloudflaredInstalled();

    this.log('🌐 Starting TryCloudflare tunnel...');

    return new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        this.cleanup();
        reject(new Error('Tunnel startup timeout (30 seconds)'));
      }, 30000);

      // Start cloudflared process - simple TryCloudflare tunnel
      const args = [
        'tunnel',
        '--url', `http://localhost:${this.tunnelConfig.localPort}`
      ];

      this.tunnelProcess = spawn('cloudflared', args, {
        stdio: ['ignore', 'pipe', 'pipe']
      });

      this.setupTunnelHandlers(resolve, reject, timeoutId);
    });
  }

  /**
   * Setup tunnel process handlers
   */
  private setupTunnelHandlers(resolve: (value: TunnelInfo) => void, reject: (reason?: any) => void, timeoutId: NodeJS.Timeout): void {
    if (!this.tunnelProcess) {
      reject(new Error('Process not initialized'));
      return;
    }

    let urlFound = false;

    // Listen for tunnel URL in stdout
    this.tunnelProcess.stdout?.on('data', (data) => {
      const output = data.toString();
      this.debug(`stdout: ${output}`);

      // Extract tunnel URL from cloudflared output
      let tunnelUrl: string | null = null;
      const urlMatch = output.match(/https:\/\/([a-z0-9-]+\.trycloudflare\.com)/);
      if (urlMatch) {
        tunnelUrl = urlMatch[1]; // Extract domain from capture group
      }

      if (tunnelUrl && !urlFound) {
        urlFound = true;
        clearTimeout(timeoutId);
        this.tunnel = {
          url: tunnelUrl,
          localPort: this.tunnelConfig.localPort,
          startedAt: new Date().toISOString(),
          status: 'active'
        };

        this.log(`✅ TryCloudflare tunnel active: ${tunnelUrl}`);
        this.startHeartbeat();
        this.emit('tunnel-started', this.tunnel);
        resolve(this.tunnel);
      }
    });

    // Listen for tunnel URL in stderr (cloudflared outputs to stderr)
    this.tunnelProcess.stderr?.on('data', (data) => {
      const output = data.toString();
      this.debug(`stderr: ${output}`);

      // Extract tunnel URL from cloudflared output - try multiple patterns
      let tunnelUrl: string | null = null;

      // First try to match full https URL with capture group
      let urlMatch = output.match(/https:\/\/([a-z0-9-]+\.trycloudflare\.com)/);
      if (urlMatch) {
        tunnelUrl = urlMatch[1]; // Extract domain from capture group
      }

      // Alternative: match domain directly without https
      if (!tunnelUrl) {
        urlMatch = output.match(/([a-z0-9-]+\.trycloudflare\.com)/);
        if (urlMatch) {
          tunnelUrl = urlMatch[1]; // Extract domain from capture group
        }
      }

      // Look for any mention of trycloudflare.com and extract the subdomain
      if (!tunnelUrl && output.includes('trycloudflare.com')) {
        const domainMatch = output.match(/([a-z0-9-]+)\.trycloudflare\.com/);
        if (domainMatch) {
          // Build the full domain format expected by verification service
          tunnelUrl = `${domainMatch[1]}.trycloudflare.com`;
        }
      }

      if (tunnelUrl && !urlFound) {
        urlFound = true;
        clearTimeout(timeoutId);
        this.tunnel = {
          url: tunnelUrl,
          localPort: this.tunnelConfig.localPort,
          startedAt: new Date().toISOString(),
          status: 'active'
        };

        this.log(`✅ TryCloudflare tunnel active: ${tunnelUrl}`);
        this.startHeartbeat();
        this.emit('tunnel-started', this.tunnel);
        resolve(this.tunnel);
      }

      // Check for actual errors
      if (!urlFound && (output.includes('ERR') || output.includes('error'))) {
        clearTimeout(timeoutId);
        this.cleanup();
        reject(new Error(`Tunnel startup failed: ${output}`));
      }
    });

    // Handle process exit
    this.tunnelProcess.on('exit', (code, signal) => {
      this.log(`🛑 Tunnel process exited: code=${code}, signal=${signal}`);

      if (this.tunnel) {
        this.tunnel.status = 'inactive';
        this.emit('tunnel-stopped', this.tunnel);
      }

      if (this.tunnelConfig.autoRestart && this.restartAttempts < this.maxRestartAttempts) {
        this.log(`🔄 Auto-restarting tunnel (attempt ${this.restartAttempts + 1}/${this.maxRestartAttempts})`);
        this.restartAttempts++;
        setTimeout(() => this.startTunnel().catch(() => {}), 5000);
      }

      this.cleanup();
    });

    this.tunnelProcess.on('error', (error) => {
      clearTimeout(timeoutId);
      this.log(`❌ Tunnel process error: ${error.message}`);
      this.cleanup();

      if (!urlFound) {
        reject(error);
      }
    });
  }

  /**
   * Stop TryCloudflare tunnel
   */
  private async stopTunnel(): Promise<void> {
    if (!this.tunnelProcess) {
      return;
    }

    this.log('🛑 Stopping TryCloudflare tunnel...');

    this.tunnelConfig.autoRestart = false; // Prevent auto-restart
    this.cleanup();

    if (this.tunnel) {
      this.tunnel.status = 'inactive';
      this.emit('tunnel-stopped', this.tunnel);
    }
  }

  /**
   * Check if tunnel is active
   */
  private isTunnelActive(): boolean {
    return this.tunnel?.status === 'active' && this.tunnelProcess !== null;
  }

  /**
   * Get tunnel URL for registration
   */
  private getTunnelUrl(): string | null {
    return this.tunnel?.url || null;
  }

  /**
   * Test tunnel connectivity
   */
  private async testTunnel(): Promise<{ success: boolean; latency?: number; error?: string }> {
    if (!this.tunnel || this.tunnel.status !== 'active') {
      return { success: false, error: 'Tunnel not active' };
    }

    try {
      const start = Date.now();

      // Test the tunnel URL
      const response = await fetch(`https://${this.tunnel.url}/health`, {
        method: 'GET',
        signal: AbortSignal.timeout(10000)
      });

      const latency = Date.now() - start;

      if (response.ok) {
        this.updateHeartbeat();
        return { success: true, latency };
      } else {
        return { success: false, error: `HTTP ${response.status}` };
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      return { success: false, error: errorMessage };
    }
  }

  /**
   * Ensure cloudflared is installed
   */
  private async ensureCloudflaredInstalled(): Promise<void> {
    // Check if cloudflared is available
    try {
      const { exec } = require('child_process');
      await new Promise((resolve, reject) => {
        exec('cloudflared --version', (error: any) => {
          if (error) {
            reject(new Error('cloudflared not found'));
          } else {
            resolve(true);
          }
        });
      });
      this.log('✅ cloudflared is available');
    } catch (error) {
      throw new Error('cloudflared is not installed. Please run: node scripts/install-cloudflared.js');
    }
  }

  /**
   * Start heartbeat monitoring
   */
  private startHeartbeat(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
    }

    this.heartbeatInterval = setInterval(async () => {
      const result = await this.testTunnel();

      if (!result.success) {
        this.log(`⚠️ Tunnel heartbeat failed: ${result.error}`);

        if (this.tunnel) {
          this.tunnel.status = 'error';
          this.tunnel.error = result.error;
          this.emit('tunnel-error', { ...this.tunnel, timestamp: new Date() });
        }
      }
    }, 30000); // Check every 30 seconds
  }

  /**
   * Update tunnel heartbeat timestamp
   */
  private updateHeartbeat(): void {
    if (this.tunnel) {
      this.tunnel.lastHeartbeat = new Date().toISOString();
      this.tunnel.status = 'active';
      this.tunnel.error = undefined;
    }
  }

  /**
   * Cleanup resources
   */
  private cleanup(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }

    if (this.tunnelProcess) {
      this.tunnelProcess.kill('SIGTERM');
      this.tunnelProcess = null;
    }
  }

  /**
   * Log message if debug mode is enabled
   */
  private log(message: string): void {
    if (this.tunnelConfig.debug) {
      console.log(`[RemoteAccessService] ${message}`);
    }
  }

  /**
   * Debug log message
   */
  private debug(message: string): void {
    if (this.tunnelConfig.debug) {
      console.debug(`[RemoteAccessService] ${message}`);
    }
  }

  /**
   * Cleanup on service destruction
   */
  destroy(): void {
    this.stopTunnel();
    this.removeAllListeners();
  }
}
