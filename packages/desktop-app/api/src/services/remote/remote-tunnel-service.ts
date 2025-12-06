import { ChildProcess, execSync, spawn } from 'child_process';
import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import { inject, singleton } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';
import { PathManager } from '../../utils/path-manager';

/**
 * Find and kill any process using a specific port.
 * Returns true if a process was killed, false otherwise.
 */
function killProcessOnPort(port: number): boolean {
  try {
    // Use lsof to find process using the port
    const output = execSync(`lsof -ti :${port}`, {
      encoding: 'utf-8',
      timeout: 5000,
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();

    if (!output) {
      return false;
    }

    // May have multiple PIDs (one per line)
    const pids = output
      .split('\n')
      .map(p => parseInt(p.trim(), 10))
      .filter(p => !isNaN(p));

    for (const pid of pids) {
      try {
        process.kill(pid, 'SIGTERM');
        console.log(`🔪 [RemoteTunnelService] Killed stale process ${pid} on port ${port}`);
      } catch {
        // Process may have already exited
      }
    }

    return pids.length > 0;
  } catch {
    // lsof returns non-zero if no process found, which is fine
    return false;
  }
}

@singleton()
export class RemoteTunnelService {
  private readonly publicPort: number;
  private readonly backendPort: number;
  private readonly pidFilePath: string;
  private readonly pidMetaPath: string;
  private ensurePromise: Promise<void> | null = null;
  private managedProcess: ChildProcess | null = null;
  private adoptedPid: number | null = null;
  private proxyEntryPath: string | null = null;

  constructor(@inject('StorageManager') private readonly storageManager: FileStorageManager) {
    this.publicPort = parseInt(process.env.REMOTE_ACCESS_GATEWAY_PORT || '49118', 10);

    const configuredBackend = Number.parseInt(process.env.REMOTE_ACCESS_BACKEND_PORT || '', 10);
    // Default backend port stays stable so dev/prod can diverge via env files without extra fallbacks
    this.backendPort = Number.isFinite(configuredBackend) ? configuredBackend : 51118;

    process.env.REMOTE_ACCESS_BACKEND_PORT = String(this.backendPort);
    process.env.REMOTE_ACCESS_GATEWAY_PORT = String(this.publicPort);
    // Legacy alias kept for compatibility, but code should read REMOTE_ACCESS_BACKEND_PORT
    process.env.REMOTE_ACCESS_TARGET_PORT = String(this.backendPort);

    const pidDir = this.storageManager.getFullFilePath(['remote-access'], {
      ensureDirectory: true,
    });
    this.pidFilePath = path.join(pidDir, 'remote-tunnel-proxy.pid');
    this.pidMetaPath = path.join(pidDir, 'remote-tunnel-proxy.meta.json');

    try {
      if (fs.existsSync(this.pidFilePath) && fs.lstatSync(this.pidFilePath).isDirectory()) {
        fs.rmSync(this.pidFilePath, { recursive: true, force: true });
      }
    } catch (error) {
      console.warn(
        `⚠️ [RemoteTunnelService] Failed to clean existing PID path: ${
          error instanceof Error ? error.message : error
        }`
      );
    }
    this.proxyEntryPath = this.resolveProxyEntryPath();
  }

  public getGatewayPort(): number {
    return this.publicPort;
  }

  public getBackendPort(): number {
    return this.backendPort;
  }

  public async ensureGatewayProxyRunning(): Promise<void> {
    if (this.publicPort === this.backendPort) {
      return; // No proxying required
    }

    if (this.ensurePromise) {
      return this.ensurePromise;
    }

    this.ensurePromise = this.doEnsureProxy().finally(() => {
      this.ensurePromise = null;
    });

    return this.ensurePromise;
  }

  public async shutdownGatewayProxy(): Promise<void> {
    const pid = this.managedProcess?.pid ?? this.adoptedPid;
    if (!pid) {
      return;
    }

    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      /* already dead */
    }

    if (this.managedProcess) {
      await new Promise(resolve => {
        this.managedProcess?.once('exit', () => resolve(null));
        setTimeout(() => resolve(null), 2000);
      });
    }

    this.managedProcess = null;
    this.adoptedPid = null;

    try {
      await fs.promises.rm(this.pidFilePath, { force: true });
    } catch {
      /* ignore */
    }
  }

  private async doEnsureProxy(): Promise<void> {
    if (await this.adoptExistingProxy()) {
      return;
    }

    await this.spawnProxyProcess();
  }

  private async adoptExistingProxy(): Promise<boolean> {
    try {
      if (!fs.existsSync(this.pidFilePath)) {
        return this.adoptGatewayFromHealthCheck();
      }
      const raw = await fs.promises.readFile(this.pidFilePath, 'utf-8');
      const pid = Number.parseInt(raw, 10);
      if (!pid || Number.isNaN(pid)) {
        return this.adoptGatewayFromHealthCheck();
      }
      process.kill(pid, 0);
      if (await this.isHelperVersionMismatch()) {
        try {
          process.kill(pid, 'SIGTERM');
        } catch {
          /* ignore */
        }
        await fs.promises.rm(this.pidFilePath, { force: true }).catch(() => undefined);
        await fs.promises.rm(this.pidMetaPath, { force: true }).catch(() => undefined);
        return false;
      }
      this.adoptedPid = pid;
      await this.recordGatewayMetadata(pid);
      console.log(
        `♻️  [RemoteTunnelService] Reusing existing gateway proxy (PID ${pid}) on port ${this.publicPort}`
      );
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ESRCH') {
        await fs.promises.rm(this.pidFilePath, { force: true });
        await fs.promises.rm(this.pidMetaPath, { force: true }).catch(() => undefined);
      }
      return this.adoptGatewayFromHealthCheck();
    }
  }

  private async spawnProxyProcess(): Promise<void> {
    if (!this.proxyEntryPath || !fs.existsSync(this.proxyEntryPath)) {
      console.warn(
        '⚠️ [RemoteTunnelService] Proxy entry script not found. Persistent gateway proxy is disabled.'
      );
      return;
    }

    // Kill any stale process that might be holding the port from a previous crashed session
    if (killProcessOnPort(this.publicPort)) {
      // Give the OS a moment to release the port after killing the process
      await new Promise(resolve => setTimeout(resolve, 500));
    }

    console.log(
      `🚀 [RemoteTunnelService] Starting gateway proxy on port ${this.publicPort} (target ${this.backendPort})`
    );

    let nodeExecutable: string;
    try {
      nodeExecutable = PathManager.getNodeExecutablePath();
    } catch (error) {
      console.error(
        '❌ [RemoteTunnelService] Failed to resolve Node runtime for proxy:',
        error instanceof Error ? error.message : error
      );
      return;
    }

    const childEnv = {
      ...process.env,
      REMOTE_TUNNEL_PUBLIC_PORT: String(this.publicPort),
      REMOTE_TUNNEL_TARGET_PORT: String(this.backendPort),
      REMOTE_TUNNEL_TARGET_HOST: 'localhost',
      REMOTE_ACCESS_DESKTOP_PORT: String(this.backendPort),
      REMOTE_ACCESS_DESKTOP_ORIGIN:
        process.env.REMOTE_ACCESS_DESKTOP_ORIGIN || `http://localhost:${this.backendPort}`,
      REMOTE_TUNNEL_NAME: 'remote-access-gateway',
    };

    const child = spawn(nodeExecutable, [this.proxyEntryPath], {
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });

    child.unref();
    this.managedProcess = child;
    this.attachProxyLogging(child, childEnv.REMOTE_TUNNEL_NAME || 'remote-tunnel-proxy');

    child.on('exit', (code, signal) => {
      console.warn(
        `🛑 [RemoteTunnelService] Gateway proxy exited (code=${code}, signal=${signal})`
      );
      this.managedProcess = null;
      this.adoptedPid = null;
      void fs.promises.rm(this.pidFilePath, { force: true }).catch(() => undefined);
      void fs.promises.rm(this.pidMetaPath, { force: true }).catch(() => undefined);
      if (code !== 0) {
        setTimeout(() => {
          void this.ensureGatewayProxyRunning().catch(error => {
            console.error('❌ [RemoteTunnelService] Failed to restart gateway proxy:', error);
          });
        }, 2000);
      }
    });

    await this.recordGatewayMetadata(child.pid ?? null);
  }

  private resolveProxyEntryPath(): string | null {
    try {
      return PathManager.getRemoteAccessGatewayPath();
    } catch (error) {
      console.warn(
        `⚠️ [RemoteTunnelService] ${
          error instanceof Error ? error.message : 'Remote tunnel proxy helper missing'
        }`
      );
      return null;
    }
  }

  private attachProxyLogging(child: ChildProcess, label: string): void {
    const formatLine = (line: string): string => {
      const trimmed = line.trim();
      if (!trimmed) {
        return '';
      }
      return trimmed.startsWith('[') ? trimmed : `[${label}] ${trimmed}`;
    };

    const safeLog = (logger: (message?: any, ...optionalParams: any[]) => void, ...args: any[]) => {
      try {
        logger(...args);
      } catch {
        // Ignore EPIPE errors during shutdown
      }
    };

    const forward = (
      chunk: Buffer | string,
      logger: (message?: any, ...optionalParams: any[]) => void
    ) => {
      const text = chunk.toString();
      for (const rawLine of text.split(/\r?\n/)) {
        const line = formatLine(rawLine);
        if (line) {
          safeLog(logger, line);
        }
      }
    };

    if (child.stdout) {
      child.stdout.setEncoding('utf-8');
      child.stdout.on('data', data => forward(data, console.log));
      child.stdout.on('error', () => {
        // Ignore stream errors during shutdown
      });
    }

    if (child.stderr) {
      child.stderr.setEncoding('utf-8');
      child.stderr.on('data', data => forward(data, console.warn));
      child.stderr.on('error', () => {
        // Ignore stream errors during shutdown
      });
    }
  }

  private async isHelperVersionMismatch(): Promise<boolean> {
    try {
      if (!this.proxyEntryPath || !fs.existsSync(this.pidMetaPath)) {
        return true;
      }
      const raw = await fs.promises.readFile(this.pidMetaPath, 'utf-8');
      const metadata = JSON.parse(raw) as {
        helperPath?: string;
        targetPort?: number;
        publicPort?: number;
      };
      // Check if the proxy helper script changed
      if (metadata.helperPath !== this.proxyEntryPath) {
        return true;
      }
      // Check if the target port changed - this is critical for recovery after restart
      // The proxy was spawned with a specific target port, and if the new instance expects
      // a different target port, we must restart the proxy to forward to the correct port
      if (metadata.targetPort !== undefined && metadata.targetPort !== this.backendPort) {
        console.log(
          `🔄 [RemoteTunnelService] Target port mismatch: proxy was configured for ${metadata.targetPort}, but current config expects ${this.backendPort}`
        );
        return true;
      }
      // Check if the public port changed
      if (metadata.publicPort !== undefined && metadata.publicPort !== this.publicPort) {
        console.log(
          `🔄 [RemoteTunnelService] Public port mismatch: proxy was configured for ${metadata.publicPort}, but current config expects ${this.publicPort}`
        );
        return true;
      }
      return false;
    } catch {
      return true;
    }
  }

  private async adoptGatewayFromHealthCheck(): Promise<boolean> {
    const info = await this.fetchGatewayHealth();
    if (!info) {
      return false;
    }

    this.adoptedPid = info.pid ?? null;
    await this.recordGatewayMetadata(info.pid ?? null);

    if (info.pid) {
      console.log(
        `♻️  [RemoteTunnelService] Reusing existing gateway proxy (PID ${info.pid}) on port ${this.publicPort}`
      );
    } else {
      console.warn(
        `♻️  [RemoteTunnelService] Gateway proxy active on port ${this.publicPort}, but PID was unavailable`
      );
    }

    return true;
  }

  private async fetchGatewayHealth(): Promise<{ pid: number | null } | null> {
    return new Promise(resolve => {
      const request = http.request(
        {
          host: '127.0.0.1',
          port: this.publicPort,
          path: '/health',
          timeout: 500,
          method: 'GET',
        },
        response => {
          if (!response || response.statusCode === undefined || response.statusCode >= 400) {
            response.resume();
            resolve(null);
            return;
          }
          const chunks: Buffer[] = [];
          response.on('data', chunk => {
            chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
          });
          response.on('end', () => {
            try {
              const payloadRaw = Buffer.concat(chunks).toString('utf-8');
              const payload = payloadRaw ? JSON.parse(payloadRaw) : null;
              if (!payload || payload.server !== 'remote-access-gateway') {
                resolve(null);
                return;
              }
              const pidValue = Number.parseInt(String(payload.pid ?? ''), 10);
              const pid = Number.isFinite(pidValue) ? pidValue : null;
              resolve({ pid });
            } catch {
              resolve(null);
            }
          });
        }
      );
      request.on('timeout', () => {
        request.destroy();
        resolve(null);
      });
      request.on('error', () => resolve(null));
      request.end();
    });
  }

  private async recordGatewayMetadata(pid: number | null): Promise<void> {
    if (!pid) {
      await fs.promises.rm(this.pidFilePath, { force: true }).catch(() => undefined);
      await fs.promises.rm(this.pidMetaPath, { force: true }).catch(() => undefined);
      return;
    }

    await fs.promises.writeFile(this.pidFilePath, String(pid), 'utf-8');
    const meta = {
      pid,
      helperPath: this.proxyEntryPath,
      targetPort: this.backendPort,
      publicPort: this.publicPort,
      updatedAt: Date.now(),
    };
    await fs.promises.writeFile(this.pidMetaPath, JSON.stringify(meta), 'utf-8');
  }
}
