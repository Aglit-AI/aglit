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

  // Per-agent tunnel management properties
  private agentTunnels: Map<string, {
    process: ChildProcess;
    info: TunnelInfo;
    heartbeatInterval: NodeJS.Timeout | null;
    restartAttempts: number;
  }> = new Map();
  private tunnelConfig: TryCloudflareConfig;
  private maxRestartAttempts = 3;
  private configFilePath: string | null = null;

  // Domain verification properties
  private verificationServiceUrl: string;
  private verificationServiceAdminKey: string;

  // Per-agent lazy tunnel initialization state
  private agentTunnelInitialized: Map<string, boolean> = new Map();
  private agentTunnelInitializationPromises: Map<string, Promise<string> | null> = new Map();

  constructor(
    @inject('StorageManager') private storageManager: StorageManager,
    @inject('AgentRemoteStatusService') private agentStatusService?: any
  ) {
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

      // Ensure agent-specific tunnel is initialized before proceeding
      await this.ensureAgentTunnelInitialized(agentId);

      // Check if remote access is already enabled for this agent
      const existingMapping = this.remoteAccessMappings.get(agentId);
      if (existingMapping && existingMapping.enabled) {
        console.log(`✅ [RemoteAccess] Remote access already enabled for agent: ${agentId}`);
        console.log(`🔗 [RemoteAccess] Reusing existing domain: ${existingMapping.domain}`);

        // Update tunnel URL if needed
        const currentTunnelUrl = this.getAgentTunnelUrl(agentId);
        if (currentTunnelUrl && existingMapping.tunnelUrl !== currentTunnelUrl) {
          existingMapping.tunnelUrl = currentTunnelUrl;
          existingMapping.updatedAt = new Date().toISOString();
          this.saveMappingsToDisk();
          console.log(`🔗 [RemoteAccess] Updated tunnel URL for agent ${agentId}: ${currentTunnelUrl}`);
        }

        return existingMapping;
      }

      // Step 1: Generate RSA keypair for cryptographic verification (only if no existing mapping)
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
      const tunnelUrl = this.getAgentTunnelUrl(agentId) || undefined; // Get agent-specific tunnel URL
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

      // Register with agent status service for monitoring
      if (this.agentStatusService) {
        this.agentStatusService.registerAgent(agentId, {
          subdomainHash: rsaKeypair.subdomainHash,
          allowedPlatforms: ['desktop', 'web']
        });
        console.log(`📊 [RemoteAccess] Registered agent ${agentId} with status service`);
      }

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
  async disableRemoteAccess(agentId: string, removeMapping: boolean = false): Promise<void> {
    const existing = this.remoteAccessMappings.get(agentId);
    if (existing) {
      if (removeMapping) {
        // Completely remove the mapping
        this.remoteAccessMappings.delete(agentId);
        console.log(`🗑️ [RemoteAccess] Removed remote access mapping for agent: ${agentId}`);
      } else {
        // Just disable the mapping
        const mapping: RemoteAccessMapping = {
          ...existing,
          enabled: false,
          isActive: false,
          updatedAt: new Date().toISOString()
        };
        this.remoteAccessMappings.set(agentId, mapping);
        console.log(`🔒 [RemoteAccess] Disabled remote access for agent: ${agentId}`);
      }

      this.saveMappingsToDisk();

      // Stop the agent-specific tunnel
      console.log(`🛑 [RemoteAccess] Stopping tunnel for agent: ${agentId}`);
      this.cleanupAgentTunnel(agentId);
      console.log(`✅ [RemoteAccess] Agent tunnel stopped and resources cleaned up`);

      // Unregister from agent status service
      if (this.agentStatusService) {
        this.agentStatusService.unregisterAgent(agentId);
        console.log(`📊 [RemoteAccess] Unregistered agent ${agentId} from status service`);
      }

      // Check if any agents still need remote access
      const stillEnabledAgents = this.getEnabledRemoteAccessMappings();
      console.log(`ℹ️ [RemoteAccess] ${stillEnabledAgents.length} agents still have remote access enabled`);

      // Emit event for UI updates
      this.emit('remote-access-disabled', existing);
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

      // Ensure agent-specific tunnel is active
      const tunnelUrl = await this.ensureAgentTunnelInitialized(agentId);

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
   * Ensure tunnel is initialized for a specific agent (lazy initialization with singleton pattern)
   */
  private async ensureAgentTunnelInitialized(agentId: string): Promise<string> {
    if (this.agentTunnelInitialized.get(agentId)) {
      const tunnel = this.agentTunnels.get(agentId);
      if (tunnel) {
        return tunnel.info.url;
      }
    }

    const existingPromise = this.agentTunnelInitializationPromises.get(agentId);
    if (existingPromise) {
      return existingPromise;
    }

    const initPromise = this.initializeAgentTunnel(agentId);
    this.agentTunnelInitializationPromises.set(agentId, initPromise);

    const tunnelUrl = await initPromise;
    this.agentTunnelInitialized.set(agentId, true);

    return tunnelUrl;
  }

  /**
   * Initialize tunnel for a specific agent
   */
  private async initializeAgentTunnel(agentId: string): Promise<string> {
    try {
      this.log(`🚀 Starting dedicated tunnel for agent: ${agentId}`);

      // Start tunnel for this specific agent
      const tunnel = await this.startAgentTunnel(agentId);
      this.log(`✅ Tunnel started for agent ${agentId}: ${tunnel.url}`);

      return tunnel.url;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.log(`❌ Failed to initialize tunnel for agent ${agentId}: ${errorMessage}`);
      throw new Error(`Failed to start tunnel for agent ${agentId}: ${errorMessage}`);
    }
  }

  /**
   * Start TryCloudflare tunnel for a specific agent
   */
  private async startAgentTunnel(agentId: string): Promise<TunnelInfo> {
    // Check if tunnel already exists for this agent
    const existingTunnel = this.agentTunnels.get(agentId);
    if (existingTunnel) {
      this.log(`🔄 [RemoteAccess] Cleaning up existing tunnel for agent ${agentId}`);
      this.cleanupAgentTunnel(agentId);
      // Wait a moment for cleanup to complete
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    await this.ensureCloudflaredInstalled();

    this.log(`🌐 Starting TryCloudflare tunnel for agent ${agentId}...`);

    return new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        this.cleanupAgentTunnel(agentId);
        reject(new Error(`Tunnel startup timeout (30 seconds) for agent ${agentId}`));
      }, 30000);

      // Start cloudflared process - simple TryCloudflare tunnel
      const args = [
        'tunnel',
        '--url', `http://localhost:${this.tunnelConfig.localPort}`
      ];

      const tunnelProcess = spawn('cloudflared', args, {
        stdio: ['ignore', 'pipe', 'pipe']
      });

      // Create tunnel entry
      const tunnelEntry = {
        process: tunnelProcess,
        info: {
          url: '',
          localPort: this.tunnelConfig.localPort,
          startedAt: new Date().toISOString(),
          status: 'starting' as const
        },
        heartbeatInterval: null,
        restartAttempts: 0
      };

      this.agentTunnels.set(agentId, tunnelEntry);
      this.setupAgentTunnelHandlers(agentId, resolve, reject, timeoutId);
    });
  }

  /**
   * Setup tunnel process handlers for a specific agent
   */
  private setupAgentTunnelHandlers(
    agentId: string,
    resolve: (value: TunnelInfo) => void,
    reject: (reason?: any) => void,
    timeoutId: NodeJS.Timeout
  ): void {
    const tunnelEntry = this.agentTunnels.get(agentId);
    if (!tunnelEntry) {
      reject(new Error(`Tunnel entry not found for agent ${agentId}`));
      return;
    }

    const tunnelProcess = tunnelEntry.process;
    let urlFound = false;

    // Helper function to handle URL found
    const handleUrlFound = (tunnelUrl: string) => {
      if (urlFound) return;
      urlFound = true;
      clearTimeout(timeoutId);

      tunnelEntry.info.url = tunnelUrl;
      tunnelEntry.info.status = 'active';

      this.log(`✅ TryCloudflare tunnel active for agent ${agentId}: ${tunnelUrl}`);
      this.startAgentHeartbeat(agentId);
      this.emit('tunnel-started', tunnelEntry.info);
      resolve(tunnelEntry.info);
    };

    // Listen for tunnel URL in stdout
    tunnelProcess.stdout?.on('data', (data) => {
      const output = data.toString();
      this.debug(`[${agentId}] stdout: ${output}`);

      const urlMatch = output.match(/https:\/\/([a-z0-9-]+\.trycloudflare\.com)/);
      if (urlMatch) {
        handleUrlFound(urlMatch[1]);
      }
    });

    // Listen for tunnel URL in stderr (cloudflared outputs to stderr)
    tunnelProcess.stderr?.on('data', (data) => {
      const output = data.toString();
      this.debug(`[${agentId}] stderr: ${output}`);

      // Extract tunnel URL from cloudflared output
      let tunnelUrl: string | null = null;

      // First try to match full https URL with capture group
      let urlMatch = output.match(/https:\/\/([a-z0-9-]+\.trycloudflare\.com)/);
      if (urlMatch) {
        tunnelUrl = urlMatch[1];
      }

      // Alternative: match domain directly without https
      if (!tunnelUrl) {
        urlMatch = output.match(/([a-z0-9-]+\.trycloudflare\.com)/);
        if (urlMatch) {
          tunnelUrl = urlMatch[1];
        }
      }

      // Look for any mention of trycloudflare.com and extract the subdomain
      if (!tunnelUrl && output.includes('trycloudflare.com')) {
        const domainMatch = output.match(/([a-z0-9-]+)\.trycloudflare\.com/);
        if (domainMatch) {
          tunnelUrl = `${domainMatch[1]}.trycloudflare.com`;
        }
      }

      if (tunnelUrl) {
        handleUrlFound(tunnelUrl);
      }

      // Check for actual errors
      if (!urlFound && (output.includes('ERR') || output.includes('error'))) {
        clearTimeout(timeoutId);
        this.cleanupAgentTunnel(agentId);
        reject(new Error(`Tunnel startup failed for agent ${agentId}: ${output}`));
      }
    });

    // Handle process exit
    tunnelProcess.on('exit', (code, signal) => {
      this.log(`🛑 Tunnel process exited for agent ${agentId}: code=${code}, signal=${signal}`);

      if (tunnelEntry.info) {
        tunnelEntry.info.status = 'inactive';
        this.emit('tunnel-stopped', tunnelEntry.info);
      }

      if (this.tunnelConfig.autoRestart && tunnelEntry.restartAttempts < this.maxRestartAttempts) {
        this.log(`🔄 Auto-restarting tunnel for agent ${agentId} (attempt ${tunnelEntry.restartAttempts + 1}/${this.maxRestartAttempts})`);
        tunnelEntry.restartAttempts++;
        setTimeout(() => this.startAgentTunnel(agentId).catch(() => {}), 5000);
      }

      this.cleanupAgentTunnel(agentId);
    });

    tunnelProcess.on('error', (error) => {
      clearTimeout(timeoutId);
      this.log(`❌ Tunnel process error for agent ${agentId}: ${error.message}`);
      this.cleanupAgentTunnel(agentId);

      if (!urlFound) {
        reject(error);
      }
    });
  }

  /**
   * Start heartbeat monitoring for a specific agent tunnel
   * Note: We now rely on AgentRemoteStatusService for status monitoring
   */
  private startAgentHeartbeat(agentId: string): void {
    const tunnelEntry = this.agentTunnels.get(agentId);
    if (!tunnelEntry) return;

    // Clear existing heartbeat if any
    if (tunnelEntry.heartbeatInterval) {
      clearInterval(tunnelEntry.heartbeatInterval);
    }

    // Start minimal heartbeat for tunnel process health (much less frequent)
    tunnelEntry.heartbeatInterval = setInterval(async () => {
      // Just update the last heartbeat timestamp - no actual HTTP request
      // The AgentRemoteStatusService handles the real status monitoring
      tunnelEntry.info.lastHeartbeat = new Date().toISOString();
      this.debug(`💓 Agent ${agentId} tunnel process heartbeat: ${tunnelEntry.info.url}`);
    }, 300000); // 5 minute intervals (much less frequent)
  }

  /**
   * Stop heartbeat monitoring for a specific agent tunnel
   */
  private stopAgentHeartbeat(agentId: string): void {
    const tunnelEntry = this.agentTunnels.get(agentId);
    if (!tunnelEntry || !tunnelEntry.heartbeatInterval) return;

    clearInterval(tunnelEntry.heartbeatInterval);
    tunnelEntry.heartbeatInterval = null;
    this.debug(`🛑 Stopped heartbeat for agent ${agentId} tunnel`);
  }

  /**
   * Cleanup agent tunnel resources
   */
  private cleanupAgentTunnel(agentId: string): void {
    const tunnelEntry = this.agentTunnels.get(agentId);
    if (!tunnelEntry) return;

    // Stop heartbeat
    this.stopAgentHeartbeat(agentId);

    // Kill process if still running
    if (tunnelEntry.process && !tunnelEntry.process.killed) {
      tunnelEntry.process.kill('SIGTERM');
    }

    // Remove from map
    this.agentTunnels.delete(agentId);
    this.agentTunnelInitialized.set(agentId, false);
    this.agentTunnelInitializationPromises.set(agentId, null);

    this.log(`🧹 Cleaned up tunnel resources for agent ${agentId}`);
  }

  /**
   * Get tunnel URL for a specific agent
   */
  private getAgentTunnelUrl(agentId: string): string | null {
    const tunnelEntry = this.agentTunnels.get(agentId);
    if (!tunnelEntry || tunnelEntry.info.status !== 'active') {
      return null;
    }
    return tunnelEntry.info.url;
  }

  /**
   * Check if agent tunnel is active
   */
  private isAgentTunnelActive(agentId: string): boolean {
    const tunnelEntry = this.agentTunnels.get(agentId);
    return !!(tunnelEntry && tunnelEntry.info.status === 'active' && tunnelEntry.process && !tunnelEntry.process.killed);
  }

  /**
   * Initialize auto tunnel for existing published agents (legacy compatibility)
   */
  private async initializeAutoTunnel(): Promise<void> {
    try {
      // Check if we have any published agents that need tunnel access
      const enabledMappings = this.getEnabledRemoteAccessMappings();
      if (enabledMappings.length === 0) {
        this.log('No published agents found, skipping tunnel auto-start');
        return;
      }

      this.log(`Found ${enabledMappings.length} published agents, starting individual tunnels...`);

      // Start individual tunnels for each enabled agent
      for (const mapping of enabledMappings) {
        try {
          const agentId = mapping.agentId;
          this.log(`🚀 Initializing tunnel for agent: ${agentId}`);

          // Start agent-specific tunnel
          const tunnelUrl = await this.ensureAgentTunnelInitialized(agentId);

          // Update mapping with agent-specific tunnel URL
          if (mapping.tunnelUrl !== tunnelUrl) {
            mapping.tunnelUrl = tunnelUrl;
            mapping.updatedAt = new Date().toISOString();
            this.log(`✅ Updated tunnel URL for agent ${agentId}: ${tunnelUrl}`);
          }
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : 'Unknown error';
          this.log(`❌ Failed to initialize tunnel for agent ${mapping.agentId}: ${errorMessage}`);
        }
      }

      // Save updated mappings
      this.saveMappingsToDisk();
      this.log(`Auto-tunnel initialization complete for ${enabledMappings.length} agents`);

    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.log(`Auto-tunnel initialization failed: ${errorMessage}`);
      // Don't throw - let the service start even if tunnel fails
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
    // Clean up all agent tunnels
    for (const agentId of this.agentTunnels.keys()) {
      this.cleanupAgentTunnel(agentId);
    }
    this.removeAllListeners();
  }
}
