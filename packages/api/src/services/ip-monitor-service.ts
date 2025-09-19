import EventEmitter from 'events';

export interface IPChangeEvent {
  previousIP: string;
  currentIP: string;
  timestamp: Date;
}

/**
 * IPMonitorService
 *
 * Simple service to monitor public IP address changes and trigger re-registration
 * when the IP changes. Uses multiple IP detection services for reliability.
 */
export class IPMonitorService extends EventEmitter {
  private lastKnownIP: string | null = null;
  private monitorInterval: NodeJS.Timeout | null = null;
  private checkIntervalMs: number;
  private readonly ipServices: string[] = [
    'https://api.ipify.org?format=json',
    'https://ipapi.co/json/',
    'https://api.my-ip.io/ip.json'
  ];

  constructor(checkIntervalMs: number = 5 * 60 * 1000) { // Default: 5 minutes
    super();
    this.checkIntervalMs = checkIntervalMs;
  }

  /**
   * Start monitoring IP address changes
   */
  async startMonitoring(): Promise<void> {
    console.log('🌐 Starting IP address monitoring...');

    // Get initial IP
    this.lastKnownIP = await this.getCurrentIP();
    if (this.lastKnownIP) {
      console.log(`🌐 Initial IP detected: ${this.lastKnownIP}`);
      this.emit('ip-detected', { ip: this.lastKnownIP, timestamp: new Date() });
    }

    // Start periodic checking
    this.monitorInterval = setInterval(async () => {
      await this.checkForIPChange();
    }, this.checkIntervalMs);

    console.log(`🌐 IP monitoring started (checking every ${this.checkIntervalMs / 1000}s)`);
  }

  /**
   * Stop monitoring IP address changes
   */
  stopMonitoring(): void {
    if (this.monitorInterval) {
      clearInterval(this.monitorInterval);
      this.monitorInterval = null;
      console.log('🌐 IP monitoring stopped');
    }
  }

  /**
   * Get the last known IP address
   */
  getLastKnownIP(): string | null {
    return this.lastKnownIP;
  }

  /**
   * Manually trigger an IP check
   */
  async forceIPCheck(): Promise<string | null> {
    console.log('🌐 Forcing IP address check...');
    return await this.checkForIPChange();
  }

  /**
   * Get current public IP address using multiple services
   */
  private async getCurrentIP(): Promise<string | null> {
    for (const serviceUrl of this.ipServices) {
      try {
        const response = await fetch(serviceUrl, {
          method: 'GET',
          headers: {
            'Accept': 'application/json',
            'User-Agent': 'AGLIT-AI-MCP-Client/1.0'
          },
          signal: AbortSignal.timeout(10000) // 10 second timeout
        });

        if (!response.ok) {
          continue; // Try next service
        }

        const data = await response.json();

        // Handle different response formats
        let ip: string | null = null;
        if (data.ip) {
          ip = data.ip;
        } else if (data.query) {
          ip = data.query; // ipapi.co format
        } else if (typeof data === 'string') {
          ip = data;
        }

        if (ip && this.isValidIP(ip)) {
          console.log(`🌐 IP detected from ${serviceUrl}: ${ip}`);
          return ip;
        }

      } catch (error) {
        console.warn(`⚠️ Failed to get IP from ${serviceUrl}:`, error instanceof Error ? error.message : 'Unknown error');
        continue; // Try next service
      }
    }

    console.error('❌ Failed to detect IP from all services');
    return null;
  }

  /**
   * Check if IP has changed and emit event if it has
   */
  private async checkForIPChange(): Promise<string | null> {
    const currentIP = await this.getCurrentIP();

    if (!currentIP) {
      console.warn('⚠️ Could not detect current IP address');
      return null;
    }

    if (this.lastKnownIP && this.lastKnownIP !== currentIP) {
      console.log(`🌐 IP address changed: ${this.lastKnownIP} → ${currentIP}`);

      const changeEvent: IPChangeEvent = {
        previousIP: this.lastKnownIP,
        currentIP,
        timestamp: new Date()
      };

      this.lastKnownIP = currentIP;
      this.emit('ip-changed', changeEvent);
    } else if (!this.lastKnownIP) {
      // First time detecting IP
      this.lastKnownIP = currentIP;
      this.emit('ip-detected', { ip: currentIP, timestamp: new Date() });
    }

    return currentIP;
  }

  /**
   * Validate IP address format (basic validation)
   */
  private isValidIP(ip: string): boolean {
    // Basic IPv4 validation
    const ipv4Regex = /^(\d{1,3}\.){3}\d{1,3}$/;

    if (ipv4Regex.test(ip)) {
      const parts = ip.split('.');
      return parts.every(part => {
        const num = parseInt(part, 10);
        return num >= 0 && num <= 255;
      });
    }

    // Basic IPv6 validation (simplified)
    const ipv6Regex = /^([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}$/;

    return ipv6Regex.test(ip);
  }

  /**
   * Set the check interval (requires restart of monitoring)
   */
  setCheckInterval(intervalMs: number): void {
    this.checkIntervalMs = intervalMs;

    if (this.monitorInterval) {
      this.stopMonitoring();
      this.startMonitoring();
    }
  }

  /**
   * Get monitoring status
   */
  isMonitoring(): boolean {
    return this.monitorInterval !== null;
  }

  /**
   * Cleanup service
   */
  destroy(): void {
    this.stopMonitoring();
    this.removeAllListeners();
  }
}

// Export singleton instance
export const ipMonitorService = new IPMonitorService();