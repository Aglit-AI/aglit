import type { ChildProcess } from 'child_process';
import { spawn } from 'child_process';
import type { TunnelProviderId } from '../../../config/remote-config';
import { PathManager } from '../../../utils/path-manager';
import { TunnelProvider, TunnelSpawnOptions } from './tunnel-provider';

type LogFn = (...args: any[]) => void;

export interface LocalTunnelProviderOptions {
  /**
   * Hostname to use for the local tunnel URLs.
   * Defaults to 'localhost'.
   */
  hostname?: string;
  logger?: {
    log?: LogFn;
    warn?: LogFn;
    error?: LogFn;
    debug?: LogFn;
  };
}

/**
 * A development-only tunnel provider that mimics the behavior of Cloudflared
 * without requiring any external binary or actual tunnel infrastructure.
 *
 * Instead of creating a real tunnel, it spawns a lightweight Node.js process
 * that outputs a "tunnel URL" pointing to localhost. This allows the
 * RemoteAccessService to work in development without Cloudflared.
 *
 * The generated URLs follow the pattern: http://localhost:<port>
 * or http://<hostname>:<port> if a custom hostname is provided.
 */
export class LocalTunnelProvider implements TunnelProvider {
  public readonly id: TunnelProviderId = 'local';
  public readonly displayName = 'Local (Dev)';
  public readonly urlPatterns = [
    // Match localhost URLs with port - capture the FULL URL including protocol
    // so that http:// is preserved (not converted to https:// by the public-api)
    /(https?:\/\/localhost:\d+)/i,
    // Match 127.0.0.1 URLs with port
    /(https?:\/\/127\.0\.0\.1:\d+)/i,
    // Match custom hostname pattern (for dev domains like *.local)
    /(https?:\/\/[a-z0-9.-]+:\d+)/i,
  ];

  private readonly hostname: string;
  private readonly logger: LocalTunnelProviderOptions['logger'];

  constructor(options: LocalTunnelProviderOptions = {}) {
    this.hostname = options.hostname || 'localhost';
    this.logger = options.logger;
  }

  public isSupported(): boolean {
    // Local tunnel is always supported - no external dependencies
    return true;
  }

  public async ensureDependencies(): Promise<boolean> {
    // No dependencies to install for local tunnel
    this.logger?.debug?.('Local tunnel provider has no dependencies');
    return true;
  }

  public spawnTunnel(options: TunnelSpawnOptions): ChildProcess {
    const port = this.resolveTargetPort(options);
    const tunnelUrl = `http://${this.hostname}:${port}`;

    this.logger?.log?.(
      `🏠 [LocalTunnel] Starting local tunnel -> ${tunnelUrl} ${
        options.agentId ? `(agent ${options.agentId})` : ''
      }`
    );

    // Spawn a minimal Node.js process that outputs the tunnel URL and stays alive.
    // IMPORTANT: We use setTimeout to delay the URL output by 100ms. This gives
    // RemoteAccessService time to attach its stdout/stderr listeners after spawnTunnel()
    // returns but before we emit the URL. Without this delay, the URL is emitted
    // immediately when the script starts, before the listeners are attached.
    const agentId = options.agentId || 'default';
    const script = [
      `var url=${JSON.stringify(tunnelUrl)};`,
      `var agentId=${JSON.stringify(agentId)};`,
      `setTimeout(function(){`,
      `console.log("Your quick Tunnel has been created! Visit it at (for development):");`,
      `console.log(url);`,
      `console.error("[LocalTunnel] Tunnel URL: "+url);`,
      `console.error("[LocalTunnel] Local tunnel active for agent: "+agentId);`,
      `},100);`,
      `var keepAlive=setInterval(function(){},30000);`,
      `process.on("SIGTERM",function(){console.error("[LocalTunnel] Received SIGTERM, shutting down");clearInterval(keepAlive);process.exit(0);});`,
      `process.on("SIGINT",function(){console.error("[LocalTunnel] Received SIGINT, shutting down");clearInterval(keepAlive);process.exit(0);});`,
    ].join('');

    // Use PathManager to get the correct Node executable (not Electron's process.execPath)
    let nodeExecutable: string;
    try {
      nodeExecutable = PathManager.getNodeExecutablePath();
    } catch (error) {
      this.logger?.error?.(
        `[LocalTunnel] Failed to resolve Node runtime: ${error instanceof Error ? error.message : error}`
      );
      throw new Error(
        `LocalTunnel requires a Node.js runtime but none was found: ${error instanceof Error ? error.message : error}`
      );
    }

    const child = spawn(nodeExecutable, ['-e', script], {
      stdio: ['ignore', 'pipe', 'pipe'],
      // Don't detach - local dev tunnels should die with the parent process
      // to avoid orphaned processes accumulating during development
    });

    // Note: We intentionally do NOT add stdout/stderr listeners here.
    // RemoteAccessService will add its own listeners to extract the tunnel URL.
    // If we add listeners here before returning, we risk consuming the data
    // before RemoteAccessService can read it (due to timing of when the script outputs).

    const label = options.agentId ? `local:${options.agentId}` : 'local:default';

    child.on('exit', (code, signal) => {
      this.logger?.warn?.(
        `[LocalTunnel] Process exited (code=${code}, signal=${signal}) for ${label}`
      );
    });

    return child;
  }

  public normalizeUrl(rawUrl: string): string {
    // For local tunnels, preserve the http:// protocol since we don't use HTTPS.
    // The public-api worker will add https:// if there's no protocol, which would
    // break local tunnel connectivity.
    // Remove trailing slashes but keep the full URL with protocol.
    return rawUrl.replace(/\/$/, '');
  }

  private resolveTargetPort(options: TunnelSpawnOptions): number {
    const parsePort = (value?: string | null): number | null => {
      if (!value) return null;
      const parsed = parseInt(value.trim(), 10);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    };

    // For user remote access, point directly to the Remote Access Server
    if (options.metadata?.purpose === 'user-remote-access') {
      const serverPort = parsePort(process.env.REMOTE_ACCESS_SERVER_PORT);
      if (serverPort) return serverPort;
    }

    // Use provided port
    if (typeof options.localPort === 'number' && Number.isFinite(options.localPort)) {
      return options.localPort;
    }

    // Default to the Remote Access Server port
    return parseInt(process.env.REMOTE_ACCESS_SERVER_PORT || '49118', 10);
  }
}
