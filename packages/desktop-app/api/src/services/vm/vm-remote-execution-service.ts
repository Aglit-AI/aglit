import { injectable } from 'tsyringe';
import * as os from 'os';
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

    const { openTerminalWindow } = await import('../../routers/terminal-profile-router');
    await openTerminalWindow(home, command);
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

  async deactivate(): Promise<void> {
    await this.tunnelManager.stopTunnel();

    const config = await this.getConfig();
    await this.persistConfig({
      ...config,
      localForwardPort: undefined,
      workerMode: true,
    });
  }
}
