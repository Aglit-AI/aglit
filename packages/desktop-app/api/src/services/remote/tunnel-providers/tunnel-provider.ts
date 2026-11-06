import { ChildProcess } from 'child_process';
import { TunnelProviderId } from '../../../config/remote-config';

export interface TunnelSpawnOptions {
  employeeId?: string;
  label?: string;
  localPort: number;
  targetHost?: string;
  /** Supervisor-owned connector: survive controller replacement with file-backed diagnostics. */
  persistentLogPath?: string;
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
   * Return a preconfigured public URL for providers that do not emit a random
   * tunnel URL at startup, such as named Cloudflare tunnels.
   */
  getConfiguredTunnelUrl?(options: TunnelSpawnOptions): string | null;

  /**
   * Whether a hostname belongs to this provider and should be treated as a
   * managed tunnel hostname for reachability/reuse decisions.
   */
  isManagedHostname?(hostname: string): boolean;

  /**
   * Provider-specific URL normalization/cleanup.
   */
  normalizeUrl(rawUrl: string): string;

  /**
   * Build the base tunnel URL for a given domain.
   * - Cloudflare: https://subdomain.domain.com
   *
   * @param domain - The stable domain (used by Cloudflare, ignored by local)
   */
  buildTunnelUrl(domain: string): string;

  /**
   * Build a public chat URL for the given agent.
   * Different providers may use different URL formats:
   * - Cloudflare: subdomain-based (https://subdomain.aglit.app/chats)
   *
   * @param tunnelUrl - The base tunnel URL
   * @param employeeId - The agent ID
   * @param domain - Optional stable domain (for Cloudflare)
   */
  buildPublicChatUrl(tunnelUrl: string, employeeId: string, domain?: string): string;

  /**
   * Resolve agent ID from a tunnel URL or hostname.
   * This allows the subdomain resolver to look up which agent owns a tunnel.
   *
   * - Cloudflare named tunnels: routing is resolved by the stable configured hostname
   *
   * @param hostOrUrl - The hostname or full URL to resolve
   * @returns The agent ID if found, null otherwise
   */
  resolveAgentFromTunnel?(hostOrUrl: string): Promise<string | null>;
}
