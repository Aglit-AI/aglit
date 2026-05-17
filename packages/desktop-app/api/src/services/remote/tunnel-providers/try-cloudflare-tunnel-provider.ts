import type { ChildProcess } from 'child_process';
import { execSync, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import type { TunnelProviderId } from '../../../config/remote-config';
import { PathManager } from '../../../utils/path-manager';
import { withWindowsHideSpawn } from '../../../utils/subprocess';
import { TunnelProvider, TunnelSpawnOptions } from './tunnel-provider';

type LogFn = (...args: any[]) => void;

export interface TryCloudflareTunnelProviderOptions {
  binaryName?: string;
  binaryPathCandidates?: string[];
  tunnelToken?: string;
  tunnelHostname?: string;
  logger?: {
    log?: LogFn;
    warn?: LogFn;
    error?: LogFn;
    debug?: LogFn;
  };
}

export class TryCloudflareTunnelProvider implements TunnelProvider {
  public readonly id: TunnelProviderId = 'trycloudflare';
  public readonly displayName = 'Cloudflare Named Tunnel';
  public readonly urlPatterns: RegExp[] = [];

  private resolvedBinaryPath?: string;
  private readonly binaryName: string;
  private readonly binaryPathCandidates: string[];
  private readonly tunnelToken: string;
  private readonly tunnelHostname: string;

  constructor(options: TryCloudflareTunnelProviderOptions = {}) {
    this.binaryName = options.binaryName || 'cloudflared';
    this.binaryPathCandidates =
      options.binaryPathCandidates && options.binaryPathCandidates.length > 0
        ? options.binaryPathCandidates
        : this.getDefaultBinaryPathCandidates();
    this.tunnelToken =
      options.tunnelToken ||
      process.env.AGLIT_MANAGED_CLOUDFLARE_TUNNEL_TOKEN?.trim() ||
      process.env.AGLIT_CLOUDFLARE_TUNNEL_TOKEN?.trim() ||
      process.env.CLOUDFLARE_TUNNEL_TOKEN?.trim() ||
      '';
    this.tunnelHostname = this.normalizeConfiguredHostname(
      options.tunnelHostname ||
        process.env.AGLIT_MANAGED_CLOUDFLARE_TUNNEL_HOSTNAME?.trim() ||
        process.env.AGLIT_CLOUDFLARE_TUNNEL_HOSTNAME?.trim() ||
        process.env.AGLIT_REMOTE_ACCESS_TUNNEL_HOSTNAME?.trim() ||
        ''
    );
  }

  public isSupported(): boolean {
    try {
      const binaryPath = this.resolveBinaryPath({ suppressErrors: true });
      return Boolean(binaryPath);
    } catch {
      return false;
    }
  }

  public async ensureDependencies(): Promise<boolean> {
    try {
      if (!this.tunnelToken || !this.tunnelHostname) {
        throw new Error(
          'named Cloudflare tunnel requires AGLIT_MANAGED_CLOUDFLARE_TUNNEL_TOKEN and AGLIT_MANAGED_CLOUDFLARE_TUNNEL_HOSTNAME'
        );
      }
      const binaryPath = this.resolveBinaryPath({ suppressErrors: false });
      console.debug?.(`Cloudflare named tunnel binary resolved to: ${binaryPath}`);
      this.execVersion(binaryPath);
      return true;
    } catch (error) {
      console.warn(
        `Cloudflare named tunnel unavailable: ${error instanceof Error ? error.message : error}`
      );
      return false;
    }
  }

  public spawnTunnel(options: TunnelSpawnOptions): ChildProcess {
    const binaryPath = this.resolveBinaryPath({ suppressErrors: false });
    if (!this.tunnelToken || !this.tunnelHostname) {
      throw new Error(
        'Cannot start Cloudflare named tunnel without AGLIT_MANAGED_CLOUDFLARE_TUNNEL_TOKEN and AGLIT_MANAGED_CLOUDFLARE_TUNNEL_HOSTNAME'
      );
    }
    const targetUrl = options.targetHost ?? `http://localhost:${this.resolveTargetPort(options)}`;
    // Use HTTP/2 protocol instead of QUIC - QUIC is often blocked by firewalls/VPNs
    // and causes "control stream encountered a failure while serving" errors
    const args = [
      'tunnel',
      '--no-autoupdate',
      '--protocol',
      'http2',
      'run',
      '--token',
      this.tunnelToken,
    ];
    console.log(
      `🌐 [CloudflareNamedTunnel] Spawning named tunnel via ${binaryPath} for ${this.tunnelHostname} (expected origin ${targetUrl}) ${
        options.agentId ? `(agent ${options.agentId})` : ''
      }`
    );

    const child = spawn(
      binaryPath,
      args,
      withWindowsHideSpawn({
        stdio: ['ignore', 'pipe', 'pipe'],
        // Don't detach - tunnels should die with the parent process on app restart
        // to avoid orphaned cloudflared processes accumulating
      })
    );

    // Pipe stderr/stdout for diagnostics so we can see CF errors (e.g., 1033/530)
    child.stdout?.setEncoding('utf-8');
    child.stderr?.setEncoding('utf-8');

    const label = options.agentId ? `cf-named:${options.agentId}` : 'cf-named:user-remote';
    const forward = (
      stream: NodeJS.ReadableStream | null,
      logger: (msg: string) => void,
      name: string
    ) => {
      if (!stream) return;
      stream.on('data', chunk => {
        const text = chunk.toString();
        text
          .split(/\r?\n/)
          .map((line: string) => line.trim())
          .filter(Boolean)
          .forEach((line: string) => logger(`[${label}:${name}] ${line}`));
      });
    };

    forward(child.stdout, msg => console.log(msg), 'stdout');
    forward(child.stderr, msg => console.warn(msg), 'stderr');

    child.on('exit', (code, signal) => {
      console.warn(
        `[CloudflareNamedTunnel] cloudflared exited (code=${code}, signal=${signal}) for ${label}`
      );
    });

    return child;
  }

  public normalizeUrl(rawUrl: string): string {
    return rawUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');
  }

  public getConfiguredTunnelUrl(_options: TunnelSpawnOptions): string | null {
    return this.tunnelHostname || null;
  }

  public isManagedHostname(hostname: string): boolean {
    return hostname.toLowerCase() === this.tunnelHostname.toLowerCase();
  }

  public buildTunnelUrl(domain: string): string {
    // Cloudflare uses the stable subdomain URL
    return `https://${domain}`;
  }

  public buildPublicChatUrl(_tunnelUrl: string, _agentId: string, domain?: string): string {
    // Cloudflare uses subdomain-based routing with a stable domain
    // Format: https://subdomain.aglit.app/chats
    if (domain) {
      return `https://${domain}/chats`;
    }
    // Fallback if no stable domain (shouldn't happen in production)
    throw new Error('Cloudflare tunnel requires a stable domain for public chat URLs');
  }

  public async resolveAgentFromTunnel(_hostOrUrl: string): Promise<string | null> {
    return null;
  }

  private resolveTargetPort(options: TunnelSpawnOptions): number {
    const parsePort = (value?: string | null): number | null => {
      if (!value) {
        return null;
      }
      const parsed = parseInt(value.trim(), 10);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    };

    // For user remote access, point directly to the Remote Access Server
    if (options.metadata?.purpose === 'user-remote-access') {
      const serverPort = parsePort(process.env.REMOTE_ACCESS_SERVER_PORT);
      if (serverPort) {
        return serverPort;
      }
    }

    if (typeof options.localPort === 'number' && Number.isFinite(options.localPort)) {
      return options.localPort;
    }

    // Default to the Remote Access Server port
    return parseInt(process.env.REMOTE_ACCESS_SERVER_PORT || '49118', 10);
  }

  private getDefaultBinaryPathCandidates(): string[] {
    return PathManager.getCloudflaredBinaryCandidates();
  }

  private normalizeConfiguredHostname(rawValue: string): string {
    const trimmed = rawValue.trim();
    if (!trimmed) {
      return '';
    }
    try {
      const parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
      return parsed.hostname.toLowerCase();
    } catch {
      return trimmed.replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase();
    }
  }

  private resolveBinaryPath(options: { suppressErrors: boolean }): string {
    if (this.resolvedBinaryPath && this.isUsableBinaryCandidate(this.resolvedBinaryPath)) {
      return this.resolvedBinaryPath;
    }

    for (const candidate of this.binaryPathCandidates) {
      if (this.isUsableBinaryCandidate(candidate)) {
        this.resolvedBinaryPath = candidate;
        return candidate;
      }
    }

    if (!options.suppressErrors) {
      throw new Error(
        `cloudflared binary not found. Checked: ${this.binaryPathCandidates.join(', ')}`
      );
    }

    throw new Error('cloudflared binary not found');
  }

  private isUsableBinaryCandidate(candidate: string): boolean {
    if (
      candidate.includes(`${path.sep}app.asar${path.sep}`) &&
      !candidate.includes(`${path.sep}app.asar.unpacked${path.sep}`)
    ) {
      return false;
    }

    try {
      const stats = fs.statSync(candidate);
      if (!stats.isFile()) {
        return false;
      }

      fs.accessSync(candidate, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  private execVersion(binaryPath: string): void {
    try {
      execSync(`"${binaryPath}" --version`, { stdio: 'ignore' });
    } catch (error) {
      throw new Error(
        `Failed to execute "${binaryPath} --version": ${error instanceof Error ? error.message : error}`
      );
    }
  }
}
