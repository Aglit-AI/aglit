import type { ChildProcess } from 'child_process';
import { execSync, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { TunnelProviderId } from '../../../config/remote-config';
import { PathManager } from '../../../utils/path-manager';
import { withWindowsHideSpawn } from '../../../utils/subprocess';
import { TunnelProvider, TunnelSpawnOptions } from './tunnel-provider';

type LogFn = (...args: any[]) => void;

function normalizeAsarPath(candidatePath: string): string {
  if (!candidatePath.includes(`app.asar${path.sep}`)) {
    return candidatePath;
  }

  const unpackedPath = candidatePath.replace(
    `${path.sep}app.asar${path.sep}`,
    `${path.sep}app.asar.unpacked${path.sep}`
  );

  if (fs.existsSync(unpackedPath)) {
    return unpackedPath;
  }

  return candidatePath;
}

/**
 * Resolve the path to the cloudflared installer script.
 */
function resolveCloudflaredInstallerPath(): string | null {
  const appPath = PathManager.getAppInstallationPath();

  // Production
  const prodPath = path.join(
    appPath,
    'app.asar.unpacked/dist-electron/desktop-app/scripts/install-cloudflared.js'
  );
  if (fs.existsSync(prodPath)) {
    return prodPath;
  }

  // Dev (dist-electron)
  const distPath = path.join(appPath, 'dist-electron/desktop-app/scripts/install-cloudflared.js');
  if (fs.existsSync(distPath)) {
    return distPath;
  }

  // Workspace root scripts folder
  const rootPath = path.resolve(appPath, '../../scripts/install-cloudflared.js');
  if (fs.existsSync(rootPath)) {
    return rootPath;
  }

  return null;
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
  private readonly npmBinaryPath: string | null;

  constructor(options: TryCloudflareTunnelProviderOptions = {}) {
    this.binaryName = options.binaryName || 'cloudflared';
    this.npmBinaryPath = this.detectNpmBinaryPath();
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
      const binaryPath = this.resolveBinaryPath({ allowFallback: true, suppressErrors: true });
      return Boolean(binaryPath);
    } catch {
      return false;
    }
  }

  public async ensureDependencies(): Promise<boolean> {
    try {
      await this.ensureNpmBinaryReady();
      const binaryPath = this.resolveBinaryPath({ allowFallback: true, suppressErrors: false });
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
        const binaryPath = this.resolveBinaryPath({ allowFallback: true, suppressErrors: false });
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
    const binaryPath = this.resolveBinaryPath({ allowFallback: true, suppressErrors: false });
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
    const candidates: string[] = [];
    if (process.resourcesPath) {
      candidates.push(path.join(process.resourcesPath, 'bin', this.binaryName));
      candidates.push(
        path.join(
          process.resourcesPath,
          'app.asar.unpacked',
          'node_modules',
          'cloudflared',
          'bin',
          this.binaryName
        )
      );
    }
    if (this.npmBinaryPath) {
      candidates.push(this.npmBinaryPath);
    }
    candidates.push(path.join(PathManager.getUserDataPath(), 'bin', this.binaryName));
    candidates.push(this.binaryName);
    return candidates;
  }

  private resolveBinaryPath(options: { allowFallback: boolean; suppressErrors: boolean }): string {
    if (this.resolvedBinaryPath && fs.existsSync(this.resolvedBinaryPath)) {
      return this.resolvedBinaryPath;
    }

    for (const candidate of this.binaryPathCandidates) {
      if (candidate === this.binaryName) {
        // Assume availability on PATH; skip existence check
        this.resolvedBinaryPath = candidate;
        return candidate;
      }

      if (fs.existsSync(candidate)) {
        this.resolvedBinaryPath = candidate;
        return candidate;
      }
    }

    if (options.allowFallback) {
      this.resolvedBinaryPath = this.binaryName;
      return this.binaryName;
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
    const npmInstalled = await this.ensureNpmBinaryReady();
    if (npmInstalled) {
      this.resolvedBinaryPath = undefined;
      return;
    }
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

  private detectNpmBinaryPath(): string | null {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { DEFAULT_CLOUDFLARED_BIN } = require('cloudflared/lib/constants.js');
      return normalizeAsarPath(DEFAULT_CLOUDFLARED_BIN);
    } catch {
      return null;
    }
  }

  private async ensureNpmBinaryReady(): Promise<boolean> {
    if (!this.npmBinaryPath) {
      return false;
    }

    if (fs.existsSync(this.npmBinaryPath)) {
      return true;
    }

    if (!this.autoInstall) {
      return false;
    }

    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { install } = require('cloudflared/lib/install.js');
      if (typeof install !== 'function') {
        console.warn('TryCloudflare npm installer missing install export');
        return false;
      }
      await install(this.npmBinaryPath);
      const installed = fs.existsSync(this.npmBinaryPath);
      if (installed) {
        console.log(`[TryCloudflare] Installed npm-managed binary to ${this.npmBinaryPath}`);
      }
      return installed;
    } catch (error) {
      console.warn(
        `[TryCloudflare] Failed to install npm-managed cloudflared binary: ${
          error instanceof Error ? error.message : error
        }`
      );
      return false;
    }
  }
}
