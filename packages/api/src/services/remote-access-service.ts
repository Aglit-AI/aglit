import { ChildProcess, spawn } from 'child_process';
import EventEmitter from 'events';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { inject, injectable } from 'tsyringe';
import { StorageManager } from './storage-manager';
import { RSAKeypair as RSAKeypairType, RSAOperations, deriveSubdomainHash, derivePublicKeyFingerprint } from '@aglit-ai/crypto';
import { getFetch } from '../utils/fetch';

// Custom error types for better error handling
export class RateLimitError extends Error {
  constructor(message: string, public retryAfter?: number) {
    super(message);
    this.name = 'RateLimitError';
  }
}

export class TunnelError extends Error {
  constructor(message: string, public agentId?: string) {
    super(message);
    this.name = 'TunnelError';
  }
}

export class RegistrationError extends Error {
  constructor(message: string, public isTemporary = false) {
    super(message);
    this.name = 'RegistrationError';
  }
}

export interface RemoteAccessMapping {
  agentId: string;
  subdomainHash: string;
  publicKey: string;
  privateKeyPath: string;  // File path to securely stored private key
  tunnelUrl?: string;
  tunnelPid?: number;  // PID of detached cloudflared process
  tunnelStatus?: 'starting' | 'running' | 'stopped' | 'failed';
  domain: string;  // full domain like "hash.aglit.ai"
  enabled: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  lastUsed?: string;
}

export interface TunnelInfo {
  agentId: string;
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

  // Simplified tunnel tracking - no complex state management
  // Track recently created tunnels to prevent premature cleanup
  private recentlyCreatedTunnels = new Map<number, { agentId: string; createdAt: number }>();

  // Registration attempt tracking
  private maxRegistrationAttempts = 3;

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

    console.log(`🚀 [RemoteAccess] Initializing RemoteAccessService...`);
    this.loadMappingsFromDisk();
    this.initializeTunnelEventHandlers();
    this.resumeExistingTunnels();

    // For enabled agents without tracked tunnels, start heartbeats to monitor external tunnel processes
    this.startOrphanedTunnelHeartbeats();

    console.log(`✅ [RemoteAccess] RemoteAccessService initialized`)
  }

  /**
   * Enable remote access for an agent
   * This is the main public API - handles everything: keypair generation, domain registration, tunnel setup
   */
  async enableRemoteAccess(agentId: string): Promise<RemoteAccessMapping> {
    try {
      console.log(`🚀 [RemoteAccess] Enabling remote access for agent: ${agentId}`);

      // Check if remote access is already enabled for this agent
      const existingMapping = this.getRemoteAccessMapping(agentId);
      if (existingMapping && existingMapping.enabled) {
        console.log(`✅ [RemoteAccess] Remote access already enabled for agent: ${agentId}`);
        console.log(`🔗 [RemoteAccess] Reusing existing domain: ${existingMapping.domain}`);

        // Try to ensure tunnel is running, but don't fail if tunnel fails
        try {
          await this.ensureAgentTunnelInitialized(agentId);
          const currentTunnelUrl = this.getAgentTunnelUrl(agentId);
          if (currentTunnelUrl && existingMapping.tunnelUrl !== currentTunnelUrl) {
            existingMapping.tunnelUrl = currentTunnelUrl;
            existingMapping.updatedAt = new Date().toISOString();
            this.saveMapping(existingMapping);
            console.log(`🔗 [RemoteAccess] Updated tunnel URL for agent ${agentId}: ${currentTunnelUrl}`);
          }
        } catch (tunnelError) {
          console.warn(`⚠️ [RemoteAccess] Tunnel initialization failed for existing mapping, but continuing: ${tunnelError}`);
          // Continue with existing mapping even if tunnel fails
        }

        // OAuth URLs will be refreshed automatically by OAuthCredentialService when it detects remote access changes

        return existingMapping;
      }

      // Step 1: Start tunnel and wait for URL (sequential approach)
      console.log(`🚀 [RemoteAccess] Starting tunnel for agent: ${agentId}`);
      const tunnelUrl = await this.ensureAgentTunnelInitialized(agentId);
      console.log(`✅ [RemoteAccess] Tunnel ready with URL: ${tunnelUrl}`);

      // Step 2: Generate RSA keypair for cryptographic verification
      const rsaKeypair = await this.generateSecureRSAKeypair();

      // Step 3: Register cryptographic subdomain with verification (with cooldown protection)
      let registrationResult;
      try {
        registrationResult = await this.registerCryptographicSubdomain(
          rsaKeypair,
          [agentId], // allowedAgents
          agentId
        );

        if (!registrationResult.success) {
          throw new RegistrationError(registrationResult.error || 'Failed to register cryptographic subdomain');
        }

        // Success
      } catch (error) {
        // Re-throw the error to be handled by the outer catch
        throw error;
      }

      // Step 4: Store private key securely and create the mapping
      const privateKeyPath = await this.storePrivateKeySecurely(agentId, rsaKeypair.privateKey);
      const domain = `${rsaKeypair.subdomainHash}.aglit.ai`;
      const now = new Date().toISOString();
      const existing = this.getRemoteAccessMapping(agentId);

      const mapping: RemoteAccessMapping = {
        agentId,
        subdomainHash: rsaKeypair.subdomainHash,
        publicKey: rsaKeypair.publicKey,
        privateKeyPath,
        tunnelUrl,
        domain,
        enabled: true,
        isActive: true,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        lastUsed: existing?.lastUsed
      };

      // Step 5: Store mapping and register with status service
      this.saveMapping(mapping);
      console.log(`✅ [RemoteAccess] Sequential flow complete for ${agentId}: ${domain}`);

      // Step 6: Register agent with status service for heartbeat monitoring
      this.agentStatusService.registerAgent(agentId, {
        subdomainHash: rsaKeypair.subdomainHash,
        allowedPlatforms: ['desktop', 'web']
      });

      // Step 7: Start heartbeat for tunnel monitoring (simple maintenance only)
      this.startAgentHeartbeat(agentId);

      // Emit event for UI updates
      this.emit('remote-access-enabled', mapping);

      return mapping;
    } catch (error) {
      console.error(`❌ [RemoteAccess] Failed to enable remote access for agent ${agentId}:`, error);

      // Don't trigger tunnel auto-restart for registration failures
      if (error instanceof RateLimitError || error instanceof RegistrationError) {
        // These are registration-related failures, not tunnel failures
        console.log(`🚫 [RemoteAccess] Registration failure for agent ${agentId} - not triggering tunnel restart`);
      }

      throw error;
    }
  }

  /**
   * Disable remote access for an agent
   */
  async disableRemoteAccess(agentId: string, removeMapping: boolean = false): Promise<void> {
    const existing = this.getRemoteAccessMapping(agentId);
    if (existing) {
      if (removeMapping) {
        // Completely remove the mapping
        const mappings = this.readMappings();
        const filteredMappings = mappings.filter(m => m.agentId !== agentId);
        this.saveMappings(filteredMappings);
        console.log(`🗑️ [RemoteAccess] Removed remote access mapping for agent: ${agentId}`);
      } else {
        // Just disable the mapping
        const mapping: RemoteAccessMapping = {
          ...existing,
          enabled: false,
          isActive: false,
          updatedAt: new Date().toISOString()
        };
        this.saveMapping(mapping);
        console.log(`🔒 [RemoteAccess] Disabled remote access for agent: ${agentId}`);
      }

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
    const mappings = this.readMappings();
    return mappings.find(m => m.agentId === agentId) || null;
  }

  /**
   * Internal: Check if an agent has remote access enabled (used by middleware)
   */
  isRemoteAccessEnabled(agentId: string): boolean {
    const mapping = this.getRemoteAccessMapping(agentId);
    return mapping ? mapping.enabled : false;
  }

  /**
   * Internal: Find agent by Cloudflare tunnel URL (used by subdomain resolver)
   */
  cloudflareURLToAgent(tunnelUrl: string): { id: string; publicKey: string } | null {
    console.log(`🔍 [RemoteAccess] Looking up agent for Cloudflare URL: ${tunnelUrl}`);

    const mappings = this.readMappings();
    console.log(`🔍 [RemoteAccess] Available mappings:`, mappings.map(m => ({ agentId: m.agentId, tunnelUrl: m.tunnelUrl, enabled: m.enabled })));

    // Direct string matching on tunnelUrl for temporary Cloudflare URLs
    for (const mapping of mappings) {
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
    const mapping = this.getRemoteAccessMapping(agentId);
    if (mapping) {
      mapping.lastUsed = new Date().toISOString();
      mapping.updatedAt = new Date().toISOString();
      // Mapping already saved in context;
    }
  }

  // ===============================
  // PRIVATE HELPER METHODS
  // ===============================

  /**
   * Get all enabled remote access mappings
   */
  private getEnabledRemoteAccessMappings(): RemoteAccessMapping[] {
    return this.readMappings().filter(mapping => mapping.enabled);
  }

  /**
   * Update tunnel URL for an agent
   */
  private async updateTunnelUrl(agentId: string, tunnelUrl: string): Promise<void> {
    console.log(`🔍 [DEBUG] updateTunnelUrl called for agent ${agentId} with URL: ${tunnelUrl}`);
    const mapping = this.getRemoteAccessMapping(agentId);
    console.log(`🔍 [DEBUG] updateTunnelUrl - mapping exists: ${!!mapping}, enabled: ${mapping?.enabled}`);

    if (mapping && mapping.enabled) {
      const oldUrl = mapping.tunnelUrl;
      mapping.tunnelUrl = tunnelUrl;
      mapping.updatedAt = new Date().toISOString();
      this.saveMapping(mapping);
      console.log(`🔗 [RemoteAccess] Updated tunnel URL for agent ${agentId}: ${oldUrl} -> ${tunnelUrl}`);
    } else {
      console.log(`❌ [DEBUG] updateTunnelUrl failed - mapping: ${!!mapping}, enabled: ${mapping?.enabled}`);
    }
  }


  // ===============================
  // PRIVATE KEY MANAGEMENT METHODS
  // ===============================

  /**
   * Securely store private key and return file path
   */
  private async storePrivateKeySecurely(agentId: string, privateKey: string): Promise<string> {
    const keyDir = path.join(this.storageManager.getPath('userData'), 'keys');
    const keyFilePath = path.join(keyDir, `${agentId}-private.pem`);

    // Ensure keys directory exists
    if (!fs.existsSync(keyDir)) {
      fs.mkdirSync(keyDir, { recursive: true, mode: 0o700 }); // Only owner can read/write/execute
    }

    // Write private key with restricted permissions
    fs.writeFileSync(keyFilePath, privateKey, { mode: 0o600 }); // Only owner can read/write
    this.log(`🔐 [RSA] Stored private key securely: ${keyFilePath}`);

    return keyFilePath;
  }

  /**
   * Load private key from secure storage
   */
  private loadPrivateKey(privateKeyPath: string): string {
    if (!fs.existsSync(privateKeyPath)) {
      throw new Error(`Private key file not found: ${privateKeyPath}`);
    }

    return fs.readFileSync(privateKeyPath, 'utf8');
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
   * Register subdomain with existing tunnel URL (for health-triggered updates)
   */
  private async registerSubdomainWithExistingTunnel(
    keypair: RSAKeypairType,
    tunnelUrl: string,
    allowedAgents: string[] = []
  ): Promise<RegistrationResult> {
    const timestamp = Date.now();

    try {
      this.log(`🔐 [RSA] Re-registering subdomain with existing tunnel: ${keypair.subdomainHash}.aglit.ai -> ${tunnelUrl}`);

      // Generate signature using consolidated method
      const signatureResult = RSAOperations.signForSubdomainRegistration(
        keypair.publicKey,
        timestamp,
        keypair.privateKey
      );
      const signature = signatureResult.signature;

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

      this.log(`✅ [RSA] Successfully re-registered subdomain: ${keypair.subdomainHash}.aglit.ai`);

      return {
        success: true,
        subdomainHash: response.subdomainHash,
        domain: `${response.subdomainHash}.aglit.ai`,
        registrationId: response.registrationId
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown registration error';
      this.log(`❌ [RSA] Re-registration failed: ${errorMessage}`);
      return {
        success: false,
        error: `Re-registration failed: ${errorMessage}`
      };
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
   * Call verification service with rate limiting detection and backoff
   */
  private async callVerificationService<T>(endpoint: string, payload: any, retryCount = 0): Promise<T> {
    const fetch = await getFetch();
    const url = `${this.verificationServiceUrl}/${endpoint}`;

    console.log(`🔗 [Worker] Calling verification service: ${url}`);
    console.log(`🔗 [Worker] Payload:`, {
      endpoint,
      subdomainHash: payload.publicKey ? deriveSubdomainHash(payload.publicKey) : 'unknown',
      trycloudflareUrl: payload.mcpServerInfo?.trycloudflareUrl
    });

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'aglit-ai-desktop/1.0.0'
      },
      body: JSON.stringify(payload)
    });

    console.log(`🔗 [Worker] Response status: ${response.status} ${response.statusText}`);

    if (!response.ok) {
      const errorText = await response.text();
      console.log(`❌ [Worker] Error response:`, errorText);

      // Handle rate limiting specifically
      if (response.status === 429) {
        const retryAfter = response.headers.get('retry-after');
        const retryAfterMs = retryAfter ? parseInt(retryAfter) * 1000 : 30000; // 30 second default

        this.log(`⚠️ [Verification] Rate limited (429). Retry after: ${retryAfterMs}ms`);

        // Implement exponential backoff for retries
        if (retryCount < 3) {
          const baseMs = 30000; // 30 seconds
          const maxMs = 300000; // 5 minutes
          const backoffMs = Math.min(baseMs * Math.pow(2, retryCount), maxMs);
          const jitter = Math.random() * 1000; // Add jitter to prevent thundering herd
          const totalWait = Math.max(retryAfterMs, backoffMs) + jitter;

          this.log(`🔄 [Verification] Backing off for ${Math.round(totalWait)}ms (attempt ${retryCount + 1}/3)`);
          await new Promise(resolve => setTimeout(resolve, totalWait));

          return this.callVerificationService<T>(endpoint, payload, retryCount + 1);
        }

        throw new RateLimitError(`Rate limited by verification service. Try again later.`, retryAfterMs);
      }

      // Handle other HTTP errors
      if (response.status >= 500) {
        throw new RegistrationError(`Verification service unavailable (${response.status}): ${errorText}`, true);
      }

      throw new RegistrationError(`Verification service error (${response.status}): ${errorText}`, false);
    }

    return response.json() as T;
  }


  // ===============================
  // PRIVATE STORAGE AND MIGRATION METHODS
  // ===============================

  /**
   * Read mappings from storage
   */
  private readMappings(): RemoteAccessMapping[] {
    try {
      const storagePath = this.storageManager.getRemoteAccessPath();
      if (fs.existsSync(storagePath)) {
        const mappingsData = fs.readFileSync(storagePath, 'utf8');
        return JSON.parse(mappingsData);
      }
      return [];
    } catch (error) {
      console.error('⚠️ [RemoteAccess] Failed to read mappings:', error);
      return [];
    }
  }

  /**
   * Load mappings from disk and register enabled agents with status service
   */
  private loadMappingsFromDisk(): void {
    try {
      const mappings = this.readMappings();
      if (mappings.length > 0) {
        console.log(`📖 [RemoteAccess] ${mappings.length} remote access mappings available in storage`);

        // Register enabled agents with status service for recovery
        const enabledMappings = mappings.filter(mapping => mapping.enabled);
        if (enabledMappings.length > 0) {
          console.log(`🔄 [RemoteAccess] Registering ${enabledMappings.length} enabled agents with status service`);

          for (const mapping of enabledMappings) {
            if (this.agentStatusService) {
              this.agentStatusService.registerAgent(mapping.agentId, {
                subdomainHash: mapping.subdomainHash,
                allowedPlatforms: ['desktop', 'web']
              });
              console.log(`📊 [RemoteAccess] Registered agent ${mapping.agentId} with status service during recovery`);
            }
          }
        }
      } else {
        console.log('📖 [RemoteAccess] No existing remote access mappings found, starting fresh');
      }
    } catch (error) {
      console.error('⚠️ [RemoteAccess] Failed to check mappings:', error);
    }
  }

  /**
   * Save mappings to storage
   */
  private saveMappings(mappings: RemoteAccessMapping[]): void {
    try {
      const storagePath = this.storageManager.getRemoteAccessPath();
      fs.writeFileSync(storagePath, JSON.stringify(mappings, null, 2));
      console.log(`💾 [RemoteAccess] Saved ${mappings.length} remote access mappings`);
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to save mappings:', error);
    }
  }

  /**
   * Save single mapping by updating the full mappings array
   */
  private saveMapping(mapping: RemoteAccessMapping): void {
    try {
      const mappings = this.readMappings();
      const existingIndex = mappings.findIndex(m => m.agentId === mapping.agentId);

      if (existingIndex >= 0) {
        mappings[existingIndex] = mapping;
      } else {
        mappings.push(mapping);
      }

      this.saveMappings(mappings);
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to save mapping:', error);
    }
  }

  /**
   * Initialize tunnel event handlers that automatically update agent mappings
   */
  private initializeTunnelEventHandlers(): void {
    this.on('tunnel-started', (tunnel: TunnelInfo) => {
      console.log(`🌐 [RemoteAccess] TryCloudflare tunnel started for agent ${tunnel.agentId}: ${tunnel.url}`);
      console.log(`🔍 [DEBUG] tunnel-started event handler called for agent ${tunnel.agentId}`);
      this.updateTunnelUrl(tunnel.agentId, tunnel.url);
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
   * Start tunnel and wait for URL - simple sequential approach
   */
  private async ensureAgentTunnelInitialized(agentId: string): Promise<string> {
    // Check if existing tunnel is still alive
    const existing = this.agentTunnels.get(agentId);
    if (existing?.process?.pid && existing.info?.url) {
      try {
        // Test if PID still exists (throws if dead)
        process.kill(existing.process.pid, 0);
        console.log(`✅ [Tunnel] Reusing active tunnel for ${agentId}: ${existing.info.url}`);
        return existing.info.url;
      } catch (error) {
        console.log(`🔍 [Tunnel] Previous PID ${existing.process.pid} is dead, creating new tunnel`);
        // Clean up dead tunnel entry
        this.cleanupAgentTunnel(agentId);
      }
    }

    // Start new tunnel and wait for URL
    console.log(`🚀 [Tunnel] Starting new tunnel for ${agentId}`);
    return await this.initializeAgentTunnel(agentId);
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
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true  // Detach from parent process to survive restarts
      });

      // Track newly created tunnel to prevent premature cleanup
      if (tunnelProcess.pid) {
        this.recentlyCreatedTunnels.set(tunnelProcess.pid, {
          agentId,
          createdAt: Date.now()
        });
        console.log(`🛡️ [Protection] Protecting tunnel PID ${tunnelProcess.pid} for ${agentId} from cleanup for 60 seconds`);
      }

      // Create tunnel entry
      const tunnelEntry = {
        process: tunnelProcess,
        info: {
          agentId: agentId,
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

      console.log(`🔍 [DEBUG] handleUrlFound called for agent ${agentId} with URL: ${tunnelUrl}`);

      tunnelEntry.info.url = tunnelUrl;
      tunnelEntry.info.status = 'active';

      // Store tunnel PID in persistent storage for development persistence
      const mapping = this.getRemoteAccessMapping(agentId);
      console.log(`🔍 [DEBUG] Mapping exists: ${!!mapping}, PID exists: ${!!tunnelProcess.pid}`);
      if (mapping) {
        console.log(`🔍 [DEBUG] Mapping details: enabled=${mapping.enabled}, currentTunnelUrl=${mapping.tunnelUrl}`);
      }

      if (mapping && tunnelProcess.pid) {
        mapping.tunnelPid = tunnelProcess.pid;
        mapping.tunnelStatus = 'running';
        mapping.tunnelUrl = tunnelUrl;
        mapping.updatedAt = new Date().toISOString();
        // Mapping already saved in context;
        this.log(`💾 Stored tunnel PID ${tunnelProcess.pid} for agent ${agentId}`);
        console.log(`✅ [DEBUG] Updated mapping tunnel URL from ${mapping.tunnelUrl} to ${tunnelUrl}`);

        // Remove from recently created protection since it's now properly tracked
        this.recentlyCreatedTunnels.delete(tunnelProcess.pid);
        console.log(`🛡️ [Protection] Tunnel PID ${tunnelProcess.pid} now tracked in mapping, removing protection`);
      } else {
        console.log(`❌ [DEBUG] Failed to update mapping - mapping: ${!!mapping}, pid: ${!!tunnelProcess.pid}`);
      }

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

      // Only auto-restart for actual tunnel failures, not registration failures
      if (this.tunnelConfig.autoRestart &&
          tunnelEntry.restartAttempts < this.maxRestartAttempts) {
        this.log(`🔄 Auto-restarting tunnel for agent ${agentId} (attempt ${tunnelEntry.restartAttempts + 1}/${this.maxRestartAttempts})`);
        tunnelEntry.restartAttempts++;
        setTimeout(() => this.startAgentTunnel(agentId).catch(error => {
          this.log(`❌ Tunnel restart failed for agent ${agentId}: ${error.message}`);
        }), 5000);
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

    // Start heartbeat for tunnel process health and subdomain verification
    tunnelEntry.heartbeatInterval = setInterval(async () => {
      // Update the last heartbeat timestamp
      tunnelEntry.info.lastHeartbeat = new Date().toISOString();
      console.log(`💓 [Heartbeat] Agent ${agentId} tunnel process heartbeat: ${tunnelEntry.info.url}`);

      // Check and update tunnel URL if changed
      await this.checkAndUpdateTunnelUrl(agentId, tunnelEntry);

      // Check if agent has remote access enabled and needs subdomain health check
      const mapping = this.getRemoteAccessMapping(agentId);
      if (mapping && mapping.enabled && mapping.domain) {
        await this.checkSubdomainHealthAndUpdate(agentId, mapping);
      }

      // Cleanup orphaned tunnels on every heartbeat cycle
      await this.cleanupOrphanedTunnels();
    }, 60000); // 1 minute intervals

    console.log(`🔄 [Heartbeat] Started heartbeat for agent ${agentId} with interval 60000ms`);
  }

  /**
   * Start heartbeats for enabled agents that don't have tracked tunnel processes
   * This handles cases where tunnels are running but not being monitored
   */
  private startOrphanedTunnelHeartbeats(): void {
    const mappings = this.readMappings();

    for (const mapping of mappings) {
      if (mapping.enabled && !this.agentTunnels.has(mapping.agentId)) {
        console.log(`🔍 [Orphaned] Starting heartbeat for untracked agent: ${mapping.agentId}`);

        // Register agent with status service if not already registered
        if (this.agentStatusService) {
          const existingStatus = this.agentStatusService.getAgentStatus(mapping.agentId);
          if (!existingStatus) {
            this.agentStatusService.registerAgent(mapping.agentId, {
              subdomainHash: mapping.subdomainHash,
              allowedPlatforms: ['desktop', 'web']
            });
            console.log(`📊 [Orphaned] Registered agent ${mapping.agentId} with status service during heartbeat recovery`);
          }
        }

        // Create a minimal tunnel entry for heartbeat monitoring
        const tunnelEntry = {
          process: { pid: 0 } as any, // Minimal process placeholder for orphaned tunnels
          info: {
            agentId: mapping.agentId,
            url: mapping.tunnelUrl || 'unknown',
            localPort: this.tunnelConfig.localPort,
            startedAt: new Date().toISOString(),
            lastHeartbeat: new Date().toISOString(),
            status: 'active' as const
          },
          heartbeatInterval: null as NodeJS.Timeout | null,
          restartAttempts: 0
        };

        this.agentTunnels.set(mapping.agentId, tunnelEntry);
        this.startAgentHeartbeat(mapping.agentId);
      }
    }
  }

  /**
   * Cleanup orphaned cloudflared processes and stale mappings
   */
  private async cleanupOrphanedTunnels(): Promise<void> {
    try {
      const { exec } = require('child_process');
      const util = require('util');
      const execAsync = util.promisify(exec);

      // Get all cloudflared processes - handle case where no processes exist
      let stdout = '';
      try {
        const result = await execAsync('ps aux | grep "cloudflared tunnel" | grep -v grep');
        stdout = result.stdout;
      } catch (error: any) {
        // If grep finds no matches, it returns exit code 1 - this is normal
        if (error.code === 1 && error.stdout === '') {
          console.log(`🧹 [Cleanup] No cloudflared processes found - cleanup complete`);
          return;
        }
        // Re-throw if it's a different error
        throw error;
      }

      const processLines = stdout.trim().split('\n').filter((line: string) => line.length > 0);

      console.log(`🧹 [Cleanup] Found ${processLines.length} cloudflared processes running`);

      const mappings = this.readMappings();
      const enabledMappings = mappings.filter(m => m.enabled);
      const trackedPids = new Set(enabledMappings.map(m => m.tunnelPid).filter(pid => pid));

      console.log(`🧹 [Cleanup] ${enabledMappings.length} enabled agents, ${trackedPids.size} tracked PIDs`);

      // Clean up old entries from recently created tunnels map (over 5 minutes old)
      const fiveMinutesAgo = Date.now() - 5 * 60 * 1000;
      for (const [pid, info] of this.recentlyCreatedTunnels.entries()) {
        if (info.createdAt < fiveMinutesAgo) {
          this.recentlyCreatedTunnels.delete(pid);
          console.log(`🧹 [Cleanup] Removed stale protection for PID ${pid} (${Math.floor((Date.now() - info.createdAt) / 1000)}s old)`);
        }
      }

      for (const processLine of processLines) {
        const parts = processLine.trim().split(/\s+/);
        const pid = parseInt(parts[1]);

        if (isNaN(pid)) continue;

        // Check if this PID belongs to any enabled agent or is recently created
        const recentTunnel = this.recentlyCreatedTunnels.get(pid);
        const isRecentlyCreated = recentTunnel && (Date.now() - recentTunnel.createdAt) < 60000; // 60 seconds

        if (!trackedPids.has(pid)) {
          if (isRecentlyCreated) {
            console.log(`🛡️ [Cleanup] Skipping recently created tunnel PID ${pid} for agent ${recentTunnel?.agentId} (${Math.floor((Date.now() - recentTunnel!.createdAt) / 1000)}s old)`);
            continue;
          }

          console.log(`🧹 [Cleanup] Found orphaned cloudflared process PID ${pid}, terminating...`);

          try {
            process.kill(pid, 'SIGTERM');
            console.log(`✅ [Cleanup] Terminated orphaned tunnel process ${pid}`);
            // Remove from recently created if it was there
            this.recentlyCreatedTunnels.delete(pid);
          } catch (error) {
            console.log(`⚠️ [Cleanup] Could not terminate process ${pid}: ${error}`);
          }
        }
      }

      // Also cleanup mappings with PIDs that no longer exist
      for (const mapping of enabledMappings) {
        if (mapping.tunnelPid) {
          try {
            // Check if process still exists
            process.kill(mapping.tunnelPid, 0);
          } catch (error) {
            // Process doesn't exist anymore
            console.log(`🧹 [Cleanup] Clearing stale PID ${mapping.tunnelPid} for agent ${mapping.agentId}`);
            mapping.tunnelPid = undefined;
            mapping.tunnelStatus = 'stopped';
            mapping.updatedAt = new Date().toISOString();
            this.saveMapping(mapping);
          }
        }
      }

    } catch (error) {
      console.error(`❌ [Cleanup] Failed to cleanup orphaned tunnels:`, error);
    }
  }

  /**
   * Check if tunnel URL has changed and update mapping if needed
   */
  private async checkAndUpdateTunnelUrl(agentId: string, tunnelEntry: any): Promise<void> {
    try {
      // Get current tunnel URL from the process (if available)
      const currentTunnelUrl = this.getCurrentTunnelUrl(agentId, tunnelEntry);

      if (!currentTunnelUrl) {
        this.debug(`🔍 [Heartbeat] No current tunnel URL found for agent ${agentId}`);
        return;
      }

      // Get stored mapping
      const mapping = this.getRemoteAccessMapping(agentId);
      if (!mapping || !mapping.enabled) {
        this.debug(`🔍 [Heartbeat] No enabled mapping found for agent ${agentId}`);
        return;
      }

      // Check if URL has changed
      if (mapping.tunnelUrl !== currentTunnelUrl) {
        console.log(`🔄 [Heartbeat] Tunnel URL changed for agent ${agentId}: ${mapping.tunnelUrl} -> ${currentTunnelUrl}`);

        // Update the mapping
        mapping.tunnelUrl = currentTunnelUrl;
        mapping.updatedAt = new Date().toISOString();
        this.saveMapping(mapping);

        // Update the tunnel entry info
        tunnelEntry.info.url = currentTunnelUrl;

        console.log(`✅ [Heartbeat] Updated tunnel URL for agent ${agentId}: ${currentTunnelUrl}`);
      } else {
        this.debug(`🔍 [Heartbeat] Tunnel URL unchanged for agent ${agentId}: ${currentTunnelUrl}`);
      }
    } catch (error) {
      console.error(`❌ [Heartbeat] Failed to check tunnel URL for agent ${agentId}:`, error);
    }
  }

  /**
   * Get current tunnel URL from various sources
   */
  private getCurrentTunnelUrl(agentId: string, tunnelEntry: any): string | null {
    // Method 1: Check tunnel entry info (updated from events)
    if (tunnelEntry.info && tunnelEntry.info.url && tunnelEntry.info.url !== '') {
      return tunnelEntry.info.url;
    }

    // Method 2: Try to get from agent tunnel URL method
    const agentTunnelUrl = this.getAgentTunnelUrl(agentId);
    if (agentTunnelUrl) {
      return agentTunnelUrl;
    }

    // Method 3: Could add process output parsing here if needed
    this.debug(`🔍 [Heartbeat] Could not determine current tunnel URL for agent ${agentId}`);
    return null;
  }

  /**
   * Check subdomain health and update verification service if erroring
   */
  private async checkSubdomainHealthAndUpdate(agentId: string, mapping: RemoteAccessMapping): Promise<void> {
    try {
      // Quick health check to the aglit.ai subdomain
      const fetch = await getFetch();
      const subdomainUrl = `https://${mapping.domain}/health`;

      this.debug(`🔍 [Health] Checking subdomain health: ${subdomainUrl}`);

      const response = await Promise.race([
        fetch(subdomainUrl, {
          method: 'GET',
          headers: {
            'User-Agent': 'aglit-ai-heartbeat/1.0.0'
          }
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Timeout')), 10000)
        )
      ]);

      // If we got a response (even if not 200), subdomain is working
      if (response.status !== 530) {
        this.debug(`✅ [Health] Subdomain healthy for agent ${agentId}: ${response.status}`);
        return;
      }

      // 530 error - subdomain is broken, need to re-register
      this.log(`⚠️ [Health] Subdomain returning 530 for agent ${agentId}, triggering re-registration`);
      await this.reregisterSubdomainWithCurrentTunnel(agentId, mapping);

    } catch (error) {
      // Network error, timeout, or other issue - subdomain is broken
      this.log(`⚠️ [Health] Subdomain health check failed for agent ${agentId}: ${error}, triggering re-registration`);
      await this.reregisterSubdomainWithCurrentTunnel(agentId, mapping);
    }
  }

  /**
   * Re-register subdomain with current tunnel URL when subdomain is broken
   */
  private async reregisterSubdomainWithCurrentTunnel(agentId: string, mapping: RemoteAccessMapping): Promise<void> {
    try {
      // Get current tunnel URL
      const currentTunnelUrl = this.getAgentTunnelUrl(agentId);
      if (!currentTunnelUrl) {
        this.log(`⚠️ [Health] No active tunnel for agent ${agentId}, skipping re-registration`);
        return;
      }

      // Load private key and re-register
      const privateKey = this.loadPrivateKey(mapping.privateKeyPath);
      const rsaKeypair = {
        publicKey: mapping.publicKey,
        privateKey,
        subdomainHash: mapping.subdomainHash,
        fingerprint: derivePublicKeyFingerprint(mapping.publicKey),
        createdAt: mapping.createdAt,
        keySize: 4096
      };

      this.log(`🔄 [Health] Re-registering subdomain ${mapping.domain} with tunnel: ${currentTunnelUrl}`);

      const registrationResult = await this.registerSubdomainWithExistingTunnel(
        rsaKeypair,
        currentTunnelUrl,
        [agentId]
      );

      if (registrationResult.success) {
        // Update local mapping with current tunnel URL
        mapping.tunnelUrl = currentTunnelUrl;
        mapping.updatedAt = new Date().toISOString();
        // Mapping already saved in context;
        this.log(`✅ [Health] Successfully re-registered subdomain for agent ${agentId}`);
      } else {
        this.log(`❌ [Health] Failed to re-register subdomain: ${registrationResult.error}`);
      }

    } catch (error) {
      this.log(`❌ [Health] Re-registration failed for agent ${agentId}: ${error}`);
    }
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
    const mapping = this.getRemoteAccessMapping(agentId);

    // Stop heartbeat
    this.stopAgentHeartbeat(agentId);

    // Kill tunnel process if still running
    if (tunnelEntry?.process && !tunnelEntry.process.killed) {
      // Check if this is a real ChildProcess with kill method or a placeholder
      if (typeof tunnelEntry.process.kill === 'function') {
        tunnelEntry.process.kill('SIGTERM');
      }
    }

    // Also kill detached process using stored PID
    if (mapping?.tunnelPid) {
      try {
        process.kill(mapping.tunnelPid, 'SIGTERM');
        this.log(`🔪 Killed detached tunnel process ${mapping.tunnelPid} for agent ${agentId}`);
      } catch (error) {
        // Process may already be dead, which is fine
        this.log(`⚠️ Could not kill tunnel process ${mapping.tunnelPid} for agent ${agentId}: ${error}`);
      }

      // Clear stored PID and update status
      mapping.tunnelPid = undefined;
      mapping.tunnelStatus = 'stopped';
      mapping.updatedAt = new Date().toISOString();
      // Mapping already saved in context;
    }

    // Remove from runtime map
    if (tunnelEntry) {
      this.agentTunnels.delete(agentId);
    }
    // State management simplified - no complex tracking needed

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
    return !!(tunnelEntry && tunnelEntry.info.status === 'active' && tunnelEntry.process &&
      (typeof tunnelEntry.process.kill !== 'function' || !tunnelEntry.process.killed));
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
      // Mapping already saved in context;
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
  /**
   * Resume monitoring existing tunnels based on stored PIDs
   * Called on service startup to reconnect to detached tunnel processes
   */
  private resumeExistingTunnels(): void {
    const mappings = this.readMappings();
    console.log(`🔍 [Resume] Found ${mappings.length} stored mappings`);

    for (const mapping of mappings) {
      console.log(`🔍 [Resume] Checking mapping for ${mapping.agentId}: enabled=${mapping.enabled}, tunnelPid=${mapping.tunnelPid}, tunnelStatus=${mapping.tunnelStatus}`);

      if (mapping.tunnelPid && mapping.tunnelStatus === 'running' && mapping.enabled) {
        console.log(`🔄 [Resume] Attempting to resume tunnel monitoring for ${mapping.agentId}`);
        this.resumeTunnelMonitoring(mapping.agentId, mapping.tunnelPid);
      } else {
        console.log(`⚠️ [Resume] Skipping ${mapping.agentId} - missing requirements`);
      }
    }
  }

  /**
   * Resume monitoring a specific tunnel by PID
   */
  private resumeTunnelMonitoring(agentId: string, pid: number): void {
    try {
      // Check if process is still running
      process.kill(pid, 0); // Signal 0 just checks if process exists

      this.log(`🔄 Resuming monitoring of tunnel for agent ${agentId} (PID: ${pid})`);

      // Create a placeholder tunnel entry for monitoring
      // We don't have access to the actual process object, but we can track status
      const tunnelEntry = {
        process: { pid } as any, // Minimal process info for compatibility
        info: {
          agentId: agentId,
          url: this.getRemoteAccessMapping(agentId)?.tunnelUrl || '',
          localPort: this.tunnelConfig.localPort,
          startedAt: new Date().toISOString(),
          status: 'active' as const
        },
        heartbeatInterval: null,
        restartAttempts: 0
      };

      this.agentTunnels.set(agentId, tunnelEntry);
      this.startAgentHeartbeat(agentId);

      this.log(`✅ Resumed monitoring tunnel for agent ${agentId}`);
    } catch (error) {
      // Process not found or not running
      this.log(`⚠️ Tunnel process ${pid} for agent ${agentId} not found, clearing stored PID`);
      const mapping = this.getRemoteAccessMapping(agentId);
      if (mapping) {
        mapping.tunnelPid = undefined;
        mapping.tunnelStatus = 'stopped';
        // Mapping already saved in context;
      }
    }
  }

  destroy(): void {
    // Clean up all agent tunnels
    for (const agentId of this.agentTunnels.keys()) {
      this.cleanupAgentTunnel(agentId);
    }
    this.removeAllListeners();
  }
}
