import EventEmitter from 'events';
import { spawn, ChildProcess } from 'child_process';
// Note: CloudflaredInstaller import will be resolved at runtime

export interface TryCloudflareConfig {
  localPort: number;
  debug?: boolean;
  autoRestart?: boolean;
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

/**
 * TryCloudflareService
 *
 * Manages TryCloudflare tunnels for secure MCP connections
 * Replaces IP-based routing with persistent tunnel URLs
 *
 * Note: TryCloudflare requires cloudflared v2022.12.0+ with explicit --url flag
 * No authentication required for temporary tunnels (*.trycloudflare.com domains)
 */
export class TryCloudflareService extends EventEmitter {
  private process: ChildProcess | null = null;
  private tunnel: TunnelInfo | null = null;
  private config: TryCloudflareConfig;
  private heartbeatInterval: NodeJS.Timeout | null = null;
  private restartAttempts = 0;
  private maxRestartAttempts = 3;

  constructor(config: TryCloudflareConfig) {
    super();
    this.config = {
      debug: false,
      autoRestart: true,
      ...config
    };
  }

  /**
   * Start TryCloudflare tunnel
   */
  async startTunnel(): Promise<TunnelInfo> {
    if (this.process) {
      throw new Error('Tunnel is already running');
    }

    await this.ensureCloudflaredInstalled();

    this.log('🌐 Starting TryCloudflare tunnel...');

    return new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        this.cleanup();
        reject(new Error('Tunnel startup timeout (30 seconds)'));
      }, 30000);

      // Start cloudflared process for TryCloudflare
      // Note: --url flag is required since cloudflared v2022.12.0
      this.process = spawn('cloudflared', [
        'tunnel',
        '--url', `http://localhost:${this.config.localPort}`
      ], {
        stdio: ['ignore', 'pipe', 'pipe']
      });

      let urlFound = false;

      // Listen for tunnel URL in stdout
      this.process.stdout?.on('data', (data) => {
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
            localPort: this.config.localPort,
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
      this.process.stderr?.on('data', (data) => {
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
            localPort: this.config.localPort,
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
      this.process.on('exit', (code, signal) => {
        this.log(`🛑 Tunnel process exited: code=${code}, signal=${signal}`);

        if (this.tunnel) {
          this.tunnel.status = 'inactive';
          this.emit('tunnel-stopped', this.tunnel);
        }

        if (this.config.autoRestart && this.restartAttempts < this.maxRestartAttempts) {
          this.log(`🔄 Auto-restarting tunnel (attempt ${this.restartAttempts + 1}/${this.maxRestartAttempts})`);
          this.restartAttempts++;
          setTimeout(() => this.startTunnel().catch(() => {}), 5000);
        }

        this.cleanup();
      });

      this.process.on('error', (error) => {
        clearTimeout(timeoutId);
        this.log(`❌ Tunnel process error: ${error.message}`);
        this.cleanup();

        if (!urlFound) {
          reject(error);
        }
      });
    });
  }

  /**
   * Stop TryCloudflare tunnel
   */
  async stopTunnel(): Promise<void> {
    if (!this.process) {
      return;
    }

    this.log('🛑 Stopping TryCloudflare tunnel...');

    this.config.autoRestart = false; // Prevent auto-restart
    this.cleanup();

    if (this.tunnel) {
      this.tunnel.status = 'inactive';
      this.emit('tunnel-stopped', this.tunnel);
    }
  }

  /**
   * Get current tunnel information
   */
  getTunnelInfo(): TunnelInfo | null {
    return this.tunnel;
  }

  /**
   * Check if tunnel is active
   */
  isActive(): boolean {
    return this.tunnel?.status === 'active' && this.process !== null;
  }

  /**
   * Get tunnel URL for registration
   */
  getTunnelUrl(): string | null {
    return this.tunnel?.url || null;
  }

  /**
   * Test tunnel connectivity
   */
  async testTunnel(): Promise<{ success: boolean; latency?: number; error?: string }> {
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

    if (this.process) {
      this.process.kill('SIGTERM');
      this.process = null;
    }
  }

  /**
   * Log message if debug mode is enabled
   */
  private log(message: string): void {
    if (this.config.debug) {
      console.log(`[TryCloudflareService] ${message}`);
    }
  }

  /**
   * Debug log message
   */
  private debug(message: string): void {
    if (this.config.debug) {
      console.debug(`[TryCloudflareService] ${message}`);
    }
  }

  /**
   * Cleanup on process exit
   */
  destroy(): void {
    this.stopTunnel();
    this.removeAllListeners();
  }
}

// Export singleton instance
export const tryCloudflareService = new TryCloudflareService({
  localPort: 8081,
  debug: process.env.NODE_ENV === 'development'
});