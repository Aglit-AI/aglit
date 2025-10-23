import { ChildProcess } from 'child_process';
import { TunnelProviderId } from '../../../config/remote-config';

export interface TunnelSpawnOptions {
  agentId?: string;
  label?: string;
  localPort: number;
  targetHost?: string;
  metadata?: Record<string, string | number | boolean | null | undefined>;
}

export interface TunnelProvider {
  readonly id: TunnelProviderId;
  readonly displayName: string;
  /**
   * Patterns that can be used to extract tunnel URLs from stdout/stderr output.
   */
  readonly urlPatterns: RegExp[];

  /**
   * Quick synchronous capability check. The provider should only return true when the
   * binary can likely be executed (e.g., present on disk or accessible through PATH).
   */
  isSupported(): boolean;

  /**
   * Performs async dependency checks or installation. Returns true when the provider
   * is ready to start tunnels.
   */
  ensureDependencies(): Promise<boolean>;

  /**
   * Spawn a tunnel process configured for the target host/port.
   */
  spawnTunnel(options: TunnelSpawnOptions): ChildProcess;

  /**
   * Provider-specific URL normalization/cleanup.
   */
  normalizeUrl(rawUrl: string): string;
}
