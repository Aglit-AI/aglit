import type { ChildProcess } from 'child_process';
import { execSync, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import type { TunnelProviderId } from '../../../config/remote-config';
import { PathManager } from '../../../utils/path-manager';
import { withWindowsHideSpawn } from '../../../utils/subprocess';
import { TunnelProvider, TunnelSpawnOptions } from './tunnel-provider';

type LogFn = (...args: any[]) => void;

const TRANSIENT_ABORT_LOG_SUMMARY_MS = 5 * 60_000;

const EXPECTED_CLOUDFLARE_CLIENT_ABORT =
  /Incoming request ended abruptly: context canceled|Failed to proxy HTTP: (?:Incoming request ended abruptly: )?context canceled|Failed to proxy HTTP: http2: stream closed|error="http2: stream closed"|http2: stream closed/i;

export function isExpectedCloudflareClientAbort(line: string): boolean {
  return EXPECTED_CLOUDFLARE_CLIENT_ABORT.test(line);
}

export interface TryCloudflareTunnelProviderOptions {
  binaryName?: string;
  binaryPathCandidates?: string[];
  tunnelToken?: string;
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
  private readonly logger: Required<NonNullable<TryCloudflareTunnelProviderOptions['logger']>>;

  constructor(options: TryCloudflareTunnelProviderOptions = {}) {
    this.binaryName = options.binaryName || 'cloudflared';
    this.binaryPathCandidates =
      options.binaryPathCandidates && options.binaryPathCandidates.length > 0
        ? options.binaryPathCandidates
        : this.getDefaultBinaryPathCandidates();
    this.tunnelToken = options.tunnelToken || '';
    this.logger = {
      log: options.logger?.log ?? console.log.bind(console),
      warn: options.logger?.warn ?? console.warn.bind(console),
      error: options.logger?.error ?? console.error.bind(console),
      debug: options.logger?.debug ?? console.debug.bind(console),
    };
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
      this.logger.debug(`cloudflared binary resolved to: ${binaryPath}`);
      this.execVersion(binaryPath);
      return true;
    } catch (error) {
      this.logger.warn(
        `Cloudflare named tunnel unavailable: ${error instanceof Error ? error.message : error}`
      );
      return false;
    }
  }

  public spawnTunnel(options: TunnelSpawnOptions): ChildProcess {
    const binaryPath = this.resolveBinaryPath({ suppressErrors: false });
    const tunnelHostname = this.resolveConfiguredHostname(options);
    const tunnelToken = this.resolveTunnelToken(options);
    if (!tunnelToken || !tunnelHostname) {
      throw new Error(
        'Cannot start Cloudflare named tunnel without a per-device connector token and a valid device id'
      );
    }
    const targetUrl = options.targetHost ?? `http://localhost:${this.resolveTargetPort(options)}`;
    // Workers VPC requires QUIC; HTTP/2 is retained only for public ingress.
    const protocol = options.metadata?.cloudflareTunnelTransport === 'private' ? 'quic' : 'http2';
    const args = [
      'tunnel',
      '--no-autoupdate',
      '--protocol',
      protocol,
      'run',
      '--token',
      tunnelToken,
    ];
    const startedAt = Date.now();
    this.logger.log(
      `spawning connector binary=${binaryPath} hostname=${tunnelHostname} origin=${targetUrl} protocol=${protocol} ${
        options.employeeId ? `(agent ${options.employeeId})` : ''
      }`
    );

    const persistentLogPath = options.persistentLogPath;
    let logFd: number | undefined;
    if (persistentLogPath) {
      fs.mkdirSync(path.dirname(persistentLogPath), { recursive: true });
      // Rotate only when starting a replacement, never truncate a live connector's file.
      if (
        fs.existsSync(persistentLogPath) &&
        fs.statSync(persistentLogPath).size > 10 * 1024 * 1024
      ) {
        fs.renameSync(persistentLogPath, `${persistentLogPath}.previous`);
      }
      logFd = fs.openSync(persistentLogPath, 'a', 0o600);
    }
    let child: ChildProcess;
    try {
      child = spawn(
        binaryPath,
        args,
        withWindowsHideSpawn({
          stdio: logFd === undefined ? ['ignore', 'pipe', 'pipe'] : ['ignore', logFd, logFd],
          detached: Boolean(persistentLogPath),
        })
      );
      if (persistentLogPath) child.unref();
    } finally {
      if (logFd !== undefined) fs.closeSync(logFd);
    }

    // Pipe stderr/stdout for diagnostics so we can see CF errors (e.g., 1033/530)
    child.stdout?.setEncoding('utf-8');
    child.stderr?.setEncoding('utf-8');

    const label = options.employeeId ? `cf-named:${options.employeeId}` : 'cf-named:user-remote';
    let suppressedClientAbortLines = 0;
    let lastClientAbortSummaryAt = Date.now();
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
          .forEach((line: string) => {
            if (name === 'stderr' && isExpectedCloudflareClientAbort(line)) {
              suppressedClientAbortLines += 1;
              const now = Date.now();
              if (now - lastClientAbortSummaryAt >= TRANSIENT_ABORT_LOG_SUMMARY_MS) {
                this.logger.debug(
                  `[${label}] suppressed ${suppressedClientAbortLines} expected client-abort log line(s) in the last ${Math.round(
                    (now - lastClientAbortSummaryAt) / 1000
                  )}s`
                );
                suppressedClientAbortLines = 0;
                lastClientAbortSummaryAt = now;
              }
              return;
            }
            logger(`[${label}:${name}] ${line}`);
          });
      });
    };

    forward(child.stdout, msg => this.logger.log(msg), 'stdout');
    forward(child.stderr, msg => this.logger.warn(msg), 'stderr');

    child.on('exit', (code, signal) => {
      this.logger.warn(
        `connector exited label=${label} pid=${child.pid ?? 'unknown'} code=${code} signal=${signal} uptimeMs=${Date.now() - startedAt}`
      );
    });

    return child;
  }

  public normalizeUrl(rawUrl: string): string {
    return rawUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');
  }

  public getConfiguredTunnelUrl(options: TunnelSpawnOptions): string | null {
    return this.resolveConfiguredHostname(options) || null;
  }

  public isManagedHostname(hostname: string): boolean {
    const normalizedHostname = this.normalizeConfiguredHostname(hostname);
    const template = process.env.AGLIT_DEVICE_API_ORIGIN?.trim() || '';
    const token = '{deviceId}';
    if (template.includes(token)) {
      const sample = this.hostnameFromDeviceApiOrigin('deviceid');
      const marker = sample.indexOf('deviceid');
      if (marker >= 0) {
        const prefix = sample.slice(0, marker);
        const suffix = sample.slice(marker + 'deviceid'.length);
        if (normalizedHostname.startsWith(prefix) && normalizedHostname.endsWith(suffix)) {
          const deviceId = normalizedHostname.slice(
            prefix.length,
            normalizedHostname.length - suffix.length
          );
          return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(deviceId);
        }
      }
      return false;
    }
    const domain = this.resolveDeviceApiDomain().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?-api\\.${domain}$`).test(
      normalizedHostname
    );
  }

  public buildTunnelUrl(domain: string): string {
    // Cloudflare uses the stable subdomain URL
    return `https://${domain}`;
  }

  public buildPublicChatUrl(_tunnelUrl: string, _employeeId: string, domain?: string): string {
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

    if (typeof options.localPort === 'number' && Number.isFinite(options.localPort)) {
      return options.localPort;
    }

    // For user remote access, point directly to the Remote Access Server
    if (options.metadata?.purpose === 'user-remote-access') {
      const serverPort = parsePort(process.env.REMOTE_ACCESS_SERVER_PORT);
      if (serverPort) {
        return serverPort;
      }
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
      return trimmed
        .replace(/^https?:\/\//, '')
        .replace(/\/.*$/, '')
        .toLowerCase();
    }
  }

  private resolveConfiguredHostname(options: Pick<TunnelSpawnOptions, 'metadata'>): string {
    const deviceId = this.resolveManagedDeviceId(options);
    if (!deviceId) {
      return '';
    }

    const fromEnv = this.hostnameFromDeviceApiOrigin(deviceId);
    if (fromEnv) {
      return fromEnv;
    }

    const domain = this.resolveDeviceApiDomain();
    return `${deviceId}-api.${domain}`;
  }

  private hostnameFromDeviceApiOrigin(deviceId: string): string {
    const template = process.env.AGLIT_DEVICE_API_ORIGIN?.trim() || '';
    const token = '{deviceId}';
    if (!template.includes(token)) {
      return '';
    }
    try {
      return new URL(template.split(token).join(deviceId)).hostname.toLowerCase();
    } catch {
      return '';
    }
  }

  private resolveTunnelToken(options?: Pick<TunnelSpawnOptions, 'metadata'>): string {
    const metadataToken =
      'metadata' in (options ?? {}) && typeof options?.metadata?.cloudflareTunnelToken === 'string'
        ? options.metadata.cloudflareTunnelToken.trim()
        : '';
    return metadataToken || this.tunnelToken;
  }

  private resolveManagedDeviceId(options?: Pick<TunnelSpawnOptions, 'metadata'>): string {
    const metadataDeviceId =
      'metadata' in (options ?? {}) && typeof options?.metadata?.deviceId === 'string'
        ? options.metadata.deviceId.trim()
        : '';
    const rawDeviceId =
      metadataDeviceId ||
      process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
      process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
      '';
    const deviceId = rawDeviceId.toLowerCase();
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(deviceId)) {
      return '';
    }
    return deviceId;
  }

  private resolveDeviceApiDomain(): string {
    const rawDomain =
      process.env.AGLIT_MANAGED_CLOUDFLARE_TUNNEL_DOMAIN?.trim() ||
      process.env.AGLIT_REMOTE_ACCESS_DEVICE_API_DOMAIN?.trim() ||
      'aglit.ai';
    return this.normalizeConfiguredHostname(rawDomain) || 'aglit.ai';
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
      this.execVersion(candidate);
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
