import { ChildProcess, spawn } from 'child_process';
import { injectable } from 'tsyringe';
import * as net from 'net';

export interface VmTunnelOptions {
  vmId: string;
  host: string;
  username: string;
  sshPort?: number;
  privateKeyPath?: string;
  remotePort: number;
  localPort?: number;
  strictHostKeyChecking?: boolean;
}

export interface VmTunnelState {
  vmId: string;
  host: string;
  username: string;
  remotePort: number;
  localPort: number;
  process: ChildProcess;
  startedAt: Date;
}

@injectable()
export class VmTunnelManager {
  private activeTunnel: VmTunnelState | null = null;

  async startTunnel(options: VmTunnelOptions): Promise<VmTunnelState> {
    if (this.activeTunnel) {
      if (this.activeTunnel.vmId === options.vmId) {
        return this.activeTunnel;
      }
      await this.stopTunnel();
    }

    const {
      vmId,
      host,
      username,
      remotePort,
      sshPort = 22,
      privateKeyPath,
      strictHostKeyChecking = false,
    } = options;

    const localPort = options.localPort ?? (await this.findAvailablePort());

    const args: string[] = [
      '-NL',
      `${localPort}:127.0.0.1:${remotePort}`,
      `${username}@${host}`,
      '-p',
      String(sshPort),
      '-o',
      'ExitOnForwardFailure=yes',
      '-o',
      'ServerAliveInterval=30',
      '-o',
      'ServerAliveCountMax=3',
    ];

    if (!strictHostKeyChecking) {
      args.push('-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null');
    }

    if (privateKeyPath) {
      args.push('-i', privateKeyPath);
    }

    const child = spawn('ssh', args, {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    await this.waitForTunnelStart(child, vmId, host, localPort, remotePort);

    this.activeTunnel = {
      vmId,
      host,
      username,
      remotePort,
      localPort,
      process: child,
      startedAt: new Date(),
    };

    child.once('exit', () => {
      if (this.activeTunnel?.process === child) {
        this.activeTunnel = null;
      }
    });

    child.once('error', () => {
      if (this.activeTunnel?.process === child) {
        this.activeTunnel = null;
      }
    });

    return this.activeTunnel;
  }

  async stopTunnel(): Promise<void> {
    if (!this.activeTunnel) {
      return;
    }

    const { process } = this.activeTunnel;
    this.activeTunnel = null;

    await new Promise(resolve => {
      process.once('exit', () => resolve(undefined));
      process.once('close', () => resolve(undefined));
      process.kill('SIGTERM');
      setTimeout(() => {
        if (!process.killed) {
          process.kill('SIGKILL');
        }
      }, 2000);
    });
  }

  getActiveTunnel(): VmTunnelState | null {
    return this.activeTunnel;
  }

  private async waitForTunnelStart(
    child: ChildProcess,
    vmId: string,
    host: string,
    localPort: number,
    remotePort: number
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;

      const handleError = (error: Error) => {
        if (settled) return;
        settled = true;
        reject(
          new Error(
            `Failed to start SSH tunnel for ${vmId}@${host}:${remotePort} → localhost:${localPort}: ${error.message}`
          )
        );
      };

      const handleExit = (code: number | null, signal: NodeJS.Signals | null) => {
        if (settled) return;
        settled = true;
        reject(
          new Error(
            `SSH tunnel exited immediately (code=${code ?? 'null'}, signal=${signal ?? 'null'})`
          )
        );
      };

      child.once('error', handleError);
      child.once('exit', handleExit);

      const successTimeout = setTimeout(() => {
        if (settled) {
          return;
        }
        settled = true;
        child.removeListener('error', handleError);
        child.removeListener('exit', handleExit);
        resolve();
      }, 1500);

      child.stderr?.on('data', data => {
        const text = data.toString();
        if (text.toLowerCase().includes('could not resolve hostname')) {
          clearTimeout(successTimeout);
          handleError(new Error(text.trim()));
        }
      });
    });
  }

  private async findAvailablePort(): Promise<number> {
    const startPort = 52000;
    const endPort = 52100;

    for (let port = startPort; port <= endPort; port++) {
      const available = await this.isPortAvailable(port);
      if (available) {
        return port;
      }
    }

    throw new Error('Unable to find available local port for VM tunnel');
  }

  private isPortAvailable(port: number): Promise<boolean> {
    return new Promise(resolve => {
      const server = net.createServer();
      server.once('error', () => {
        resolve(false);
      });
      server.once('listening', () => {
        server.close(() => resolve(true));
      });
      server.listen(port, '127.0.0.1');
    });
  }
}
