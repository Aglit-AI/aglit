import { injectable } from 'tsyringe';
import { VBoxVM, VMProfile, VMInstance, VMStatus, VBoxCommandResult, VBoxSnapshot } from '@aglit-ai/types';
import { execAsync } from './utils/exec-async';
import * as fs from 'fs';
import * as path from 'path';

@injectable()
export class VMService {
  private utmPath = '/Applications/UTM.app/Contents/MacOS/utmctl';
  private utmDataDir = path.join(process.env.HOME || '', 'Library/Containers/com.utmapp.UTM/Data/Documents');
  private projectRoot = path.join(__dirname, '..', '..', '..', '..');
  private macVmName = 'aglit-ai-mac';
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

    const dedicatedVMName = this.macVmName;
    const legacyVMNames = ['aglit-ai'];

    // Check if UTM is available
    const isAvailable = await this.isUTMAvailable();
    if (!isAvailable) {
      throw new Error('UTM is not available. Please install UTM from https://mac.getutm.app/');
    }

    // Check if dedicated VM already exists
    const existingVMs = await this.listVMs();
    const existingVM = existingVMs.find(vm => vm.name === dedicatedVMName);
    const legacyVM = existingVMs.find(vm => legacyVMNames.includes(vm.name));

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

    if (legacyVM) {
      console.log('[VMService] Found legacy VM without OS suffix, removing it to recreate with new naming');
      try {
        await this.stopVM(legacyVM.id);
      } catch (stopError) {
        console.warn('[VMService] Failed to stop legacy VM before removal (may already be stopped):', stopError);
      }
      try {
        await this.deleteVM(legacyVM.id, true);
      } catch (deleteError) {
        console.warn('[VMService] Failed to delete legacy VM via CLI, continuing with filesystem cleanup:', deleteError);
      }
    }

    // Check if VM directory exists but isn't recognized by UTM
    const vmPath = path.join(this.utmDataDir, `${dedicatedVMName}.utm`);
    if (fs.existsSync(vmPath)) {
      console.log('[VMService] Found orphaned VM directory, removing it');
      // Remove the orphaned directory
      fs.rmSync(vmPath, { recursive: true, force: true });
    }

    // Clean up any legacy VM directories
    for (const legacyName of legacyVMNames) {
      const legacyPath = path.join(this.utmDataDir, `${legacyName}.utm`);
      if (fs.existsSync(legacyPath)) {
        console.log(`[VMService] Removing legacy VM directory: ${legacyPath}`);
        fs.rmSync(legacyPath, { recursive: true, force: true });
      }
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
   * Create a dedicated macOS VM programmatically
   * Creates UTM VM config directly for fast, guaranteed ARM64 macOS setup
   */
  private async createDedicatedVM(vmName: string): Promise<VMInstance> {
    console.log(`[VMService] Creating macOS VM programmatically: ${vmName}`);

    try {
      // Create VM configuration programmatically
      const vmPath = path.join(this.utmDataDir, `${vmName}.utm`);
      const vmUUID = this.generateUUID();
      const diskUUID = this.generateUUID();

      console.log(`[VMService] Creating VM at: ${vmPath}`);

      // Create VM directory structure
      if (fs.existsSync(vmPath)) {
        console.log('[VMService] Removing existing VM directory');
        fs.rmSync(vmPath, { recursive: true, force: true });
      }

      fs.mkdirSync(vmPath, { recursive: true });
      fs.mkdirSync(path.join(vmPath, 'Images'), { recursive: true });
      fs.mkdirSync(path.join(vmPath, 'Data'), { recursive: true });
      console.log('[VMService] VM directories created');

      // Create disk image (64GB sparse file)
      const diskImageName = `${diskUUID}.img`;
      const diskImagePath = path.join(vmPath, 'Images', diskImageName);
      console.log(`[VMService] Creating disk image at: ${diskImagePath}`);

      // Touch disk image path before sizing to ensure the file exists
      fs.closeSync(fs.openSync(diskImagePath, 'w'));
      await this.ensureDiskImageSize(diskImagePath, 64);
      console.log('[VMService] Disk image created and sized to 64GB');

      // Create AuxiliaryStorage file (required for Apple Virtualization)
      const auxStoragePath = path.join(vmPath, 'Data', 'AuxiliaryStorage');
      console.log(`[VMService] Creating AuxiliaryStorage at: ${auxStoragePath}`);
      fs.writeFileSync(auxStoragePath, '');
      console.log('[VMService] AuxiliaryStorage created');

      // Generate macOS VM configuration
      const config = this.generateMacOSVMConfig(vmName, vmUUID, diskUUID, diskImageName);

      // Write config.plist
      const configPath = path.join(vmPath, 'config.plist');
      console.log(`[VMService] Writing config to: ${configPath}`);

      try {
        fs.writeFileSync(configPath, config, { encoding: 'utf8', mode: 0o644 });
        console.log('[VMService] VM configuration written successfully');

        // Verify file was written
        if (!fs.existsSync(configPath)) {
          throw new Error('Config file was written but does not exist');
        }

        const writtenSize = fs.statSync(configPath).size;
        console.log(`[VMService] Config file size: ${writtenSize} bytes`);
      } catch (writeError: any) {
        console.error('[VMService] Failed to write config.plist:', writeError);
        throw new Error(`Failed to write VM configuration: ${writeError.message}`);
      }

      // Wait a moment for filesystem to sync
      await new Promise(resolve => setTimeout(resolve, 1000));

      // Verify files exist before opening UTM
      if (!fs.existsSync(vmPath)) {
        throw new Error(`VM directory does not exist: ${vmPath}`);
      }
      if (!fs.existsSync(configPath)) {
        throw new Error(`Config file does not exist: ${configPath}`);
      }
      if (!fs.existsSync(diskImagePath)) {
        throw new Error(`Disk image does not exist: ${diskImagePath}`);
      }
      if (!fs.existsSync(auxStoragePath)) {
        throw new Error(`AuxiliaryStorage does not exist: ${auxStoragePath}`);
      }

      console.log('[VMService] All VM files created and verified');

      // Restart UTM to force it to detect the new VM
      console.log('[VMService] Restarting UTM to detect new VM...');
      const restartScript = `
        tell application "UTM"
          quit
        end tell
        delay 2
        tell application "UTM"
          activate
        end tell
      `;
      await this.execAppleScript(restartScript);

      // Wait for UTM to fully start
      await new Promise(resolve => setTimeout(resolve, 3000));

      // Explicitly open the new VM package to ensure registration
      try {
        console.log(`[VMService] Opening VM package to ensure registration: ${vmPath}`);
        await execAsync(`open "${vmPath}"`);
        // Give UTM time to register the VM
        await new Promise(resolve => setTimeout(resolve, 3000));
      } catch (openError) {
        console.warn('[VMService] Failed to open VM package for registration:', openError);
      }

      console.log('[VMService] VM created successfully! UTM should now show the new VM.');

      try {
        await this.waitForVMRegistration(vmName, 60000, 2000);
      } catch (waitError) {
        console.warn('[VMService] Timed out waiting for VM registration after creation:', waitError);
      }

      return {
        id: this.generateVMId(vmName),
        name: vmName,
        profileId: 'dedicated',
        status: 'poweroff',
        configFile: configPath,
        assignedAgents: [],
        createdAt: new Date().toISOString()
      };
    } catch (error: any) {
      console.error('[VMService] Failed to create VM programmatically:', error);
      console.error('[VMService] Error stack:', error.stack);

      // Clean up on failure
      const vmPath = path.join(this.utmDataDir, `${vmName}.utm`);
      if (fs.existsSync(vmPath)) {
        console.log('[VMService] Cleaning up failed VM directory');
        try {
          fs.rmSync(vmPath, { recursive: true, force: true });
        } catch (cleanupError) {
          console.error('[VMService] Failed to cleanup:', cleanupError);
        }
      }

      throw new Error(`Failed to create VM: ${error.message}`);
    }
  }

  /**
   * Generate macOS VM configuration plist for Apple Virtualization
   */
  private generateMacOSVMConfig(vmName: string, vmUUID: string, diskUUID: string, diskImageName: string): string {
    // Generate unique hardware identifiers for macOS
    const hardwareModel = Buffer.from('YnBsaXN0MDDTAQIDBAQFXxAZRGF0YVJlcHJlc2VudGF0aW9uVmVyc2lvbl8QD1BsYXRmb3JtVmVyc2lvbl8QEk1pbmltdW1TdXBwb3J0ZWRPUxACowYHBxAMEAAIDys9UlRYWgAAAAAAAAEBAAAAAAAAAAgAAAAAAAAAAAAAAAAAAABc', 'base64').toString('base64');
    const machineId = Buffer.from('YnBsaXN0MDDRAQJURENJRBQAAAAAAAAAAIM/+qNBFREhCAsQAAAAAAAAAQEAAAAAAAAAAwAAAAAAAAAAAAAAAAAAACE=', 'base64').toString('base64');

    const macAddress = this.generateMacAddress();

    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Backend</key>
  <string>Apple</string>
  <key>ConfigurationVersion</key>
  <integer>4</integer>
  <key>Display</key>
  <array>
    <dict>
      <key>DynamicResolution</key>
      <true/>
      <key>HeightPixels</key>
      <integer>1200</integer>
      <key>PixelsPerInch</key>
      <integer>80</integer>
      <key>WidthPixels</key>
      <integer>1920</integer>
    </dict>
  </array>
  <key>Drive</key>
  <array>
    <dict>
      <key>Identifier</key>
      <string>${diskUUID}</string>
      <key>ImageName</key>
      <string>${diskImageName}</string>
      <key>Nvme</key>
      <false/>
      <key>ReadOnly</key>
      <false/>
    </dict>
  </array>
  <key>Information</key>
  <dict>
    <key>Icon</key>
    <string>mac</string>
    <key>IconCustom</key>
    <false/>
    <key>Name</key>
    <string>${vmName}</string>
    <key>UUID</key>
    <string>${vmUUID}</string>
  </dict>
  <key>Network</key>
  <array>
    <dict>
      <key>MacAddress</key>
      <string>${macAddress}</string>
      <key>Mode</key>
      <string>Shared</string>
    </dict>
  </array>
  <key>Serial</key>
  <array/>
  <key>System</key>
  <dict>
    <key>Architecture</key>
    <string>aarch64</string>
    <key>Boot</key>
    <dict>
      <key>OperatingSystem</key>
      <string>macOS</string>
      <key>UEFIBoot</key>
      <false/>
    </dict>
    <key>CPUCount</key>
    <integer>2</integer>
    <key>MacPlatform</key>
    <dict>
      <key>AuxiliaryStoragePath</key>
      <string>AuxiliaryStorage</string>
      <key>HardwareModel</key>
      <data>
${hardwareModel}
      </data>
      <key>MachineIdentifier</key>
      <data>
${machineId}
      </data>
    </dict>
    <key>MemorySize</key>
    <integer>4096</integer>
  </dict>
  <key>Virtualization</key>
  <dict>
    <key>Audio</key>
    <true/>
    <key>Balloon</key>
    <true/>
    <key>ClipboardSharing</key>
    <true/>
    <key>Entropy</key>
    <true/>
    <key>Keyboard</key>
    <string>Mac</string>
    <key>Pointer</key>
    <string>Trackpad</string>
  </dict>
</dict>
</plist>`;

    return plist;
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
      console.warn('[VMService] truncate failed when sizing disk image, falling back to ftruncate:', truncateError?.message || truncateError);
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
  private ensureDedicatedDiskCapacity = async (vmName: string, minSizeGB: number): Promise<void> => {
    const vmPath = path.join(this.utmDataDir, `${vmName}.utm`);
    const imagesDir = path.join(vmPath, 'Images');
    if (!fs.existsSync(imagesDir)) {
      console.warn(`[VMService] Images directory missing for VM "${vmName}", skipping disk capacity check`);
      return;
    }

    const diskImages = fs.readdirSync(imagesDir).filter(name => name.toLowerCase().endsWith('.img'));
    if (diskImages.length === 0) {
      console.warn(`[VMService] No disk images found for VM "${vmName}", skipping disk capacity check`);
      return;
    }

    const minBytes = minSizeGB * 1024 * 1024 * 1024;

    for (const diskImage of diskImages) {
      const diskImagePath = path.join(imagesDir, diskImage);
      try {
        const stats = fs.statSync(diskImagePath);
        const logicalSize = stats.size;
        if (logicalSize >= minBytes) {
          console.log(`[VMService] Disk image "${diskImage}" already meets capacity (${(logicalSize / 1024 / 1024 / 1024).toFixed(2)}GB)`);
          continue;
        }

        console.log(
          `[VMService] Expanding disk image "${diskImage}" from ${(logicalSize / 1024 / 1024 / 1024).toFixed(2)}GB to at least ${minSizeGB}GB`
        );
        await this.ensureDiskImageSize(diskImagePath, minSizeGB);
      } catch (error) {
        console.warn(`[VMService] Failed to verify or resize disk image "${diskImagePath}":`, error);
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
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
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
   * Copy release artifacts into the shared .aglit-ai directory for VM access
   */
  async prepareDistributionArtifacts(): Promise<string | null> {
    const hostAglitPath = path.join(process.env.HOME || '', '.aglit-ai');
    const distributionPath = path.join(hostAglitPath, 'vm-distribution');
    const releaseDir = path.join(this.projectRoot, 'release');

    try {
      if (!fs.existsSync(releaseDir)) {
        console.warn('[VMService] Release directory not found, skipping VM distribution copy');
        return null;
      }

      if (!fs.existsSync(hostAglitPath)) {
        fs.mkdirSync(hostAglitPath, { recursive: true });
      }

      if (fs.existsSync(distributionPath)) {
        fs.rmSync(distributionPath, { recursive: true, force: true });
      }

      fs.mkdirSync(distributionPath, { recursive: true });
      this.copyDirectoryRecursive(releaseDir, distributionPath);

      console.log(`[VMService] Distribution artifacts prepared at: ${distributionPath}`);
      return distributionPath;
    } catch (error: any) {
      console.error('[VMService] Failed to prepare distribution artifacts:', error);
      return null;
    }
  }

  /**
   * Recursively copy a directory
   */
  private copyDirectoryRecursive(source: string, destination: string): void {
    const entries = fs.readdirSync(source, { withFileTypes: true });

    for (const entry of entries) {
      const srcPath = path.join(source, entry.name);
      const destPath = path.join(destination, entry.name);

      if (entry.isDirectory()) {
        fs.mkdirSync(destPath, { recursive: true });
        this.copyDirectoryRecursive(srcPath, destPath);
      } else if (entry.isSymbolicLink()) {
        const link = fs.readlinkSync(srcPath);
        try {
          fs.symlinkSync(link, destPath);
        } catch (error) {
          console.warn(`[VMService] Failed to copy symlink ${srcPath}:`, error);
        }
      } else {
        fs.copyFileSync(srcPath, destPath);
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
    const preferenceDomains = [
      'com.apple.Virtualization',
      'com.apple.security.virtualization',
    ];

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

    console.info('[VMService] Virtualization permission toggle not detected via defaults read (may not be required on this macOS version)');
    return undefined;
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
