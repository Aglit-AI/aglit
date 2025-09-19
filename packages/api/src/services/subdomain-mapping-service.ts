import { injectable, inject } from 'tsyringe';
import { CryptoUtils } from '@aglit-ai/crypto';
import { StorageManager } from './storage-manager';
import { AgentManagementService } from './agent-management-service';
import { CloudflareTunnelService } from './cloudflare-tunnel-service';
import * as fs from 'fs/promises';
import * as path from 'path';

/**
 * Subdomain Mapping Service
 * Manages persistent subdomain-to-agent mappings for multi-tenant MCP deployment
 * Integrates with Cloudflare tunnel lifecycle and local storage
 */

export interface SubdomainMapping {
  subdomainHash: string;
  agentId: string;
  publicKey?: string;
  tunnelUrl?: string;
  isActive: boolean;
  createdAt: string;
  lastUsed?: string;
}

export interface TunnelRegistration {
  agentId: string;
  subdomainHash: string;
  tunnelUrl: string;
  registeredAt: string;
}

@injectable()
export class SubdomainMappingService {
  private static readonly STORAGE_KEY = 'subdomain_mappings';
  private static readonly TUNNEL_REGISTRATIONS_KEY = 'tunnel_registrations';

  private mappings: Map<string, SubdomainMapping> = new Map();
  private tunnelRegistrations: Map<string, TunnelRegistration> = new Map();

  constructor(
    @inject('StorageManager') private storageManager: StorageManager,
    @inject('AgentManagementService') private agentManagementService: AgentManagementService,
    @inject('CloudflareTunnelService') private cloudflareService: CloudflareTunnelService
  ) {
    this.loadMappings();
    this.loadTunnelRegistrations();
  }

  /**
   * Generate and register a subdomain mapping for an agent
   */
  async registerAgentSubdomain(agentId: string, publicKey?: string): Promise<string> {
    try {
      if (!publicKey) {
        // For now, generate a deterministic hash based on agent ID
        // TODO: Use actual RSA public key when AgentConfig supports it
        publicKey = this.generateTemporaryPublicKey(agentId);
      }

      const subdomainHash = CryptoUtils.deriveSubdomainHash(publicKey);

      const mapping: SubdomainMapping = {
        subdomainHash,
        agentId,
        publicKey,
        isActive: true,
        createdAt: new Date().toISOString()
      };

      this.mappings.set(subdomainHash, mapping);
      await this.saveMappings();

      console.log(`✅ [Subdomain] Registered mapping: ${subdomainHash} -> ${agentId}`);

      return subdomainHash;
    } catch (error) {
      console.error(`❌ [Subdomain] Failed to register agent ${agentId}:`, error);
      throw error;
    }
  }

  /**
   * Find agent by subdomain hash
   */
  async findAgentBySubdomainHash(subdomainHash: string): Promise<{ id: string; publicKey?: string } | null> {
    try {
      // Check persistent mappings first
      const mapping = this.mappings.get(subdomainHash);
      if (mapping && mapping.isActive) {
        // Update last used timestamp
        mapping.lastUsed = new Date().toISOString();
        await this.saveMappings();

        // Verify agent still exists
        const agent = await this.agentManagementService.getAgent(mapping.agentId);
        if (agent) {
          console.log(`✅ [Subdomain] Found mapping: ${subdomainHash} -> ${mapping.agentId}`);
          return { id: mapping.agentId, publicKey: mapping.publicKey };
        } else {
          // Agent was deleted, deactivate mapping
          mapping.isActive = false;
          await this.saveMappings();
          console.log(`⚠️ [Subdomain] Deactivated mapping for deleted agent: ${mapping.agentId}`);
        }
      }

      // Try to find by scanning all agents (fallback for legacy agents without mappings)
      const agents = await this.agentManagementService.getAllAgents();
      for (const agent of agents) {
        // Generate hash for agent ID to check if it matches
        const tempPublicKey = this.generateTemporaryPublicKey(agent.id);
        const derivedHash = CryptoUtils.deriveSubdomainHash(tempPublicKey);

        if (derivedHash === subdomainHash) {
          // Auto-register this mapping for future use
          await this.registerAgentSubdomain(agent.id, tempPublicKey);
          console.log(`✅ [Subdomain] Auto-registered legacy mapping: ${subdomainHash} -> ${agent.id}`);
          return { id: agent.id, publicKey: tempPublicKey };
        }
      }

      console.log(`⚠️ [Subdomain] No agent found for subdomain hash: ${subdomainHash}`);
      return null;
    } catch (error) {
      console.error(`❌ [Subdomain] Error finding agent by hash ${subdomainHash}:`, error);
      return null;
    }
  }

  /**
   * Register tunnel URL for an agent's subdomain
   */
  async registerTunnelForAgent(agentId: string, tunnelUrl: string): Promise<void> {
    try {
      // Get or create subdomain mapping
      let subdomainHash = await this.getSubdomainHashForAgent(agentId);
      if (!subdomainHash) {
        subdomainHash = await this.registerAgentSubdomain(agentId);
      }

      // Update mapping with tunnel URL
      const mapping = this.mappings.get(subdomainHash);
      if (mapping) {
        mapping.tunnelUrl = tunnelUrl;
        mapping.isActive = true;
        await this.saveMappings();
      }

      // Store tunnel registration
      const registration: TunnelRegistration = {
        agentId,
        subdomainHash,
        tunnelUrl,
        registeredAt: new Date().toISOString()
      };

      this.tunnelRegistrations.set(agentId, registration);
      await this.saveTunnelRegistrations();

      console.log(`✅ [Subdomain] Registered tunnel for ${agentId}: ${tunnelUrl}`);
    } catch (error) {
      console.error(`❌ [Subdomain] Failed to register tunnel for agent ${agentId}:`, error);
      throw error;
    }
  }

  /**
   * Handle tunnel down event - prepare for new tunnel registration
   */
  async handleTunnelDown(agentId: string): Promise<void> {
    try {
      const registration = this.tunnelRegistrations.get(agentId);
      if (registration) {
        // Mark mapping as inactive but preserve it
        const mapping = this.mappings.get(registration.subdomainHash);
        if (mapping) {
          mapping.tunnelUrl = undefined;
          // Keep mapping active so subdomain resolution still works locally
          await this.saveMappings();
        }

        console.log(`⚠️ [Subdomain] Tunnel down for agent ${agentId}, mapping preserved for new tunnel`);
      }
    } catch (error) {
      console.error(`❌ [Subdomain] Error handling tunnel down for agent ${agentId}:`, error);
    }
  }

  /**
   * Get subdomain hash for an agent
   */
  async getSubdomainHashForAgent(agentId: string): Promise<string | null> {
    for (const [hash, mapping] of this.mappings.entries()) {
      if (mapping.agentId === agentId && mapping.isActive) {
        return hash;
      }
    }
    return null;
  }

  /**
   * Get full subdomain URL for an agent
   */
  async getSubdomainUrlForAgent(agentId: string, baseHost: string = 'aglit.ai'): Promise<string | null> {
    const hash = await this.getSubdomainHashForAgent(agentId);
    if (!hash) return null;

    const mapping = this.mappings.get(hash);
    if (mapping?.tunnelUrl) {
      // Use active tunnel URL
      return mapping.tunnelUrl;
    }

    // Generate expected URL (tunnel may not be active yet)
    return `https://${hash}.${baseHost}`;
  }

  /**
   * List all active mappings
   */
  getActiveMappings(): SubdomainMapping[] {
    return Array.from(this.mappings.values()).filter(m => m.isActive);
  }

  /**
   * Get tunnel registrations
   */
  getTunnelRegistrations(): TunnelRegistration[] {
    return Array.from(this.tunnelRegistrations.values());
  }

  /**
   * Cleanup inactive mappings (older than 30 days)
   */
  async cleanupInactiveMappings(): Promise<void> {
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    let cleaned = 0;

    for (const [hash, mapping] of this.mappings.entries()) {
      if (!mapping.isActive && new Date(mapping.createdAt) < thirtyDaysAgo) {
        this.mappings.delete(hash);
        cleaned++;
      }
    }

    if (cleaned > 0) {
      await this.saveMappings();
      console.log(`🧹 [Subdomain] Cleaned up ${cleaned} inactive mappings`);
    }
  }

  /**
   * Generate temporary public key for agents without RSA keys
   * This creates a deterministic but unique identifier per agent
   */
  private generateTemporaryPublicKey(agentId: string): string {
    // Create a deterministic but unique "public key" format for the agent
    // This ensures consistent subdomain hash generation
    const keyData = Buffer.from(`TEMP_KEY_${agentId}_${process.env.NODE_ENV || 'development'}`, 'utf-8').toString('base64');

    return `-----BEGIN PUBLIC KEY-----\n${keyData}\n-----END PUBLIC KEY-----`;
  }

  /**
   * Load mappings from storage
   */
  private async loadMappings(): Promise<void> {
    try {
      const mappingsPath = path.join(this.storageManager.getPath('userData'), 'subdomain-mappings.json');
      const fileExists = await fs.access(mappingsPath).then(() => true).catch(() => false);

      if (fileExists) {
        const fileContent = await fs.readFile(mappingsPath, 'utf8');
        const stored = JSON.parse(fileContent);

        if (stored && Array.isArray(stored)) {
          this.mappings.clear();
          for (const mapping of stored) {
            this.mappings.set(mapping.subdomainHash, mapping);
          }
          console.log(`📖 [Subdomain] Loaded ${this.mappings.size} subdomain mappings from ${mappingsPath}`);
        }
      } else {
        console.log('📖 [Subdomain] No existing mappings file found, starting with empty mappings');
      }
    } catch (error) {
      console.error('❌ [Subdomain] Failed to load mappings from storage:', error);
    }
  }

  /**
   * Save mappings to storage
   */
  private async saveMappings(): Promise<void> {
    try {
      const mappingsArray = Array.from(this.mappings.values());
      const mappingsPath = path.join(this.storageManager.getPath('userData'), 'subdomain-mappings.json');
      await fs.writeFile(mappingsPath, JSON.stringify(mappingsArray, null, 2), 'utf8');
      console.log(`💾 [Subdomain] Saved ${mappingsArray.length} mappings to ${mappingsPath}`);
    } catch (error) {
      console.error('❌ [Subdomain] Failed to save mappings to storage:', error);
    }
  }

  /**
   * Load tunnel registrations from storage
   */
  private async loadTunnelRegistrations(): Promise<void> {
    try {
      const registrationsPath = path.join(this.storageManager.getPath('userData'), 'tunnel-registrations.json');
      const fileExists = await fs.access(registrationsPath).then(() => true).catch(() => false);

      if (fileExists) {
        const fileContent = await fs.readFile(registrationsPath, 'utf8');
        const stored = JSON.parse(fileContent);

        if (stored && Array.isArray(stored)) {
          this.tunnelRegistrations.clear();
          for (const registration of stored) {
            this.tunnelRegistrations.set(registration.agentId, registration);
          }
          console.log(`📖 [Subdomain] Loaded ${this.tunnelRegistrations.size} tunnel registrations from ${registrationsPath}`);
        }
      } else {
        console.log('📖 [Subdomain] No existing tunnel registrations file found, starting with empty registrations');
      }
    } catch (error) {
      console.error('❌ [Subdomain] Failed to load tunnel registrations from storage:', error);
    }
  }

  /**
   * Save tunnel registrations to storage
   */
  private async saveTunnelRegistrations(): Promise<void> {
    try {
      const registrationsArray = Array.from(this.tunnelRegistrations.values());
      const registrationsPath = path.join(this.storageManager.getPath('userData'), 'tunnel-registrations.json');
      await fs.writeFile(registrationsPath, JSON.stringify(registrationsArray, null, 2), 'utf8');
      console.log(`💾 [Subdomain] Saved ${registrationsArray.length} tunnel registrations to ${registrationsPath}`);
    } catch (error) {
      console.error('❌ [Subdomain] Failed to save tunnel registrations to storage:', error);
    }
  }
}