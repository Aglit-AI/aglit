import type { ChildProcess } from 'child_process';
import { execSync, spawn, spawnSync } from 'child_process';
import fs from 'fs';
import type { TunnelProviderId } from '../../../config/remote-config';
import { PathManager } from '../../../utils/path-manager';
import { withWindowsHideSpawn } from '../../../utils/subprocess';
import { TunnelProvider, TunnelSpawnOptions } from './tunnel-provider';

type LogFn = (...args: any[]) => void;

/**
 * Resolve the path to the cloudflared installer script.
 */
function resolveCloudflaredInstallerPath(): string | null {
  return PathManager.getRuntimeScriptPath('install-cloudflared.js');
}

export interface TryCloudflareTunnelProviderOptions {
  binaryName?: string;
  binaryPathCandidates?: string[];
  autoInstall?: boolean;
  logger?: {
    log?: LogFn;
    warn?: LogFn;
    error?: LogFn;
    debug?: LogFn;
  };
}

export class TryCloudflareTunnelProvider implements TunnelProvider {
  public readonly id: TunnelProviderId = 'trycloudflare';
  public readonly displayName = 'TryCloudflare';
  public readonly urlPatterns = [
    /https?:\/\/([a-z0-9-]+\.trycloudflare\.com)/i,
    /([a-z0-9-]+\.trycloudflare\.com)/i,
  ];

  private resolvedBinaryPath?: string;
  private readonly autoInstall: boolean;
  private readonly binaryName: string;
  private readonly binaryPathCandidates: string[];

  constructor(options: TryCloudflareTunnelProviderOptions = {}) {
    this.binaryName = options.binaryName || 'cloudflared';
    this.binaryPathCandidates =
      options.binaryPathCandidates && options.binaryPathCandidates.length > 0
        ? options.binaryPathCandidates
        : this.getDefaultBinaryPathCandidates();
    this.autoInstall =
      typeof options.autoInstall === 'boolean'
        ? options.autoInstall
        : process.env.AGLIT_TUNNEL_AUTO_INSTALL !== '0';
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
      const binaryPath = this.resolveBinaryPath({ suppressErrors: false });
      console.debug?.(`TryCloudflare binary resolved to: ${binaryPath}`);
      this.execVersion(binaryPath);
      return true;
    } catch (error) {
      console.warn(
        `TryCloudflare binary unavailable: ${error instanceof Error ? error.message : error}`
      );
      if (!this.autoInstall) {
        return false;
      }
      try {
        await this.installBinary();
        const binaryPath = this.resolveBinaryPath({ suppressErrors: false });
        this.execVersion(binaryPath);
        return true;
      } catch (installError) {
        console.error(
          `Failed to install cloudflared automatically: ${
            installError instanceof Error ? installError.message : installError
          }`
        );
        return false;
      }
    }
  }

  public spawnTunnel(options: TunnelSpawnOptions): ChildProcess {
    const binaryPath = this.resolveBinaryPath({ suppressErrors: false });
    const targetUrl = options.targetHost ?? `http://localhost:${this.resolveTargetPort(options)}`;
    // Use HTTP/2 protocol instead of QUIC - QUIC is often blocked by firewalls/VPNs
    // and causes "control stream encountered a failure while serving" errors
    const args = ['tunnel', '--protocol', 'http2', '--url', targetUrl];
    console.log(
      `🌐 [TryCloudflare] Spawning tunnel via ${binaryPath} -> ${targetUrl} ${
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

    const label = options.agentId ? `cf:${options.agentId}` : 'cf:user-remote';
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
        `[TryCloudflare] cloudflared exited (code=${code}, signal=${signal}) for ${label}`
      );
    });

    return child;
  }

  public normalizeUrl(rawUrl: string): string {
    return rawUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');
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

  /**
   * Resolve agent ID from a trycloudflare.com URL or hostname.
   * Looks up the URL in the RemoteAccessService registry.
   */
  public async resolveAgentFromTunnel(hostOrUrl: string): Promise<string | null> {
    // Extract hostname from URL if full URL provided
    let hostname = hostOrUrl;
    try {
      if (hostOrUrl.startsWith('http')) {
        const url = new URL(hostOrUrl);
        hostname = url.hostname;
      }
    } catch {
      // Not a valid URL, treat as hostname
    }

    // Only handle trycloudflare.com domains
    if (!hostname.endsWith('.trycloudflare.com')) {
      return null;
    }

    // Use dynamic import to avoid circular dependency
    const { container } = await import('tsyringe');

    try {
      const remoteAccessService = container.resolve('RemoteAccessService') as {
        cloudflareURLToAgent(hostname: string): Promise<{ id: string; publicKey?: string } | null>;
      };
      const agent = await remoteAccessService.cloudflareURLToAgent(hostname);
      return agent?.id ?? null;
    } catch (error) {
      console.warn(`[TryCloudflare] Failed to resolve agent from ${hostname}:`, error);
      return null;
    }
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

  private resolveBinaryPath(options: { suppressErrors: boolean }): string {
    if (this.resolvedBinaryPath && fs.existsSync(this.resolvedBinaryPath)) {
      return this.resolvedBinaryPath;
    }

    for (const candidate of this.binaryPathCandidates) {
      if (fs.existsSync(candidate)) {
        this.resolvedBinaryPath = candidate;
        return candidate;
      }
    }

    // Fallback to PATH resolution so previously-installed cloudflared binaries
    // remain usable even if explicit candidate paths are missing.
    try {
      const probe = spawnSync(this.binaryName, ['--version'], {
        stdio: 'ignore',
        shell: false,
        windowsHide: true,
      });
      if (probe.status === 0) {
        this.resolvedBinaryPath = this.binaryName;
        return this.binaryName;
      }
    } catch {
      // Ignore and surface the standard error below.
    }

    if (!options.suppressErrors) {
      throw new Error(
        `cloudflared binary not found. Checked: ${this.binaryPathCandidates.join(', ')}`
      );
    }

    throw new Error('cloudflared binary not found');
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

  private async installBinary(): Promise<void> {
    try {
      const installerPath = resolveCloudflaredInstallerPath();
      if (!installerPath) {
        throw new Error('install-cloudflared.js not found');
      }
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { CloudflaredInstaller } = require(installerPath);
      if (typeof CloudflaredInstaller !== 'function') {
        throw new Error('CloudflaredInstaller export missing');
      }
      const installer = new CloudflaredInstaller();
      const success = await installer.install();
      if (!success) {
        throw new Error('Installer returned false');
      }
      // Post-install, ensure we pick up new binary location
      this.resolvedBinaryPath = undefined;
    } catch (error) {
      throw new Error(
        `Automatic cloudflared installation failed: ${error instanceof Error ? error.message : error}`
      );
    }
  }
}
