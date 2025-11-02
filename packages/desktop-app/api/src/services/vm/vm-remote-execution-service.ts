import { injectable } from 'tsyringe';
import * as os from 'os';
import { execSync } from 'child_process';
import { SystemSettingsService, VmExecutionConfig } from '../system-settings-service';
import { VmTunnelManager } from './vm-tunnel-manager';
import { VMService } from '../vm-service';
import { RemoteAccessService } from '../remote/remote-access-service';

export interface UpdateExecutionConfigRequest {
  selectedVmId?: string | null;
  sshHost?: string;
  sshUser?: string;
  sshPort?: number;
  sshPrivateKeyPath?: string;
  remoteApiPort?: number;
  localForwardPort?: number;
  workerMode?: boolean;
}

@injectable()
export class VmRemoteExecutionService {
  constructor(
    private systemSettingsService: SystemSettingsService,
    private tunnelManager: VmTunnelManager,
    private vmService: VMService,
    private remoteAccessService: RemoteAccessService
  ) {}

  async getConfig(): Promise<VmExecutionConfig> {
    const settings = await this.systemSettingsService.getSettings();
    return {
      ...settings.vmExecutionConfig,
    } as VmExecutionConfig;
  }

  async updateConfig(updates: Partial<UpdateExecutionConfigRequest>): Promise<VmExecutionConfig> {
    const current = await this.getConfig();
    const next: VmExecutionConfig = {
      ...current,
      ...updates,
    };

    const sanitized = await this.persistConfig(next);
    return sanitized;
  }

  async persistConfig(config: VmExecutionConfig): Promise<VmExecutionConfig> {
    const updated = await this.systemSettingsService.updateSettings({
      vmExecutionConfig: config,
    });
    const workerMode = updated.vmExecutionConfig?.workerMode !== false;
    await this.remoteAccessService.setWorkerModeEnabled(workerMode).catch(error => {
      console.warn(
        '[VmRemoteExecution] Failed to apply worker mode to remote access service:',
        error instanceof Error ? error.message : error
      );
    });
    return (updated.vmExecutionConfig ?? {}) as VmExecutionConfig;
  }

  async openBootstrapTerminal(): Promise<void> {
    const home = os.homedir();
    const commandParts = [
      'clear',
      'echo "============================================"',
      'echo "   Aglit VM Remote Execution Bootstrap"',
      'echo "============================================"',
      'echo ""',
      'echo "1. Enable Remote Login / SSH access inside the VM."',
      'echo "   macOS: System Settings > General > Sharing > Remote Login"',
      'echo "   Linux: sudo systemctl enable --now ssh"',
      'echo "   Windows: Install and start OpenSSH Server"',
      'echo ""',
      'echo "2. Ensure the VM user has sudo privileges."',
      'echo ""',
      'echo "3. Gather the following details:"',
      'echo "   - VM IP or hostname"',
      'echo "   - SSH username"',
      'echo "   - Path to private key (or configure one now)"',
      'echo ""',
      'echo "4. Return to Aglit and enter these details in the VM settings."',
      'echo ""',
      'echo "Press any key once you are done."',
      'read -n 1 -s',
    ];

    const command = commandParts.join(' && ');

    const { openNativeTerminalWindow } = await import('../../utils/open-native-terminal');
    await openNativeTerminalWindow(home, command);
  }

  async activate(vmId?: string | null): Promise<{
    tunnel: { localPort: number; remotePort: number } | null;
    config: VmExecutionConfig;
  }> {
    const config = await this.getConfig();
    const selectedVmId = vmId ?? config.selectedVmId;

    if (!selectedVmId) {
      throw new Error('No VM selected for remote execution.');
    }

    if (!config.sshHost || !config.sshUser) {
      throw new Error('SSH host and username are required to activate VM remote execution.');
    }

    const remotePort = config.remoteApiPort ?? 49117;

    const tunnel = await this.tunnelManager.startTunnel({
      vmId: selectedVmId,
      host: config.sshHost,
      username: config.sshUser,
      sshPort: config.sshPort ?? 22,
      privateKeyPath: config.sshPrivateKeyPath,
      remotePort,
      localPort: config.localForwardPort,
    });

    const updatedConfig = await this.persistConfig({
      ...config,
      selectedVmId,
      localForwardPort: tunnel.localPort,
      remoteApiPort: remotePort,
      lastActivatedAt: new Date().toISOString(),
      workerMode: false,
    });

    await this.vmService.setupSharedFolder(selectedVmId).catch(error => {
      console.warn('⚠️ [VmRemoteExecution] Failed to ensure shared folder:', error);
    });

    return {
      tunnel: {
        localPort: tunnel.localPort,
        remotePort,
      },
      config: updatedConfig,
    };
  }

  async waitForRemoteAgent(
    localPort: number,
    options?: { attempts?: number; intervalMs?: number; endpoint?: string }
  ): Promise<void> {
    const attempts = Math.max(1, Math.floor(options?.attempts ?? 15));
    const intervalMs = Math.max(250, Math.floor(options?.intervalMs ?? 2000));
    const endpoint = options?.endpoint ?? '/health';
    const targetUrl = new URL(endpoint, `http://127.0.0.1:${localPort}`).toString();

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), Math.min(intervalMs, 5000));
      try {
        const response = await fetch(targetUrl, {
          method: 'GET',
          headers: {
            'x-aglit-vm-probe': '1',
          },
          signal: controller.signal,
        });
        if (response.ok) {
          console.log(
            `[VmRemoteExecution] Remote agent responded on port ${localPort} (attempt ${attempt}/${attempts}).`
          );
          clearTimeout(timeout);
          return;
        }
        console.warn(
          `[VmRemoteExecution] Remote agent returned ${response.status} for ${targetUrl} (attempt ${attempt}/${attempts}).`
        );
      } catch (error: any) {
        const reason = error?.name === 'AbortError' ? 'request timed out' : error?.message || error;
        console.warn(
          `[VmRemoteExecution] Remote agent not ready yet on port ${localPort} (attempt ${attempt}/${attempts}): ${reason}`
        );
      } finally {
        clearTimeout(timeout);
      }

      if (attempt < attempts) {
        await new Promise(resolve => setTimeout(resolve, intervalMs));
      }
    }

    throw new Error(
      `Timed out waiting for the VM agent to respond on localhost:${localPort}. Check that the desktop app launched inside the VM.`
    );
  }

  async deactivate(): Promise<void> {
    await this.tunnelManager.stopTunnel();

    const config = await this.getConfig();
    await this.persistConfig({
      ...config,
      localForwardPort: undefined,
      workerMode: true,
    });
  }

  /**
   * Verify SSH connection and sudo access to the configured VM
   */
  async verifySshConnection(vmId?: string | null): Promise<{
    sshConnected: boolean;
    sudoAccess: boolean;
    error?: string;
  }> {
    const config = await this.getConfig();
    const selectedVmId = vmId ?? config.selectedVmId;

    if (!selectedVmId) {
      return {
        sshConnected: false,
        sudoAccess: false,
        error: 'No VM selected',
      };
    }

    if (!config.sshHost || !config.sshUser) {
      return {
        sshConnected: false,
        sudoAccess: false,
        error: 'SSH host and username are required',
      };
    }

    const sshPort = config.sshPort ?? 22;
    const sshKeyArg = config.sshPrivateKeyPath ? `-i "${config.sshPrivateKeyPath}"` : '';

    try {
      // Test 1: Basic SSH connection with a simple echo command
      const testConnectionCmd = `ssh -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=no ${sshKeyArg} -p ${sshPort} ${config.sshUser}@${config.sshHost} "echo connected" 2>&1`;

      let connectionResult: string;
      try {
        connectionResult = execSync(testConnectionCmd, {
          encoding: 'utf8',
          timeout: 15000,
        }).trim();
      } catch (error: any) {
        console.error('[VmRemoteExecution] SSH connection test failed:', error.message);
        return {
          sshConnected: false,
          sudoAccess: false,
          error:
            'SSH connection failed. Please check your SSH credentials and ensure Remote Login is enabled on the VM.',
        };
      }

      if (!connectionResult.includes('connected')) {
        return {
          sshConnected: false,
          sudoAccess: false,
          error: 'SSH connection established but command execution failed',
        };
      }

      // Test 2: Check sudo access with -n (non-interactive)
      const testSudoCmd = `ssh -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=no ${sshKeyArg} -p ${sshPort} ${config.sshUser}@${config.sshHost} "sudo -n true 2>&1" 2>&1`;

      let sudoResult: string;
      try {
        sudoResult = execSync(testSudoCmd, {
          encoding: 'utf8',
          timeout: 15000,
        }).trim();
      } catch (error: any) {
        // sudo -n will exit with non-zero if password is required
        const output = error.stdout?.toString() || error.stderr?.toString() || error.message;

        if (output.includes('password is required') || output.includes('a password is required')) {
          return {
            sshConnected: true,
            sudoAccess: false,
            error:
              'User has sudo access but requires a password. Please configure passwordless sudo for this user.',
          };
        }

        console.error('[VmRemoteExecution] Sudo test failed:', output);
        return {
          sshConnected: true,
          sudoAccess: false,
          error: 'User does not have sudo access. Please grant sudo privileges to this user.',
        };
      }

      // If we got here, both tests passed
      return {
        sshConnected: true,
        sudoAccess: true,
      };
    } catch (error: any) {
      console.error('[VmRemoteExecution] Verification failed:', error);
      return {
        sshConnected: false,
        sudoAccess: false,
        error: error.message || 'Verification failed',
      };
    }
  }
}
