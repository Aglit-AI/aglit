import { injectable } from 'tsyringe';
import { VBoxVM, VMProfile, VMInstance, VMStatus, VBoxCommandResult, VBoxSnapshot } from '@aglit-ai/types';
import { execAsync } from './utils/exec-async';
import * as fs from 'fs';
import * as path from 'path';

@injectable()
export class VMService {
  private utmPath = '/Applications/UTM.app/Contents/MacOS/utmctl';
  private utmDataDir = path.join(process.env.HOME || '', 'Library/Containers/com.utmapp.UTM/Data/Documents');
  /**
   * Check if UTM is available on the system
   */
  async isUTMAvailable(): Promise<boolean> {
    try {
      const result = await execAsync(`"${this.utmPath}" list`);
      return result.stderr === '';
    } catch (error) {
      return false;
    }
  }

  /**
   * Execute UTM CLI command and ensure GUI stays hidden
   */
  private async execUTMCommand(command: string): Promise<VBoxCommandResult> {
    try {
      const fullCommand = `"${this.utmPath}" ${command}`;
      console.log(`[UTM] Executing: ${fullCommand}`);

      // Execute the command
      const { stdout, stderr } = await execAsync(fullCommand);

      // Hide UTM GUI if it launched
      await this.hideUTMGUI();

      return {
        success: true,
        output: stdout,
        error: stderr || undefined
      };
    } catch (error: any) {
      console.error(`[UTM] Command failed: ${error.message}`);

      // Still try to hide GUI even if command failed
      await this.hideUTMGUI();

      return {
        success: false,
        output: '',
        error: error.message
      };
    }
  }

  /**
   * Hide UTM GUI using AppleScript
   */
  private async hideUTMGUI(): Promise<void> {
    try {
      const hideScript = `
        tell application "System Events"
          if exists (process "UTM") then
            tell process "UTM"
              set visible to false
            end tell
          end if
        end tell
      `;

      await execAsync(`osascript -e '${hideScript.replace(/'/g, "\\'")}'`);
    } catch (error) {
      // Silently ignore errors - GUI hiding is best effort
      console.log('[UTM] Note: Could not hide GUI (this is okay if UTM was not running)');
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
   * Generate a consistent VM ID from name
   */
  private generateVMId(name: string): string {
    return `utm-${name.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
  }

  /**
   * Extract VM name from ID
   */
  private getVMNameFromId(vmId: string): string {
    return vmId.replace('utm-', '').replace(/-/g, ' ');
  }

  /**
   * Map UTM status to VM status
   */
  private mapUTMStatusToVMStatus(utmStatus: string): 'poweroff' | 'running' | 'paused' | 'saved' | 'aborted' {
    switch (utmStatus.toLowerCase()) {
      case 'started':
      case 'running':
        return 'running';
      case 'stopped':
      case 'shutdown':
        return 'poweroff';
      case 'paused':
      case 'suspended':
        return 'paused';
      case 'saved':
        return 'saved';
      case 'aborted':
        return 'aborted';
      default:
        return 'poweroff';
    }
  }

  /**
   * Map VirtualBox OS types to UTM architectures
   */
  private mapOSTypeToArch(ostype: string): string {
    if (ostype.includes('64')) {
      return 'x86_64';
    }
    if (ostype.includes('ARM') || ostype.includes('arm')) {
      return 'aarch64';
    }
    return 'x86_64';
  }


  // VM Lifecycle Management
  async createVM(profile: VMProfile): Promise<VMInstance> {
    console.log(`[VMService] Creating VM from profile: ${profile.name}`);

    const vmName = `${profile.name}-${Date.now()}`;

    const createScript = `
      tell application "UTM"
        set visible to false
        set newVM to make new virtual machine with properties {
          backend: qemu,
          configuration: {
            name: "${vmName}",
            architecture: "${this.mapOSTypeToArch(profile.ostype)}",
            memory: ${profile.resources.memory},
            cpu: ${profile.resources.cpu}
          }
        }
        set vmName to name of newVM
        quit
        return vmName
      end tell
    `;

    const result = await this.execAppleScript(createScript);
    if (!result.success) {
      throw new Error(`Failed to create VM: ${result.error}`);
    }

    return {
      id: this.generateVMId(vmName),
      name: vmName,
      profileId: profile.id,
      status: 'poweroff',
      configFile: '',
      assignedAgents: [],
      createdAt: new Date().toISOString()
    };
  }

  async startVM(vmId: string, type: 'gui' | 'headless' | 'sdl' = 'headless'): Promise<void> {
    console.log(`[VMService] Starting VM: ${vmId} (type: ${type})`);
    const vmName = this.getVMNameFromId(vmId);

    // Use CLI command to start VM without launching GUI
    const result = await this.execUTMCommand(`start "${vmName}"`);
    if (!result.success) {
      throw new Error(`Failed to start VM: ${result.error}`);
    }
  }

  async stopVM(vmId: string, method: 'poweroff' | 'savestate' | 'acpipowerbutton' = 'acpipowerbutton'): Promise<void> {
    console.log(`[VMService] Stopping VM: ${vmId} (method: ${method})`);
    const vmName = this.getVMNameFromId(vmId);

    // Use CLI command to stop VM
    const command = method === 'savestate' ? `suspend "${vmName}"` : `stop "${vmName}"`;
    const result = await this.execUTMCommand(command);
    if (!result.success) {
      throw new Error(`Failed to stop VM: ${result.error}`);
    }
  }

  async pauseVM(vmId: string): Promise<void> {
    console.log(`[VMService] Pausing VM: ${vmId}`);
    const vmName = this.getVMNameFromId(vmId);

    // Use CLI command to suspend VM
    const result = await this.execUTMCommand(`suspend "${vmName}"`);
    if (!result.success) {
      throw new Error(`Failed to pause VM: ${result.error}`);
    }
  }

  async resumeVM(vmId: string): Promise<void> {
    console.log(`[VMService] Resuming VM: ${vmId}`);
    const vmName = this.getVMNameFromId(vmId);

    // Use CLI command to start (resume) VM
    const result = await this.execUTMCommand(`start "${vmName}"`);
    if (!result.success) {
      throw new Error(`Failed to resume VM: ${result.error}`);
    }
  }

  async resetVM(vmId: string): Promise<void> {
    console.log(`[VMService] Resetting VM: ${vmId}`);
    // UTM doesn't have direct reset, stop and start instead
    await this.stopVM(vmId);
    await this.startVM(vmId);
  }

  async deleteVM(vmId: string, deleteFiles: boolean = true): Promise<void> {
    console.log(`[VMService] Deleting VM: ${vmId}`);
    const vmName = this.getVMNameFromId(vmId);

    // Use CLI command to delete VM
    const result = await this.execUTMCommand(`delete "${vmName}"`);
    if (!result.success) {
      throw new Error(`Failed to delete VM: ${result.error}`);
    }
  }

  // VM Information
  async listVMs(running: boolean = false): Promise<VMInstance[]> {
    console.log(`[VMService] Listing VMs (running: ${running})`);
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
          profileId: '',
          status: vmStatus,
          configFile: '',
          assignedAgents: [],
          createdAt: new Date().toISOString(),
          lastStarted: vmStatus === 'running' ? new Date().toISOString() : undefined
        });
      }
    }

    return vms;
  }

  async showVMInfo(vmId: string): Promise<any> {
    console.log(`[VMService] Getting VM info: ${vmId}`);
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

  async getVMStatus(vmId: string): Promise<VMStatus> {
    console.log(`[VMService] Getting VM status: ${vmId}`);
    const vms = await this.listVMs();
    const vm = vms.find(v => v.id === vmId);

    if (!vm) {
      throw new Error(`VM not found: ${vmId}`);
    }

    return {
      status: vm.status,
      cpuUsage: undefined,
      memoryUsage: undefined,
      uptime: undefined
    };
  }


  // Snapshot Management
  async takeSnapshot(vmId: string, snapshotName: string, description?: string): Promise<void> {
    console.log(`[VMService] Taking snapshot: ${vmId} -> ${snapshotName}`);
    throw new Error('Snapshots not supported in UTM backend');
  }

  async restoreSnapshot(vmId: string, snapshotName: string): Promise<void> {
    console.log(`[VMService] Restoring snapshot: ${vmId} -> ${snapshotName}`);
    throw new Error('Snapshots not supported in UTM backend');
  }

  async deleteSnapshot(vmId: string, snapshotName: string): Promise<void> {
    console.log(`[VMService] Deleting snapshot: ${vmId} -> ${snapshotName}`);
    throw new Error('Snapshots not supported in UTM backend');
  }

  async listSnapshots(vmId: string): Promise<VBoxSnapshot[]> {
    console.log(`[VMService] Listing snapshots: ${vmId}`);
    // UTM doesn't have traditional snapshots like VirtualBox
    return [];
  }

  // Guest Control
  async executeInGuest(
    vmId: string,
    username: string,
    password: string,
    command: string,
    args: string[] = []
  ): Promise<string> {
    console.log(`[VMService] Executing in guest: ${vmId} -> ${command}`);
    throw new Error('Guest control not supported in UTM backend');
  }

  async copyToGuest(
    vmId: string,
    username: string,
    password: string,
    hostPath: string,
    guestPath: string
  ): Promise<void> {
    console.log(`[VMService] Copying to guest: ${vmId} -> ${hostPath} to ${guestPath}`);
    throw new Error('Guest file operations not supported in UTM backend');
  }

  async copyFromGuest(
    vmId: string,
    username: string,
    password: string,
    guestPath: string,
    hostPath: string
  ): Promise<void> {
    console.log(`[VMService] Copying from guest: ${vmId} -> ${guestPath} to ${hostPath}`);
    throw new Error('Guest file operations not supported in UTM backend');
  }

  // Agent Deployment
  async deployAgentToVM(agentId: string, vmId: string, username: string, password: string): Promise<void> {
    console.log(`[VMService] Deploying agent to VM: ${agentId} -> ${vmId}`);
    throw new Error('Agent deployment not supported in UTM backend');
  }
}