import localtunnel from 'localtunnel';
import EventEmitter from 'events';

export interface TunnelConfig {
  subdomain?: string;
  port: number;
  host?: string;
  local_https?: boolean;
  allow_invalid_cert?: boolean;
}

export interface TunnelInfo {
  id: string;
  url: string;
  port: number;
  status: 'active' | 'stopped' | 'error';
  error?: string;
  config: TunnelConfig;
  createdAt: string;
}

export class TunnelService extends EventEmitter {
  private tunnels: Map<string, { tunnel: localtunnel.Tunnel; info: TunnelInfo }> = new Map();

  async createTunnel(config: TunnelConfig): Promise<TunnelInfo> {
    try {
      const tunnel = await localtunnel(config);

      const tunnelInfo: TunnelInfo = {
        id: `tunnel_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
        url: tunnel.url,
        port: config.port,
        status: 'active',
        config,
        createdAt: new Date().toISOString()
      };

      tunnel.on('close', () => {
        this.updateTunnelStatus(tunnelInfo.id, 'stopped');
      });

      tunnel.on('error', (err) => {
        this.updateTunnelStatus(tunnelInfo.id, 'error', err.message);
      });

      this.tunnels.set(tunnelInfo.id, { tunnel, info: tunnelInfo });
      this.emit('tunnel-created', tunnelInfo);

      return tunnelInfo;
    } catch (error) {
      const errorInfo: TunnelInfo = {
        id: `tunnel_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
        url: '',
        port: config.port,
        status: 'error',
        error: (error as Error).message,
        config,
        createdAt: new Date().toISOString()
      };
      this.emit('tunnel-error', errorInfo);
      throw error;
    }
  }

  async closeTunnel(tunnelId: string): Promise<void> {
    const tunnelData = this.tunnels.get(tunnelId);
    if (!tunnelData) {
      throw new Error(`Tunnel ${tunnelId} not found`);
    }

    await tunnelData.tunnel.close();
    this.tunnels.delete(tunnelId);
    this.emit('tunnel-closed', tunnelData.info);
  }

  listTunnels(): TunnelInfo[] {
    return Array.from(this.tunnels.values()).map(({ info }) => info);
  }

  getTunnel(tunnelId: string): TunnelInfo | undefined {
    return this.tunnels.get(tunnelId)?.info;
  }

  getAllTunnels(): TunnelInfo[] {
    return this.listTunnels();
  }

  async destroyTunnel(tunnelId: string): Promise<boolean> {
    try {
      await this.closeTunnel(tunnelId);
      return true;
    } catch (error) {
      console.error(`Failed to destroy tunnel ${tunnelId}:`, error);
      return false;
    }
  }

  private updateTunnelStatus(tunnelId: string, status: TunnelInfo['status'], error?: string) {
    const tunnelData = this.tunnels.get(tunnelId);
    if (tunnelData) {
      tunnelData.info.status = status;
      tunnelData.info.error = error;
      this.emit('tunnel-updated', tunnelData.info);
    }
  }
}