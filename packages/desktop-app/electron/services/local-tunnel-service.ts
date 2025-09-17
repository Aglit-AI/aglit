import localtunnel from 'localtunnel';
import EventEmitter from 'events';
import { spawn, ChildProcess } from 'child_process';

export interface LocalTunnelConfig {
  port: number;
  subdomain?: string;
  host?: string;
  local_host?: string;
  local_https?: boolean;
  allow_invalid_cert?: boolean;
}

export interface LocalTunnelInfo {
  id: string;
  url: string;
  subdomain?: string;
  port: number;
  status: 'connecting' | 'active' | 'stopped' | 'error' | 'retrying';
  error?: string;
  config: LocalTunnelConfig;
  createdAt: string;
  lastHeartbeat?: string;
  retryCount: number;
  process?: ChildProcess;
}

export interface TunnelStats {
  totalTunnels: number;
  activeTunnels: number;
  failedTunnels: number;
  totalRequests: number;
  uptime: Record<string, number>; // tunnelId -> uptime in ms
}

export class LocalTunnelService extends EventEmitter {
  private tunnels: Map<string, LocalTunnelInfo> = new Map();
  private heartbeatInterval: NodeJS.Timeout | null = null;
  private debugMode: boolean = false;

  constructor(options?: { debugMode?: boolean }) {
    super();
    this.debugMode = options?.debugMode || process.env.NODE_ENV === 'development';

    // Start heartbeat monitoring
    this.startHeartbeatMonitoring();

    // Cleanup on process exit
    process.on('SIGINT', () => this.cleanupAll());
    process.on('SIGTERM', () => this.cleanupAll());
  }

  async createTunnel(config: LocalTunnelConfig): Promise<LocalTunnelInfo> {
    const tunnelId = `tunnel_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

    const tunnelInfo: LocalTunnelInfo = {
      id: tunnelId,
      url: '',
      subdomain: config.subdomain,
      port: config.port,
      status: 'connecting',
      config,
      createdAt: new Date().toISOString(),
      retryCount: 0
    };

    this.tunnels.set(tunnelId, tunnelInfo);
    this.emit('tunnel-created', tunnelInfo);

    try {
      await this.establishTunnel(tunnelId);
      return this.tunnels.get(tunnelId)!;
    } catch (error) {
      this.updateTunnelStatus(tunnelId, 'error', error instanceof Error ? error.message : 'Unknown error');
      throw error;
    }
  }

  private async establishTunnel(tunnelId: string): Promise<void> {
    const tunnelInfo = this.tunnels.get(tunnelId);
    if (!tunnelInfo) {
      throw new Error(`Tunnel ${tunnelId} not found`);
    }

    try {
      this.log(`🚇 [Tunnel ${tunnelId}] Establishing tunnel to port ${tunnelInfo.config.port}...`);

      // Create localtunnel connection
      const tunnel = await localtunnel({
        port: tunnelInfo.config.port,
        subdomain: tunnelInfo.config.subdomain,
        host: tunnelInfo.config.host || 'https://loca.lt',
        local_host: tunnelInfo.config.local_host,
        local_https: tunnelInfo.config.local_https,
        allow_invalid_cert: tunnelInfo.config.allow_invalid_cert
      });

      // Update tunnel info
      tunnelInfo.url = tunnel.url;
      tunnelInfo.status = 'active';
      tunnelInfo.lastHeartbeat = new Date().toISOString();
      tunnelInfo.error = undefined;

      // Set up event handlers
      tunnel.on('url', (url: string) => {
        this.log(`🌐 [Tunnel ${tunnelId}] URL assigned: ${url}`);
        tunnelInfo.url = url;
        this.emit('tunnel-url-assigned', { tunnelId, url });
      });

      tunnel.on('close', () => {
        this.log(`🔌 [Tunnel ${tunnelId}] Connection closed`);
        this.updateTunnelStatus(tunnelId, 'stopped');
        this.emit('tunnel-closed', tunnelInfo);
      });

      tunnel.on('error', (err: Error) => {
        this.log(`❌ [Tunnel ${tunnelId}] Error: ${err.message}`);
        this.updateTunnelStatus(tunnelId, 'error', err.message);
        this.handleTunnelError(tunnelId, err);
      });

      // Store tunnel reference (careful with this as it's not serializable)
      (tunnelInfo as any)._tunnelRef = tunnel;

      this.log(`✅ [Tunnel ${tunnelId}] Successfully established: ${tunnel.url}`);
      this.emit('tunnel-established', tunnelInfo);

    } catch (error) {
      this.log(`❌ [Tunnel ${tunnelId}] Failed to establish: ${error}`);
      throw error;
    }
  }

  private handleTunnelError(tunnelId: string, error: Error): void {
    const tunnelInfo = this.tunnels.get(tunnelId);
    if (!tunnelInfo) return;

    // Implement retry logic for certain types of errors
    if (tunnelInfo.retryCount < 3 && this.shouldRetry(error)) {
      tunnelInfo.retryCount++;
      tunnelInfo.status = 'retrying';

      this.log(`🔄 [Tunnel ${tunnelId}] Retrying (${tunnelInfo.retryCount}/3)...`);

      setTimeout(() => {
        this.establishTunnel(tunnelId).catch(retryError => {
          this.log(`❌ [Tunnel ${tunnelId}] Retry failed: ${retryError}`);
        });
      }, tunnelInfo.retryCount * 2000); // Exponential backoff
    } else {
      this.log(`💥 [Tunnel ${tunnelId}] Max retries exceeded or non-retryable error`);
      this.emit('tunnel-failed', { tunnelId, error });
    }
  }

  private shouldRetry(error: Error): boolean {
    const retryableErrors = [
      'ECONNREFUSED',
      'ENOTFOUND',
      'TIMEOUT',
      'socket hang up'
    ];

    return retryableErrors.some(errorType =>
      error.message.includes(errorType) || (error as any).code === errorType
    );
  }

  async closeTunnel(tunnelId: string): Promise<void> {
    const tunnelInfo = this.tunnels.get(tunnelId);
    if (!tunnelInfo) {
      throw new Error(`Tunnel ${tunnelId} not found`);
    }

    this.log(`🛑 [Tunnel ${tunnelId}] Closing tunnel...`);

    try {
      // Close the tunnel connection
      const tunnelRef = (tunnelInfo as any)._tunnelRef;
      if (tunnelRef && typeof tunnelRef.close === 'function') {
        await tunnelRef.close();
      }

      // Kill associated process if any
      if (tunnelInfo.process && !tunnelInfo.process.killed) {
        tunnelInfo.process.kill('SIGTERM');
      }

      this.updateTunnelStatus(tunnelId, 'stopped');
      this.tunnels.delete(tunnelId);

      this.log(`✅ [Tunnel ${tunnelId}] Successfully closed`);
      this.emit('tunnel-closed', tunnelInfo);

    } catch (error) {
      this.log(`❌ [Tunnel ${tunnelId}] Error closing: ${error}`);
      throw error;
    }
  }

  async closeAllTunnels(): Promise<void> {
    this.log('🛑 Closing all tunnels...');

    const tunnelIds = Array.from(this.tunnels.keys());
    const closePromises = tunnelIds.map(id =>
      this.closeTunnel(id).catch(error => {
        this.log(`❌ Error closing tunnel ${id}: ${error}`);
      })
    );

    await Promise.all(closePromises);
    this.log(`✅ All ${tunnelIds.length} tunnels closed`);
  }

  listTunnels(): LocalTunnelInfo[] {
    return Array.from(this.tunnels.values()).map(tunnel => ({
      ...tunnel,
      process: undefined // Don't include process in serialized output
    }));
  }

  getTunnel(tunnelId: string): LocalTunnelInfo | undefined {
    const tunnel = this.tunnels.get(tunnelId);
    if (!tunnel) return undefined;

    return {
      ...tunnel,
      process: undefined // Don't include process in serialized output
    };
  }

  getTunnelBySubdomain(subdomain: string): LocalTunnelInfo | undefined {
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
      totalRequests: 0, // Could be tracked with middleware
      uptime
    };
  }

  async testTunnel(tunnelId: string): Promise<{ success: boolean; latency?: number; error?: string }> {
    const tunnel = this.tunnels.get(tunnelId);
    if (!tunnel) {
      return { success: false, error: 'Tunnel not found' };
    }

    if (tunnel.status !== 'active') {
      return { success: false, error: `Tunnel status is ${tunnel.status}` };
    }

    try {
      const startTime = Date.now();
      const response = await fetch(`${tunnel.url}/health`, {
        method: 'GET',
        signal: AbortSignal.timeout(5000) // 5 second timeout
      });

      const latency = Date.now() - startTime;

      if (response.ok) {
        this.updateTunnelHeartbeat(tunnelId);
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

  private updateTunnelStatus(tunnelId: string, status: LocalTunnelInfo['status'], error?: string): void {
    const tunnel = this.tunnels.get(tunnelId);
    if (tunnel) {
      tunnel.status = status;
      tunnel.error = error;
      this.emit('tunnel-status-changed', { tunnelId, status, error });
    }
  }

  private updateTunnelHeartbeat(tunnelId: string): void {
    const tunnel = this.tunnels.get(tunnelId);
    if (tunnel) {
      tunnel.lastHeartbeat = new Date().toISOString();
    }
  }

  private startHeartbeatMonitoring(): void {
    this.heartbeatInterval = setInterval(() => {
      this.performHeartbeatCheck();
    }, 30000); // Check every 30 seconds
  }

  private async performHeartbeatCheck(): Promise<void> {
    const activeTunnels = Array.from(this.tunnels.values())
      .filter(tunnel => tunnel.status === 'active');

    for (const tunnel of activeTunnels) {
      try {
        await this.testTunnel(tunnel.id);
      } catch (error) {
        this.log(`💓 [Heartbeat] Tunnel ${tunnel.id} failed health check: ${error}`);
      }
    }
  }

  private async cleanupAll(): Promise<void> {
    this.log('🧹 Cleaning up LocalTunnelService...');

    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }

    await this.closeAllTunnels();
    this.log('✅ LocalTunnelService cleanup completed');
  }

  private log(message: string): void {
    if (this.debugMode) {
      console.log(`[LocalTunnelService] ${message}`);
    }
  }

  // Emergency functions
  async emergencyKillAll(): Promise<void> {
    this.log('🚨 EMERGENCY: Killing all tunnel processes');

    // Kill all localtunnel processes
    try {
      const { execSync } = require('child_process');
      execSync('pkill -f "localtunnel"', { stdio: 'ignore' });
      this.log('🚨 All localtunnel processes killed');
    } catch (error) {
      this.log('⚠️ No localtunnel processes found to kill');
    }

    // Clear internal state
    this.tunnels.clear();
    this.emit('emergency-shutdown');
  }

  setDebugMode(enabled: boolean): void {
    this.debugMode = enabled;
    this.log(`Debug mode ${enabled ? 'enabled' : 'disabled'}`);
  }
}