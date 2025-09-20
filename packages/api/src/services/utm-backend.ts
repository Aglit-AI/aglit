import { execAsync } from './utils/exec-async';
import * as fs from 'fs';
import * as path from 'path';
import { VBoxVM, VMProfile, VMInstance, VMStatus, VBoxCommandResult, VBoxSnapshot } from '@aglit-ai/types';

/**
 * UTM Backend Service
 * Provides VirtualBox-compatible interface using UTM under the hood
 */
export class UTMBackend {
  private utmPath = '/Applications/UTM.app/Contents/MacOS/utmctl';
  private utmDataDir = path.join(process.env.HOME || '', 'Library/Containers/com.utmapp.UTM/Data/Documents');

  /**
   * Check if UTM is available on the system
   */
  async isUTMAvailable(): Promise<boolean> {
    try {
      // Check if UTM CLI is available
      const result = await execAsync(`"${this.utmPath}" list`);
      return result.stderr === '';
    } catch (error) {
      return false;
    }
  }

  /**
   * Execute UTM CLI command
   */
  private async execUTMCommand(command: string): Promise<VBoxCommandResult> {
    try {
      const fullCommand = `"${this.utmPath}" ${command}`;
      console.log(`[UTM] Executing: ${fullCommand}`);

      const { stdout, stderr } = await execAsync(fullCommand);
      return {
        success: true,
        output: stdout,
        error: stderr || undefined
      };
    } catch (error: any) {
      console.error(`[UTM] Command failed: ${error.message}`);
      return {
        success: false,
        output: '',
        error: error.message
      };
    }
  }

  /**
   * Execute AppleScript command for more advanced operations
   */
  private async execAppleScript(script: string): Promise<VBoxCommandResult> {
    try {
      const command = `osascript -e '${script.replace(/'/g, "\\'")}'`;
      console.log(`[UTM] Executing AppleScript: ${script.substring(0, 100)}...`);

      const { stdout, stderr } = await execAsync(command);
      return {
        success: true,
        output: stdout,
        error: stderr || undefined
      };
    } catch (error: any) {
      console.error(`[UTM] AppleScript failed: ${error.message}`);
      return {
        success: false,
        output: '',
        error: error.message
      };
    }
  }

  /**
   * List all VMs (equivalent to VBoxManage list vms)
   */
  async listVMs(running: boolean = false): Promise<VMInstance[]> {
    const result = await this.execUTMCommand('list');
    if (!result.success) {
      throw new Error(`Failed to list VMs: ${result.error}`);
    }

    const vms: VMInstance[] = [];
    const lines = result.output.split('\n').filter(line => line.trim());

    for (const line of lines) {
      // UTM list output format: "VM Name" (Status)
      const match = line.match(/^"?([^"]+)"?\s*\(([^)]+)\)/);
      if (match) {
        const [, name, status] = match;
        const vmStatus = this.mapUTMStatusToVMStatus(status);

        // Filter by running status if requested
        if (running && vmStatus !== 'running') {
          continue;
        }

        vms.push({
          id: this.generateVMId(name),
          name: name,
          status: vmStatus,
          createdAt: new Date().toISOString(), // UTM CLI doesn't provide creation time
          lastStarted: vmStatus === 'running' ? new Date().toISOString() : undefined
        });
      }
    }

    return vms;
  }

  /**
   * Create a new VM from a profile
   */
  async createVM(profile: VMProfile): Promise<VMInstance> {
    // UTM VM creation via AppleScript
    const vmName = `${profile.name}-${Date.now()}`;

    const createScript = `
      tell application "UTM"
        set newVM to make new virtual machine with properties {
          backend: qemu,
          configuration: {
            name: "${vmName}",
            architecture: "${this.mapOSTypeToArch(profile.ostype)}",
            memory: ${profile.resources.memory},
            cpu: ${profile.resources.cpu}
          }
        }
        return name of newVM
      end tell
    `;

    const result = await this.execAppleScript(createScript);
    if (!result.success) {
      throw new Error(`Failed to create VM: ${result.error}`);
    }

    return {
      id: this.generateVMId(vmName),
      name: vmName,
      status: 'stopped',
      createdAt: new Date().toISOString()
    };
  }

  /**
   * Start a VM
   */
  async startVM(vmId: string, type: string = 'headless'): Promise<void> {
    const vmName = this.getVMNameFromId(vmId);

    const startScript = `
      tell application "UTM"
        set vm to virtual machine named "${vmName}"
        start vm
      end tell
    `;

    const result = await this.execAppleScript(startScript);
    if (!result.success) {
      throw new Error(`Failed to start VM: ${result.error}`);
    }
  }

  /**
   * Stop a VM
   */
  async stopVM(vmId: string, method: string = 'acpipowerbutton'): Promise<void> {
    const vmName = this.getVMNameFromId(vmId);

    const stopScript = `
      tell application "UTM"
        set vm to virtual machine named "${vmName}"
        stop vm
      end tell
    `;

    const result = await this.execAppleScript(stopScript);
    if (!result.success) {
      throw new Error(`Failed to stop VM: ${result.error}`);
    }
  }

  /**
   * Pause a VM
   */
  async pauseVM(vmId: string): Promise<void> {
    const vmName = this.getVMNameFromId(vmId);

    const pauseScript = `
      tell application "UTM"
        set vm to virtual machine named "${vmName}"
        suspend vm
      end tell
    `;

    const result = await this.execAppleScript(pauseScript);
    if (!result.success) {
      throw new Error(`Failed to pause VM: ${result.error}`);
    }
  }

  /**
   * Resume a paused VM
   */
  async resumeVM(vmId: string): Promise<void> {
    const vmName = this.getVMNameFromId(vmId);

    const resumeScript = `
      tell application "UTM"
        set vm to virtual machine named "${vmName}"
        start vm
      end tell
    `;

    const result = await this.execAppleScript(resumeScript);
    if (!result.success) {
      throw new Error(`Failed to resume VM: ${result.error}`);
    }
  }

  /**
   * Delete a VM
   */
  async deleteVM(vmId: string, deleteFiles: boolean = true): Promise<void> {
    const vmName = this.getVMNameFromId(vmId);

    const deleteScript = `
      tell application "UTM"
        delete virtual machine named "${vmName}"
      end tell
    `;

    const result = await this.execAppleScript(deleteScript);
    if (!result.success) {
      throw new Error(`Failed to delete VM: ${result.error}`);
    }
  }

  /**
   * Get VM status
   */
  async getVMStatus(vmId: string): Promise<VMStatus> {
    const vms = await this.listVMs();
    const vm = vms.find(v => v.id === vmId);

    if (!vm) {
      throw new Error(`VM not found: ${vmId}`);
    }

    return vm.status;
  }

  /**
   * Get VM info (equivalent to VBoxManage showvminfo)
   */
  async showVMInfo(vmId: string): Promise<any> {
    const vmName = this.getVMNameFromId(vmId);

    // UTM doesn't have a direct equivalent to showvminfo
    // We'll return basic information from the list command
    const vms = await this.listVMs();
    const vm = vms.find(v => v.id === vmId);

    if (!vm) {
      throw new Error(`VM not found: ${vmId}`);
    }

    return {
      name: vm.name,
      status: vm.status,
      id: vm.id,
      createdAt: vm.createdAt,
      lastStarted: vm.lastStarted
    };
  }

  // Helper methods

  private generateVMId(name: string): string {
    // Generate a consistent ID based on VM name
    return `utm-${name.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
  }

  private getVMNameFromId(vmId: string): string {
    // Extract VM name from ID (this is a simplified approach)
    // In a real implementation, you'd maintain a mapping
    return vmId.replace('utm-', '').replace(/-/g, ' ');
  }

  private mapUTMStatusToVMStatus(utmStatus: string): VMStatus {
    switch (utmStatus.toLowerCase()) {
      case 'started':
      case 'running':
        return 'running';
      case 'stopped':
      case 'shutdown':
        return 'stopped';
      case 'paused':
      case 'suspended':
        return 'paused';
      default:
        return 'stopped';
    }
  }

  private mapOSTypeToArch(ostype: string): string {
    // Map VirtualBox OS types to UTM architectures
    if (ostype.includes('64')) {
      return 'x86_64';
    }
    if (ostype.includes('ARM') || ostype.includes('arm')) {
      return 'aarch64';
    }
    return 'x86_64'; // Default
  }

  // Snapshot operations (UTM has limited snapshot support)
  async listSnapshots(vmId: string): Promise<VBoxSnapshot[]> {
    // UTM doesn't have traditional snapshots like VirtualBox
    // Return empty array for now
    return [];
  }

  async takeSnapshot(vmId: string, name: string, description?: string): Promise<void> {
    throw new Error('Snapshots not supported in UTM backend');
  }

  async restoreSnapshot(vmId: string, snapshotName: string): Promise<void> {
    throw new Error('Snapshots not supported in UTM backend');
  }

  async deleteSnapshot(vmId: string, snapshotName: string): Promise<void> {
    throw new Error('Snapshots not supported in UTM backend');
  }

  // Guest control operations (limited in UTM)
  async executeInGuest(vmId: string, username: string, password: string, command: string, args: string[] = []): Promise<string> {
    throw new Error('Guest control not supported in UTM backend');
  }

  async copyToGuest(vmId: string, username: string, password: string, hostPath: string, guestPath: string): Promise<void> {
    throw new Error('Guest file operations not supported in UTM backend');
  }

  async copyFromGuest(vmId: string, username: string, password: string, guestPath: string, hostPath: string): Promise<void> {
    throw new Error('Guest file operations not supported in UTM backend');
  }

  async deployAgentToVM(agentId: string, vmId: string, username: string, password: string): Promise<void> {
    throw new Error('Agent deployment not supported in UTM backend');
  }
}