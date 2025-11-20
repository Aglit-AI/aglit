import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { inject, singleton } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';

@singleton()
export class RemoteTunnelService {
  private readonly publicPort: number;
  private readonly backendPort: number;
  private readonly pidFilePath: string;
  private ensurePromise: Promise<void> | null = null;
  private managedProcess: ChildProcess | null = null;
  private adoptedPid: number | null = null;
  private proxyEntryPath: string | null = null;

  constructor(@inject('StorageManager') private readonly storageManager: FileStorageManager) {
    this.publicPort = parseInt(process.env.REMOTE_ACCESS_PORT || '49118', 10);

    const fallbackBackendPort = Number.parseInt(
      process.env.REMOTE_ACCESS_BACKEND_PORT || process.env.REMOTE_ACCESS_TARGET_PORT || '',
      10
    );
    const computedBackendPort = Number.isFinite(fallbackBackendPort)
      ? fallbackBackendPort
      : this.publicPort + 2000;
    this.backendPort = computedBackendPort;

    process.env.REMOTE_ACCESS_BACKEND_PORT = String(this.backendPort);
    process.env.REMOTE_ACCESS_TARGET_PORT = String(this.backendPort);

    const pidDir = this.storageManager.getFullFilePath(['remote-access'], {
      ensureDirectory: true,
    });
    this.pidFilePath = path.join(pidDir, 'remote-tunnel-proxy.pid');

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
        return false;
      }
      const raw = await fs.promises.readFile(this.pidFilePath, 'utf-8');
      const pid = Number.parseInt(raw, 10);
      if (!pid || Number.isNaN(pid)) {
        return false;
      }
      process.kill(pid, 0);
      this.adoptedPid = pid;
      console.log(
        `♻️  [RemoteTunnelService] Reusing existing gateway proxy (PID ${pid}) on port ${this.publicPort}`
      );
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ESRCH') {
        await fs.promises.rm(this.pidFilePath, { force: true });
      }
      return false;
    }
  }

  private async spawnProxyProcess(): Promise<void> {
    if (!this.proxyEntryPath || !fs.existsSync(this.proxyEntryPath)) {
      console.warn(
        '⚠️ [RemoteTunnelService] Proxy entry script not found. Persistent gateway proxy is disabled.'
      );
      return;
    }

    console.log(
      `🚀 [RemoteTunnelService] Starting gateway proxy on port ${this.publicPort} (target ${this.backendPort})`
    );

    const childEnv = {
      ...process.env,
      REMOTE_TUNNEL_PUBLIC_PORT: String(this.publicPort),
      REMOTE_TUNNEL_TARGET_PORT: String(this.backendPort),
      REMOTE_TUNNEL_NAME: 'remote-access-gateway',
      ELECTRON_RUN_AS_NODE: '1',
    };

    const child = spawn(process.execPath, [this.proxyEntryPath], {
      env: childEnv,
      stdio: ['ignore', 'ignore', 'inherit'],
      detached: true,
    });

    child.unref();
    this.managedProcess = child;

    child.on('exit', (code, signal) => {
      console.warn(
        `🛑 [RemoteTunnelService] Gateway proxy exited (code=${code}, signal=${signal})`
      );
      this.managedProcess = null;
      this.adoptedPid = null;
      void fs.promises.rm(this.pidFilePath, { force: true }).catch(() => undefined);
      if (code !== 0) {
        setTimeout(() => {
          void this.ensureGatewayProxyRunning().catch(error => {
            console.error('❌ [RemoteTunnelService] Failed to restart gateway proxy:', error);
          });
        }, 2000);
      }
    });

    if (child.pid) {
      await fs.promises.writeFile(this.pidFilePath, String(child.pid), 'utf-8');
    }
  }

  private resolveProxyEntryPath(): string | null {
    const runtimePath = path.join(
      os.homedir(),
      '.aglit-ai',
      'runtime',
      'dist-electron',
      'desktop-app',
      'runtime',
      'remote-tunnel-proxy.js'
    );
    if (fs.existsSync(runtimePath)) {
      return runtimePath;
    }

    const directPath = path.join(__dirname, '..', '..', 'runtime', 'remote-tunnel-proxy.js');
    if (fs.existsSync(directPath)) {
      return directPath;
    }

    const distPath = path.join(
      process.cwd(),
      'packages',
      'desktop-app',
      'dist-electron',
      'runtime',
      'remote-tunnel-proxy.js'
    );
    if (fs.existsSync(distPath)) {
      return distPath;
    }

    return null;
  }
}
