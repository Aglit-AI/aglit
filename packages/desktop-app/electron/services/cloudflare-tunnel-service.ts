import EventEmitter from 'events';
import { spawn, ChildProcess } from 'child_process';
import * as path from 'path';
import * as fs from 'fs/promises';
import * as os from 'os';

export interface CloudflareTunnelConfig {
  domain: string; // e.g., "aglit.ai"
  tunnelName: string; // e.g., "enterprise-mcp"
  credentialsPath?: string;
  configPath?: string;
  logLevel?: 'debug' | 'info' | 'warn' | 'error';
}

export interface CloudflareTunnelInfo {
  id: string;
  tunnelId: string; // Cloudflare tunnel UUID
  subdomain: string; // e.g., "user-b"
  fullDomain: string; // e.g., "user-b.aglit.ai"
  targetPath: string; // e.g., "/user-b/mcp"
  status: 'configuring' | 'connecting' | 'active' | 'stopped' | 'error' | 'dns_pending';
  error?: string;
  config: CloudflareTunnelConfig;
  createdAt: string;
  lastHeartbeat?: string;
  process?: ChildProcess;
  ingressRule?: CloudflareIngressRule;
}

export interface CloudflareIngressRule {
  hostname: string;
  service: string;
  path?: string;
  originRequest?: {
    httpHostHeader?: string;
    noTLSVerify?: boolean;
  };
}

export interface CloudflareConfig {
  tunnel: string;
  'credentials-file': string;
  ingress: CloudflareIngressRule[];
}

export interface TunnelStats {
  totalTunnels: number;
  activeTunnels: number;
  failedTunnels: number;
  pendingDnsTunnels: number;
  uptime: Record<string, number>; // tunnelId -> uptime in ms
}

export class CloudflareTunnelService extends EventEmitter {
  private tunnels: Map<string, CloudflareTunnelInfo> = new Map();
  private cloudflaredProcess: ChildProcess | null = null;
  private configPath: string;
  private credentialsPath: string;
  private debugMode: boolean = false;
  private domain: string = '';
  private tunnelName: string = '';
  private tunnelId: string = '';

  constructor(options?: { debugMode?: boolean; domain?: string; tunnelName?: string }) {
    super();
    this.debugMode = options?.debugMode || process.env.NODE_ENV === 'development';
    this.domain = options?.domain || process.env.CLOUDFLARE_DOMAIN || '';
    this.tunnelName = options?.tunnelName || process.env.CLOUDFLARE_TUNNEL_NAME || 'enterprise-mcp';

    // Set up file paths
    const configDir = path.join(os.homedir(), '.cloudflared');
    this.configPath = path.join(configDir, 'config.yml');
    this.credentialsPath = path.join(configDir, `${this.tunnelName}.json`);

    // Cleanup on process exit
    process.on('SIGINT', () => this.cleanupAll());
    process.on('SIGTERM', () => this.cleanupAll());
  }

  async initialize(): Promise<void> {
    this.log('🌐 Initializing CloudflareTunnelService...');

    try {
      // Verify cloudflared is installed
      await this.verifyCloudflaredInstallation();

      // Load existing tunnel configuration if available
      await this.loadExistingConfiguration();

      this.log('✅ CloudflareTunnelService initialized');
    } catch (error) {
      this.log(`❌ Failed to initialize CloudflareTunnelService: ${error}`);
      throw error;
    }
  }

  private async verifyCloudflaredInstallation(): Promise<void> {
    return new Promise((resolve, reject) => {
      const process = spawn('cloudflared', ['--version']);

      process.on('close', (code) => {
        if (code === 0) {
          this.log('✅ cloudflared binary found');
          resolve();
        } else {
          reject(new Error('cloudflared binary not found. Please install cloudflared first.'));
        }
      });

      process.on('error', (error) => {
        reject(new Error(`cloudflared not found: ${error.message}. Please install cloudflared first.`));
      });
    });
  }

  private async loadExistingConfiguration(): Promise<void> {
    try {
      // Check if credentials file exists
      const credentialsExists = await fs.access(this.credentialsPath).then(() => true).catch(() => false);

      if (credentialsExists) {
        const credentials = JSON.parse(await fs.readFile(this.credentialsPath, 'utf-8'));
        this.tunnelId = credentials.TunnelID;
        this.log(`📋 Loaded existing tunnel ID: ${this.tunnelId}`);
      }

      // Check if config file exists
      const configExists = await fs.access(this.configPath).then(() => true).catch(() => false);

      if (configExists) {
        this.log(`📋 Found existing config file: ${this.configPath}`);
      }
    } catch (error) {
      this.log(`⚠️ No existing configuration found: ${error}`);
    }
  }

  async createUserTunnel(subdomain: string, agentId: string, port: number = 8081): Promise<CloudflareTunnelInfo> {
    if (!this.domain) {
      throw new Error('Domain not configured. Please set CLOUDFLARE_DOMAIN or provide domain in constructor.');
    }

    const tunnelInfoId = `tunnel_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const fullDomain = `${subdomain}.${this.domain}`;
    const targetPath = `/${agentId}/mcp`;

    const tunnelInfo: CloudflareTunnelInfo = {
      id: tunnelInfoId,
      tunnelId: this.tunnelId,
      subdomain,
      fullDomain,
      targetPath,
      status: 'configuring',
      config: {
        domain: this.domain,
        tunnelName: this.tunnelName,
        credentialsPath: this.credentialsPath,
        configPath: this.configPath
      },
      createdAt: new Date().toISOString(),
      ingressRule: {
        hostname: fullDomain,
        service: `http://localhost:${port}${targetPath}`,
        originRequest: {
          httpHostHeader: `localhost:${port}`
        }
      }
    };

    this.tunnels.set(tunnelInfoId, tunnelInfo);
    this.emit('tunnel-created', tunnelInfo);

    try {
      await this.setupUserTunnel(tunnelInfoId);
      return this.tunnels.get(tunnelInfoId)!;
    } catch (error) {
      this.updateTunnelStatus(tunnelInfoId, 'error', error instanceof Error ? error.message : 'Unknown error');
      throw error;
    }
  }

  private async setupUserTunnel(tunnelInfoId: string): Promise<void> {
    const tunnelInfo = this.tunnels.get(tunnelInfoId);
    if (!tunnelInfo) {
      throw new Error(`Tunnel ${tunnelInfoId} not found`);
    }

    try {
      this.log(`🔧 [Tunnel ${tunnelInfoId}] Setting up user tunnel for ${tunnelInfo.fullDomain}...`);

      // Ensure main tunnel exists
      if (!this.tunnelId) {
        await this.createMainTunnel();
      }

      // Update configuration with new ingress rule
      await this.updateTunnelConfiguration();

      // Create DNS record (this would require Cloudflare API integration)
      await this.createDnsRecord(tunnelInfo);

      // Start or restart the tunnel with new configuration
      await this.restartTunnel();

      this.updateTunnelStatus(tunnelInfoId, 'active');
      this.log(`✅ [Tunnel ${tunnelInfoId}] User tunnel active: ${tunnelInfo.fullDomain}`);
      this.emit('tunnel-established', tunnelInfo);

    } catch (error) {
      this.log(`❌ [Tunnel ${tunnelInfoId}] Failed to setup: ${error}`);
      throw error;
    }
  }

  private async createMainTunnel(): Promise<void> {
    if (this.tunnelId) {
      this.log(`📋 Using existing tunnel: ${this.tunnelId}`);
      return;
    }

    this.log(`🚇 Creating main Cloudflare tunnel: ${this.tunnelName}`);

    return new Promise((resolve, reject) => {
      const process = spawn('cloudflared', ['tunnel', 'create', this.tunnelName]);

      let output = '';
      process.stdout.on('data', (data) => {
        output += data.toString();
      });

      process.stderr.on('data', (data) => {
        output += data.toString();
      });

      process.on('close', async (code) => {
        if (code === 0) {
          try {
            // Extract tunnel ID from output
            const match = output.match(/Created tunnel (\w+) with name (\w+)/);
            if (match) {
              this.tunnelId = match[1];
              this.log(`✅ Main tunnel created with ID: ${this.tunnelId}`);
              resolve();
            } else {
              reject(new Error('Failed to extract tunnel ID from cloudflared output'));
            }
          } catch (error) {
            reject(error);
          }
        } else {
          reject(new Error(`Failed to create tunnel: ${output}`));
        }
      });

      process.on('error', (error) => {
        reject(new Error(`Failed to execute cloudflared: ${error.message}`));
      });
    });
  }

  private async updateTunnelConfiguration(): Promise<void> {
    const ingressRules: CloudflareIngressRule[] = [];

    // Add rules for all active tunnels
    for (const tunnel of this.tunnels.values()) {
      if (tunnel.status === 'active' || tunnel.status === 'configuring') {
        if (tunnel.ingressRule) {
          ingressRules.push(tunnel.ingressRule);
        }
      }
    }

    // Add catch-all rule (required by cloudflared)
    ingressRules.push({
      hostname: '*',
      service: 'http_status:404'
    });

    const config: CloudflareConfig = {
      tunnel: this.tunnelId,
      'credentials-file': this.credentialsPath,
      ingress: ingressRules
    };

    // Write configuration file
    const yamlContent = this.generateYamlConfig(config);
    await fs.mkdir(path.dirname(this.configPath), { recursive: true });
    await fs.writeFile(this.configPath, yamlContent, 'utf-8');

    this.log(`📝 Updated tunnel configuration with ${ingressRules.length - 1} user rules`);
  }

  private generateYamlConfig(config: CloudflareConfig): string {
    let yaml = `tunnel: ${config.tunnel}\n`;
    yaml += `credentials-file: ${config['credentials-file']}\n`;
    yaml += `ingress:\n`;

    for (const rule of config.ingress) {
      if (rule.hostname) {
        yaml += `  - hostname: ${rule.hostname}\n`;
      }
      yaml += `    service: ${rule.service}\n`;

      if (rule.originRequest) {
        yaml += `    originRequest:\n`;
        if (rule.originRequest.httpHostHeader) {
          yaml += `      httpHostHeader: ${rule.originRequest.httpHostHeader}\n`;
        }
        if (rule.originRequest.noTLSVerify) {
          yaml += `      noTLSVerify: ${rule.originRequest.noTLSVerify}\n`;
        }
      }
    }

    return yaml;
  }

  private async createDnsRecord(tunnelInfo: CloudflareTunnelInfo): Promise<void> {
    // For now, we'll indicate that DNS setup is needed
    // In a full implementation, this would use Cloudflare API to create CNAME records
    this.updateTunnelStatus(tunnelInfo.id, 'dns_pending');

    this.log(`📋 [Tunnel ${tunnelInfo.id}] DNS record needed:`);
    this.log(`   CNAME: ${tunnelInfo.fullDomain} -> ${this.tunnelId}.cfargotunnel.com`);

    // Emit event with DNS instructions
    this.emit('dns-record-needed', {
      tunnelId: tunnelInfo.id,
      record: {
        type: 'CNAME',
        name: tunnelInfo.subdomain,
        value: `${this.tunnelId}.cfargotunnel.com`,
        domain: this.domain
      }
    });
  }

  private async restartTunnel(): Promise<void> {
    // Stop existing tunnel
    if (this.cloudflaredProcess) {
      this.cloudflaredProcess.kill('SIGTERM');
      this.cloudflaredProcess = null;
    }

    // Start tunnel with new configuration
    this.log('🚀 Starting cloudflared tunnel...');

    this.cloudflaredProcess = spawn('cloudflared', [
      'tunnel',
      '--config', this.configPath,
      'run'
    ]);

    // Handle tunnel output
    this.cloudflaredProcess.stdout?.on('data', (data) => {
      const output = data.toString();
      if (this.debugMode) {
        this.log(`[cloudflared] ${output.trim()}`);
      }

      // Check for successful connection
      if (output.includes('Connection established')) {
        this.emit('tunnel-connected');
      }
    });

    this.cloudflaredProcess.stderr?.on('data', (data) => {
      const error = data.toString();
      this.log(`[cloudflared ERROR] ${error.trim()}`);
    });

    this.cloudflaredProcess.on('close', (code) => {
      this.log(`cloudflared process exited with code ${code}`);
      this.cloudflaredProcess = null;
      this.emit('tunnel-disconnected', code);
    });

    this.cloudflaredProcess.on('error', (error) => {
      this.log(`❌ cloudflared process error: ${error.message}`);
      this.emit('tunnel-error', error);
    });
  }

  async closeTunnel(tunnelInfoId: string): Promise<void> {
    const tunnelInfo = this.tunnels.get(tunnelInfoId);
    if (!tunnelInfo) {
      throw new Error(`Tunnel ${tunnelInfoId} not found`);
    }

    this.log(`🛑 [Tunnel ${tunnelInfoId}] Closing user tunnel...`);

    try {
      // Remove from active tunnels
      this.tunnels.delete(tunnelInfoId);

      // Update configuration
      await this.updateTunnelConfiguration();

      // Restart tunnel with updated config
      if (this.tunnels.size > 0) {
        await this.restartTunnel();
      } else {
        // No more tunnels, stop cloudflared
        if (this.cloudflaredProcess) {
          this.cloudflaredProcess.kill('SIGTERM');
          this.cloudflaredProcess = null;
        }
      }

      this.log(`✅ [Tunnel ${tunnelInfoId}] Successfully closed`);
      this.emit('tunnel-closed', tunnelInfo);

    } catch (error) {
      this.log(`❌ [Tunnel ${tunnelInfoId}] Error closing: ${error}`);
      throw error;
    }
  }

  async closeAllTunnels(): Promise<void> {
    this.log('🛑 Closing all tunnels...');

    const tunnelIds = Array.from(this.tunnels.keys());

    // Clear all tunnels
    this.tunnels.clear();

    // Stop cloudflared process
    if (this.cloudflaredProcess) {
      this.cloudflaredProcess.kill('SIGTERM');
      this.cloudflaredProcess = null;
    }

    // Remove configuration file
    try {
      await fs.unlink(this.configPath);
    } catch (error) {
      // Ignore if file doesn't exist
    }

    this.log(`✅ All ${tunnelIds.length} tunnels closed`);
  }

  listTunnels(): CloudflareTunnelInfo[] {
    return Array.from(this.tunnels.values()).map(tunnel => ({
      ...tunnel,
      process: undefined // Don't include process in serialized output
    }));
  }

  getTunnel(tunnelInfoId: string): CloudflareTunnelInfo | undefined {
    const tunnel = this.tunnels.get(tunnelInfoId);
    if (!tunnel) return undefined;

    return {
      ...tunnel,
      process: undefined // Don't include process in serialized output
    };
  }

  getTunnelBySubdomain(subdomain: string): CloudflareTunnelInfo | undefined {
    for (const tunnel of this.tunnels.values()) {
      if (tunnel.subdomain === subdomain) {
        return {
          ...tunnel,
          process: undefined
        };
      }
    }
    return undefined;
  }

  getStats(): TunnelStats {
    const tunnels = Array.from(this.tunnels.values());
    const uptime: Record<string, number> = {};

    tunnels.forEach(tunnel => {
      if (tunnel.status === 'active' && tunnel.createdAt) {
        uptime[tunnel.id] = Date.now() - new Date(tunnel.createdAt).getTime();
      }
    });

    return {
      totalTunnels: tunnels.length,
      activeTunnels: tunnels.filter(t => t.status === 'active').length,
      failedTunnels: tunnels.filter(t => t.status === 'error').length,
      pendingDnsTunnels: tunnels.filter(t => t.status === 'dns_pending').length,
      uptime
    };
  }

  async testTunnel(tunnelInfoId: string): Promise<{ success: boolean; latency?: number; error?: string }> {
    const tunnel = this.tunnels.get(tunnelInfoId);
    if (!tunnel) {
      return { success: false, error: 'Tunnel not found' };
    }

    if (tunnel.status !== 'active') {
      return { success: false, error: `Tunnel status is ${tunnel.status}` };
    }

    try {
      const startTime = Date.now();
      const response = await fetch(`https://${tunnel.fullDomain}/health`, {
        method: 'GET',
        signal: AbortSignal.timeout(10000) // 10 second timeout
      });

      const latency = Date.now() - startTime;

      if (response.ok) {
        this.updateTunnelHeartbeat(tunnelInfoId);
        return { success: true, latency };
      } else {
        return { success: false, error: `HTTP ${response.status}` };
      }
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }

  private updateTunnelStatus(tunnelInfoId: string, status: CloudflareTunnelInfo['status'], error?: string): void {
    const tunnel = this.tunnels.get(tunnelInfoId);
    if (tunnel) {
      tunnel.status = status;
      tunnel.error = error;
      this.emit('tunnel-status-changed', { tunnelInfoId, status, error });
    }
  }

  private updateTunnelHeartbeat(tunnelInfoId: string): void {
    const tunnel = this.tunnels.get(tunnelInfoId);
    if (tunnel) {
      tunnel.lastHeartbeat = new Date().toISOString();
    }
  }

  private async cleanupAll(): Promise<void> {
    this.log('🧹 Cleaning up CloudflareTunnelService...');

    if (this.cloudflaredProcess) {
      this.cloudflaredProcess.kill('SIGTERM');
      this.cloudflaredProcess = null;
    }

    await this.closeAllTunnels();
    this.log('✅ CloudflareTunnelService cleanup completed');
  }

  private log(message: string): void {
    if (this.debugMode) {
      console.log(`[CloudflareTunnelService] ${message}`);
    }
  }

  // Emergency functions
  async emergencyKillAll(): Promise<void> {
    this.log('🚨 EMERGENCY: Killing all cloudflared processes');

    // Kill all cloudflared processes
    try {
      const { execSync } = require('child_process');
      execSync('pkill -f "cloudflared"', { stdio: 'ignore' });
      this.log('🚨 All cloudflared processes killed');
    } catch (error) {
      this.log('⚠️ No cloudflared processes found to kill');
    }

    // Clear internal state
    this.tunnels.clear();
    this.cloudflaredProcess = null;
    this.emit('emergency-shutdown');
  }

  setDebugMode(enabled: boolean): void {
    this.debugMode = enabled;
    this.log(`Debug mode ${enabled ? 'enabled' : 'disabled'}`);
  }

  // Configuration helpers
  getDomainConfiguration(): { domain: string; tunnelName: string; tunnelId: string } {
    return {
      domain: this.domain,
      tunnelName: this.tunnelName,
      tunnelId: this.tunnelId
    };
  }

  async setDomainConfiguration(domain: string, tunnelName?: string): Promise<void> {
    this.domain = domain;
    if (tunnelName) {
      this.tunnelName = tunnelName;
    }

    // Update file paths
    const configDir = path.join(os.homedir(), '.cloudflared');
    this.credentialsPath = path.join(configDir, `${this.tunnelName}.json`);

    // Reload configuration
    await this.loadExistingConfiguration();

    this.emit('domain-configured', { domain: this.domain, tunnelName: this.tunnelName });
  }
}