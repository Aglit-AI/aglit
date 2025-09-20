import { injectable } from 'tsyringe';
import { VBoxVM, VMProfile, VMInstance, VMStatus, VBoxCommandResult, VBoxSnapshot } from '@aglit-ai/types';
import { UTMBackend } from './utm-backend';

@injectable()
export class VMService {
  private utmBackend = new UTMBackend();
  private parseVBoxOutput(output: string): Record<string, string> {
    const result: Record<string, string> = {};
    const lines = output.split('\n');

    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed && trimmed.includes('=')) {
        const [key, ...valueParts] = trimmed.split('=');
        const value = valueParts.join('=').replace(/^"(.*)"$/, '$1'); // Remove quotes
        result[key] = value;
      }
    }

    return result;
  }

  private async execVBoxManage(command: string): Promise<VBoxCommandResult> {
    try {
      const { stdout, stderr } = await execAsync(`VBoxManage ${command}`);
      return {
        success: true,
        output: stdout,
        error: stderr || undefined
      };
    } catch (error: any) {
      // Provide more helpful error messages for common issues
      if (error.message?.includes('VBoxManage: command not found') ||
          error.message?.includes('No such file or directory')) {
        return {
          success: false,
          output: '',
          error: 'VirtualBox is not installed or not in PATH. Please install VirtualBox to manage virtual machines.'
        };
      }

      return {
        success: false,
        output: '',
        error: error.message
      };
    }
  }

  private mapProfileToVBoxVM(profile: VMProfile): Partial<VBoxVM> {
    return {
      name: profile.name,
      ostype: profile.ostype,
      memory: profile.resources.memory,
      cpus: profile.resources.cpu,
      vram: profile.resources.vram,
      BootOrder1: profile.boot.order[0],
      acpi: profile.boot.acpi ? 'on' : 'off',
      ioapic: profile.boot.ioapic ? 'on' : 'off',
      pae: profile.boot.pae ? 'on' : 'off',
      nic1: profile.network.type,
      bridgeadapter1: profile.network.bridgeAdapter
    };
  }

  private parseVMInfo(output: string): VBoxVM {
    const parsed = this.parseVBoxOutput(output);

    return {
      name: parsed.name || '',
      UUID: parsed.UUID || '',
      groups: parsed.groups || '/',
      ostype: parsed.ostype || '',
      memory: parseInt(parsed.memory) || 0,
      cpus: parseInt(parsed.cpus) || 1,
      vram: parseInt(parsed.vram) || 0,
      VMState: parsed.VMState as VBoxVM['VMState'] || 'poweroff',
      SessionName: parsed.SessionName || '',
      SessionType: parsed.SessionType || '',
      CfgFile: parsed.CfgFile || '',
      BootOrder1: parsed.boot1 as VBoxVM['BootOrder1'],
      acpi: parsed.acpi as 'on' | 'off',
      ioapic: parsed.ioapic as 'on' | 'off',
      pae: parsed.pae as 'on' | 'off',
      accelerate3d: parsed.accelerate3d as 'on' | 'off',
      nic1: parsed.nic1 as VBoxVM['nic1'],
      bridgeadapter1: parsed.bridgeadapter1
    };
  }

  // VM Lifecycle Management
  async createVM(profile: VMProfile): Promise<VMInstance> {
    console.log(`[VMService] Creating VM from profile: ${profile.name}`);
    return await this.utmBackend.createVM(profile);

    // Apply NAT port forwarding rules if specified
    if (profile.network.natRules && profile.network.type === 'nat') {
      for (const rule of profile.network.natRules) {
        configCommands.push(
          `--natpf1 "${rule.name},${rule.protocol},,${rule.hostPort},,${rule.guestPort}"`
        );
      }
    }

    const modifyResult = await this.execVBoxManage(
      `modifyvm "${profile.name}" ${configCommands.join(' ')}`
    );

    if (!modifyResult.success) {
      // Clean up if configuration failed
      await this.execVBoxManage(`unregistervm "${profile.name}" --delete`);
      throw new Error(`Failed to configure VM: ${modifyResult.error}`);
    }

    // Create and attach disk
    if (profile.resources.disk > 0) {
      await this.createAndAttachDisk(profile.name, profile.resources.disk);
    }

    // Get VM info to return complete instance
    const vmInfo = await this.showVMInfo(profile.name);

    return {
      id: vmInfo.UUID,
      name: vmInfo.name,
      profileId: profile.id,
      status: vmInfo.VMState,
      configFile: vmInfo.CfgFile,
      assignedAgents: [],
      createdAt: new Date().toISOString()
    };
  }

  async startVM(vmId: string, type: 'gui' | 'headless' | 'sdl' = 'headless'): Promise<void> {
    console.log(`[VMService] Starting VM: ${vmId}`);
    return await this.utmBackend.startVM(vmId, type);
  }

  async stopVM(vmId: string, method: 'poweroff' | 'savestate' | 'acpipowerbutton' = 'acpipowerbutton'): Promise<void> {
    console.log(`[VMService] Stopping VM: ${vmId}`);
    return await this.utmBackend.stopVM(vmId, method);
  }

  async pauseVM(vmId: string): Promise<void> {
    console.log(`[VMService] Pausing VM: ${vmId}`);
    return await this.utmBackend.pauseVM(vmId);
  }

  async resumeVM(vmId: string): Promise<void> {
    console.log(`[VMService] Resuming VM: ${vmId}`);
    return await this.utmBackend.resumeVM(vmId);
  }

  async resetVM(vmId: string): Promise<void> {
    console.log(`[VMService] Resetting VM: ${vmId}`);
    // UTM doesn't have direct reset, stop and start instead
    await this.utmBackend.stopVM(vmId);
    await this.utmBackend.startVM(vmId);
  }

  async deleteVM(vmId: string, deleteFiles: boolean = true): Promise<void> {
    console.log(`[VMService] Deleting VM: ${vmId}`);
    return await this.utmBackend.deleteVM(vmId, deleteFiles);
  }

  // VM Information
  async listVMs(running: boolean = false): Promise<VMInstance[]> {
    console.log(`[VMService] Listing VMs (running: ${running})`);
    return await this.utmBackend.listVMs(running);
  }

  async showVMInfo(vmId: string): Promise<any> {
    console.log(`[VMService] Getting VM info: ${vmId}`);
    return await this.utmBackend.showVMInfo(vmId);
  }

  async getVMStatus(vmId: string): Promise<VMStatus> {
    console.log(`[VMService] Getting VM status: ${vmId}`);
    return await this.utmBackend.getVMStatus(vmId);
  }

  // Storage Management
  private async createAndAttachDisk(vmName: string, sizeGB: number): Promise<void> {
    const diskPath = `"${vmName}_disk.vdi"`;
    const sizeMB = sizeGB * 1024;

    // Create disk
    const createDiskResult = await this.execVBoxManage(
      `createmedium disk --filename ${diskPath} --size ${sizeMB} --format VDI`
    );

    if (!createDiskResult.success) {
      throw new Error(`Failed to create disk: ${createDiskResult.error}`);
    }

    // Add SATA controller
    const addControllerResult = await this.execVBoxManage(
      `storagectl "${vmName}" --name "SATA Controller" --add sata --controller IntelAHCI`
    );

    if (!addControllerResult.success) {
      throw new Error(`Failed to add storage controller: ${addControllerResult.error}`);
    }

    // Attach disk
    const attachDiskResult = await this.execVBoxManage(
      `storageattach "${vmName}" --storagectl "SATA Controller" --port 0 --device 0 --type hdd --medium ${diskPath}`
    );

    if (!attachDiskResult.success) {
      throw new Error(`Failed to attach disk: ${attachDiskResult.error}`);
    }
  }

  // Snapshot Management (delegated to UTM backend)
  async takeSnapshot(vmId: string, snapshotName: string, description?: string): Promise<void> {
    console.log(`[VMService] Taking snapshot: ${vmId} -> ${snapshotName}`);
    return await this.utmBackend.takeSnapshot(vmId, snapshotName, description);
  }

  async restoreSnapshot(vmId: string, snapshotName: string): Promise<void> {
    console.log(`[VMService] Restoring snapshot: ${vmId} -> ${snapshotName}`);
    return await this.utmBackend.restoreSnapshot(vmId, snapshotName);
  }

  async deleteSnapshot(vmId: string, snapshotName: string): Promise<void> {
    console.log(`[VMService] Deleting snapshot: ${vmId} -> ${snapshotName}`);
    return await this.utmBackend.deleteSnapshot(vmId, snapshotName);
  }

  async listSnapshots(vmId: string): Promise<VBoxSnapshot[]> {
    console.log(`[VMService] Listing snapshots: ${vmId}`);
    return await this.utmBackend.listSnapshots(vmId);
  }

  // Guest Control (delegated to UTM backend)
  async executeInGuest(
    vmId: string,
    username: string,
    password: string,
    command: string,
    args: string[] = []
  ): Promise<string> {
    console.log(`[VMService] Executing in guest: ${vmId} -> ${command}`);
    return await this.utmBackend.executeInGuest(vmId, username, password, command, args);
  }

  async copyToGuest(
    vmId: string,
    username: string,
    password: string,
    hostPath: string,
    guestPath: string
  ): Promise<void> {
    console.log(`[VMService] Copying to guest: ${vmId} -> ${hostPath} to ${guestPath}`);
    return await this.utmBackend.copyToGuest(vmId, username, password, hostPath, guestPath);
  }

  async copyFromGuest(
    vmId: string,
    username: string,
    password: string,
    guestPath: string,
    hostPath: string
  ): Promise<void> {
    console.log(`[VMService] Copying from guest: ${vmId} -> ${guestPath} to ${hostPath}`);
    return await this.utmBackend.copyFromGuest(vmId, username, password, guestPath, hostPath);
  }

  // Agent Deployment (delegated to UTM backend)
  async deployAgentToVM(agentId: string, vmId: string, username: string, password: string): Promise<void> {
    console.log(`[VMService] Deploying agent to VM: ${agentId} -> ${vmId}`);
    return await this.utmBackend.deployAgentToVM(agentId, vmId, username, password);
  }
}