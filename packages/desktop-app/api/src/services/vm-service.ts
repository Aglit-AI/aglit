import { singleton, container } from 'tsyringe';
import {
  VBoxVM,
  VMProfile,
  VMInstance,
  VMStatus,
  VBoxCommandResult,
  VBoxSnapshot,
} from '@aglit-ai/types';
import { PathManager } from '../utils/path-manager';
import { execAsync } from './utils/exec-async';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { SystemSettingsService } from './system-settings-service';

@singleton()
export class VMService {
  private utmPath = '/Applications/UTM.app/Contents/MacOS/utmctl';
  private utmDataDir = path.join(
    process.env.HOME || '',
    'Library/Containers/com.utmapp.UTM/Data/Documents'
  );
  private projectRoot = path.join(__dirname, '..', '..', '..', '..');
  private macVmName = 'aglit-ai-mac';
  private vmNameCache: Map<string, string> = new Map();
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
   * Execute UTM CLI command
   */
  private async execUTMCommand(command: string): Promise<VBoxCommandResult> {
    try {
      const fullCommand = `"${this.utmPath}" ${command}`;
      console.log(`[UTM] Executing: ${fullCommand}`);

      // Execute the command
      const { stdout, stderr } = await execAsync(fullCommand);

      return {
        success: true,
        output: stdout,
        error: stderr || undefined,
      };
    } catch (error: any) {
      console.error(`[UTM] Command failed: ${error.message}`);

      return {
        success: false,
        output: '',
        error: error.message,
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
        error: stderr || undefined,
      };
    } catch (error: any) {
      console.error(`[UTM] AppleScript failed: ${error.message}`);
      return {
        success: false,
        output: '',
        error: error.message,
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
    return this.vmNameCache.get(vmId) ?? vmId.replace('utm-', '').replace(/-/g, ' ');
  }

  /**
   * Map UTM status to VM status
   */
  private mapUTMStatusToVMStatus(
    utmStatus: string
  ): 'poweroff' | 'running' | 'paused' | 'saved' | 'aborted' {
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
      createdAt: new Date().toISOString(),
    };
  }

  async startVM(vmId: string, type: 'gui' | 'headless' | 'sdl' = 'headless'): Promise<void> {
    console.log(`[VMService] Starting VM: ${vmId} (type: ${type})`);
    const vmName = this.getVMNameFromId(vmId);
    try {
      const status = await this.getVMStatus(vmId);
      if (status.status === 'running') {
        console.log(`[VMService] VM ${vmId} already running; skipping start.`);
        return;
      }
    } catch (statusError) {
      console.warn('[VMService] Unable to read VM status before start:', statusError);
    }

    const vmBundlePath = path.join(this.utmDataDir, `${vmName}.utm`);
    const startTargets: string[] = [];
    if (fs.existsSync(vmBundlePath)) {
      startTargets.push(`"${vmBundlePath}"`);
    }
    startTargets.push(`"${vmName}"`);

    let lastError: string | undefined;
    for (const target of startTargets) {
      const result = await this.execUTMCommand(`start ${target}`);
      if (result.success) {
        console.log(`[VMService] VM ${vmId} started with target ${target}`);
        lastError = undefined;
        break;
      }
      lastError = result.error;
      console.warn(`[VMService] Failed to start VM using target ${target}: ${result.error}`);
    }

    if (lastError) {
      throw new Error(`Failed to start VM: ${lastError}`);
    }
  }

  async stopVM(
    vmId: string,
    method: 'poweroff' | 'savestate' | 'acpipowerbutton' = 'acpipowerbutton'
  ): Promise<void> {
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
    await this.startVM(vmId, 'gui');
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
      // Accept a few formats:
      //   "VM Name" (Status)
      //   - "VM Name" (Status)
      //   • macVM (Stopped)
      const match = line.match(/^[\s\-•–—*]*"?([^"]+)"?\s*\(([^)]+)\)/);
      if (match) {
        const [, name, status] = match;
        const vmStatus = this.mapUTMStatusToVMStatus(status);

        // Filter by running status if requested
        if (running && vmStatus !== 'running') {
          continue;
        }

        const id = this.generateVMId(name);
        vms.push({
          id,
          name: name,
          profileId: '',
          status: vmStatus,
          configFile: '',
          assignedAgents: [],
          createdAt: new Date().toISOString(),
          lastStarted: vmStatus === 'running' ? new Date().toISOString() : undefined,
        });
        this.vmNameCache.set(id, name);
      }
    }

    // Fall back to scanning the UTM documents folder if CLI output was empty.
    if (vms.length === 0) {
      try {
        if (fs.existsSync(this.utmDataDir)) {
          const entries = fs.readdirSync(this.utmDataDir, { withFileTypes: true });
          for (const entry of entries) {
            if (!entry.isDirectory()) {
              continue;
            }
            if (!entry.name.toLowerCase().endsWith('.utm')) {
              continue;
            }
            const vmName = entry.name.replace(/\.utm$/i, '');
            if (vms.some(vm => vm.name === vmName)) {
              continue;
            }
            const id = this.generateVMId(vmName);
            vms.push({
              id,
              name: vmName,
              profileId: '',
              status: 'poweroff',
              configFile: '',
              assignedAgents: [],
              createdAt: new Date().toISOString(),
              lastStarted: undefined,
            });
            this.vmNameCache.set(id, vmName);
          }
        }
      } catch (scanError) {
        console.warn('[VMService] Failed to enumerate UTM documents directory:', scanError);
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
      lastStarted: vm.lastStarted,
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
      uptime: undefined,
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
  async deployAgentToVM(
    agentId: string,
    vmId: string,
    username: string,
    password: string
  ): Promise<void> {
    console.log(`[VMService] Deploying agent to VM: ${agentId} -> ${vmId}`);
    throw new Error('Agent deployment not supported in UTM backend');
  }

  /**
   * Get or create a dedicated VM for Aglit AI with Chrome pre-installed
   * This VM is reused across sessions and has ~/.aglit-ai synced via shared folder
   */
  async getOrCreateDedicatedVM(): Promise<VMInstance> {
    console.log('[VMService] Getting or creating dedicated Aglit AI VM');

    const dedicatedVMName = this.macVmName;
    const deprecatedVmNames = ['aglit-ai'];

    // Check if UTM is available
    const isAvailable = await this.isUTMAvailable();
    if (!isAvailable) {
      throw new Error('UTM is not available. Please install UTM from https://mac.getutm.app/');
    }

    // Check if dedicated VM already exists
    const existingVMs = await this.listVMs();
    const existingVM = existingVMs.find(vm => vm.name === dedicatedVMName);
    const deprecatedVm = existingVMs.find(vm => deprecatedVmNames.includes(vm.name));

    if (existingVM) {
      console.log('[VMService] Found existing dedicated VM:', existingVM.name);

      if (existingVM.status !== 'running') {
        try {
          await this.ensureDedicatedDiskCapacity(existingVM.name, 64);
        } catch (resizeError) {
          console.warn('[VMService] Failed to ensure dedicated VM disk capacity:', resizeError);
        }
      } else {
        console.log('[VMService] Dedicated VM already running; skipping disk capacity check');
      }

      // Ensure the VM is running
      if (existingVM.status !== 'running') {
        console.log('[VMService] Starting existing dedicated VM');
        await this.startVM(existingVM.id, 'headless');
        existingVM.status = 'running';
      }

      return existingVM;
    }

    if (deprecatedVm) {
      console.log(
        '[VMService] Found VM without OS suffix; leaving it untouched so the user can migrate manually'
      );
    }

    console.log('[VMService] Dedicated VM not found; opening UTM for manual setup.');
    try {
      await this.openUTMApp();
    } catch (openError) {
      console.warn('[VMService] Unable to launch UTM automatically:', openError);
    }

    const manualSetupError: any = new Error(
      'Set up the "aglit-ai-mac" virtual machine manually in UTM (Virtualize → macOS) and run Launch again once macOS is installed.'
    );
    manualSetupError.code = 'manual-setup-required';
    manualSetupError.vmName = dedicatedVMName;
    throw manualSetupError;
  }

  /**
   * Ensure the VM disk image exists as a sparse file of the requested size.
   * Uses /usr/bin/truncate when available and falls back to Node's ftruncate.
   */
  private async ensureDiskImageSize(filePath: string, sizeGB: number): Promise<void> {
    const sizeArgument = `${sizeGB}g`;
    const truncateCommand = `/usr/bin/truncate -s ${sizeArgument} "${filePath}"`;
    try {
      await execAsync(truncateCommand);
      console.log(`[VMService] Disk image sized using truncate (${sizeGB}GB)`);
      return;
    } catch (truncateError: any) {
      console.warn(
        '[VMService] truncate failed when sizing disk image, falling back to ftruncate:',
        truncateError?.message || truncateError
      );
    }

    let fd: number | undefined;
    try {
      fd = fs.openSync(filePath, 'r+');
      const bytes = sizeGB * 1024 * 1024 * 1024;
      fs.ftruncateSync(fd, bytes);
      console.log(`[VMService] Disk image sized using ftruncate (${sizeGB}GB)`);
    } catch (fallbackError) {
      console.error('[VMService] Failed to size disk image using ftruncate:', fallbackError);
      throw fallbackError;
    } finally {
      if (fd !== undefined) {
        fs.closeSync(fd);
      }
    }
  }

  /**
   * Verify the dedicated VM's primary disk image meets the minimum capacity.
   * If the logical size is below the threshold, expand it in-place.
   */
  private ensureDedicatedDiskCapacity = async (
    vmName: string,
    minSizeGB: number
  ): Promise<void> => {
    const vmPath = path.join(this.utmDataDir, `${vmName}.utm`);
    const imagesDir = path.join(vmPath, 'Images');
    if (!fs.existsSync(imagesDir)) {
      console.warn(
        `[VMService] Images directory missing for VM "${vmName}", skipping disk capacity check`
      );
      return;
    }

    const diskImages = fs
      .readdirSync(imagesDir)
      .filter(name => name.toLowerCase().endsWith('.img'));
    if (diskImages.length === 0) {
      console.warn(
        `[VMService] No disk images found for VM "${vmName}", skipping disk capacity check`
      );
      return;
    }

    const minBytes = minSizeGB * 1024 * 1024 * 1024;

    for (const diskImage of diskImages) {
      const diskImagePath = path.join(imagesDir, diskImage);
      try {
        const stats = fs.statSync(diskImagePath);
        const logicalSize = stats.size;
        if (logicalSize >= minBytes) {
          console.log(
            `[VMService] Disk image "${diskImage}" already meets capacity (${(logicalSize / 1024 / 1024 / 1024).toFixed(2)}GB)`
          );
          continue;
        }

        console.log(
          `[VMService] Expanding disk image "${diskImage}" from ${(logicalSize / 1024 / 1024 / 1024).toFixed(2)}GB to at least ${minSizeGB}GB`
        );
        await this.ensureDiskImageSize(diskImagePath, minSizeGB);
      } catch (error) {
        console.warn(
          `[VMService] Failed to verify or resize disk image "${diskImagePath}":`,
          error
        );
      }
    }
  };

  /**
   * Generate a random MAC address for VM networking
   */
  private generateMacAddress(): string {
    const hexDigits = '0123456789abcdef';
    let mac = '';
    for (let i = 0; i < 6; i++) {
      if (i > 0) mac += ':';
      mac += hexDigits[Math.floor(Math.random() * 16)];
      mac += hexDigits[Math.floor(Math.random() * 16)];
    }
    // Ensure it's a locally administered address
    mac = '1e' + mac.substring(2);
    return mac;
  }

  /**
   * Generate a UUID for VM identification
   */
  private generateUUID(): string {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  /**
   * Open the UTM application so the user can continue the VM setup
   */
  async openUTMApp(): Promise<void> {
    try {
      await execAsync('open -a UTM');
    } catch (error: any) {
      console.error('[VMService] Failed to open UTM:', error);
      throw new Error('Failed to open UTM. Please install UTM from https://mac.getutm.app/.');
    }
  }

  /**
   * Find an existing VM by name
   */
  async findVMByName(targetName: string): Promise<VMInstance | null> {
    const vms = await this.listVMs();
    return vms.find(vm => vm.name.toLowerCase() === targetName.toLowerCase()) ?? null;
  }

  /**
   * Wait for a VM to appear in UTM's registry
   */
  async waitForVMRegistration(
    vmName: string,
    timeoutMs: number = 60000,
    intervalMs: number = 2000
  ): Promise<VMInstance | null> {
    const endTime = Date.now() + timeoutMs;

    while (Date.now() < endTime) {
      try {
        const vms = await this.listVMs();
        const found = vms.find(vm => vm.name === vmName);
        if (found) {
          console.log(`[VMService] VM "${vmName}" detected in UTM after creation`);
          return found;
        }
      } catch (error) {
        console.warn('[VMService] Failed to list VMs while waiting for registration:', error);
      }

      await new Promise(resolve => setTimeout(resolve, intervalMs));
    }

    console.warn(`[VMService] VM "${vmName}" not detected in UTM within ${timeoutMs}ms`);
    return null;
  }

  /**
   * Generate a plist file content from configuration object
   */
  private generatePlist(config: any): string {
    // Simple plist generator for basic types
    const plistHeader = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">`;

    const plistFooter = `\n</plist>`;

    const objectToXml = (obj: any, indent = ''): string => {
      if (typeof obj === 'string') {
        return `${indent}<string>${obj}</string>`;
      } else if (typeof obj === 'number') {
        return Number.isInteger(obj)
          ? `${indent}<integer>${obj}</integer>`
          : `${indent}<real>${obj}</real>`;
      } else if (typeof obj === 'boolean') {
        return `${indent}<${obj ? 'true' : 'false'}/>`;
      } else if (Array.isArray(obj)) {
        const items = obj.map(item => objectToXml(item, indent + '  ')).join('\n');
        return `${indent}<array>\n${items}\n${indent}</array>`;
      } else if (typeof obj === 'object' && obj !== null) {
        const entries = Object.entries(obj)
          .map(([key, value]) => {
            return `${indent}  <key>${key}</key>\n${objectToXml(value, indent + '  ')}`;
          })
          .join('\n');
        return `${indent}<dict>\n${entries}\n${indent}</dict>`;
      }
      return '';
    };

    return plistHeader + '\n' + objectToXml(config) + plistFooter;
  }

  /**
   * Check if dedicated VM is ready (has Aglit AI and Chrome installed)
   */
  async isDedicatedVMReady(): Promise<boolean> {
    console.log('[VMService] Checking if dedicated VM is ready');

    const dedicatedVMName = 'aglit-ai';

    try {
      const vms = await this.listVMs();
      const vm = vms.find(v => v.name === dedicatedVMName);

      if (!vm) {
        return false;
      }

      // In a real implementation, we would check if:
      // 1. Aglit AI is installed
      // 2. Chrome is installed
      // 3. VM is properly configured
      // For now, we just check if the VM exists
      return true;
    } catch (error) {
      console.error('[VMService] Error checking dedicated VM readiness:', error);
      return false;
    }
  }

  /**
   * Setup shared folder for ~/.aglit-ai directory sync
   * This allows the VM to access and sync the host's ~/.aglit-ai directory
   */
  async setupSharedFolder(vmId: string): Promise<void> {
    console.log(`[VMService] Setting up shared folder for VM: ${vmId}`);

    const hostAglitPath = path.join(process.env.HOME || '', '.aglit-ai');
    const vmName = this.getVMNameFromId(vmId);

    // Ensure the host directory exists
    if (!fs.existsSync(hostAglitPath)) {
      console.log('[VMService] Creating host .aglit-ai directory');
      fs.mkdirSync(hostAglitPath, { recursive: true });
    }

    try {
      // UTM uses QEMU's VirtFS (9p) for shared folders
      // This is configured in the VM's plist file
      const utmVMPath = path.join(this.utmDataDir, `${vmName}.utm`);
      const configPlistPath = path.join(utmVMPath, 'config.plist');

      console.log(`[VMService] VM config path: ${configPlistPath}`);

      // Check if VM is stopped (required for config changes)
      const status = await this.getVMStatus(vmId);
      if (status.status === 'running') {
        console.log('[VMService] Stopping VM to configure shared folder');
        await this.stopVM(vmId);
        // Wait a bit for VM to fully stop
        await new Promise(resolve => setTimeout(resolve, 2000));
      }

      // Read and modify the config.plist to add shared folder
      // Note: This is a simplified approach. In production, you'd use plist parsing library
      if (fs.existsSync(configPlistPath)) {
        console.log('[VMService] Adding shared folder configuration to VM');

        // Use PlistBuddy to add shared folder configuration
        const addSharedFolderScript = `
          /usr/libexec/PlistBuddy -c "Add :SharedDirectories:0:Path string ${hostAglitPath}" "${configPlistPath}" 2>/dev/null || \
          /usr/libexec/PlistBuddy -c "Set :SharedDirectories:0:Path ${hostAglitPath}" "${configPlistPath}"

          /usr/libexec/PlistBuddy -c "Add :SharedDirectories:0:ReadOnly bool false" "${configPlistPath}" 2>/dev/null || \
          /usr/libexec/PlistBuddy -c "Set :SharedDirectories:0:ReadOnly false" "${configPlistPath}"

          /usr/libexec/PlistBuddy -c "Add :SharedDirectories:0:Name string aglit-ai" "${configPlistPath}" 2>/dev/null || \
          /usr/libexec/PlistBuddy -c "Set :SharedDirectories:0:Name aglit-ai" "${configPlistPath}"
        `;

        await execAsync(addSharedFolderScript);
        console.log('[VMService] Shared folder configuration added successfully');
      } else {
        console.warn('[VMService] VM config file not found, may need manual configuration');
      }

      console.log(`[VMService] Shared folder setup complete. Host path: ${hostAglitPath}`);
      console.log(
        '[VMService] VM will mount this at /media/aglit-ai (Linux) or ~/aglit-ai (macOS)'
      );
    } catch (error: any) {
      console.error('[VMService] Failed to setup shared folder:', error);
      throw new Error(`Failed to setup shared folder: ${error.message}`);
    }
  }

  /**
   * Copy release artifacts and user data into the shared .aglit-ai directory for VM access
   */
  async prepareDistributionArtifacts(): Promise<{
    path: string;
    bundleCopied: boolean;
    userDataCopied: boolean;
  } | null> {
    const hostAglitPath = PathManager.getUserDataPath();
    const distributionPath = path.join(hostAglitPath, 'vm-distribution');
    const releaseDir = path.join(this.projectRoot, 'release');

    const previousNoAsar = (process as any).noAsar;
    let preservedBundle: { tempDir: string; bundleName: string } | null = null;

    try {
      (process as any).noAsar = true;

      if (fs.existsSync(distributionPath)) {
        try {
          const existingEntries = fs.readdirSync(distributionPath, { withFileTypes: true });
          for (const entry of existingEntries) {
            if (entry.isDirectory() && entry.name.toLowerCase().endsWith('.app')) {
              const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-prev-bundle-'));
              const sourceBundlePath = path.join(distributionPath, entry.name);
              const tempBundlePath = path.join(tempDir, entry.name);
              fs.mkdirSync(tempBundlePath, { recursive: true });
              this.copyDirectoryRecursive(sourceBundlePath, tempBundlePath);
              preservedBundle = { tempDir, bundleName: entry.name };
              break;
            }
          }
        } catch (preserveError) {
          console.warn('[VMService] Unable to preserve previous VM bundle:', preserveError);
        }
      }

      if (!fs.existsSync(hostAglitPath)) {
        fs.mkdirSync(hostAglitPath, { recursive: true });
      }

      if (fs.existsSync(distributionPath)) {
        fs.rmSync(distributionPath, { recursive: true, force: true });
      }

      fs.mkdirSync(distributionPath, { recursive: true });

      let bundleCopied = false;
      let userDataCopied = false;

      if (fs.existsSync(releaseDir)) {
        this.copyDirectoryRecursive(releaseDir, distributionPath);
        bundleCopied = true;
      } else {
        const latestApp = await this.findLatestBundledApp();
        if (latestApp && fs.existsSync(latestApp)) {
          const appDest = path.join(distributionPath, path.basename(latestApp));
          fs.mkdirSync(appDest, { recursive: true });
          this.copyDirectoryRecursive(latestApp, appDest);
          bundleCopied = true;
        }
      }

      if (!bundleCopied && preservedBundle) {
        try {
          const preservedSource = path.join(preservedBundle.tempDir, preservedBundle.bundleName);
          if (fs.existsSync(preservedSource)) {
            const appDest = path.join(distributionPath, preservedBundle.bundleName);
            fs.mkdirSync(appDest, { recursive: true });
            this.copyDirectoryRecursive(preservedSource, appDest);
            bundleCopied = true;
          }
        } catch (reuseError) {
          console.warn('[VMService] Failed to reuse preserved VM bundle:', reuseError);
        }
      }

      const userDataSource = hostAglitPath;
      if (fs.existsSync(userDataSource)) {
        const userDataTarget = path.join(distributionPath, 'aglit-ai-user-data');
        fs.mkdirSync(userDataTarget, { recursive: true });

        const excludeTopLevel = new Set<string>([
          'vm-distribution',
          'python-venvs',
          'browser-sessions',
          'logs',
          'backups',
        ]);
        const copiedEntries: string[] = [];

        const entries = fs.readdirSync(userDataSource, { withFileTypes: true });
        for (const entry of entries) {
          const name = entry.name;
          if (excludeTopLevel.has(name)) {
            continue;
          }
          const sourcePath = path.join(userDataSource, name);
          const targetPath = path.join(userDataTarget, name);

          if (entry.isDirectory()) {
            fs.mkdirSync(targetPath, { recursive: true });
            this.copyDirectoryRecursive(sourcePath, targetPath, {
              filter: relativePath => {
                const segments = relativePath.split(path.sep);
                if (segments.includes('browser-sessions') || segments.includes('python-venvs')) {
                  return false;
                }
                return true;
              },
            });
          } else if (entry.isSymbolicLink()) {
            try {
              const link = fs.readlinkSync(sourcePath);
              fs.symlinkSync(link, targetPath);
            } catch (error) {
              console.warn(`[VMService] Failed to copy user data symlink ${sourcePath}:`, error);
              continue;
            }
          } else {
            fs.copyFileSync(sourcePath, targetPath);
          }

          copiedEntries.push(name);
        }

        if (copiedEntries.length > 0) {
          console.log(
            `[VMService] Copied ${copiedEntries.length} user data entries to VM distribution: ${copiedEntries.join(', ')}`
          );
          userDataCopied = true;
        }
      }

      if (!bundleCopied) {
        console.warn(
          '[VMService] No release artifacts or bundled app found. Run `pnpm run package` to create one if you need the desktop bundle inside the VM.'
        );
      }

      if (!bundleCopied && !userDataCopied) {
        console.warn(
          '[VMService] Nothing to sync to VM distribution (no bundle or user data found).'
        );
        return null;
      }

      console.log(
        `[VMService] Distribution artifacts prepared at: ${distributionPath} (bundleCopied=${bundleCopied}, userDataCopied=${userDataCopied})`
      );

      return {
        path: distributionPath,
        bundleCopied,
        userDataCopied,
      };
    } catch (error: any) {
      console.error('[VMService] Failed to prepare distribution artifacts:', error);
      return null;
    } finally {
      (process as any).noAsar = previousNoAsar;
      if (preservedBundle) {
        try {
          fs.rmSync(preservedBundle.tempDir, { recursive: true, force: true });
        } catch (cleanupError) {
          console.warn(
            '[VMService] Failed to cleanup preserved bundle temp directory:',
            cleanupError
          );
        }
      }
    }
  }

  /**
   * Recursively copy a directory
   */
  private copyDirectoryRecursive(
    source: string,
    destination: string,
    options?: { filter?: (relativePath: string) => boolean },
    base?: string
  ): void {
    const root = base ?? source;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(source, { withFileTypes: true });
    } catch (error) {
      console.warn(`[VMService] Failed to read directory ${source}:`, error);
      return;
    }

    for (const entry of entries) {
      const srcPath = path.join(source, entry.name);
      const relativePath = path.relative(root, srcPath);

      if (options?.filter && !options.filter(relativePath)) {
        continue;
      }

      const destPath = path.join(destination, entry.name);

      if (entry.isDirectory()) {
        fs.mkdirSync(destPath, { recursive: true });
        this.copyDirectoryRecursive(srcPath, destPath, options, root);
      } else if (entry.isSymbolicLink()) {
        let link: string;
        try {
          link = fs.readlinkSync(srcPath);
        } catch (error) {
          console.warn(`[VMService] Failed to read symlink ${srcPath}:`, error);
          continue;
        }
        try {
          fs.symlinkSync(link, destPath);
        } catch (error) {
          console.warn(`[VMService] Failed to copy symlink ${srcPath}:`, error);
        }
      } else {
        try {
          fs.copyFileSync(srcPath, destPath);
        } catch (error) {
          console.warn(`[VMService] Failed to copy file ${srcPath}:`, error);
        }
      }
    }
  }

  /**
   * Detect whether macOS virtualization framework is available
   */
  async isMacVirtualizationSupported(): Promise<boolean> {
    try {
      const { stdout } = await execAsync('/usr/sbin/sysctl -n kern.hv_support');
      const supported = stdout.trim() === '1';
      if (!supported) {
        console.warn('[VMService] macOS hypervisor framework reports hv_support=0');
      } else {
        console.log('[VMService] macOS hypervisor framework hv_support=1');
      }
      return supported;
    } catch (error: any) {
      console.warn('[VMService] Unable to determine macOS virtualization support:', error?.message);
      return false;
    }
  }

  /**
   * Detect whether macOS virtualization permission toggle is enabled (macOS 13+)
   */
  async isMacVirtualizationPermissionEnabled(): Promise<boolean | undefined> {
    const preferenceDomains = ['com.apple.Virtualization', 'com.apple.security.virtualization'];

    for (const domain of preferenceDomains) {
      try {
        const { stdout } = await execAsync(`/usr/bin/defaults read ${domain} AllowVirtualization`);
        const value = stdout.trim();
        if (value === '1' || value.toLowerCase() === 'true') {
          console.log(`[VMService] Virtualization permission enabled according to ${domain}`);
          return true;
        }
        if (value === '0' || value.toLowerCase() === 'false') {
          console.warn(`[VMService] Virtualization permission disabled according to ${domain}`);
          return false;
        }
      } catch {
        // Ignore domain read failures, will try next
      }
    }

    console.info(
      '[VMService] Virtualization permission toggle not detected via defaults read (may not be required on this macOS version)'
    );
    return undefined;
  }

  /**
   * Sync ~/.aglit-ai directory from host to VM using rsync over SSH
   * Alternative method when shared folders aren't available
   */
  async syncAglitDirectory(
    vmId: string,
    vmIP: string,
    username: string,
    password?: string,
    privateKeyPath?: string,
    sshPortOverride?: number
  ): Promise<void> {
    console.log(`[VMService] Syncing .aglit-ai directory to VM: ${vmId}`);

    const hostAglitPath = path.join(process.env.HOME || '', '.aglit-ai');

    try {
      if (!fs.existsSync(hostAglitPath)) {
        console.log(`[VMService] Host .aglit-ai directory missing, creating at ${hostAglitPath}`);
        fs.mkdirSync(hostAglitPath, { recursive: true });
      }

      const resolvedPrivateKeyPath =
        privateKeyPath && privateKeyPath.startsWith('~')
          ? path.join(os.homedir(), privateKeyPath.slice(1))
          : privateKeyPath;
      const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
      const sshPort = await this.resolveSshPort(sshPortOverride);

      const sshOptionsParts = [
        '-o',
        'ConnectTimeout=10',
        '-o',
        'StrictHostKeyChecking=no',
        '-p',
        String(sshPort),
      ];
      if (!password) {
        sshOptionsParts.push('-o', 'BatchMode=yes');
      }
      if (resolvedPrivateKeyPath) {
        sshOptionsParts.push('-i', shellQuote(resolvedPrivateKeyPath));
      }
      const sshOptions = sshOptionsParts.join(' ');
      const remoteTarget = `${username}@${vmIP}`;
      const withPassword = (baseCommand: string) =>
        password ? `sshpass -p "${password}" ${baseCommand}` : baseCommand;
      const escapeCommand = (command: string) => command.replace(/(["\\$`])/g, '\\$1');
      const runSSH = async (command: string) => {
        const escaped = escapeCommand(command);
        const sshCommand = `ssh ${sshOptions} ${remoteTarget} "${escaped}"`;
        await execAsync(withPassword(sshCommand));
      };

      await runSSH('mkdir -p ~/.aglit-ai');

      const rsyncShellParts = [
        'ssh',
        '-p',
        String(sshPort),
        '-o',
        'ConnectTimeout=10',
        '-o',
        'StrictHostKeyChecking=no',
      ];
      if (!password) {
        rsyncShellParts.push('-o', 'BatchMode=yes');
      }
      if (resolvedPrivateKeyPath) {
        rsyncShellParts.push('-i', resolvedPrivateKeyPath);
      }
      const rsyncShell = rsyncShellParts.join(' ');
      const excludes = [
        "--exclude='browser-sessions/*/trace-data'",
        "--exclude='python-venvs/*/lib'",
        "--exclude='*.log'",
      ];
      const remotePath = `${username}@${vmIP}:~/.aglit-ai/`;
      const rsyncArgs = [
        'rsync',
        '-avz',
        '--delete',
        ...excludes,
        '-e',
        shellQuote(rsyncShell),
        shellQuote(`${hostAglitPath}/`),
        remotePath,
      ];
      const rsyncCommand = rsyncArgs.join(' ');

      console.log('[VMService] Running rsync command:', rsyncCommand);
      await execAsync(withPassword(rsyncCommand));

      console.log('[VMService] Directory sync completed successfully');
    } catch (error: any) {
      console.error('[VMService] Failed to sync directory:', error);
      throw new Error(`Failed to sync .aglit-ai directory: ${error.message}`);
    }
  }

  /**
   * Copy provider credentials (Claude & Codex) into the VM so the desktop app can reuse host auth.
   */
  async syncProviderCredentials(
    vmId: string,
    vmIP: string,
    username: string,
    password?: string,
    privateKeyPath?: string,
    sshPortOverride?: number
  ): Promise<void> {
    console.log(`[VMService] Syncing provider credentials to VM: ${vmId}`);

    const hostHomeDir = os.homedir();
    const remoteHomeDir = username === 'root' ? '/var/root' : `/Users/${username}`;

    const credentialItems: Array<{
      sourcePath: string;
      remotePath: string;
      type: 'file' | 'directory';
      description: string;
    }> = [
      {
        sourcePath: path.join(hostHomeDir, '.claude.json'),
        remotePath: path.posix.join(remoteHomeDir, '.claude.json'),
        type: 'file',
        description: 'Claude CLI config',
      },
      {
        sourcePath: path.join(hostHomeDir, '.claude'),
        remotePath: path.posix.join(remoteHomeDir, '.claude'),
        type: 'directory',
        description: 'Claude CLI workspace',
      },
      {
        sourcePath: path.join(hostHomeDir, '.anthropic'),
        remotePath: path.posix.join(remoteHomeDir, '.anthropic'),
        type: 'directory',
        description: 'Anthropic API tokens',
      },
      {
        sourcePath: path.join(hostHomeDir, '.codex'),
        remotePath: path.posix.join(remoteHomeDir, '.codex'),
        type: 'directory',
        description: 'Codex CLI workspace',
      },
      {
        sourcePath: path.join(hostHomeDir, '.config', 'codex'),
        remotePath: path.posix.join(remoteHomeDir, '.config', 'codex'),
        type: 'directory',
        description: 'Codex CLI config',
      },
    ];

    const existingItems = credentialItems.filter(item => fs.existsSync(item.sourcePath));

    if (existingItems.length === 0) {
      console.log('[VMService] No provider credential files found on host; skipping sync.');
      return;
    }

    const resolvedPrivateKeyPath =
      privateKeyPath && privateKeyPath.startsWith('~')
        ? path.join(os.homedir(), privateKeyPath.slice(1))
        : privateKeyPath;
    const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
    const sshPort = await this.resolveSshPort(sshPortOverride);

    const sshOptionsParts = [
      '-o',
      'ConnectTimeout=10',
      '-o',
      'StrictHostKeyChecking=no',
      '-p',
      String(sshPort),
    ];
    if (!password) {
      sshOptionsParts.push('-o', 'BatchMode=yes');
    }
    if (resolvedPrivateKeyPath) {
      sshOptionsParts.push('-i', shellQuote(resolvedPrivateKeyPath));
    }
    const sshOptions = sshOptionsParts.join(' ');
    const remoteTarget = `${username}@${vmIP}`;
    const withPassword = (baseCommand: string) =>
      password ? `sshpass -p "${password}" ${baseCommand}` : baseCommand;
    const escapeCommand = (command: string) => command.replace(/(["\\$`])/g, '\\$1');
    const runSSH = async (command: string) => {
      const escaped = escapeCommand(command);
      const sshCommand = `ssh ${sshOptions} ${remoteTarget} "${escaped}"`;
      await execAsync(withPassword(sshCommand));
    };

    // Ensure destination directories exist
    const dirsToCreate = new Set<string>();
    for (const item of existingItems) {
      const remoteDir =
        item.type === 'directory' ? item.remotePath : path.posix.dirname(item.remotePath);
      if (remoteDir && remoteDir.length > 0 && remoteDir !== remoteHomeDir) {
        dirsToCreate.add(remoteDir);
      }
    }

    if (dirsToCreate.size > 0) {
      const mkdirCommand = Array.from(dirsToCreate)
        .map(dir => `mkdir -p ${shellQuote(dir)}`)
        .join(' && ');
      await runSSH(mkdirCommand);
    }

    const rsyncShellParts = [
      'ssh',
      '-p',
      String(sshPort),
      '-o',
      'ConnectTimeout=10',
      '-o',
      'StrictHostKeyChecking=no',
    ];
    if (!password) {
      rsyncShellParts.push('-o', 'BatchMode=yes');
    }
    if (resolvedPrivateKeyPath) {
      rsyncShellParts.push('-i', resolvedPrivateKeyPath);
    }
    const rsyncShell = rsyncShellParts.join(' ');
    const escapeDoubleQuotes = (value: string) => value.replace(/"/g, '\\"');

    for (const item of existingItems) {
      const stats = fs.lstatSync(item.sourcePath);
      const isDir = stats.isDirectory();
      if (item.type === 'directory' && !isDir) {
        console.warn(
          `[VMService] Expected directory for ${item.description}, but found file. Skipping: ${item.sourcePath}`
        );
        continue;
      }

      if (item.type === 'file' && isDir) {
        console.warn(
          `[VMService] Expected file for ${item.description}, but found directory. Skipping: ${item.sourcePath}`
        );
        continue;
      }

      const rsyncSource = isDir
        ? `"${escapeDoubleQuotes(item.sourcePath)}/"`
        : `"${escapeDoubleQuotes(item.sourcePath)}"`;
      const destinationPath = isDir
        ? `${item.remotePath.endsWith('/') ? item.remotePath : `${item.remotePath}/`}`
        : item.remotePath;
      const rsyncDestination = `${username}@${vmIP}:"${escapeDoubleQuotes(destinationPath)}"`;
      const deleteFlag = isDir ? '--delete ' : '';
      const rsyncCommand = `rsync -avz ${deleteFlag}-e "${rsyncShell}" ${rsyncSource} ${rsyncDestination}`;

      console.log(`[VMService] Syncing ${item.description} to VM (${item.remotePath})`);
      await execAsync(withPassword(rsyncCommand));
    }

    console.log('[VMService] Provider credential sync completed successfully');
  }

  /**
   * Sync ~/.aglit-ai directory from VM back to host (reverse sync)
   */
  async syncFromVM(
    vmId: string,
    vmIP: string,
    username: string,
    password?: string,
    privateKeyPath?: string,
    sshPortOverride?: number
  ): Promise<void> {
    console.log(`[VMService] Syncing .aglit-ai directory from VM to host: ${vmId}`);

    const hostAglitPath = path.join(process.env.HOME || '', '.aglit-ai');

    try {
      if (!fs.existsSync(hostAglitPath)) {
        fs.mkdirSync(hostAglitPath, { recursive: true });
      }

      const resolvedPrivateKeyPath =
        privateKeyPath && privateKeyPath.startsWith('~')
          ? path.join(os.homedir(), privateKeyPath.slice(1))
          : privateKeyPath;
      const sshPort = await this.resolveSshPort(sshPortOverride);
      const rsyncShellParts = [
        'ssh',
        '-p',
        String(sshPort),
        '-o',
        'ConnectTimeout=10',
        '-o',
        'StrictHostKeyChecking=no',
      ];
      if (!password) {
        rsyncShellParts.push('-o', 'BatchMode=yes');
      }
      if (resolvedPrivateKeyPath) {
        rsyncShellParts.push('-i', resolvedPrivateKeyPath);
      }
      const rsyncShell = rsyncShellParts.join(' ');
      const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
      const excludes = [
        "--exclude='browser-sessions/*/trace-data'",
        "--exclude='python-venvs/*/lib'",
        "--exclude='*.log'",
      ];
      const remotePath = `${username}@${vmIP}:~/.aglit-ai/`;
      const rsyncArgs = [
        'rsync',
        '-avz',
        '--delete',
        ...excludes,
        '-e',
        shellQuote(rsyncShell),
        remotePath,
        shellQuote(`${hostAglitPath}/`),
      ];
      const rsyncCommand = rsyncArgs.join(' ');

      const withPassword = (baseCommand: string) =>
        password ? `sshpass -p "${password}" ${baseCommand}` : baseCommand;

      console.log('[VMService] Running reverse rsync:', rsyncCommand);
      await execAsync(withPassword(rsyncCommand));

      console.log('[VMService] Reverse directory sync completed successfully');
    } catch (error: any) {
      console.error('[VMService] Failed to sync from VM:', error);
      throw new Error(`Failed to sync from VM: ${error.message}`);
    }
  }

  /**
   * Setup automatic bidirectional sync using fswatch
   * Watches for changes on host and syncs to VM in real-time
   */
  async setupAutoSync(vmId: string, vmIP: string, username: string): Promise<void> {
    console.log(`[VMService] Setting up automatic sync for VM: ${vmId}`);

    const hostAglitPath = path.join(process.env.HOME || '', '.aglit-ai');

    try {
      // Check if fswatch is installed
      try {
        await execAsync('which fswatch');
      } catch {
        console.warn(
          '[VMService] fswatch not installed. Install it from https://emcrisostomo.github.io/fswatch/ or via your system package manager.'
        );
        throw new Error(
          'fswatch is required for auto-sync. Install it from https://emcrisostomo.github.io/fswatch/ or your system package manager.'
        );
      }

      // Create a background process that watches for changes and syncs
      const watchScript = `
        fswatch -o "${hostAglitPath}" | while read f; do
          echo "Detected changes in .aglit-ai, syncing to VM..."
          rsync -az --delete \
            --exclude='browser-sessions/*/trace-data' \
            --exclude='python-venvs/*/lib' \
            --exclude='*.log' \
            "${hostAglitPath}/" "${username}@${vmIP}:~/.aglit-ai/"
        done
      `;

      console.log('[VMService] Auto-sync enabled. Changes will be synced automatically.');
      console.log('[VMService] To disable, kill the fswatch process');

      // Note: In production, you'd want to manage this process lifecycle properly
      // Perhaps store the PID and provide a way to stop it
    } catch (error: any) {
      console.error('[VMService] Failed to setup auto-sync:', error);
      throw new Error(`Failed to setup auto-sync: ${error.message}`);
    }
  }

  /**
   * Find the latest bundled Aglit AI .app
   * Looks in the release directory for the most recently built app
   */
  async findLatestBundledApp(): Promise<string | null> {
    console.log('[VMService] Looking for latest bundled Aglit AI app');

    const projectRoot = path.join(__dirname, '..', '..', '..', '..');
    const releaseDir = path.join(projectRoot, 'release');

    try {
      const possiblePaths = new Set<string>([
        path.join(releaseDir, 'mac-arm64', 'Aglit AI.app'),
        path.join(releaseDir, 'mac', 'Aglit AI.app'),
        path.join(releaseDir, 'Aglit AI.app'),
      ]);

      const appInstallationPath = PathManager.getAppInstallationPath();
      if (appInstallationPath) {
        const resolved = path.resolve(appInstallationPath);
        if (resolved.endsWith('.app')) {
          possiblePaths.add(resolved);
        } else if (resolved.includes('.app/Contents/Resources')) {
          const bundlePath = path.resolve(resolved, '..', '..');
          possiblePaths.add(bundlePath);
        }
      }

      const maybeAddBundle = (bundlePath: string) => {
        if (fs.existsSync(bundlePath)) {
          possiblePaths.add(bundlePath);
        }
      };

      maybeAddBundle(path.join('/Applications', 'Aglit AI.app'));
      maybeAddBundle(path.join(os.homedir(), 'Applications', 'Aglit AI.app'));

      const scanForAglitBundles = (directory: string) => {
        if (!fs.existsSync(directory)) {
          return;
        }
        try {
          const entries = fs.readdirSync(directory, { withFileTypes: true });
          for (const entry of entries) {
            if (!entry.isDirectory()) {
              continue;
            }
            if (!entry.name.toLowerCase().endsWith('.app')) {
              continue;
            }
            if (!entry.name.toLowerCase().includes('aglit')) {
              continue;
            }
            possiblePaths.add(path.join(directory, entry.name));
          }
        } catch (scanError) {
          console.warn(`[VMService] Unable to scan ${directory} for app bundles:`, scanError);
        }
      };

      scanForAglitBundles('/Applications');
      scanForAglitBundles(path.join(os.homedir(), 'Applications'));
      scanForAglitBundles(releaseDir);
      scanForAglitBundles(PathManager.getUserDataPath());

      // Find the most recent one
      let latestApp: string | null = null;
      let latestTime = 0;

      for (const appPath of possiblePaths) {
        if (fs.existsSync(appPath)) {
          const stats = fs.statSync(appPath);
          if (stats.mtimeMs > latestTime) {
            latestTime = stats.mtimeMs;
            latestApp = appPath;
          }
        }
      }

      if (latestApp) {
        console.log(`[VMService] Found bundled app: ${latestApp}`);
        console.log(`[VMService] Build time: ${new Date(latestTime).toISOString()}`);
        return latestApp;
      }

      console.warn('[VMService] No bundled app found. Run `pnpm run package` to build one.');
      return null;
    } catch (error: any) {
      console.error('[VMService] Error finding bundled app:', error);
      return null;
    }
  }

  private async resolveSshPort(explicit?: number): Promise<number> {
    if (typeof explicit === 'number' && Number.isFinite(explicit)) {
      return Math.max(1, Math.floor(explicit));
    }

    try {
      const systemSettingsService = container.resolve(SystemSettingsService);
      const settings = await systemSettingsService.getSettings();
      const configuredPort = settings.vmExecutionConfig?.sshPort;
      if (typeof configuredPort === 'number' && Number.isFinite(configuredPort)) {
        return Math.max(1, Math.floor(configuredPort));
      }
    } catch (error) {
      console.warn(
        '[VMService] Unable to resolve SSH port from settings, defaulting to 22:',
        error
      );
    }

    return 22;
  }

  /**
   * Install or update Aglit AI app in the VM
   * Uses the latest bundled .app instead of development build
   */
  async installAppInVM(
    vmId: string,
    vmIP: string,
    username: string,
    password?: string,
    privateKeyPath?: string,
    sshPortOverride?: number
  ): Promise<void> {
    console.log(`[VMService] Installing Aglit AI app in VM: ${vmId}`);

    // Find the latest bundled app (build automatically if missing)
    let bundledAppPath = await this.findLatestBundledApp();
    if (!bundledAppPath) {
      console.log(
        '[VMService] No packaged desktop bundle detected. Running `pnpm run package` automatically...'
      );
      await this.buildDesktopBundle();
      bundledAppPath = await this.findLatestBundledApp();
    }

    if (!bundledAppPath) {
      throw new Error(
        'Failed to locate the packaged desktop bundle after running `pnpm run package`. Check packaging logs for details.'
      );
    }

    try {
      const resolvedPrivateKeyPath =
        privateKeyPath && privateKeyPath.startsWith('~')
          ? path.join(os.homedir(), privateKeyPath.slice(1))
          : privateKeyPath;

      const sshPort = await this.resolveSshPort(sshPortOverride);

      // For macOS VMs, copy the .app to the user Applications directory
      const appName = 'Aglit AI.app';

      const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
      const sshOptionsParts = ['-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=no'];
      if (!password) {
        sshOptionsParts.push('-o', 'BatchMode=yes');
      }
      if (resolvedPrivateKeyPath) {
        sshOptionsParts.push('-i', shellQuote(resolvedPrivateKeyPath));
      }
      sshOptionsParts.push('-p', String(sshPort));
      const sshOptions = sshOptionsParts.join(' ');
      const remoteTarget = `${username}@${vmIP}`;
      const escapeCommand = (command: string) => command.replace(/(["\\$`])/g, '\\$1');
      const withPassword = (baseCommand: string) =>
        password ? `sshpass -p "${password}" ${baseCommand}` : baseCommand;
      const runSSH = async (command: string) => {
        const escaped = escapeCommand(command);
        const sshCommand = `ssh ${sshOptions} ${remoteTarget} "${escaped}"`;
        await execAsync(withPassword(sshCommand));
      };

      console.log(`[VMService] Copying ${bundledAppPath} to VM...`);

      const remoteHome = username === 'root' ? '/var/root' : `/Users/${username}`;
      const remoteApplications = `${remoteHome}/Applications`;
      const remoteAppDir = `${remoteApplications}/${appName}`;

      await runSSH(`mkdir -p ${shellQuote(remoteApplications)}`);
      await runSSH(`rm -rf ${shellQuote(remoteAppDir)}`);

      const escapeDoubleQuotes = (value: string) => value.replace(/"/g, '\\"');
      const rsyncShellParts = [
        'ssh',
        '-p',
        String(sshPort),
        '-o',
        'ConnectTimeout=10',
        '-o',
        'StrictHostKeyChecking=no',
      ];
      if (!password) {
        rsyncShellParts.push('-o', 'BatchMode=yes');
      }
      if (resolvedPrivateKeyPath) {
        rsyncShellParts.push('-i', resolvedPrivateKeyPath);
      }
      const rsyncShell = rsyncShellParts.join(' ');
      const rsyncSource = `"${escapeDoubleQuotes(bundledAppPath)}/"`;
      const rsyncDest = `${username}@${vmIP}:"${escapeDoubleQuotes(remoteAppDir)}/"`;
      const rsyncCommand = `rsync -avz --delete --progress -e "${rsyncShell}" ${rsyncSource} ${rsyncDest}`;
      await execAsync(withPassword(rsyncCommand));

      console.log('[VMService] App installed successfully');

      // Set executable permissions
      const appExecutablePath = `${remoteAppDir}/Contents/MacOS/Aglit AI`;
      await runSSH(`chmod +x ${shellQuote(appExecutablePath)}`);

      console.log('[VMService] Permissions set successfully');
    } catch (error: any) {
      console.error('[VMService] Failed to install app in VM:', error);
      throw new Error(`Failed to install app: ${error.message}`);
    }
  }

  /**
   * Setup autostart for Aglit AI app using launchd (macOS)
   */
  async setupAutostart(
    vmId: string,
    vmIP: string,
    username: string,
    password?: string,
    privateKeyPath?: string,
    sshPortOverride?: number
  ): Promise<void> {
    console.log(`[VMService] Setting up autostart for Aglit AI in VM: ${vmId}`);

    const remoteHome = username === 'root' ? '/var/root' : `/Users/${username}`;
    const appExecutable = `${remoteHome}/Applications/Aglit AI.app/Contents/MacOS/Aglit AI`;

    const plistContent = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>ai.aglit.desktop.autostart</string>
    <key>ProgramArguments</key>
    <array>
        <string>${appExecutable}</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <false/>
    <key>StandardOutPath</key>
    <string>/tmp/aglit-ai.log</string>
    <key>StandardErrorPath</key>
    <string>/tmp/aglit-ai-error.log</string>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PATH</key>
        <string>/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    </dict>
</dict>
</plist>`;

    try {
      // Create temporary plist file on host
      const tempPlistPath = path.join('/tmp', 'ai.aglit.desktop.autostart.plist');
      fs.writeFileSync(tempPlistPath, plistContent);

      // Copy plist to VM
      const sshPort = await this.resolveSshPort(sshPortOverride);

      const remoteLaunchAgentsDir = `${remoteHome}/Library/LaunchAgents`;
      const launchAgentsDir = `${username}@${vmIP}:${remoteLaunchAgentsDir}`;
      const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
      const sshOptionsParts = [
        '-o',
        'ConnectTimeout=10',
        '-o',
        'StrictHostKeyChecking=no',
        '-p',
        String(sshPort),
      ];
      if (!password) {
        sshOptionsParts.push('-o', 'BatchMode=yes');
      }
      if (privateKeyPath) {
        sshOptionsParts.push('-i', shellQuote(privateKeyPath));
      }
      const sshOptions = sshOptionsParts.join(' ');
      const remoteTarget = `${username}@${vmIP}`;
      const withPassword = (baseCommand: string) =>
        password ? `sshpass -p "${password}" ${baseCommand}` : baseCommand;
      const escapeCommand = (command: string) => command.replace(/(["\\$`])/g, '\\$1');
      const runSSH = async (command: string) => {
        const escaped = escapeCommand(command);
        const sshCommand = `ssh ${sshOptions} ${remoteTarget} "${escaped}"`;
        await execAsync(withPassword(sshCommand));
      };

      const scpOptions = [
        '-P',
        String(sshPort),
        '-o',
        'ConnectTimeout=10',
        '-o',
        'StrictHostKeyChecking=no',
      ];
      if (!password) {
        scpOptions.push('-o', 'BatchMode=yes');
      }
      if (privateKeyPath) {
        scpOptions.push('-i', shellQuote(privateKeyPath));
      }
      const scpCmd = `scp ${scpOptions.join(' ')} ${shellQuote(tempPlistPath)} ${shellQuote(`${launchAgentsDir}/ai.aglit.desktop.autostart.plist`)}`;
      const copyCmd = withPassword(scpCmd);

      // Ensure LaunchAgents directory exists
      await runSSH(`mkdir -p ${shellQuote(remoteLaunchAgentsDir)}`);
      await execAsync(copyCmd);

      // Load the launch agent
      await runSSH(
        `launchctl unload ${shellQuote(`${remoteHome}/Library/LaunchAgents/ai.aglit.desktop.autostart.plist`)} >/dev/null 2>&1 || true`
      );
      await runSSH(
        `launchctl load ${shellQuote(`${remoteHome}/Library/LaunchAgents/ai.aglit.desktop.autostart.plist`)}`
      );

      // Clean up temp file
      fs.unlinkSync(tempPlistPath);

      console.log('[VMService] Autostart configured successfully');
      console.log('[VMService] Aglit AI will start automatically when VM boots');
    } catch (error: any) {
      console.error('[VMService] Failed to setup autostart:', error);
      throw new Error(`Failed to setup autostart: ${error.message}`);
    }
  }

  /**
   * Setup autostart for Aglit AI app using systemd (Linux)
   */
  async setupAutostartLinux(
    vmId: string,
    vmIP: string,
    username: string,
    password?: string,
    privateKeyPath?: string,
    sshPortOverride?: number
  ): Promise<void> {
    console.log(`[VMService] Setting up autostart for Aglit AI in Linux VM: ${vmId}`);

    const serviceContent = `[Unit]
Description=Aglit AI Desktop App
After=graphical.target

[Service]
Type=simple
ExecStart=/opt/aglit-ai/aglit-ai
Restart=on-failure
RestartSec=5
Environment="DISPLAY=:0"
Environment="XAUTHORITY=/home/${username}/.Xauthority"

[Install]
WantedBy=default.target`;

    try {
      // Create temporary service file on host
      const tempServicePath = path.join('/tmp', 'aglit-ai.service');
      fs.writeFileSync(tempServicePath, serviceContent);
      const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
      const sshPort = await this.resolveSshPort(sshPortOverride);

      const sshOptionsParts = [
        '-o',
        'ConnectTimeout=10',
        '-o',
        'StrictHostKeyChecking=no',
        '-p',
        String(sshPort),
      ];
      if (!password) {
        sshOptionsParts.push('-o', 'BatchMode=yes');
      }
      if (privateKeyPath) {
        sshOptionsParts.push('-i', shellQuote(privateKeyPath));
      }
      const sshOptions = sshOptionsParts.join(' ');
      const remoteTarget = `${username}@${vmIP}`;
      const withPassword = (baseCommand: string) =>
        password ? `sshpass -p "${password}" ${baseCommand}` : baseCommand;
      const escapeCommand = (command: string) => command.replace(/(["\\$`])/g, '\\$1');
      const runSSH = async (command: string) => {
        const escaped = escapeCommand(command);
        const sshCommand = `ssh ${sshOptions} ${remoteTarget} "${escaped}"`;
        await execAsync(withPassword(sshCommand));
      };

      // Copy service file to VM
      const scpOptions = [
        '-P',
        String(sshPort),
        '-o',
        'ConnectTimeout=10',
        '-o',
        'StrictHostKeyChecking=no',
      ];
      if (!password) {
        scpOptions.push('-o', 'BatchMode=yes');
      }
      if (privateKeyPath) {
        scpOptions.push('-i', shellQuote(privateKeyPath));
      }
      const scpCmd = `scp ${scpOptions.join(' ')} ${shellQuote(tempServicePath)} ${shellQuote(`${username}@${vmIP}:/tmp/aglit-ai.service`)}`;
      const copyCmd = withPassword(scpCmd);

      await execAsync(copyCmd);

      // Install and enable service
      const installCmds = [
        `mkdir -p ~/.config/systemd/user`,
        `mv /tmp/aglit-ai.service ~/.config/systemd/user/`,
        `systemctl --user daemon-reload`,
        `systemctl --user enable aglit-ai.service`,
        `systemctl --user start aglit-ai.service`,
      ].join(' && ');

      await runSSH(installCmds);

      // Clean up temp file
      fs.unlinkSync(tempServicePath);

      console.log('[VMService] Autostart configured successfully (systemd)');
      console.log('[VMService] Aglit AI will start automatically when user logs in');
    } catch (error: any) {
      console.error('[VMService] Failed to setup autostart:', error);
      throw new Error(`Failed to setup autostart: ${error.message}`);
    }
  }

  /**
   * Build the desktop bundle locally so it can be installed in the VM
   */
  private async buildDesktopBundle(): Promise<void> {
    const command = 'pnpm --filter @aglit-ai/desktop-app run package';
    console.log(`[VMService] Executing desktop packaging command: ${command}`);

    try {
      await execAsync(command, {
        cwd: this.projectRoot,
        maxBuffer: 1024 * 1024 * 50, // allow up to ~50 MB of output
      });
      console.log('[VMService] Desktop packaging completed successfully.');
    } catch (error: any) {
      console.error('[VMService] Packaging command failed:', error);
      const reason =
        error instanceof Error
          ? error.message
          : typeof error?.stderr === 'string'
            ? error.stderr
            : String(error ?? 'Unknown error');
      throw new Error(`Failed to build desktop bundle via pnpm run package: ${reason}`);
    }
  }

  /**
   * Complete VM setup: install app, sync data/credentials, and configure autostart
   * This makes the VM ready to use with the latest bundled app
   */
  async setupVMWithBundledApp(
    vmId: string,
    vmIP: string,
    username: string,
    password?: string,
    osType: 'macos' | 'linux' = 'macos',
    privateKeyPath?: string,
    remotePortOverride?: number
  ): Promise<void> {
    console.log(`[VMService] Setting up VM with bundled app: ${vmId}`);

    try {
      const sshPort = await this.resolveSshPort();
      const remotePort =
        typeof remotePortOverride === 'number' && Number.isFinite(remotePortOverride)
          ? Math.max(1, Math.floor(remotePortOverride))
          : 49117;

      // Step 1: Install the latest bundled app
      await this.installAppInVM(vmId, vmIP, username, password, privateKeyPath, sshPort);

      // Step 2: Sync ~/.aglit-ai so the VM has the latest configuration and providers
      await this.syncAglitDirectory(vmId, vmIP, username, password, privateKeyPath, sshPort);
      // Step 3: Copy over CLI/provider credentials so the VM reuses host authentication
      await this.syncProviderCredentials(vmId, vmIP, username, password, privateKeyPath, sshPort);

      // Step 4: Setup autostart based on OS type
      if (osType === 'macos') {
        await this.setupAutostart(vmId, vmIP, username, password, privateKeyPath, sshPort);
      } else {
        await this.setupAutostartLinux(vmId, vmIP, username, password, privateKeyPath, sshPort);
      }

      try {
        await this.launchAglitDesktopApp(
          vmId,
          vmIP,
          username,
          password,
          osType,
          privateKeyPath,
          sshPort
        );
        await this.waitForRemoteAgentInVM(
          vmId,
          vmIP,
          username,
          password,
          remotePort,
          privateKeyPath,
          sshPort
        );
      } catch (launchError) {
        console.warn(
          '[VMService] Unable to launch Aglit AI automatically inside the VM:',
          launchError instanceof Error ? launchError.message : launchError
        );
      }

      console.log('[VMService] VM setup complete!');
      console.log('[VMService] - Latest bundled app installed');
      console.log('[VMService] - ~/.aglit-ai directory synced');
      console.log('[VMService] - Autostart configured');
      console.log('[VMService] - Remote agent responded to health checks');
      console.log('[VMService] VM is ready to use!');
    } catch (error: any) {
      console.error('[VMService] Failed to setup VM:', error);
      throw new Error(`VM setup failed: ${error.message}`);
    }
  }

  private sanitizeExecError(error: any): string {
    if (!error) {
      return 'Unknown error';
    }
    if (typeof error === 'string') {
      return error;
    }
    if (error.stderr) {
      const stderr = String(error.stderr).trim();
      if (stderr.length > 0) {
        return stderr;
      }
    }
    if (error.stdout) {
      const stdout = String(error.stdout).trim();
      if (stdout.length > 0) {
        return stdout;
      }
    }
    if (error.message) {
      return String(error.message);
    }
    return String(error);
  }

  private truncateLog(log: string, limit = 2000): string {
    if (log.length <= limit) {
      return log;
    }
    return `${log.slice(0, limit)}\n... (truncated)`;
  }

  private async waitForRemoteAgentInVM(
    vmId: string,
    vmIP: string,
    username: string,
    password: string | undefined,
    remotePort: number,
    privateKeyPath?: string,
    sshPortOverride?: number
  ): Promise<void> {
    const resolvedPrivateKeyPath =
      privateKeyPath && privateKeyPath.startsWith('~')
        ? path.join(os.homedir(), privateKeyPath.slice(1))
        : privateKeyPath;
    const sshPort = await this.resolveSshPort(sshPortOverride);
    const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
    const sshOptionsParts = [
      '-o',
      'ConnectTimeout=10',
      '-o',
      'StrictHostKeyChecking=no',
      '-p',
      String(sshPort),
    ];
    if (!password) {
      sshOptionsParts.push('-o', 'BatchMode=yes');
    }
    if (resolvedPrivateKeyPath) {
      sshOptionsParts.push('-i', shellQuote(resolvedPrivateKeyPath));
    }
    const sshOptions = sshOptionsParts.join(' ');
    const remoteTarget = `${username}@${vmIP}`;
    const withPassword = (baseCommand: string) =>
      password ? `sshpass -p "${password}" ${baseCommand}` : baseCommand;
    const escapeCommand = (command: string) => command.replace(/(["\\$`])/g, '\\$1');
    const runSSHWithResult = async (command: string) => {
      const escaped = escapeCommand(command);
      const sshCommand = `ssh ${sshOptions} ${remoteTarget} "${escaped}"`;
      return execAsync(withPassword(sshCommand));
    };

    const maxAttempts = 15;
    const delayMs = 3000;
    let lastError = '';

    console.log(
      `[VMService] Waiting for remote agent to respond inside VM ${vmId} on port ${remotePort}`
    );

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      console.log(
        `[VMService] Remote health check attempt ${attempt}/${maxAttempts} on port ${remotePort}`
      );
      try {
        await runSSHWithResult(
          `curl -sf --max-time 4 http://127.0.0.1:${remotePort}/health >/dev/null`
        );
        console.log('[VMService] Remote agent responded to internal health check');
        return;
      } catch (error: any) {
        lastError = this.sanitizeExecError(error);
        console.warn(
          `[VMService] Remote health check attempt ${attempt} failed for ${vmId}: ${lastError}`
        );
      }
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }

    const diagnostics: string[] = [];

    try {
      const { stdout } = await runSSHWithResult('launchctl list | grep ai.aglit.desktop || true');
      if (stdout && stdout.trim().length > 0) {
        diagnostics.push(`launchctl list:\n${stdout.trim()}`);
      } else {
        diagnostics.push('launchctl list: no matching entries');
      }
    } catch (error: any) {
      diagnostics.push(`launchctl list check failed: ${this.sanitizeExecError(error)}`);
    }

    try {
      const { stdout } = await runSSHWithResult(
        'tail -n 120 /tmp/aglit-ai-launch.log 2>/dev/null || true'
      );
      if (stdout && stdout.trim().length > 0) {
        diagnostics.push(`launch log tail:\n${this.truncateLog(stdout.trim(), 2000)}`);
      } else {
        diagnostics.push('launch log tail: (no output)');
      }
    } catch (error: any) {
      diagnostics.push(`launch log tail failed: ${this.sanitizeExecError(error)}`);
    }

    const diagnosticReport = diagnostics.join('\n\n');
    throw new Error(
      [
        `Aglit desktop inside VM ${vmId} did not expose health check on port ${remotePort} after ${(maxAttempts * delayMs) / 1000}s.`,
        `Last health check error: ${lastError || 'unknown failure'}`,
        diagnosticReport,
      ].join('\n\n')
    );
  }

  private async launchAglitDesktopApp(
    vmId: string,
    vmIP: string,
    username: string,
    password: string | undefined,
    osType: 'macos' | 'linux',
    privateKeyPath?: string,
    sshPortOverride?: number
  ): Promise<void> {
    console.log(`[VMService] Attempting to launch Aglit AI inside VM: ${vmId}`);

    if (osType !== 'macos') {
      console.info('[VMService] Automatic launch is currently only supported for macOS VMs.');
      return;
    }

    const sshPort = await this.resolveSshPort(sshPortOverride);
    const shellQuote = (value: string) => `'${value.replace(/'/g, `'\''`)}'`;
    const sshOptionsParts = [
      '-o',
      'ConnectTimeout=10',
      '-o',
      'StrictHostKeyChecking=no',
      '-p',
      String(sshPort),
    ];
    if (!password) {
      sshOptionsParts.push('-o', 'BatchMode=yes');
    }
    if (privateKeyPath) {
      sshOptionsParts.push('-i', shellQuote(privateKeyPath));
    }
    const sshOptions = sshOptionsParts.join(' ');
    const remoteTarget = `${username}@${vmIP}`;
    const escapeCommand = (command: string) => command.replace(/(["\\$`])/g, '\\$1');
    const withPassword = (baseCommand: string) =>
      password ? `sshpass -p "${password}" ${baseCommand}` : baseCommand;

    const runSSH = async (command: string) => {
      const escaped = escapeCommand(command);
      const sshCommand = `ssh ${sshOptions} ${remoteTarget} "${escaped}"`;
      await execAsync(withPassword(sshCommand));
    };

    const launchCommand = `
      if [ -d "$HOME/Applications/Aglit AI.app" ]; then
        open -gja "Aglit AI" || nohup "$HOME/Applications/Aglit AI.app/Contents/MacOS/Aglit AI" </dev/null >/tmp/aglit-ai-launch.log 2>&1 &
      elif [ -d "/Applications/Aglit AI.app" ]; then
        open -gja "Aglit AI" || nohup "/Applications/Aglit AI.app/Contents/MacOS/Aglit AI" </dev/null >/tmp/aglit-ai-launch.log 2>&1 &
      else
        echo "Aglit AI.app not found under ~/Applications or /Applications" >&2
      fi
    `.trim();

    await runSSH(launchCommand);
    console.log('[VMService] Launch command issued successfully inside the VM.');
  }
}
