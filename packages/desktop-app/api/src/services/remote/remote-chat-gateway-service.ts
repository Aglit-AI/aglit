import { ChildProcess, execSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { inject, singleton } from 'tsyringe';

import { FileStorageManager } from '../core/file-storage-manager';
import { PathManager } from '../../utils/path-manager';

const DEFAULT_BASE_PORT = 49119;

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
        console.log(`🔪 [RemoteChatGateway] Killed stale process ${pid} on port ${port}`);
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
const FALLBACK_PORT_OFFSET = 1061; // avoid clashes with REMOTE_ACCESS_* offsets

@singleton()
export class RemoteChatGatewayService {
  private readonly publicPort: number;
  private readonly targetPort: number;
  private readonly pidFilePath: string;
  private readonly pidMetaPath: string;
  private proxyEntryPath: string | null = null;
  private managedProcess: ChildProcess | null = null;
  private adoptedPid: number | null = null;
  private ensurePromise: Promise<void> | null = null;

  constructor(@inject('StorageManager') private readonly storageManager: FileStorageManager) {
    const defaultTarget = parseInt(process.env.REMOTE_CHAT_PORT || String(DEFAULT_BASE_PORT), 10);
    const targetOverride = Number.parseInt(process.env.REMOTE_CHAT_GATEWAY_TARGET_PORT || '', 10);
    this.targetPort = Number.isFinite(targetOverride) ? targetOverride : defaultTarget;

    const configuredPublicPort = Number.parseInt(process.env.REMOTE_CHAT_GATEWAY_PORT || '', 10);
    this.publicPort = Number.isFinite(configuredPublicPort)
      ? configuredPublicPort
      : this.targetPort + FALLBACK_PORT_OFFSET;

    process.env.REMOTE_CHAT_GATEWAY_PORT = String(this.publicPort);

    const pidDir = this.storageManager.getFullFilePath(['remote-access'], {
      ensureDirectory: true,
    });
    this.pidFilePath = path.join(pidDir, 'remote-chat-gateway.pid');
    this.pidMetaPath = path.join(pidDir, 'remote-chat-gateway.meta.json');
    this.proxyEntryPath = this.resolveProxyEntryPath();
  }

  getGatewayPort(): number {
    return this.publicPort;
  }

  // Backwards compatibility for older callers (to be removed once unused)
  getProxyPort(): number {
    return this.publicPort;
  }

  async ensureProxyRunning(): Promise<void> {
    if (this.publicPort === this.targetPort) {
      return;
    }

    if (this.ensurePromise) {
      return this.ensurePromise;
    }

    this.ensurePromise = this.doEnsureProxy().finally(() => {
      this.ensurePromise = null;
    });

    return this.ensurePromise;
  }

  async shutdownProxy(): Promise<void> {
    const pid = this.managedProcess?.pid ?? this.adoptedPid;
    if (!pid) {
      return;
    }

    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      /* ignore */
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
      await fs.promises.rm(this.pidMetaPath, { force: true });
    } catch {
      /* ignore */
    }
  }

  private async doEnsureProxy(): Promise<void> {
    if (!this.proxyEntryPath) {
      console.warn('⚠️ [RemoteChatGateway] Proxy helper unavailable; remote chat proxy disabled.');
      return;
    }

    if (await this.adoptExistingProxy()) {
      return;
    }

    await this.spawnProxyProcess();
  }

  private async adoptExistingProxy(): Promise<boolean> {
    try {
      if (!fs.existsSync(this.pidFilePath)) {
        return false;
      }
      const raw = await fs.promises.readFile(this.pidFilePath, 'utf-8');
      const pid = Number.parseInt(raw, 10);
      if (!pid || Number.isNaN(pid)) {
        return false;
      }
      process.kill(pid, 0);
      // Check if port configuration has changed - if so, we need to restart the proxy
      if (await this.isProxyConfigMismatch()) {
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
      await this.recordProxyMetadata(pid);
      console.log(
        `♻️  [RemoteChatGateway] Reusing existing proxy (PID ${pid}) on port ${this.publicPort}`
      );
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ESRCH') {
        await fs.promises.rm(this.pidFilePath, { force: true });
        await fs.promises.rm(this.pidMetaPath, { force: true }).catch(() => undefined);
      }
      return false;
    }
  }

  private async isProxyConfigMismatch(): Promise<boolean> {
    try {
      if (!fs.existsSync(this.pidMetaPath)) {
        // No metadata file means this is an old proxy, better restart to be safe
        return true;
      }
      const raw = await fs.promises.readFile(this.pidMetaPath, 'utf-8');
      const metadata = JSON.parse(raw) as {
        targetPort?: number;
        publicPort?: number;
        helperPath?: string;
      };
      // Check if target port changed - this is critical for proper forwarding
      if (metadata.targetPort !== undefined && metadata.targetPort !== this.targetPort) {
        console.log(
          `🔄 [RemoteChatGateway] Target port mismatch: proxy was configured for ${metadata.targetPort}, but current config expects ${this.targetPort}`
        );
        return true;
      }
      // Check if public port changed
      if (metadata.publicPort !== undefined && metadata.publicPort !== this.publicPort) {
        console.log(
          `🔄 [RemoteChatGateway] Public port mismatch: proxy was configured for ${metadata.publicPort}, but current config expects ${this.publicPort}`
        );
        return true;
      }
      // Check if the helper script changed
      if (metadata.helperPath !== undefined && metadata.helperPath !== this.proxyEntryPath) {
        return true;
      }
      return false;
    } catch {
      return true;
    }
  }

  private async recordProxyMetadata(pid: number | null): Promise<void> {
    if (!pid) {
      await fs.promises.rm(this.pidFilePath, { force: true }).catch(() => undefined);
      await fs.promises.rm(this.pidMetaPath, { force: true }).catch(() => undefined);
      return;
    }
    await fs.promises.writeFile(this.pidFilePath, String(pid), 'utf-8');
    const meta = {
      pid,
      helperPath: this.proxyEntryPath,
      targetPort: this.targetPort,
      publicPort: this.publicPort,
      updatedAt: Date.now(),
    };
    await fs.promises.writeFile(this.pidMetaPath, JSON.stringify(meta), 'utf-8');
  }

  private async spawnProxyProcess(): Promise<void> {
    if (!this.proxyEntryPath) {
      return;
    }

    // Kill any stale process that might be holding the port from a previous crashed session
    if (killProcessOnPort(this.publicPort)) {
      // Give the OS a moment to release the port after killing the process
      await new Promise(resolve => setTimeout(resolve, 500));
    }

    console.log(
      `🚀 [RemoteChatGateway] Starting proxy on port ${this.publicPort} (target ${this.targetPort})`
    );

    let nodeExecutable: string;
    try {
      nodeExecutable = PathManager.getNodeExecutablePath();
    } catch (error) {
      console.error(
        '❌ [RemoteChatGateway] Failed to resolve Node runtime for proxy:',
        error instanceof Error ? error.message : error
      );
      return;
    }

    const childEnv = {
      ...process.env,
      REMOTE_TUNNEL_PUBLIC_PORT: String(this.publicPort),
      REMOTE_TUNNEL_TARGET_PORT: String(this.targetPort),
      REMOTE_TUNNEL_NAME: 'remote-chat-gateway',
    };

    const child = spawn(nodeExecutable, [this.proxyEntryPath], {
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });

    child.unref();
    this.managedProcess = child;
    this.attachProxyLogging(child, childEnv.REMOTE_TUNNEL_NAME || 'remote-chat-gateway');

    child.on('exit', (code, signal) => {
      console.warn(`🛑 [RemoteChatGateway] Proxy exited (code=${code}, signal=${signal})`);
      this.managedProcess = null;
      this.adoptedPid = null;
      void fs.promises.rm(this.pidFilePath, { force: true }).catch(() => undefined);
      void fs.promises.rm(this.pidMetaPath, { force: true }).catch(() => undefined);
      if (code !== 0) {
        setTimeout(() => {
          void this.ensureProxyRunning().catch(error => {
            console.error('❌ [RemoteChatGateway] Failed to restart proxy:', error);
          });
        }, 2000);
      }
    });

    await this.recordProxyMetadata(child.pid ?? null);
  }

  private resolveProxyEntryPath(): string | null {
    try {
      return PathManager.getRemoteTunnelProxyPath();
    } catch (error) {
      console.warn(
        `⚠️ [RemoteChatGateway] ${error instanceof Error ? error.message : 'Proxy helper missing'}`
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
}
