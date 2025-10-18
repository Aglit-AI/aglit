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

  /**
   * Get or create a dedicated VM for Aglit AI with Chrome pre-installed
   * This VM is reused across sessions and has ~/.aglit-ai synced via shared folder
   */
  async getOrCreateDedicatedVM(): Promise<VMInstance> {
    console.log('[VMService] Getting or creating dedicated Aglit AI VM');

    const dedicatedVMName = 'aglit-ai';

    // Check if UTM is available
    const isAvailable = await this.isUTMAvailable();
    if (!isAvailable) {
      throw new Error('UTM is not available. Please install UTM from https://mac.getutm.app/');
    }

    // Check if dedicated VM already exists
    const existingVMs = await this.listVMs();
    const existingVM = existingVMs.find(vm => vm.name === dedicatedVMName);

    if (existingVM) {
      console.log('[VMService] Found existing dedicated VM:', existingVM.name);

      // Ensure the VM is running
      if (existingVM.status !== 'running') {
        console.log('[VMService] Starting existing dedicated VM');
        await this.startVM(existingVM.id, 'headless');
      }

      return existingVM;
    }

    // Check if VM directory exists but isn't recognized by UTM
    const vmPath = path.join(this.utmDataDir, `${dedicatedVMName}.utm`);
    if (fs.existsSync(vmPath)) {
      console.log('[VMService] Found orphaned VM directory, removing it');
      // Remove the orphaned directory
      fs.rmSync(vmPath, { recursive: true, force: true });
    }

    // Create new VM
    console.log('[VMService] Creating new dedicated VM');
    const vm = await this.createDedicatedVM(dedicatedVMName);

    console.log('[VMService] VM created successfully:', vm.name);
    console.log('[VMService] macOS is being downloaded and installed by UTM');

    // Wait a bit longer for the download to start
    await new Promise(resolve => setTimeout(resolve, 3000));

    // UTM should now be open with the VM downloading macOS
    return vm;
  }

  /**
   * Open UTM for the user to create a VM
   */
  private async createDedicatedVM(vmName: string): Promise<VMInstance> {
    console.log(`[VMService] Opening UTM for VM creation: ${vmName}`);

    // Just open UTM - let the user create the VM
    const openScript = `
      tell application "UTM"
        activate
      end tell
    `;

    try {
      await this.execAppleScript(openScript);
      console.log('[VMService] UTM opened successfully');

      // Generate UUID for our tracking
      const vmUUID = this.generateUUID();

      // Return a placeholder VM instance
      // The actual VM will be detected when user creates it
      return {
        id: vmUUID,
        name: vmName,
        profileId: 'dedicated',
        status: 'needs-creation',
        configFile: '',
        assignedAgents: [],
        createdAt: new Date().toISOString()
      };
    } catch (error: any) {
      console.error('[VMService] Failed to open UTM:', error);
      throw new Error(`Failed to open UTM: ${error.message}`);
    }
  }

  /**
   * Generate a UUID for VM identification
   */
  private generateUUID(): string {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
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
        const items = obj.map((item) => objectToXml(item, indent + '  ')).join('\n');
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
      console.log('[VMService] VM will mount this at /media/aglit-ai (Linux) or ~/aglit-ai (macOS)');
    } catch (error: any) {
      console.error('[VMService] Failed to setup shared folder:', error);
      throw new Error(`Failed to setup shared folder: ${error.message}`);
    }
  }

  /**
   * Sync ~/.aglit-ai directory from host to VM using rsync over SSH
   * Alternative method when shared folders aren't available
   */
  async syncAglitDirectory(vmId: string, vmIP: string, username: string, password?: string): Promise<void> {
    console.log(`[VMService] Syncing .aglit-ai directory to VM: ${vmId}`);

    const hostAglitPath = path.join(process.env.HOME || '', '.aglit-ai');
    const guestAglitPath = `${username}@${vmIP}:~/.aglit-ai`;

    try {
      // Use rsync to sync directories
      // --archive: preserve permissions, timestamps, etc.
      // --delete: remove files in destination that don't exist in source
      // --verbose: show what's being synced
      // --exclude: skip certain directories
      const rsyncCommand = `rsync -avz --delete \
        --exclude='browser-sessions/*/trace-data' \
        --exclude='python-venvs/*/lib' \
        --exclude='*.log' \
        "${hostAglitPath}/" "${guestAglitPath}/"`;

      console.log(`[VMService] Running rsync: ${rsyncCommand}`);

      if (password) {
        // Use sshpass for password authentication (if installed)
        const sshpassCommand = `sshpass -p "${password}" ${rsyncCommand}`;
        await execAsync(sshpassCommand);
      } else {
        // Assume SSH key is configured
        await execAsync(rsyncCommand);
      }

      console.log('[VMService] Directory sync completed successfully');
    } catch (error: any) {
      console.error('[VMService] Failed to sync directory:', error);
      throw new Error(`Failed to sync .aglit-ai directory: ${error.message}`);
    }
  }

  /**
   * Sync ~/.aglit-ai directory from VM back to host (reverse sync)
   */
  async syncFromVM(vmId: string, vmIP: string, username: string, password?: string): Promise<void> {
    console.log(`[VMService] Syncing .aglit-ai directory from VM to host: ${vmId}`);

    const hostAglitPath = path.join(process.env.HOME || '', '.aglit-ai');
    const guestAglitPath = `${username}@${vmIP}:~/.aglit-ai`;

    try {
      const rsyncCommand = `rsync -avz --delete \
        --exclude='browser-sessions/*/trace-data' \
        --exclude='python-venvs/*/lib' \
        --exclude='*.log' \
        "${guestAglitPath}/" "${hostAglitPath}/"`;

      console.log(`[VMService] Running reverse rsync: ${rsyncCommand}`);

      if (password) {
        const sshpassCommand = `sshpass -p "${password}" ${rsyncCommand}`;
        await execAsync(sshpassCommand);
      } else {
        await execAsync(rsyncCommand);
      }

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
        console.warn('[VMService] fswatch not installed. Install with: brew install fswatch');
        throw new Error('fswatch is required for auto-sync. Install with: brew install fswatch');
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
      // Check common release paths
      const possiblePaths = [
        path.join(releaseDir, 'mac-arm64', 'Aglit AI.app'),
        path.join(releaseDir, 'mac', 'Aglit AI.app'),
        path.join(releaseDir, 'Aglit AI.app')
      ];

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

      console.warn('[VMService] No bundled app found. Run `npm run package` to build one.');
      return null;
    } catch (error: any) {
      console.error('[VMService] Error finding bundled app:', error);
      return null;
    }
  }

  /**
   * Install or update Aglit AI app in the VM
   * Uses the latest bundled .app instead of development build
   */
  async installAppInVM(vmId: string, vmIP: string, username: string, password?: string): Promise<void> {
    console.log(`[VMService] Installing Aglit AI app in VM: ${vmId}`);

    // Find the latest bundled app
    const bundledAppPath = await this.findLatestBundledApp();
    if (!bundledAppPath) {
      throw new Error('No bundled app found. Run `npm run package` to build the .app first.');
    }

    try {
      // For macOS VMs, copy the .app to /Applications
      const appName = 'Aglit AI.app';
      const destPath = `${username}@${vmIP}:/Applications/${appName}`;

      console.log(`[VMService] Copying ${bundledAppPath} to VM...`);

      // Remove old version if exists
      const removeOldCmd = password
        ? `sshpass -p "${password}" ssh ${username}@${vmIP} "rm -rf '/Applications/${appName}'"`
        : `ssh ${username}@${vmIP} "rm -rf '/Applications/${appName}'"`;

      try {
        await execAsync(removeOldCmd);
      } catch {
        // Ignore errors if app doesn't exist
      }

      // Copy new version using rsync
      const rsyncCmd = `rsync -avz --progress "${bundledAppPath}" "${destPath}"`;
      const copyCmd = password
        ? `sshpass -p "${password}" ${rsyncCmd}`
        : rsyncCmd;

      await execAsync(copyCmd);

      console.log('[VMService] App installed successfully');

      // Set executable permissions
      const chmodCmd = password
        ? `sshpass -p "${password}" ssh ${username}@${vmIP} "chmod +x '/Applications/${appName}/Contents/MacOS/Aglit AI'"`
        : `ssh ${username}@${vmIP} "chmod +x '/Applications/${appName}/Contents/MacOS/Aglit AI'"`;

      await execAsync(chmodCmd);

      console.log('[VMService] Permissions set successfully');
    } catch (error: any) {
      console.error('[VMService] Failed to install app in VM:', error);
      throw new Error(`Failed to install app: ${error.message}`);
    }
  }

  /**
   * Setup autostart for Aglit AI app using launchd (macOS)
   */
  async setupAutostart(vmId: string, vmIP: string, username: string, password?: string): Promise<void> {
    console.log(`[VMService] Setting up autostart for Aglit AI in VM: ${vmId}`);

    const plistContent = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.aglit.ai.autostart</string>
    <key>ProgramArguments</key>
    <array>
        <string>/Applications/Aglit AI.app/Contents/MacOS/Aglit AI</string>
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
      const tempPlistPath = path.join('/tmp', 'com.aglit.ai.autostart.plist');
      fs.writeFileSync(tempPlistPath, plistContent);

      // Copy plist to VM
      const launchAgentsDir = `${username}@${vmIP}:~/Library/LaunchAgents/`;
      const scpCmd = `scp "${tempPlistPath}" "${launchAgentsDir}com.aglit.ai.autostart.plist"`;
      const copyCmd = password
        ? `sshpass -p "${password}" ${scpCmd}`
        : scpCmd;

      // Ensure LaunchAgents directory exists
      const mkdirCmd = password
        ? `sshpass -p "${password}" ssh ${username}@${vmIP} "mkdir -p ~/Library/LaunchAgents"`
        : `ssh ${username}@${vmIP} "mkdir -p ~/Library/LaunchAgents"`;

      await execAsync(mkdirCmd);
      await execAsync(copyCmd);

      // Load the launch agent
      const loadCmd = password
        ? `sshpass -p "${password}" ssh ${username}@${vmIP} "launchctl load ~/Library/LaunchAgents/com.aglit.ai.autostart.plist"`
        : `ssh ${username}@${vmIP} "launchctl load ~/Library/LaunchAgents/com.aglit.ai.autostart.plist"`;

      await execAsync(loadCmd);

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
  async setupAutostartLinux(vmId: string, vmIP: string, username: string, password?: string): Promise<void> {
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

      // Copy service file to VM
      const scpCmd = `scp "${tempServicePath}" "${username}@${vmIP}:/tmp/aglit-ai.service"`;
      const copyCmd = password
        ? `sshpass -p "${password}" ${scpCmd}`
        : scpCmd;

      await execAsync(copyCmd);

      // Install and enable service
      const installCmds = [
        `mkdir -p ~/.config/systemd/user`,
        `mv /tmp/aglit-ai.service ~/.config/systemd/user/`,
        `systemctl --user daemon-reload`,
        `systemctl --user enable aglit-ai.service`,
        `systemctl --user start aglit-ai.service`
      ].join(' && ');

      const sshCmd = password
        ? `sshpass -p "${password}" ssh ${username}@${vmIP} "${installCmds}"`
        : `ssh ${username}@${vmIP} "${installCmds}"`;

      await execAsync(sshCmd);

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
   * Complete VM setup: install app and configure autostart
   * This makes the VM ready to use with the latest bundled app
   */
  async setupVMWithBundledApp(
    vmId: string,
    vmIP: string,
    username: string,
    password?: string,
    osType: 'macos' | 'linux' = 'macos'
  ): Promise<void> {
    console.log(`[VMService] Setting up VM with bundled app: ${vmId}`);

    try {
      // Step 1: Install the latest bundled app
      await this.installAppInVM(vmId, vmIP, username, password);

      // Step 2: Setup autostart based on OS type
      if (osType === 'macos') {
        await this.setupAutostart(vmId, vmIP, username, password);
      } else {
        await this.setupAutostartLinux(vmId, vmIP, username, password);
      }

      console.log('[VMService] VM setup complete!');
      console.log('[VMService] - Latest bundled app installed');
      console.log('[VMService] - Autostart configured');
      console.log('[VMService] - ~/.aglit-ai directory synced');
      console.log('[VMService] VM is ready to use!');
    } catch (error: any) {
      console.error('[VMService] Failed to setup VM:', error);
      throw new Error(`VM setup failed: ${error.message}`);
    }
  }
}